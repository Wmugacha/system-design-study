// Progress sync: merging two copies of the progress, and a client that keeps
// the browser's copy in step with the copy on your server.
//
// No DOM access here. The merge is shared with the server (server/api.mjs),
// and both halves are unit-tested.

import { isValidState } from './progress.js';

const later = (x, y) => ((x?.at ?? 0) >= (y?.at ?? 0) ? x : y);

function mergeQuiz(newer, older) {
  if (!newer) return older;
  if (!older) return newer;
  // A different question count means the quiz itself changed: keep the latest attempt's record.
  if (newer.bestTotal !== older.bestTotal) return later(newer, older);
  const latest = later(newer, older);
  return {
    best: Math.max(newer.best, older.best),
    bestTotal: newer.bestTotal,
    last: latest.last,
    attempts: Math.max(newer.attempts ?? 0, older.attempts ?? 0),
    at: latest.at,
  };
}

function mergeDrills(a = {}, b = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[id];
    const y = b[id];
    out[id] = !x || !y ? { ...(x ?? y) } : {
      attempts: Math.max(x.attempts ?? 0, y.attempts ?? 0),
      correct: Math.max(x.correct ?? 0, y.correct ?? 0),
      at: Math.max(x.at ?? 0, y.at ?? 0),
    };
  }
  return out;
}

function mergePrompts(newer = {}, older = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(newer), ...Object.keys(older)])) {
    const x = newer[id];
    const y = older[id];
    out[id] = { ...(x && y ? later(x, y) : (x ?? y)) };
  }
  return out;
}

function mergeTopic(newer = {}, older = {}) {
  const merged = {
    short: { ...(older.short ?? {}), ...(newer.short ?? {}) },
    drills: mergeDrills(newer.drills, older.drills),
    prompts: mergePrompts(newer.prompts, older.prompts),
  };
  const quiz = mergeQuiz(newer.quiz, older.quiz);
  if (quiz) merged.quiz = { ...quiz };
  return merged;
}

/**
 * Combine two copies of the progress without losing work done on either.
 *
 * - Different epochs (one side was reset or imported): the newer epoch wins outright.
 * - Quiz: best score and attempt count are the maximum of both.
 * - Drills: attempts and solved counts are the maximum of both.
 * - Design prompts: the version saved most recently wins.
 * - Short-answer ratings and "last visited": the copy saved most recently wins.
 *
 * Merging is repeatable: merging the result with either input again changes nothing.
 */
