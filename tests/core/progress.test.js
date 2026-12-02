import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createProgressStore, memoryStorage, summarizeTopic, summarizeAll, emptyState, STORAGE_KEY } from '../../public/js/core/progress.js';

const topicDef = {
  id: 'demo',
  quiz: {
    mcq: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    short: [{ id: 's1' }, { id: 's2' }],
  },
  drills: [{ id: 'd1' }, { id: 'd2' }],
  prompts: [{ id: 'p1' }, { id: 'p2' }],
};

function newStore(storage = memoryStorage()) {
  let clock = 1000;
  return createProgressStore(storage, () => { clock += 1; return clock; });
}

describe('progress store', () => {
  test('starts empty', () => {
    assert.deepEqual(newStore().getState(), emptyState());
  });

  test('recordQuiz keeps the best score and counts attempts', () => {
    const store = newStore();
    store.recordQuiz('demo', 2, 4);
    store.recordQuiz('demo', 3, 4);
    const quiz = store.recordQuiz('demo', 1, 4);
    assert.equal(quiz.best, 3);
    assert.equal(quiz.last, 1);
    assert.equal(quiz.attempts, 3);
  });

  test('a best score is discarded if the number of questions changes', () => {
    const store = newStore();
    store.recordQuiz('demo', 4, 4);
    const quiz = store.recordQuiz('demo', 2, 6);
    assert.equal(quiz.best, 2);
    assert.equal(quiz.bestTotal, 6);
  });

  test('recordDrill counts attempts and correct attempts separately', () => {
    const store = newStore();
    store.recordDrill('demo', 'd1', false);
    const drill = store.recordDrill('demo', 'd1', true);
    assert.equal(drill.attempts, 2);
    assert.equal(drill.correct, 1);
  });

  test('rateShort rejects unknown ratings', () => {
    const store = newStore();
    store.rateShort('demo', 's1', 'got');
    assert.equal(store.getTopic('demo').short.s1, 'got');
    assert.throws(() => store.rateShort('demo', 's1', 'brilliant'));
  });

  test('savePrompt merges patches', () => {
    const store = newStore();
    store.savePrompt('demo', 'p1', { notes: 'first draft' });
    const saved = store.savePrompt('demo', 'p1', { revealed: true, checked: [0, 2] });
    assert.equal(saved.notes, 'first draft');
    assert.equal(saved.revealed, true);
    assert.deepEqual(saved.checked, [0, 2]);
  });

  test('state persists to storage and is reloaded by a new store', () => {
    const storage = memoryStorage();
    const first = newStore(storage);
    first.recordQuiz('demo', 4, 4);
    first.setLastRoute({ id: 'demo', tab: 'quiz' });
    const second = newStore(storage);
    assert.equal(second.getTopic('demo').quiz.best, 4);
    assert.deepEqual(second.getState().lastRoute, { id: 'demo', tab: 'quiz' });
  });

  test('corrupt or foreign data in storage is ignored', () => {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, '{not json');
    assert.deepEqual(newStore(storage).getState(), emptyState());
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 99, topics: {} }));
    assert.deepEqual(newStore(storage).getState(), emptyState());
  });

  test('a storage that throws on write does not break the store', () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    const store = newStore(storage);
    store.recordDrill('demo', 'd1', true);
    assert.equal(store.getTopic('demo').drills.d1.correct, 1);
  });

  test('subscribers are notified and can unsubscribe', () => {
    const store = newStore();
    let calls = 0;
    const unsubscribe = store.subscribe(() => { calls += 1; });
    store.recordDrill('demo', 'd1', true);
    unsubscribe();
    store.recordDrill('demo', 'd1', true);
    assert.equal(calls, 1);
  });

  test('export then import round-trips; bad imports throw and leave state alone', () => {
    const store = newStore();
    store.recordQuiz('demo', 3, 4);
    const exported = store.exportJson();
    const other = newStore();
    other.importJson(exported);
    assert.equal(other.getTopic('demo').quiz.best, 3);
    assert.throws(() => other.importJson('nope'), /not valid JSON/);
    assert.throws(() => other.importJson('{"hello":1}'), /not a progress export/);
    assert.equal(other.getTopic('demo').quiz.best, 3);
  });

  test('reset clears everything and starts a new epoch', () => {
    const store = newStore();
    store.recordQuiz('demo', 3, 4);
    store.reset();
    assert.deepEqual(store.getState().topics, {});
    assert.ok(store.getState().epoch > 0);
  });

  test('import starts a new epoch so it replaces progress on other devices', () => {
    const store = newStore();
    store.recordQuiz('demo', 3, 4);
    const exported = store.exportJson();
    const other = newStore();
    other.importJson(exported);
    assert.ok(other.getState().epoch > JSON.parse(exported).epoch);
  });

  test('adopt replaces the state without touching its timestamp and tells listeners it came from sync', () => {
    const store = newStore();
    const sources = [];
    store.subscribe((_, source) => sources.push(source));
    store.recordDrill('demo', 'd1', true);
    const incoming = { version: 1, epoch: 0, topics: { other: { drills: { x: { attempts: 1, correct: 1 } } } }, lastRoute: null, updatedAt: 42 };
    store.adopt(incoming);
    assert.equal(store.getState().updatedAt, 42);
    assert.deepEqual(sources, ['local', 'sync']);
    assert.throws(() => store.adopt({ nope: true }));
  });

  test('older saved progress without an epoch still loads', () => {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, topics: { demo: {} }, lastRoute: null, updatedAt: 5 }));
    assert.deepEqual(Object.keys(newStore(storage).getState().topics), ['demo']);
  });
});

