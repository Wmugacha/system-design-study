import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  TokenBucket, LeakyBucket, FixedWindow, SlidingLog, SlidingCounter,
  ALGORITHMS, TRAFFIC, createLimiter, simulate, maxInRollingWindow, makeTraffic,
} from '../../public/js/topics/04-rate-limiter/logic.js';

const count = (limiter, times) => times.filter((t) => limiter.allow(t)).length;
const repeat = (n, t) => new Array(n).fill(t);

describe('token bucket', () => {
  test('starts full and allows a burst up to capacity', () => {
    const bucket = new TokenBucket({ capacity: 5, refillPerSec: 1 });
    assert.equal(count(bucket, repeat(8, 0)), 5);
  });
  test('refills continuously at the configured rate', () => {
    const bucket = new TokenBucket({ capacity: 5, refillPerSec: 2 });
    count(bucket, repeat(5, 0));
    assert.equal(bucket.allow(400), false); // 0.8 tokens
    assert.equal(bucket.allow(500), true);  // 1.0 tokens
    assert.equal(bucket.allow(500), false);
  });
  test('never holds more than its capacity, however long it waits', () => {
    const bucket = new TokenBucket({ capacity: 3, refillPerSec: 10 });
    bucket.allow(0);
    assert.equal(count(bucket, repeat(10, 60_000)), 3);
  });
  test('long-run throughput equals the refill rate', () => {
    const bucket = new TokenBucket({ capacity: 10, refillPerSec: 5 });
    const times = Array.from({ length: 10_000 }, (_, i) => i * 10); // 100 requests/s for 100 s
    const accepted = count(bucket, times);
    assert.ok(accepted >= 500 && accepted <= 512, `accepted ${accepted}`);
  });
  test('time going backwards does not mint tokens', () => {
    const bucket = new TokenBucket({ capacity: 1, refillPerSec: 1 });
    assert.equal(bucket.allow(5000), true);
    assert.equal(bucket.allow(1000), false);
  });
});

describe('leaky bucket', () => {
  test('accepts up to the queue size at once, then rejects', () => {
    const bucket = new LeakyBucket({ capacity: 4, leakPerSec: 1 });
    assert.equal(count(bucket, repeat(10, 0)), 4);
  });
  test('drains at the leak rate', () => {
    const bucket = new LeakyBucket({ capacity: 2, leakPerSec: 1 });
    count(bucket, repeat(2, 0));
    assert.equal(bucket.allow(500), false);
    assert.equal(bucket.allow(1000), true);
  });
  test('reports how long an accepted request waits behind the queue', () => {
    const bucket = new LeakyBucket({ capacity: 5, leakPerSec: 2 });
    bucket.allow(0);
    assert.equal(bucket.lastDelayMs, 0);
    bucket.allow(0);
    assert.equal(bucket.lastDelayMs, 500);
    bucket.allow(0);
    assert.equal(bucket.lastDelayMs, 1000);
  });
});

describe('fixed window counter', () => {
  test('allows the limit per window and resets at the boundary', () => {
    const limiter = new FixedWindow({ limit: 3, windowMs: 1000 });
    assert.equal(count(limiter, [0, 100, 200, 300, 999]), 3);
    assert.equal(limiter.allow(1000), true);
  });
  test('the boundary flaw: twice the limit inside a short span', () => {
    const limiter = new FixedWindow({ limit: 5, windowMs: 1000 });
    const times = [...Array.from({ length: 5 }, (_, i) => 950 + i), ...Array.from({ length: 5 }, (_, i) => 1010 + i)];
    assert.equal(count(limiter, times), 10);
  });
});

describe('sliding window log', () => {
  test('never allows more than the limit in any rolling window', () => {
    const limiter = new SlidingLog({ limit: 5, windowMs: 1000 });
    const times = [...Array.from({ length: 5 }, (_, i) => 950 + i), ...Array.from({ length: 5 }, (_, i) => 1010 + i)];
    assert.equal(count(limiter, times), 5);
  });
  test('a slot frees exactly one window after the request that used it', () => {
    const limiter = new SlidingLog({ limit: 1, windowMs: 1000 });
    assert.equal(limiter.allow(100), true);
    assert.equal(limiter.allow(1099), false);
    assert.equal(limiter.allow(1100), true);
  });
  test('rejected requests are not logged', () => {
    const limiter = new SlidingLog({ limit: 2, windowMs: 1000 });
    count(limiter, repeat(50, 0));
    assert.equal(limiter.log.length, 2);
  });
});

