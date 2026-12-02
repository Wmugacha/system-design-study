import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { mergeStates, sameState, createSync } from '../../public/js/core/sync.js';
import { createProgressStore, memoryStorage, emptyState } from '../../public/js/core/progress.js';
import { createRng } from '../../public/js/core/rng.js';

const state = (topics, extra = {}) => ({ version: 1, epoch: 0, topics, lastRoute: null, updatedAt: 1, ...extra });

describe('mergeStates', () => {
  test('keeps work from both sides', () => {
    const laptop = state({ a: { drills: { d1: { attempts: 3, correct: 1, at: 10 } } } }, { updatedAt: 10 });
    const phone = state({ b: { short: { s1: 'got' } } }, { updatedAt: 20 });
    const merged = mergeStates(laptop, phone);
    assert.deepEqual(Object.keys(merged.topics).sort(), ['a', 'b']);
    assert.equal(merged.topics.a.drills.d1.correct, 1);
    assert.equal(merged.topics.b.short.s1, 'got');
    assert.equal(merged.updatedAt, 20);
  });

  test('quiz: best score and attempts are the maximum; last score comes from the latest attempt', () => {
    const a = state({ t: { quiz: { best: 5, bestTotal: 7, last: 5, attempts: 2, at: 100 } } });
    const b = state({ t: { quiz: { best: 4, bestTotal: 7, last: 4, attempts: 3, at: 200 } } });
    assert.deepEqual(mergeStates(a, b).topics.t.quiz, { best: 5, bestTotal: 7, last: 4, attempts: 3, at: 200 });
  });

  test('quiz with a different number of questions: the latest record wins', () => {
    const a = state({ t: { quiz: { best: 6, bestTotal: 6, last: 6, attempts: 4, at: 100 } } });
    const b = state({ t: { quiz: { best: 3, bestTotal: 7, last: 3, attempts: 1, at: 200 } } });
    assert.equal(mergeStates(a, b).topics.t.quiz.bestTotal, 7);
    assert.equal(mergeStates(b, a).topics.t.quiz.bestTotal, 7);
  });

  test('drills take the maximum, so syncing the same history twice does not double it', () => {
    const a = state({ t: { drills: { d: { attempts: 5, correct: 2, at: 50 } } } });
    const b = state({ t: { drills: { d: { attempts: 3, correct: 3, at: 70 } } } });
    assert.deepEqual(mergeStates(a, b).topics.t.drills.d, { attempts: 5, correct: 3, at: 70 });
  });

  test('design prompts: the most recently saved notes win', () => {
    const a = state({ t: { prompts: { p: { notes: 'old', checked: [], revealed: false, at: 10 } } } }, { updatedAt: 99 });
    const b = state({ t: { prompts: { p: { notes: 'new', checked: [1], revealed: true, at: 20 } } } }, { updatedAt: 1 });
    assert.equal(mergeStates(a, b).topics.t.prompts.p.notes, 'new');
  });

  test('short ratings and last route come from the more recently saved copy', () => {
    const a = state({ t: { short: { s: 'missed' } } }, { updatedAt: 10, lastRoute: { id: 'a', tab: 'quiz' } });
    const b = state({ t: { short: { s: 'got' } } }, { updatedAt: 20, lastRoute: { id: 'b', tab: 'drills' } });
    for (const merged of [mergeStates(a, b), mergeStates(b, a)]) {
      assert.equal(merged.topics.t.short.s, 'got');
      assert.equal(merged.lastRoute.id, 'b');
    }
  });

  test('a newer epoch (reset or import) wins outright', () => {
    const old = state({ t: { drills: { d: { attempts: 9, correct: 9, at: 1 } } } }, { epoch: 0, updatedAt: 500 });
    const reset = state({}, { epoch: 300, updatedAt: 300 });
    assert.deepEqual(mergeStates(old, reset).topics, {});
    assert.deepEqual(mergeStates(reset, old).topics, {});
    assert.equal(mergeStates(old, reset).epoch, 300);
  });

  test('copies without an epoch count as epoch 0', () => {
    const legacy = { version: 1, topics: { t: { short: { s: 'got' } } }, lastRoute: null, updatedAt: 1 };
    assert.equal(mergeStates(legacy, state({})).topics.t.short.s, 'got');
  });

  test('an invalid side is ignored', () => {
    const good = state({ t: { short: { s: 'got' } } });
    assert.deepEqual(mergeStates(good, null), good);
    assert.deepEqual(mergeStates({ junk: 1 }, good), good);
  });

  test('random histories: merging is repeatable and order does not lose work', () => {
    const rng = createRng(5);
    const randomState = () => {
      const topics = {};
      for (const t of ['a', 'b', 'c']) {
        if (rng.chance(0.3)) continue;
        topics[t] = { short: {}, drills: {}, prompts: {} };
        if (rng.chance(0.7)) topics[t].quiz = { best: rng.int(0, 7), bestTotal: 7, last: rng.int(0, 7), attempts: rng.int(1, 9), at: rng.int(1, 1000) };
        if (rng.chance(0.6)) topics[t].drills.d = { attempts: rng.int(1, 9), correct: rng.int(0, 3), at: rng.int(1, 1000) };
        if (rng.chance(0.5)) topics[t].short.s = rng.pick(['got', 'partial', 'missed']);
        if (rng.chance(0.5)) topics[t].prompts.p = { notes: `n${rng.int(1, 99)}`, checked: [], revealed: rng.chance(0.5), at: rng.int(1, 1000) };
      }
      return state(topics, { updatedAt: rng.int(1, 1000) });
    };
    for (let i = 0; i < 300; i += 1) {
      const a = randomState();
      const b = randomState();
      const ab = mergeStates(a, b);
      assert.ok(sameState(mergeStates(ab, a), ab), 'merging again with a changes nothing');
      assert.ok(sameState(mergeStates(ab, b), ab), 'merging again with b changes nothing');
      for (const t of Object.keys(ab.topics)) {
        const bestOf = (s) => s.topics[t]?.quiz?.best ?? 0;
        assert.equal(ab.topics[t].quiz?.best ?? 0, Math.max(bestOf(a), bestOf(b)));
        const solved = (s) => s.topics[t]?.drills?.d?.correct ?? 0;
        assert.equal(ab.topics[t].drills.d?.correct ?? 0, Math.max(solved(a), solved(b)));
      }
    }
  });
});

