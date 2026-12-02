import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  normalizeUrl, BloomFilter, bloomFalsePositiveRate, optimalHashes, bitsForRate,
  generateWeb, hostOf, Crawler, TRAP_HOST,
} from '../../public/js/topics/09-web-crawler/logic.js';

describe('normalizeUrl', () => {
  test('equivalent spellings collapse to one form', () => {
    const canonical = 'https://example.com/a/b?x=1&y=2';
    for (const variant of [
      'https://example.com/a/b?x=1&y=2',
      'HTTPS://EXAMPLE.COM/a/b?y=2&x=1',
      'https://example.com:443/a/b/?x=1&y=2#top',
      'https://example.com/a/b?utm_source=news&x=1&y=2',
    ]) {
      assert.equal(normalizeUrl(variant), canonical, variant);
    }
  });
  test('the path stays case-sensitive and the root keeps its slash', () => {
    assert.notEqual(normalizeUrl('https://example.com/A'), normalizeUrl('https://example.com/a'));
    assert.equal(normalizeUrl('https://example.com'), 'https://example.com/');
  });
  test('relative links resolve against a base', () => {
    assert.equal(normalizeUrl('../c?b=2&a=1', 'https://example.com/a/b/'), 'https://example.com/a/c?a=1&b=2');
  });
  test('non-web schemes and garbage return null', () => {
    assert.equal(normalizeUrl('mailto:someone@example.com'), null);
    assert.equal(normalizeUrl('javascript:void(0)'), null);
    assert.equal(normalizeUrl('not a url'), null);
  });
});

describe('BloomFilter', () => {
  test('no false negatives', () => {
    const filter = new BloomFilter(20_000, 7);
    const items = Array.from({ length: 2000 }, (_, i) => `https://example.com/${i}`);
    items.forEach((item) => filter.add(item));
    assert.ok(items.every((item) => filter.has(item)));
    assert.equal(filter.count, 2000);
  });
  test('an empty filter contains nothing', () => {
    assert.equal(new BloomFilter(1000, 3).has('anything'), false);
  });
  test('measured false-positive rate is close to the formula', () => {
    const items = 5000;
    for (const bitsPerItem of [6, 10, 14]) {
      const bits = items * bitsPerItem;
      const hashes = optimalHashes(bits, items);
      const filter = new BloomFilter(bits, hashes);
      for (let i = 0; i < items; i += 1) filter.add(`seen-${i}`);
      let wrong = 0;
      const probes = 40_000;
      for (let i = 0; i < probes; i += 1) if (filter.has(`new-${i}`)) wrong += 1;
      const predicted = bloomFalsePositiveRate(bits, items, hashes);
      assert.ok(Math.abs(wrong / probes - predicted) < Math.max(0.006, predicted * 0.5), `${bitsPerItem} bits: measured ${wrong / probes}, predicted ${predicted}`);
    }
  });
  test('invalid sizes are rejected', () => {
    assert.throws(() => new BloomFilter(0, 3));
    assert.throws(() => new BloomFilter(100, 0));
  });
});

describe('Bloom filter arithmetic', () => {
  test('ten bits per item with seven hashes gives roughly 0.8%', () => {
    assert.equal(optimalHashes(10_000, 1000), 7);
    assert.ok(Math.abs(bloomFalsePositiveRate(10_000, 1000, 7) - 0.0082) < 0.0005);
  });
  test('more bits per item lowers the rate', () => {
    assert.ok(bloomFalsePositiveRate(16_000, 1000, 11) < bloomFalsePositiveRate(8000, 1000, 6));
  });
  test('bitsForRate inverts the formula', () => {
    const bits = bitsForRate(1e6, 0.01);
    assert.ok(Math.abs(bits / 1e6 - 9.585) < 0.01);
    assert.ok(bloomFalsePositiveRate(bits, 1e6, optimalHashes(bits, 1e6)) <= 0.0102);
  });
  test('at least one hash function', () => {
    assert.equal(optimalHashes(100, 10_000), 1);
  });
});

describe('generateWeb', () => {
  test('is reproducible and has the requested shape', () => {
    const a = generateWeb(createRng(3), { hosts: 4, pagesPerHost: 6 });
    const b = generateWeb(createRng(3), { hosts: 4, pagesPerHost: 6 });
    assert.equal(a.size, 24);
    assert.equal(a.hosts.length, 4);
    assert.deepEqual(a.seeds, b.seeds);
    assert.deepEqual(a.fetch(a.seeds[0]), b.fetch(b.seeds[0]));
    assert.deepEqual(a.fetch('https://nowhere.example/x'), []);
  });
  test('the trap site always links to a page that did not exist before', () => {
    const web = generateWeb(createRng(3), { trap: true });
    assert.ok(web.hosts.includes(TRAP_HOST));
    assert.deepEqual(web.fetch(`https://${TRAP_HOST}/cal/41`), [`https://${TRAP_HOST}/cal/42`]);
  });
});