describe('sliding window counter', () => {
  test('weights the previous window by its overlap with the rolling window', () => {
    const limiter = new SlidingCounter({ limit: 10, windowMs: 1000 });
    count(limiter, repeat(10, 500));
    assert.equal(limiter.estimate(1000), 10);
    assert.ok(Math.abs(limiter.estimate(1250) - 7.5) < 1e-9);
    assert.ok(Math.abs(limiter.estimate(1500) - 5) < 1e-9);
  });
  test('admits requests only as the previous window fades', () => {
    const limiter = new SlidingCounter({ limit: 10, windowMs: 1000 });
    count(limiter, repeat(10, 500));
    assert.equal(limiter.allow(1000), false); // estimate 10: at the limit
    assert.equal(limiter.allow(1050), true);  // estimate 9.5: below the limit
    assert.equal(limiter.allow(1050), false); // estimate 10.5 after that admission
  });
  test('a skipped window clears the history', () => {
    const limiter = new SlidingCounter({ limit: 4, windowMs: 1000 });
    count(limiter, repeat(4, 100));
    assert.equal(limiter.estimate(2100), 0);
    assert.equal(count(limiter, repeat(6, 2100)), 4);
  });
  test('softens the boundary burst that fools the fixed window', () => {
    const times = [...Array.from({ length: 5 }, (_, i) => 950 + i), ...Array.from({ length: 5 }, (_, i) => 1010 + i)];
    assert.ok(count(new SlidingCounter({ limit: 5, windowMs: 1000 }), times) <= 6);
  });
});

describe('maxInRollingWindow', () => {
  test('counts the densest span', () => {
    assert.equal(maxInRollingWindow([0, 100, 200, 1500, 1600], 1000), 3);
    assert.equal(maxInRollingWindow([0, 999], 1000), 2);
    assert.equal(maxInRollingWindow([0, 1000], 1000), 1);
    assert.equal(maxInRollingWindow([], 1000), 0);
  });
});

describe('simulate and createLimiter', () => {
  const config = { limit: 5, windowMs: 2000 };
  test('every algorithm describes its state as text', () => {
    for (const key of Object.keys(ALGORITHMS)) {
      const limiter = createLimiter(key, config);
      limiter.allow(0);
      assert.equal(typeof limiter.describe(100), 'string');
    }
  });
  test('rejects bad configuration', () => {
    assert.throws(() => createLimiter('nope', config));
    assert.throws(() => createLimiter('token', { limit: 0, windowMs: 1000 }));
    assert.throws(() => createLimiter('token', { limit: 5, windowMs: 0 }));
  });
  test('totals are consistent', () => {
    const times = makeTraffic('steady', createRng(1), config);
    for (const key of Object.keys(ALGORITHMS)) {
      const result = simulate(key, config, times);
      assert.equal(result.accepted + result.rejected, times.length);
      assert.equal(result.decisions.length, times.length);
    }
  });
  test('on the boundary pattern the fixed window passes twice the limit and is the worst of the five', () => {
    const times = makeTraffic('boundary', createRng(1), config);
    assert.equal(times.length, 10);
    assert.ok(times.at(-1) - times[0] < config.windowMs, 'both bursts fit inside one window length');
    assert.equal(simulate('fixed', config, times).maxInWindow, 10);
    for (const key of ['token', 'leaky', 'counter']) {
      assert.ok(simulate(key, config, times).maxInWindow < 10, key);
    }
    assert.equal(simulate('log', config, times).maxInWindow, 5);
  });
  test('the sliding log never exceeds the limit on any traffic', () => {
    for (const pattern of Object.keys(TRAFFIC)) {
      for (let seed = 1; seed <= 20; seed += 1) {
        const times = makeTraffic(pattern, createRng(seed), config);
        assert.ok(simulate('log', config, times).maxInWindow <= config.limit, `${pattern} seed ${seed}`);
      }
    }
  });
  test('under steady overload every algorithm passes roughly the allowed rate', () => {
    const times = makeTraffic('steady', createRng(1), { ...config, windows: 20 });
    for (const key of Object.keys(ALGORITHMS)) {
      const { accepted } = simulate(key, config, times);
      assert.ok(accepted >= 95 && accepted <= 106, `${key} accepted ${accepted}`);
    }
  });
});

describe('makeTraffic', () => {
  test('timestamps are ascending and inside the simulated period', () => {
    for (const pattern of Object.keys(TRAFFIC)) {
      const times = makeTraffic(pattern, createRng(3), { limit: 6, windowMs: 1000, windows: 4 });
      assert.ok(times.length > 0, pattern);
      for (let i = 1; i < times.length; i += 1) assert.ok(times[i] >= times[i - 1], pattern);
      assert.ok(times[0] >= 0 && times.at(-1) < 4000 * 1.01, pattern);
    }
  });
  test('unknown patterns throw', () => {
    assert.throws(() => makeTraffic('nope', createRng(1), { limit: 5, windowMs: 1000 }));
  });
});