describe('sameState', () => {
  test('ignores key order but not values', () => {
    assert.equal(sameState({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 }), true);
    assert.equal(sameState({ a: 1 }, { a: 2 }), false);
    assert.equal(sameState({ a: [1, 2] }, { a: [2, 1] }), false);
  });
});

/* ---------- Sync client against a fake server ---------- */

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    /** Advance time, running due timers in order. */
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((x, y) => x[1].at - y[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await settle();
      }
      now = end;
      await settle();
    },
    pending: () => timers.size,
  };
}

const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

/** In-memory stand-in for server/api.mjs: merges on PUT, can be taken offline or switched off. */
function fakeServer({ enabled = true } = {}) {
  const server = { stored: emptyState(), online: true, enabled, password: 'ok', sentPassword: 'ok', requests: [] };
  server.fetch = async (url, options = {}) => {
    if (!server.online) throw new TypeError('Failed to fetch');
    const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    if (url === 'api/health') {
      server.healthChecks = (server.healthChecks ?? 0) + 1;
      return server.noApi ? reply(404, undefined) : reply(200, { ok: true, sync: server.enabled });
    }
    server.requests.push(options.method ?? 'GET');
    if (!server.enabled) return reply(404, { error: 'sync is not enabled' });
    if (server.sentPassword !== server.password) return reply(401, { error: 'wrong password' });
    if ((options.method ?? 'GET') === 'GET') return reply(200, structuredClone(server.stored));
    server.stored = mergeStates(server.stored, JSON.parse(options.body));
    return reply(200, structuredClone(server.stored));
  };
  return server;
}

