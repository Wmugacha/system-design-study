import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  planCapacity, survivesFailures, STAGES, stageIndexFor,
  createCache, simulateCache, makeSequence, parseSequence, POLICIES, PATTERNS,
} from '../../public/js/topics/01-scaling/logic.js';

describe('capacity planning', () => {
  const plan = planCapacity({ dau: 1_000_000, requestsPerUser: 86.4, peakFactor: 2, serverQps: 500, readFraction: 0.9, cacheHitRatio: 0.9, replicaQps: 100 });

  test('average and peak QPS', () => {
    assert.equal(plan.avgQps, 1000);
    assert.equal(plan.peakQps, 2000);
  });
  test('web servers include one spare', () => {
    assert.equal(plan.serversForLoad, 4);
    assert.equal(plan.webServers, 5);
  });
  test('only cache misses reach the database', () => {
    assert.equal(plan.readQps, 1800);
    assert.ok(Math.abs(plan.writeQps - 200) < 1e-9);
    assert.ok(Math.abs(plan.dbReadQps - 180) < 1e-9);
    assert.equal(plan.readReplicas, 2);
  });
  test('tiny load still needs one server and one replica', () => {
    const tiny = planCapacity({ dau: 100, requestsPerUser: 10, serverQps: 500 });
    assert.equal(tiny.serversForLoad, 1);
    assert.equal(tiny.readReplicas, 1);
  });
  test('survivesFailures', () => {
    assert.equal(survivesFailures(5, 500, 2000, 1), true);
    assert.equal(survivesFailures(4, 500, 2000, 1), false);
    assert.equal(survivesFailures(4, 500, 2000, 0), true);
  });
});

describe('architecture stages', () => {
  test('thresholds increase and every stage is described', () => {
    for (let i = 1; i < STAGES.length; i += 1) assert.ok(STAGES[i].users > STAGES[i - 1].users);
    for (const stage of STAGES) assert.ok(stage.title && stage.symptom && stage.change);
  });
  test('stageIndexFor picks the furthest stage reached', () => {
    assert.equal(stageIndexFor(0), 0);
    assert.equal(stageIndexFor(999), 0);
    assert.equal(stageIndexFor(1000), 1);
    assert.equal(stageIndexFor(250_000), 3);
    assert.equal(stageIndexFor(1e9), STAGES.length - 1);
  });
});

describe('cache eviction', () => {
  test('FIFO evicts the oldest insertion even if it was just used', () => {
    const cache = createCache('fifo', 2);
    cache.access('A'); cache.access('B'); cache.access('A');
    assert.deepEqual(cache.access('C'), { hit: false, evicted: 'A' });
    assert.deepEqual(cache.keys(), ['B', 'C']);
  });

  test('LRU evicts the least recently used', () => {
    const cache = createCache('lru', 2);
    cache.access('A'); cache.access('B'); cache.access('A');
    assert.deepEqual(cache.access('C'), { hit: false, evicted: 'B' });
    assert.deepEqual(cache.keys(), ['A', 'C']);
  });

  test('LFU evicts the least frequently used, breaking ties by recency', () => {
    const cache = createCache('lfu', 2);
    cache.access('A'); cache.access('A'); cache.access('B');
    assert.deepEqual(cache.access('C'), { hit: false, evicted: 'B' });
    // A has 2 uses, C has 1. D evicts C.
    assert.deepEqual(cache.access('D'), { hit: false, evicted: 'C' });
    const tie = createCache('lfu', 2);
    tie.access('X'); tie.access('Y');
    assert.equal(tie.access('Z').evicted, 'X');
  });

  test('a cache never holds more than its capacity', () => {
    const rng = createRng(11);
    for (const policy of Object.keys(POLICIES)) {
      const { trace } = simulateCache(policy, 3, makeSequence('uniform', rng, { keys: 9, length: 200 }));
      assert.ok(trace.every((step) => step.contents.length <= 3), policy);
    }
  });

  test('simulateCache totals are consistent', () => {
    const result = simulateCache('lru', 2, ['A', 'B', 'A', 'C', 'B']);
    assert.equal(result.hits, 1);
    assert.equal(result.misses, 4);
    assert.equal(result.evictions, 2);
    assert.equal(result.hitRatio, 0.2);
    assert.deepEqual(result.trace.map((step) => step.hit), [false, false, true, false, false]);
    assert.equal(result.trace.at(-1).hitsSoFar, 1);
  });

  test('the loop pattern defeats LRU and FIFO completely', () => {
    const sequence = makeSequence('loop', createRng(1), { capacity: 4, length: 40 });
    assert.equal(simulateCache('lru', 4, sequence).hits, 0);
    assert.equal(simulateCache('fifo', 4, sequence).hits, 0);
  });

  test('a scan flushes hot keys from LRU but not from LFU', () => {
    const sequence = makeSequence('scan', createRng(5), { keys: 10, length: 64, capacity: 4 });
    const lru = simulateCache('lru', 4, sequence);
    const lfu = simulateCache('lfu', 4, sequence);
    assert.ok(lfu.hits > lru.hits, `LFU ${lfu.hits} should beat LRU ${lru.hits}`);
  });

  test('skewed traffic rewards recency and frequency over FIFO on average', () => {
    let lru = 0;
    let fifo = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const sequence = makeSequence('skewed', createRng(seed), { keys: 10, length: 200 });
      lru += simulateCache('lru', 4, sequence).hits;
      fifo += simulateCache('fifo', 4, sequence).hits;
    }
    assert.ok(lru > fifo);
  });

  test('every named pattern produces a sequence of the requested length', () => {
    for (const pattern of Object.keys(PATTERNS)) {
      assert.equal(makeSequence(pattern, createRng(2), { keys: 8, length: 30 }).length, 30, pattern);
    }
    assert.throws(() => makeSequence('nope', createRng(1)));
  });

  test('invalid configuration is rejected', () => {
    assert.throws(() => createCache('mru', 2));
    assert.throws(() => createCache('lru', 0));
  });

  test('parseSequence accepts spaced words or a run of letters', () => {
    assert.deepEqual(parseSequence('a b  c,a'), ['A', 'B', 'C', 'A']);
    assert.deepEqual(parseSequence('abca'), ['A', 'B', 'C', 'A']);
    assert.deepEqual(parseSequence('   '), []);
  });
});
