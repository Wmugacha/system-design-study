import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import { Trie, buildTrie, normalizeQuery, aggregateLogs, shardFor, SAMPLE_QUERIES } from '../../public/js/topics/13-search-autocomplete/logic.js';

const small = () => buildTrie([['tree', 10], ['try', 29], ['true', 35], ['toy', 14], ['wish', 25], ['win', 50]], { k: 2 });

describe('normalizeQuery', () => {
  test('lower-cases, trims and removes punctuation', () => {
    assert.equal(normalizeQuery('  Rate   LIMITER!! '), 'rate limiter');
    assert.equal(normalizeQuery('C++ vs. Go'), 'c vs go');
    assert.equal(normalizeQuery('???'), '');
  });
});

describe('Trie', () => {
  test('counts nodes and queries', () => {
    const trie = small();
    assert.equal(trie.queryCount, 6);
    // root + t, tr, tre, tree, try, tru, true, to, toy, w, wi, wis, wish, win
    assert.equal(trie.nodeCount, 15);
  });

  test('top k for a prefix, ordered by frequency', () => {
    const trie = small();
    assert.deepEqual(trie.topK('tr').results, [{ query: 'true', frequency: 35 }, { query: 'try', frequency: 29 }]);
    assert.deepEqual(trie.topK('').results.map((r) => r.query), ['win', 'true']);
    assert.deepEqual(trie.topK('wis').results, [{ query: 'wish', frequency: 25 }]);
  });

  test('unknown prefixes return nothing', () => {
    assert.deepEqual(small().topK('z').results, []);
    assert.deepEqual(small().topK('trx').results, []);
    assert.equal(small().frequencyOf('nope'), 0);
  });

  test('a query that is also a prefix of another is suggested for itself', () => {
    const trie = buildTrie([['cache', 9], ['cache invalidation', 4]]);
    assert.deepEqual(trie.topK('cache').results.map((r) => r.query), ['cache', 'cache invalidation']);
  });

  test('ties break alphabetically, so results are deterministic', () => {
    const trie = buildTrie([['bb', 5], ['ba', 5], ['bc', 5]], { k: 2 });
    assert.deepEqual(trie.topK('b').results.map((r) => r.query), ['ba', 'bb']);
  });

  test('adding searches re-ranks every prefix on the path, and only those', () => {
    const trie = small();
    trie.add('tree', 100);
    assert.equal(trie.frequencyOf('tree'), 110);
    assert.deepEqual(trie.topK('t').results.map((r) => r.query), ['tree', 'true']);
    assert.deepEqual(trie.topK('').results.map((r) => r.query), ['tree', 'win']);
    assert.deepEqual(trie.topK('w').results.map((r) => r.query), ['win', 'wish']);
  });

  test('add ignores empty queries and non-positive counts', () => {
    const trie = small();
    trie.add('', 5);
    trie.add('try', 0);
    assert.equal(trie.queryCount, 6);
    assert.equal(trie.frequencyOf('try'), 29);
  });

  test('the cached answer always equals the answer found by scanning the subtree', () => {
    const rng = createRng(17);
    const trie = buildTrie(SAMPLE_QUERIES, { k: 5 });
    const queries = SAMPLE_QUERIES.map(([query]) => query);
    for (let round = 0; round < 200; round += 1) {
      trie.add(rng.pick(queries), rng.int(1, 3000));
      if (rng.chance(0.2)) trie.add(`new query ${rng.int(1, 30)}`, rng.int(1, 9000));
      const source = rng.pick(queries);
      const prefix = source.slice(0, rng.int(0, Math.min(4, source.length)));
      assert.deepEqual(trie.topK(prefix, { useCache: true }).results, trie.topK(prefix, { useCache: false }).results, `prefix "${prefix}"`);
    }
  });

  test('the cache visits only the prefix path; scanning visits the whole subtree', () => {
    const trie = buildTrie(SAMPLE_QUERIES, { k: 5 });
    const cached = trie.topK('c', { useCache: true });
    const scanned = trie.topK('c', { useCache: false });
    assert.equal(cached.nodesVisited, 2); // root and "c"
    assert.ok(scanned.nodesVisited > 50);
    assert.equal(trie.topK('', { useCache: false }).nodesVisited, trie.nodeCount);
  });

  test('describePath lists one entry per character with its cached list', () => {
    const path = small().describePath('tru');
    assert.deepEqual(path.map((step) => step.prefix), ['t', 'tr', 'tru']);
    assert.deepEqual(path[2].top, [{ query: 'true', frequency: 35 }]);
    assert.deepEqual(small().describePath('tx').map((step) => step.prefix), ['t']);
  });
});

describe('sample data', () => {
  test('queries are unique and already normalised', () => {
    const queries = SAMPLE_QUERIES.map(([query]) => query);
    assert.equal(new Set(queries).size, queries.length);
    for (const [query, frequency] of SAMPLE_QUERIES) {
      assert.equal(normalizeQuery(query), query);
      assert.ok(frequency > 0);
    }
  });
});

describe('aggregateLogs', () => {
  const lines = ['Cache', 'cache ', 'CDN', 'cache', 'trie', '!!!', 'cdn', 'cache'];
  test('counts normalised queries and skips empty ones', () => {
    assert.deepEqual([...aggregateLogs(lines)].sort(), [['cache', 4], ['cdn', 2], ['trie', 1]]);
  });
  test('sampling reads every n-th line and scales the counts back up', () => {
    const big = Array.from({ length: 10_000 }, (_, i) => (i % 10 < 7 ? 'popular' : 'rare'));
    const sampled = aggregateLogs(big, { sampleEvery: 7 });
    assert.ok(Math.abs(sampled.get('popular') - 7000) < 500);
    assert.ok(Math.abs(sampled.get('rare') - 3000) < 500);
  });
});

describe('shardFor', () => {
  test('routes by the first letter using range upper bounds', () => {
    const bounds = ['f', 'm', 's', 'z'];
    assert.equal(shardFor('cache', bounds), 0);
    assert.equal(shardFor('load balancer', bounds), 1);
    assert.equal(shardFor('sharding', bounds), 2);
    assert.equal(shardFor('websocket', bounds), 3);
    assert.equal(shardFor('', bounds), 0);
    assert.equal(shardFor('~odd', bounds), 3);
  });
});