function device(server, timers, clockStart = 1000) {
  let clock = clockStart;
  const store = createProgressStore(memoryStorage(), () => { clock += 1; return clock; });
  const sync = createSync(store, { fetch: server.fetch, debounceMs: 1000, retryMs: 30_000, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  return { store, sync };
}

describe('createSync', () => {
  test('a fresh device pulls what is already on the server', async () => {
    const server = fakeServer();
    server.stored = state({ t: { short: { s: 'got' } } }, { updatedAt: 500 });
    const timers = fakeTimers();
    const { store, sync } = device(server, timers);
    await sync.start();
    assert.equal(store.getState().topics.t.short.s, 'got');
    assert.equal(sync.getStatus().status, 'synced');
    assert.deepEqual(server.requests, ['GET']);
  });

  test('local changes are pushed once, after the debounce', async () => {
    const server = fakeServer();
    const timers = fakeTimers();
    const { store, sync } = device(server, timers);
    await sync.start();
    store.recordDrill('t', 'd', true);
    store.recordDrill('t', 'd', false);
    store.recordQuiz('t', 5, 7);
    assert.equal(server.requests.filter((m) => m === 'PUT').length, 0);
    await timers.advance(1000);
    assert.equal(server.requests.filter((m) => m === 'PUT').length, 1);
    assert.equal(server.stored.topics.t.drills.d.attempts, 2);
    assert.equal(server.stored.topics.t.quiz.best, 5);
    assert.equal(sync.getStatus().status, 'synced');
  });

  test('a long, busy session still syncs regularly instead of waiting for a pause', async () => {
    const server = fakeServer();
    const timers = fakeTimers();
    const { store, sync } = device(server, timers);
    await sync.start();
    for (let i = 0; i < 20; i += 1) { store.recordDrill('t', `d${i}`, true); await timers.advance(500); }
    assert.ok(server.requests.filter((m) => m === 'PUT').length >= 5);
    assert.ok(server.stored.topics.t.drills.d17, 'recent work reached the server during the session');
  });

  test('two devices converge on the same progress', async () => {
    const server = fakeServer();
    const timers = fakeTimers();
    const laptop = device(server, timers, 1000);
    const phone = device(server, timers, 5000);
    await laptop.sync.start();
    await phone.sync.start();
    laptop.store.recordQuiz('scaling', 6, 6);
    phone.store.recordDrill('estimation', 'qps', true);
    phone.store.rateShort('scaling', 'vertical', 'partial');
    await timers.advance(1000);
    await laptop.sync.retryNow(); // e.g. the laptop is reopened later
    const laptopState = laptop.store.getState();
    assert.equal(laptopState.topics.scaling.quiz.best, 6);
    assert.equal(laptopState.topics.estimation.drills.qps.correct, 1);
    assert.equal(laptopState.topics.scaling.short.vertical, 'partial');
    assert.ok(sameState(laptopState, server.stored));
  });

  test('a reset on one device is not undone by another device holding old progress', async () => {
    const server = fakeServer();
    const timers = fakeTimers();
    const laptop = device(server, timers, 1000);
    const phone = device(server, timers, 1000);
    await laptop.sync.start();
    laptop.store.recordQuiz('t', 7, 7);
    await timers.advance(1000);
    await phone.sync.start();
    assert.equal(phone.store.getState().topics.t.quiz.best, 7);

    laptop.store.reset();
    await timers.advance(1000);
    phone.store.recordDrill('t', 'd', true); // phone still believes in the old progress
    await timers.advance(1000);

    assert.deepEqual(server.stored.topics, {});
    assert.deepEqual(phone.store.getState().topics, {});
  });

  test('a server with sync switched off: one health check, then local-only and no more requests', async () => {
    const server = fakeServer({ enabled: false });
    const timers = fakeTimers();
    const { store, sync } = device(server, timers);
    await sync.start();
    assert.equal(sync.getStatus().status, 'local');
    store.recordDrill('t', 'd', true);
    await timers.advance(100_000);
    await sync.retryNow();
    assert.deepEqual(server.requests, []);
    assert.equal(server.healthChecks, 1);
    assert.equal(timers.pending(), 0);
  });

  test('plain static hosting with no API at all is also local-only', async () => {
    const server = fakeServer();
    server.noApi = true;
    const timers = fakeTimers();
    const { sync } = device(server, timers);
    await sync.start();
    assert.equal(sync.getStatus().status, 'local');
    assert.deepEqual(server.requests, []);
  });

  test('the health check is made once, not before every request', async () => {
    const server = fakeServer();
    const timers = fakeTimers();
    const { store, sync } = device(server, timers);
    await sync.start();
    for (let i = 0; i < 3; i += 1) { store.recordDrill('t', 'd', true); await timers.advance(1000); }
    await sync.retryNow();
    assert.equal(server.healthChecks, 1);
  });

  test('offline: work is kept locally and sent when the server comes back', async () => {
    const server = fakeServer();
    server.online = false;
    const timers = fakeTimers();
    const { store, sync } = device(server, timers);
    await sync.start();
    assert.equal(sync.getStatus().status, 'offline');
    store.recordQuiz('t', 3, 7);
    await timers.advance(1000);
    assert.equal(server.stored.topics.t, undefined);
    server.online = true;
    await timers.advance(30_000);
    assert.equal(server.stored.topics.t.quiz.best, 3);
    assert.equal(sync.getStatus().status, 'synced');
  });

  test('a wrong password is reported as an error, not as offline', async () => {
    const server = fakeServer();
    server.sentPassword = 'wrong';
    const timers = fakeTimers();
    const { sync } = device(server, timers);
    const seen = [];
    sync.onStatus((s) => seen.push(s.status));
    await sync.start();
    assert.equal(sync.getStatus().status, 'error');
    assert.match(sync.getStatus().message, /password/);
    assert.deepEqual(seen, ['error']);
  });

  test('flush pushes immediately; stop cancels everything', async () => {
    const server = fakeServer();
    const timers = fakeTimers();
    const { store, sync } = device(server, timers);
    await sync.start();
    store.recordDrill('t', 'd', true);
    await sync.flush();
    assert.equal(server.stored.topics.t.drills.d.correct, 1);
    store.recordDrill('t', 'e', true);
    sync.stop();
    await timers.advance(100_000);
    assert.equal(server.stored.topics.t.drills.e, undefined);
  });

  test('state adopted from the server is not echoed back as a new push', async () => {
    const server = fakeServer();
    server.stored = state({ t: { short: { s: 'got' } } }, { updatedAt: 500 });
    const timers = fakeTimers();
    const { sync } = device(server, timers);
    await sync.start();
    await timers.advance(10_000);
    assert.deepEqual(server.requests, ['GET']);
  });
});
