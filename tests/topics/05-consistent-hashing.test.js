import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  HashRing, RING_SIZE, ringPosition, modNAssign, countMoved, countByServer, spread, sampleKeys,
} from '../../public/js/topics/05-consistent-hashing/logic.js';

const servers = (n) => Array.from({ length: n }, (_, i) => `S${i + 1}`);
function ringWith(n, vnodes) {
  const ring = new HashRing({ vnodes });
  servers(n).forEach((name) => ring.addServer(name));
  return ring;
}

describe('ring structure', () => {
  test('positions are sorted and there are servers × vnodes of them', () => {
    const ring = ringWith(5, 20);
    assert.equal(ring.points.length, 100);
    for (let i = 1; i < ring.points.length; i += 1) assert.ok(ring.points[i].position >= ring.points[i - 1].position);
    assert.ok(ring.points.every((p) => p.position >= 0 && p.position < RING_SIZE));
  });
  test('adding an existing server or removing a missing one is a no-op', () => {
    const ring = ringWith(2, 3);
    assert.equal(ring.addServer('S1'), false);
    assert.equal(ring.removeServer('S9'), false);
    assert.equal(ring.points.length, 6);
  });
  test('setVnodes rebuilds the ring', () => {
    const ring = ringWith(3, 1);
    ring.setVnodes(50);
    assert.equal(ring.points.length, 150);
  });
  test('arc shares add up to the whole ring', () => {
    const shares = ringWith(6, 10).arcShares();
    assert.ok(Math.abs(Object.values(shares).reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.deepEqual(new HashRing().arcShares(), {});
    const single = new HashRing({ vnodes: 1 });
    single.addServer('only');
    assert.equal(single.arcShares().only, 1);
  });
});

describe('lookup', () => {
  test('an empty ring owns nothing', () => {
    assert.equal(new HashRing().lookup('k'), null);
  });
  test('a key maps to the first server at or after its position, wrapping around', () => {
    const ring = ringWith(4, 8);
    for (const key of sampleKeys(500)) {
      const position = ringPosition(key);
      const expected = (ring.points.find((p) => p.position >= position) ?? ring.points[0]).server;
      assert.equal(ring.lookup(key), expected);
    }
  });
  test('lookup is stable: the same key always gets the same server', () => {
    const a = ringWith(5, 10);
    const b = ringWith(5, 10);
    for (const key of sampleKeys(200)) assert.equal(a.lookup(key), b.lookup(key));
  });
  test('preferenceList returns distinct servers starting with the owner', () => {
    const ring = ringWith(5, 50);
    for (const key of sampleKeys(100)) {
      const list = ring.preferenceList(key, 3);
      assert.equal(list.length, 3);
      assert.equal(new Set(list).size, 3);
      assert.equal(list[0], ring.lookup(key));
    }
    assert.equal(ringWith(2, 10).preferenceList('k', 5).length, 2);
    assert.deepEqual(new HashRing().preferenceList('k', 3), []);
  });
});

describe('minimal disruption', () => {
  const keys = sampleKeys(20_000);

  test('adding a server only moves keys TO the new server', () => {
    const ring = ringWith(6, 100);
    const before = ring.assign(keys);
    ring.addServer('S7');
    const after = ring.assign(keys);
    for (const key of keys) {
      if (before.get(key) !== after.get(key)) assert.equal(after.get(key), 'S7');
    }
  });

  test('removing a server only moves keys that it owned', () => {
    const ring = ringWith(6, 100);
    const before = ring.assign(keys);
    ring.removeServer('S3');
    const after = ring.assign(keys);
    for (const key of keys) {
      if (before.get(key) !== after.get(key)) assert.equal(before.get(key), 'S3');
      assert.notEqual(after.get(key), 'S3');
    }
  });

  test('about 1/(N+1) of keys move on the ring; about N/(N+1) with mod N', () => {
    const ring = ringWith(9, 200);
    const before = ring.assign(keys);
    ring.addServer('S10');
    const ringFraction = countMoved(before, ring.assign(keys)) / keys.length;
    assert.ok(ringFraction > 0.07 && ringFraction < 0.13, `ring moved ${ringFraction}`);

    const modFraction = countMoved(modNAssign(keys, servers(9)), modNAssign(keys, servers(10))) / keys.length;
    assert.ok(modFraction > 0.86 && modFraction < 0.94, `mod N moved ${modFraction}`);
  });
});

describe('balance', () => {
  const keys = sampleKeys(50_000);
  const cvFor = (vnodes) => {
    const ring = ringWith(8, vnodes);
    return spread(Object.values(countByServer(ring.assign(keys), ring.servers))).cv;
  };
  test('more virtual nodes give a more even spread', () => {
    const one = cvFor(1);
    const many = cvFor(200);
    assert.ok(many < one, `cv with 200 vnodes (${many}) should beat 1 vnode (${one})`);
    assert.ok(many < 0.15, `cv with 200 vnodes was ${many}`);
  });
  test('every server gets some keys once there are enough virtual nodes', () => {
    const ring = ringWith(8, 100);
    const counts = countByServer(ring.assign(keys), ring.servers);
    assert.ok(Object.values(counts).every((count) => count > 0));
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), keys.length);
  });
  test('mod N is perfectly reasonable at balance; its problem is movement', () => {
    const counts = countByServer(modNAssign(keys, servers(8)), servers(8));
    assert.ok(spread(Object.values(counts)).cv < 0.03);
  });
});

describe('helpers', () => {
  test('spread', () => {
    assert.deepEqual(spread([2, 4, 4, 4, 5, 5, 7, 9]), { mean: 5, stdDev: 2, min: 2, max: 9, cv: 0.4 });
    assert.deepEqual(spread([]), { mean: 0, stdDev: 0, min: 0, max: 0, cv: 0 });
  });
  test('countMoved and countByServer', () => {
    const before = new Map([['a', 'S1'], ['b', 'S1'], ['c', 'S2']]);
    const after = new Map([['a', 'S1'], ['b', 'S2'], ['c', 'S3']]);
    assert.equal(countMoved(before, after), 2);
    assert.deepEqual(countByServer(after, ['S1', 'S2', 'S3', 'S4']), { S1: 1, S2: 1, S3: 1, S4: 0 });
  });
  test('modNAssign with no servers', () => {
    assert.equal(modNAssign(['a'], []).get('a'), null);
  });
});
