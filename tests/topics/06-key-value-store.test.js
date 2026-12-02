import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  quorumProfile, quorumLatency, QuorumCluster, staleReadRate, staleProbability,
  vcIncrement, vcCompare, vcMerge, vcToString, VersionedValue, gossipRounds,
} from '../../public/js/topics/06-key-value-store/logic.js';

describe('quorumProfile', () => {
  test('W + R > N is strong; otherwise eventual', () => {
    assert.equal(quorumProfile(3, 2, 2).strong, true);
    assert.equal(quorumProfile(3, 1, 1).strong, false);
    assert.equal(quorumProfile(3, 1, 2).strong, false);
    assert.equal(quorumProfile(5, 3, 3).overlap, 1);
  });
  test('failure tolerance is N - W for writes and N - R for reads', () => {
    const profile = quorumProfile(5, 4, 2);
    assert.equal(profile.writeTolerance, 1);
    assert.equal(profile.readTolerance, 3);
  });
  test('names the read-optimised and write-optimised extremes', () => {
    assert.match(quorumProfile(3, 3, 1).style, /fast reads/);
    assert.match(quorumProfile(3, 1, 3).style, /fast writes/);
    assert.equal(quorumProfile(3, 1, 1).style, 'Eventual consistency');
  });
  test('rejects impossible settings', () => {
    assert.throws(() => quorumProfile(3, 4, 1));
    assert.throws(() => quorumProfile(3, 0, 1));
    assert.throws(() => quorumProfile(3, 2, 2.5));
  });
});

describe('quorumLatency', () => {
  test('is the k-th fastest response', () => {
    assert.equal(quorumLatency([40, 5, 12], 1), 5);
    assert.equal(quorumLatency([40, 5, 12], 2), 12);
    assert.equal(quorumLatency([40, 5, 12], 3), 40);
    assert.throws(() => quorumLatency([1, 2], 3));
  });
});

describe('QuorumCluster', () => {
  test('a write reaches exactly W replicas until replication is delivered', () => {
    const cluster = new QuorumCluster({ n: 5, rng: createRng(1) });
    const result = cluster.put('a', 2);
    assert.equal(result.ok, true);
    assert.equal(result.acks.length, 2);
    assert.equal(cluster.replicas.filter((r) => r.version === 1).length, 2);
    assert.equal(cluster.pending.length, 3);
    assert.equal(cluster.deliver(), 3);
    assert.ok(cluster.replicas.every((r) => r.version === 1 && r.value === 'a'));
  });

  test('writes and reads fail when too few replicas are up', () => {
    const cluster = new QuorumCluster({ n: 3, rng: createRng(1) });
    cluster.setUp('R1', false);
    cluster.setUp('R2', false);
    assert.equal(cluster.put('a', 2).ok, false);
    assert.equal(cluster.get(2).ok, false);
    assert.equal(cluster.put('a', 1).ok, true);
    assert.equal(cluster.get(1).ok, true);
  });

  test('messages for a down replica wait as hints and are applied when it returns', () => {
    const cluster = new QuorumCluster({ n: 3, rng: createRng(2) });
    cluster.setUp('R3', false);
    cluster.put('a', 2);
    assert.equal(cluster.deliver(), 0);
    assert.equal(cluster.pending.length, 1);
    cluster.setUp('R3', true);
    assert.equal(cluster.deliver(), 1);
    assert.equal(cluster.replicas.find((r) => r.id === 'R3').version, 1);
  });

  test('late delivery never overwrites a newer version', () => {
    const cluster = new QuorumCluster({ n: 3, rng: createRng(3) });
    cluster.put('a', 1);
    cluster.put('b', 3);
    cluster.deliver();
    assert.ok(cluster.replicas.every((r) => r.value === 'b' && r.version === 2));
  });

  test('with W + R > N a read is never stale, whatever fails and whatever is undelivered', () => {
    const rng = createRng(99);
    for (const [n, w, r] of [[3, 2, 2], [5, 3, 3], [5, 4, 2], [3, 3, 1], [4, 1, 4]]) {
      const cluster = new QuorumCluster({ n, rng });
      for (let step = 0; step < 400; step += 1) {
        const action = rng.int(0, 3);
        if (action === 0) cluster.setUp(`R${rng.int(1, n)}`, rng.chance(0.6));
        else if (action === 1) cluster.put(`v${step}`, w);
        else if (action === 2 && rng.chance(0.3)) cluster.deliver();
        else {
          const read = cluster.get(r);
          if (read.ok) assert.equal(read.stale, false, `N=${n} W=${w} R=${r} step ${step}`);
        }
      }
    }
  });

  test('with W + R <= N stale reads happen', () => {
    assert.ok(staleReadRate({ n: 3, w: 1, r: 1, trials: 300, rng: createRng(5) }) > 0.4);
  });

  test('read repair brings contacted replicas up to date', () => {
    const cluster = new QuorumCluster({ n: 3, rng: createRng(8) });
    cluster.put('a', 1);
    const read = cluster.get(3, { repair: true });
    assert.equal(read.repaired, 2);
    assert.ok(cluster.replicas.every((r) => r.version === 1));
  });
});