describe('progress summaries', () => {
  test('an untouched topic is at zero', () => {
    const summary = summarizeTopic(topicDef, undefined);
    assert.equal(summary.overall, 0);
    assert.equal(summary.mcq.total, 4);
    assert.equal(summary.drills.total, 2);
  });

  test('a fully completed topic is at one', () => {
    const store = newStore();
    store.recordQuiz('demo', 4, 4);
    store.rateShort('demo', 's1', 'got');
    store.rateShort('demo', 's2', 'got');
    store.recordDrill('demo', 'd1', true);
    store.recordDrill('demo', 'd2', true);
    store.savePrompt('demo', 'p1', { revealed: true });
    store.savePrompt('demo', 'p2', { revealed: true });
    const summary = summarizeTopic(topicDef, store.getTopic('demo'));
    assert.ok(Math.abs(summary.overall - 1) < 1e-9);
  });

  test('partial work is weighted: quiz 35%, short 15%, drills 30%, prompts 20%', () => {
    const store = newStore();
    store.recordQuiz('demo', 2, 4);          // 0.5 * 0.35
    store.rateShort('demo', 's1', 'partial'); // (0.5 / 2) * 0.15
    store.recordDrill('demo', 'd1', true);    // 0.5 * 0.30
    store.recordDrill('demo', 'd2', false);   // attempted but not solved: no credit
    store.savePrompt('demo', 'p1', { notes: 'draft only' }); // not reviewed: no credit
    const summary = summarizeTopic(topicDef, store.getTopic('demo'));
    assert.ok(Math.abs(summary.overall - (0.175 + 0.0375 + 0.15)) < 1e-9);
    assert.equal(summary.drills.solved, 1);
    assert.equal(summary.prompts.evaluated, 0);
    assert.equal(summary.short.rated, 1);
  });

  test('ratings for questions that no longer exist are ignored', () => {
    const summary = summarizeTopic(topicDef, { short: { gone: 'got' }, drills: { gone: { correct: 3 } } });
    assert.equal(summary.short.rated, 0);
    assert.equal(summary.drills.solved, 0);
  });

  test('summarizeAll averages topics and counts started and completed', () => {
    const second = { ...topicDef, id: 'other' };
    const store = newStore();
    store.recordQuiz('demo', 4, 4);
    const all = summarizeAll([topicDef, second], store.getState());
    assert.equal(all.started, 1);
    assert.equal(all.completed, 0);
    assert.ok(Math.abs(all.overall - 0.35 / 2) < 1e-9);
    assert.equal(all.perTopic.other.overall, 0);
  });
});