describe('Crawler', () => {
  const webFor = (seed, options) => generateWeb(createRng(seed), { hosts: 5, pagesPerHost: 8, ...options });

  test('fetches every page exactly once', () => {
    for (const strategy of ['bfs', 'dfs']) {
      for (let seed = 1; seed <= 10; seed += 1) {
        const web = webFor(seed);
        const crawler = new Crawler(web, { strategy, politeness: 1, workers: 3 }).run();
        const urls = crawler.fetched.map((record) => record.url);
        assert.equal(crawler.done, true);
        assert.equal(urls.length, web.size, `${strategy} seed ${seed}`);
        assert.equal(new Set(urls).size, web.size);
      }
    }
  });

  test('sloppy duplicate links are recognised and skipped', () => {
    const crawler = new Crawler(webFor(2), { politeness: 0, workers: 4 }).run();
    assert.ok(crawler.stats.duplicates > 0);
  });

  test('with politeness on, a site is never hit twice in one tick nor before its rest is over', () => {
    for (const politeness of [1, 2, 4]) {
      const crawler = new Crawler(webFor(5), { politeness, workers: 6 }).run();
      assert.equal(crawler.stats.maxHostHitsPerTick, 1);
      const lastTick = new Map();
      for (const record of crawler.fetched) {
        const host = hostOf(record.url);
        if (lastTick.has(host)) assert.ok(record.tick - lastTick.get(host) >= politeness, `politeness ${politeness}`);
        lastTick.set(host, record.tick);
      }
    }
  });

  test('with politeness off, many workers pile onto one site', () => {
    const crawler = new Crawler(webFor(5), { politeness: 0, workers: 6 }).run();
    assert.ok(crawler.stats.maxHostHitsPerTick > 1);
  });

  test('politeness slows the crawl; extra workers cannot buy the time back', () => {
    const fast = new Crawler(webFor(7), { politeness: 0, workers: 5 }).run();
    const polite = new Crawler(webFor(7), { politeness: 3, workers: 5 }).run();
    const politeMoreWorkers = new Crawler(webFor(7), { politeness: 3, workers: 8 }).run();
    assert.ok(polite.tick > fast.tick);
    assert.equal(politeMoreWorkers.tick, polite.tick); // five sites, each fetchable once per 3 ticks
    assert.ok(politeMoreWorkers.stats.idleSlots > polite.stats.idleSlots);
  });

  test('breadth-first visits shallow pages before deep ones; depth-first dives', () => {
    const web = webFor(11);
    const depthsOfFirst = (strategy) => new Crawler(web, { strategy, politeness: 0, workers: 1 }).run().fetched.slice(0, 15).map((r) => r.depth);
    const bfs = depthsOfFirst('bfs');
    const dfs = depthsOfFirst('dfs');
    for (let i = 1; i < bfs.length; i += 1) assert.ok(bfs[i] >= bfs[i - 1], 'BFS depth never decreases');
    assert.ok(Math.max(...dfs) > Math.max(...bfs));
  });

  test('a depth limit bounds what is fetched', () => {
    const crawler = new Crawler(webFor(4), { maxDepth: 2, politeness: 0, workers: 4 }).run();
    assert.ok(crawler.fetched.every((record) => record.depth <= 2));
    assert.ok(crawler.stats.tooDeep > 0);
    assert.ok(crawler.fetched.length < 40);
  });

  test('a spider trap never finishes without a depth limit, and is contained with one', () => {
    const endless = new Crawler(webFor(4, { trap: true }), { politeness: 1, workers: 3 }).run(300);
    assert.equal(endless.done, false);
    assert.equal(endless.tick, 300);

    const contained = new Crawler(webFor(4, { trap: true }), { politeness: 1, workers: 3, maxDepth: 12 }).run(300);
    assert.equal(contained.done, true);
    const trapPages = contained.fetched.filter((record) => hostOf(record.url) === TRAP_HOST).length;
    assert.ok(trapPages > 0 && trapPages <= 12);
  });

  test('step returns what was fetched in that tick', () => {
    const crawler = new Crawler(webFor(1), { politeness: 1, workers: 2 });
    const first = crawler.step();
    assert.equal(first.length, 2);
    assert.ok(first.every((record) => record.tick === 0 && record.depth === 0));
    assert.equal(crawler.tick, 1);
  });
});
