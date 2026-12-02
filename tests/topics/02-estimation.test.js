import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  POWERS_OF_TWO, LATENCIES, latencyBudget, nines, downtime, seriesAvailability, parallelAvailability,
  estimateQps, estimateStorage, estimateBandwidth, bitsToCount, SECONDS_PER_YEAR,
} from '../../public/js/topics/02-estimation/logic.js';

const close = (actual, expected, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} vs ${expected}`);

describe('reference tables', () => {
  test('powers of two are within 13% of their decimal names', () => {
    const decimals = [1e3, 1e6, 1e9, 1e12, 1e15];
    POWERS_OF_TWO.forEach((row, i) => {
      const ratio = 2 ** row.power / decimals[i];
      assert.ok(ratio > 1 && ratio < 1.13, `2^${row.power}`);
    });
  });
  test('latencies are sorted from fastest to slowest with unique ids', () => {
    for (let i = 1; i < LATENCIES.length; i += 1) assert.ok(LATENCIES[i].ns >= LATENCIES[i - 1].ns);
    assert.equal(new Set(LATENCIES.map((row) => row.id)).size, LATENCIES.length);
  });
});

describe('latencyBudget', () => {
  test('sums count × latency and ignores zero counts and unknown ids', () => {
    const budget = latencyBudget({ dc: 4, seek: 2, memory: 0, bogus: 9 });
    assert.equal(budget.totalNs, 4 * 500_000 + 2 * 10_000_000);
    assert.deepEqual(budget.breakdown.map((row) => row.id), ['dc', 'seek']);
  });
  test('an empty request takes no time', () => {
    assert.equal(latencyBudget({}).totalNs, 0);
  });
});

describe('availability', () => {
  test('nines', () => {
    close(nines(2), 0.99);
    close(nines(5), 0.99999);
  });
  test('downtime for the standard levels', () => {
    close(downtime(0.99).perYear / 86_400, 3.65);
    close(downtime(0.999).perYear / 3600, 8.76);
    close(downtime(0.9999).perYear / 60, 52.56);
    close(downtime(0.99999).perYear / 60, 5.256, 1e-6);
    close(downtime(0.999).perDay, 86.4);
    close(downtime(0.999).perWeek, 604.8);
    close(downtime(0.999).perMonth, 2592);
    assert.equal(downtime(1).perYear, 0);
    assert.equal(downtime(0).perYear, SECONDS_PER_YEAR);
  });
  test('series multiplies availability', () => {
    close(seriesAvailability([0.999, 0.999, 0.999]), 0.997002999);
    assert.equal(seriesAvailability([]), 1);
  });
  test('parallel multiplies unavailability', () => {
    close(parallelAvailability([0.99, 0.99]), 0.9999);
    close(parallelAvailability([0.9, 0.9, 0.9]), 0.999);
  });
  test('a chain is never better than its weakest link; redundancy is never worse than its best copy', () => {
    assert.ok(seriesAvailability([0.999, 0.95]) <= 0.95);
    assert.ok(parallelAvailability([0.999, 0.95]) >= 0.999);
  });
});

describe('rate, storage and bandwidth', () => {
  test('estimateQps', () => {
    const result = estimateQps({ dau: 86_400_000, actionsPerUser: 2, peakFactor: 3 });
    assert.equal(result.daily, 172_800_000);
    assert.equal(result.avgQps, 2000);
    assert.equal(result.peakQps, 6000);
    assert.equal(estimateQps({ dau: 86_400, actionsPerUser: 1 }).peakQps, 2);
  });
  test('estimateStorage', () => {
    const result = estimateStorage({ itemsPerDay: 1e6, bytesPerItem: 1e6, years: 5, replication: 3 });
    assert.equal(result.perDay, 3e12);
    assert.equal(result.perYear, 3e12 * 365);
    assert.equal(result.total, 3e12 * 365 * 5);
    assert.equal(estimateStorage({ itemsPerDay: 10, bytesPerItem: 10 }).total, 36_500);
  });
  test('estimateBandwidth converts bytes to bits', () => {
    assert.deepEqual(estimateBandwidth({ qps: 1000, bytesPerRequest: 250_000 }), { bytesPerSecond: 250e6, bitsPerSecond: 2e9 });
  });
});

describe('bitsToCount', () => {
  test('exact powers of two and their neighbours', () => {
    assert.equal(bitsToCount(1), 1);
    assert.equal(bitsToCount(2), 1);
    assert.equal(bitsToCount(3), 2);
    assert.equal(bitsToCount(256), 8);
    assert.equal(bitsToCount(257), 9);
    assert.equal(bitsToCount(2 ** 32), 32);
  });
  test('round numbers', () => {
    assert.equal(bitsToCount(1e6), 20);
    assert.equal(bitsToCount(1e9), 30);
    assert.equal(bitsToCount(4e9), 32);
    assert.equal(bitsToCount(1e12), 40);
  });
  test('rejects nonsense', () => {
    assert.throws(() => bitsToCount(0));
    assert.throws(() => bitsToCount(NaN));
  });
});