describe('stale read probability', () => {
  test('closed form', () => {
    assert.equal(staleProbability(3, 2, 2), 0);
    assert.ok(Math.abs(staleProbability(3, 1, 1) - 2 / 3) < 1e-12);
    assert.ok(Math.abs(staleProbability(5, 2, 2) - 3 / 10) < 1e-12);
    assert.equal(staleProbability(5, 3, 3), 0);
  });
  test('simulation agrees with the closed form', () => {
    for (const [n, w, r] of [[3, 1, 1], [5, 2, 2], [5, 1, 3], [3, 2, 2]]) {
      const measured = staleReadRate({ n, w, r, trials: 4000, rng: createRng(n * 100 + w * 10 + r) });
      assert.ok(Math.abs(measured - staleProbability(n, w, r)) < 0.03, `N=${n} W=${w} R=${r}: ${measured}`);
    }
  });
});

describe('vector clocks', () => {
  test('increment does not mutate its input', () => {
    const a = { Sx: 1 };
    assert.deepEqual(vcIncrement(a, 'Sx'), { Sx: 2 });
    assert.deepEqual(vcIncrement(a, 'Sy'), { Sx: 1, Sy: 1 });
    assert.deepEqual(a, { Sx: 1 });
  });
  test('compare', () => {
    assert.equal(vcCompare({}, {}), 'equal');
    assert.equal(vcCompare({ Sx: 1 }, { Sx: 1 }), 'equal');
    assert.equal(vcCompare({ Sx: 1 }, { Sx: 2 }), 'before');
    assert.equal(vcCompare({ Sx: 2, Sy: 1 }, { Sx: 2 }), 'after');
    assert.equal(vcCompare({ Sx: 2, Sy: 1 }, { Sx: 2, Sz: 1 }), 'concurrent');
    assert.equal(vcCompare({ Sx: 3 }, { Sx: 2, Sy: 1 }), 'concurrent');
  });
  test('merge takes the element-wise maximum and descends from both', () => {
    const a = { Sx: 2, Sy: 1 };
    const b = { Sx: 1, Sz: 4 };
    const merged = vcMerge(a, b);
    assert.deepEqual(merged, { Sx: 2, Sy: 1, Sz: 4 });
    assert.equal(vcCompare(a, merged), 'before');
    assert.equal(vcCompare(b, merged), 'before');
  });
  test('toString is sorted and readable', () => {
    assert.equal(vcToString({ Sy: 1, Sx: 2 }), '[Sx:2, Sy:1]');
    assert.equal(vcToString({}), '[ ]');
  });
});

describe('VersionedValue', () => {
  test('a write that has seen the current version replaces it', () => {
    const value = new VersionedValue();
    const first = value.write({}, 'Sx', 'D1');
    const second = value.write(first.clock, 'Sx', 'D2');
    assert.deepEqual(second.clock, { Sx: 2 });
    assert.deepEqual(value.read().versions.map((v) => v.value), ['D2']);
  });
  test('writes that have not seen each other become siblings; a merged write resolves them', () => {
    const value = new VersionedValue();
    const d1 = value.write({}, 'Sx', 'D1');
    const d2 = value.write(d1.clock, 'Sx', 'D2');
    const d3 = value.write(d2.clock, 'Sy', 'D3');
    const d4 = value.write(d2.clock, 'Sz', 'D4');
    assert.deepEqual(d3.clock, { Sx: 2, Sy: 1 });
    assert.deepEqual(d4.clock, { Sx: 2, Sz: 1 });
    const read = value.read();
    assert.deepEqual(read.versions.map((v) => v.value), ['D3', 'D4']);
    assert.deepEqual(read.context, { Sx: 2, Sy: 1, Sz: 1 });
    const d5 = value.write(read.context, 'Sx', 'D5');
    assert.deepEqual(d5.clock, { Sx: 3, Sy: 1, Sz: 1 });
    assert.equal(d5.siblings, 1);
  });
  test('a stale client writing through the same server still gets a fresh counter', () => {
    const value = new VersionedValue();
    value.write({}, 'Sx', 'D1');
    const stale = value.write({}, 'Sx', 'D2');
    assert.deepEqual(stale.clock, { Sx: 2 });
    assert.equal(stale.siblings, 1);
  });
});

describe('gossipRounds', () => {
  test('logarithmic in cluster size', () => {
    assert.equal(gossipRounds(1, 2), 0);
    assert.equal(gossipRounds(2, 1), 1);
    assert.equal(gossipRounds(1024, 1), 10);
    assert.equal(gossipRounds(1000, 3), 5);
    assert.ok(gossipRounds(10_000, 2) - gossipRounds(1000, 2) <= 3);
  });
});
