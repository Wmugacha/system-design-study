// Progress tracking. State lives in the browser's localStorage under one key;
// the store takes any Storage-like object so tests can pass a fake.

export const STORAGE_KEY = 'sds.progress.v1';
export const SHORT_RATINGS = { got: 1, partial: 0.5, missed: 0 };
const WEIGHTS = { mcq: 0.35, short: 0.15, drills: 0.3, prompts: 0.2 };

/**
 * `epoch` changes only when progress is reset or replaced by an import. When
 * two copies of the progress have different epochs, the newer epoch wins
 * outright instead of being merged (see core/sync.js), so a reset on one
 * device is not undone by another device that still holds the old data.
 */
export function emptyState(epoch = 0) {
  return { version: 1, epoch, topics: {}, lastRoute: null, updatedAt: null };
}

export function isValidState(value) {
  return Boolean(value) && value.version === 1 && typeof value.topics === 'object' && value.topics !== null && !Array.isArray(value.topics);
}

/** In-memory stand-in used when localStorage is unavailable (private mode, tests). */
export function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
}

function defaultStorage() {
  try {
    const probe = '__sds_probe__';
    globalThis.localStorage.setItem(probe, '1');
    globalThis.localStorage.removeItem(probe);
    return globalThis.localStorage;
  } catch {
    return memoryStorage();
  }
}

export function createProgressStore(storage = defaultStorage(), now = () => Date.now()) {
  let state = load();
  const listeners = new Set();

  function load() {
    try {
      const parsed = JSON.parse(storage.getItem(STORAGE_KEY));
      return isValidState(parsed) ? parsed : emptyState();
    } catch {
      return emptyState();
    }
  }

  function save(source) {
    try { storage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* quota or blocked: keep in memory */ }
    listeners.forEach((listener) => listener(state, source));
  }

  function commit() {
    state.updatedAt = now();
    save('local');
  }

  function topic(id) {
    state.topics[id] ??= {};
    const t = state.topics[id];
    t.short ??= {};
    t.drills ??= {};
    t.prompts ??= {};
    return t;
  }

  return {
    getState: () => state,
    getTopic: (id) => topic(id),
    /**
     * Call `listener(state, source)` after every change. `source` is 'local' for
     * changes made on this page and 'sync' for state adopted from the server.
     * Returns an unsubscribe function.
     */
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },

    /** Record a finished multiple-choice attempt. Keeps the best score. */
    recordQuiz(topicId, correct, total) {
      const t = topic(topicId);
      const previous = t.quiz;
      const beatsBest = !previous || previous.bestTotal !== total || correct > previous.best;
      t.quiz = {
        best: beatsBest ? correct : previous.best,
        bestTotal: total,
        last: correct,
        attempts: (previous?.attempts ?? 0) + 1,
        at: now(),
      };
      commit();
      return t.quiz;
    },

    /** Self-rating for a short-answer question: 'got' | 'partial' | 'missed'. */
    rateShort(topicId, questionId, rating) {
      if (!(rating in SHORT_RATINGS)) throw new Error(`Unknown rating: ${rating}`);
      topic(topicId).short[questionId] = rating;
      commit();
    },

    /** Record one checked drill attempt. */
    recordDrill(topicId, drillId, allCorrect) {
      const t = topic(topicId);
      const d = t.drills[drillId] ?? { attempts: 0, correct: 0 };
      d.attempts += 1;
      if (allCorrect) d.correct += 1;
      d.at = now();
      t.drills[drillId] = d;
      commit();
      return d;
    },

    /** Merge fields ({ notes, checked, revealed }) into a design prompt's saved state. */
    savePrompt(topicId, promptId, patch) {
      const t = topic(topicId);
      t.prompts[promptId] = { notes: '', checked: [], revealed: false, ...t.prompts[promptId], ...patch, at: now() };
      commit();
      return t.prompts[promptId];
    },

    setLastRoute(route) { state.lastRoute = route; commit(); },

    exportJson: () => JSON.stringify(state, null, 2),

    /** Replace all progress with a previously exported JSON string. Throws if it is not valid. */
    importJson(text) {
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
      if (!isValidState(parsed)) throw new Error('That file is not a progress export from this site.');
      state = { ...parsed, epoch: now() }; // an import replaces progress everywhere it is synced
      commit();
    },

    /** Erase all progress (on every synced device, through the epoch). */
    reset() { state = emptyState(now()); commit(); },

    /** Replace the state with one merged from the server, keeping its timestamps. */
    adopt(next) {
      if (!isValidState(next)) throw new Error('Refusing to adopt an invalid progress state');
      state = next;
      save('sync');
    },
  };
}

/** Progress numbers for one topic, given its definition and saved state. */
export function summarizeTopic(topicDef, saved = {}) {
  const mcqTotal = topicDef.quiz?.mcq?.length ?? 0;
  const quiz = saved.quiz;
  const best = quiz && quiz.bestTotal === mcqTotal ? quiz.best : 0;
  const mcq = { best, total: mcqTotal, attempts: quiz?.attempts ?? 0, fraction: mcqTotal ? best / mcqTotal : 0 };

  const shortQuestions = topicDef.quiz?.short ?? [];
  const ratings = shortQuestions.map((q) => saved.short?.[q.id]).filter((r) => r in SHORT_RATINGS);
  const shortScore = ratings.reduce((sum, r) => sum + SHORT_RATINGS[r], 0);
  const short = { rated: ratings.length, total: shortQuestions.length, fraction: shortQuestions.length ? shortScore / shortQuestions.length : 0 };

  const drillDefs = topicDef.drills ?? [];
  const solved = drillDefs.filter((d) => (saved.drills?.[d.id]?.correct ?? 0) > 0).length;
  const drills = { solved, total: drillDefs.length, fraction: drillDefs.length ? solved / drillDefs.length : 0 };

  const promptDefs = topicDef.prompts ?? [];
  const evaluated = promptDefs.filter((p) => saved.prompts?.[p.id]?.revealed).length;
  const prompts = { evaluated, total: promptDefs.length, fraction: promptDefs.length ? evaluated / promptDefs.length : 0 };

  const parts = { mcq, short, drills, prompts };
  let weight = 0;
  let score = 0;
  for (const [key, part] of Object.entries(parts)) {
    if (part.total > 0) { weight += WEIGHTS[key]; score += WEIGHTS[key] * part.fraction; }
  }
  return { ...parts, overall: weight ? score / weight : 0 };
}

/** Progress across all topics. */
export function summarizeAll(topicDefs, state) {
  const perTopic = {};
  let sum = 0;
  let started = 0;
  let completed = 0;
  for (const def of topicDefs) {
    const summary = summarizeTopic(def, state.topics?.[def.id]);
    perTopic[def.id] = summary;
    sum += summary.overall;
    if (summary.overall > 0) started += 1;
    if (summary.overall >= 0.999) completed += 1;
  }
  return { perTopic, overall: topicDefs.length ? sum / topicDefs.length : 0, started, completed };
}