export function mergeStates(a, b) {
  if (!isValidState(a)) return isValidState(b) ? structuredClone(b) : a;
  if (!isValidState(b)) return structuredClone(a);
  const epochA = a.epoch ?? 0;
  const epochB = b.epoch ?? 0;
  if (epochA !== epochB) return structuredClone(epochA > epochB ? a : b);

  const bIsNewer = (b.updatedAt ?? 0) >= (a.updatedAt ?? 0);
  const newer = bIsNewer ? b : a;
  const older = bIsNewer ? a : b;
  const topics = {};
  for (const id of new Set([...Object.keys(a.topics), ...Object.keys(b.topics)])) {
    topics[id] = mergeTopic(newer.topics[id], older.topics[id]);
  }
  return {
    version: 1,
    epoch: epochA,
    topics,
    lastRoute: newer.lastRoute ?? older.lastRoute ?? null,
    updatedAt: Math.max(a.updatedAt ?? 0, b.updatedAt ?? 0) || null,
  };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** True if two states hold the same data, regardless of key order. */
export function sameState(a, b) {
  return canonical(a) === canonical(b);
}

export const SYNC_MESSAGES = {
  checking: 'Checking for your server…',
  syncing: 'Syncing…',
  synced: 'Synced to your server',
  offline: 'Offline: saved here, will sync when the server is back',
  local: 'Saved in this browser only',
  error: 'Sync failed',
};

/**
 * Keep a progress store in step with the server.
 *
 * Status values: 'checking' at start; 'synced' or 'syncing' when the server
 * has sync switched on; 'local' when it does not (api/health says sync is off,
 * or there is no API at all), in which case the client stops; 'offline' when the server
 * cannot be reached (retried every `retryMs`); 'error' for a refusal such as
 * a wrong password or invalid data.
 *
 * Everything that touches the outside world is injectable for tests.
 */
export function createSync(store, {
  fetch = (...args) => globalThis.fetch(...args),
  endpoint = 'api/progress', // relative, so it also works when the site lives under a sub-path
  healthEndpoint = 'api/health',
  debounceMs = 1500, // how long changes are collected before they are sent
  retryMs = 60_000,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  let status = 'checking';
  let message = SYNC_MESSAGES.checking;
  let pushTimer = null;
  let retryTimer = null;
  let inFlight = false;
  let dirty = false;
  let stopped = false;
  let lastSyncedAt = null;
  let available = false;
  const listeners = new Set();

  function setStatus(next, detail) {
    status = next;
    message = detail ? `${SYNC_MESSAGES[next]}: ${detail}` : SYNC_MESSAGES[next];
    if (next === 'synced') lastSyncedAt = Date.now();
    listeners.forEach((listener) => listener(api.getStatus()));
  }

  function scheduleRetry() {
    clearTimer(retryTimer);
    retryTimer = setTimer(() => { retryTimer = null; pull(); }, retryMs);
  }

  // Changes are batched: the first one starts a timer and later ones ride along.
  // (Restarting the timer on every change would starve sync during a long,
  // busy session, such as working through a quiz.)
  function schedulePush(delay = debounceMs) {
    if (stopped || status === 'local') return;
    if (pushTimer !== null) {
      if (delay > 0) return;
      clearTimer(pushTimer);
    }
    pushTimer = setTimer(() => { pushTimer = null; push(); }, delay);
  }

  /** Bring the local copy up to date with `remote`; push if the server is missing anything. */
  function reconcile(remote) {
    const local = store.getState();
    const merged = mergeStates(local, remote);
    // Compare normalised forms (a state merged with itself), so that empty
    // sections one side omits do not count as a difference.
    if (!sameState(merged, mergeStates(local, local))) store.adopt(merged);
    return !sameState(merged, mergeStates(remote, remote));
  }

  async function request(method, body) {
    const text = body ? JSON.stringify(body) : undefined;
    const response = await fetch(endpoint, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: text,
      keepalive: Boolean(text) && text.length < 60_000, // lets a save finish while the tab closes (browsers cap these at 64 KB)
    });
    let data = null;
    try { data = await response.json(); } catch { /* empty or not JSON */ }
    return { response, data };
  }

  /** Handle anything other than success. Returns true if the caller should stop. */
  function handleFailure(response) {
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      stopped = true;
      setStatus('local');
      return true;
    }
    if (response.status === 401 || response.status === 403) { setStatus('error', 'the server did not accept your password'); return true; }
    if (response.status >= 500) { setStatus('offline'); scheduleRetry(); return true; }
    setStatus('error', `the server answered ${response.status}`);
    return true;
  }

  /** Ask the server once whether it offers sync. A server without the API (plain static hosting) answers 404. */
  async function checkAvailable() {
    if (available) return true;
    const response = await fetch(healthEndpoint, { cache: 'no-store', credentials: 'same-origin' });
    let data = null;
    try { data = await response.json(); } catch { /* not JSON: no API here */ }
    if (response.status >= 500) throw new Error('server error');
    if (!response.ok || data?.sync !== true) {
      stopped = true;
      setStatus('local');
      return false;
    }
    available = true;
    return true;
  }

  async function pull() {
    if (stopped) return;
    try {
      if (!(await checkAvailable())) return;
      const { response, data } = await request('GET');
      if (!response.ok) { handleFailure(response); return; }
      if (!isValidState(data)) { setStatus('error', 'the server sent progress this page cannot read'); return; }
      const serverIsMissingSomething = reconcile(data);
      if (serverIsMissingSomething) await push();
      else setStatus('synced');
    } catch {
      setStatus('offline');
      scheduleRetry();
    }
  }

  async function push() {
    if (stopped) return;
    if (inFlight) { dirty = true; return; }
    inFlight = true;
    dirty = false;
    setStatus('syncing');
    try {
      const { response, data } = await request('PUT', store.getState());
      if (!response.ok) { handleFailure(response); return; }
      if (!isValidState(data)) { setStatus('error', 'the server sent progress this page cannot read'); return; }
      const serverIsMissingSomething = reconcile(data);
      if (serverIsMissingSomething) dirty = true;
      setStatus('synced');
    } catch {
      setStatus('offline');
      scheduleRetry();
    } finally {
      inFlight = false;
      if (dirty && !stopped && status !== 'offline') schedulePush(0);
    }
  }

  const unsubscribe = store.subscribe((_, source) => {
    if (source === 'sync') return;
    if (status === 'offline') return; // the retry timer will pull and push everything
    schedulePush();
  });

  const api = {
    /** Fetch the server's copy, merge, and push back anything the server lacks. */
    start: () => pull(),
    /** Try again now (for example when the browser reports it is back online). */
    retryNow() {
      if (stopped) return Promise.resolve();
      clearTimer(retryTimer);
      retryTimer = null;
      return pull();
    },
    /** Push immediately instead of waiting for the debounce (for example before the page closes). */
    flush() {
      if (pushTimer === null) return Promise.resolve();
      clearTimer(pushTimer);
      pushTimer = null;
      return push();
    },
    getStatus: () => ({ status, message, lastSyncedAt }),
    /** Call `listener({ status, message })` whenever the status changes. Returns an unsubscribe function. */
    onStatus(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    stop() {
      stopped = true;
      clearTimer(pushTimer);
      clearTimer(retryTimer);
      unsubscribe();
    },
  };
  return api;
}
