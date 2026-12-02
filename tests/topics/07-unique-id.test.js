import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_LAYOUT, DEFAULT_EPOCH, validateLayout, fieldMax, layoutCapacity, compose, decode, toBinary, bitOwners,
  SnowflakeGenerator, multiMasterIds, collisionProbability,
} from '../../public/js/topics/07-unique-id/logic.js';

describe('layout', () => {
  test('the default layout is 41 + 5 + 5 + 12 = 63 bits', () => {
    assert.deepEqual({ ...DEFAULT_LAYOUT }, { timestamp: 41, datacenter: 5, machine: 5, sequence: 12 });
    assert.equal(validateLayout(DEFAULT_LAYOUT), DEFAULT_LAYOUT);
  });
  test('invalid layouts are rejected', () => {
    assert.throws(() => validateLayout({ timestamp: 41, datacenter: 5, machine: 5, sequence: 13 }), /63/);
    assert.throws(() => validateLayout({ timestamp: 51, datacenter: 5, machine: 7, sequence: 0 }));
    assert.throws(() => validateLayout({ timestamp: 41.5, datacenter: 5, machine: 5, sequence: 11.5 }));
    assert.throws(() => validateLayout({ timestamp: 64, datacenter: -1, machine: 0, sequence: 0 }));
  });
  test('capacity of the default layout', () => {
    const capacity = layoutCapacity(DEFAULT_LAYOUT);
    assert.ok(Math.abs(capacity.years - 69.7) < 0.1);
    assert.equal(capacity.datacenters, 32);
    assert.equal(capacity.machinesPerDatacenter, 32);
    assert.equal(capacity.totalMachines, 1024);
    assert.equal(capacity.idsPerTick, 4096);
    assert.equal(capacity.idsPerSecondPerMachine, 4_096_000);
  });
  test('a 10 ms tick multiplies lifetime by ten and divides the per-second rate by ten', () => {
    const fine = layoutCapacity(DEFAULT_LAYOUT, 1);
    const coarse = layoutCapacity(DEFAULT_LAYOUT, 10);
    assert.ok(Math.abs(coarse.years / fine.years - 10) < 1e-9);
    assert.equal(coarse.idsPerSecondPerMachine, 409_600);
  });
  test('fieldMax', () => {
    assert.deepEqual(fieldMax(DEFAULT_LAYOUT), { timestamp: 2 ** 41 - 1, datacenter: 31, machine: 31, sequence: 4095 });
  });
});

describe('compose and decode', () => {
  test('known value', () => {
    const id = compose({ timestamp: 1, datacenter: 1, machine: 1, sequence: 1 });
    assert.equal(id, (1n << 22n) | (1n << 17n) | (1n << 12n) | 1n);
  });
  test('round trip at the extremes of every field', () => {
    const max = fieldMax(DEFAULT_LAYOUT);
    for (const fields of [
      { timestamp: 0, datacenter: 0, machine: 0, sequence: 0 },
      { timestamp: max.timestamp, datacenter: max.datacenter, machine: max.machine, sequence: max.sequence },
      { timestamp: 123_456_789_012, datacenter: 7, machine: 30, sequence: 4000 },
    ]) {
      assert.deepEqual(decode(compose(fields)), fields);
    }
  });
  test('round trip with a custom layout', () => {
    const layout = { timestamp: 43, datacenter: 0, machine: 10, sequence: 10 };
    const fields = { timestamp: 5_000_000_000_000, datacenter: 0, machine: 1023, sequence: 1023 };
    assert.deepEqual(decode(compose(fields, layout), layout), fields);
  });
  test('the largest ID still fits in a signed 64-bit integer', () => {
    const max = fieldMax(DEFAULT_LAYOUT);
    assert.equal(compose(max), (1n << 63n) - 1n);
  });
  test('values that do not fit are rejected', () => {
    assert.throws(() => compose({ timestamp: 0, datacenter: 32, machine: 0, sequence: 0 }));
    assert.throws(() => compose({ timestamp: 0, datacenter: 0, machine: 0, sequence: 4096 }));
    assert.throws(() => compose({ timestamp: -1, datacenter: 0, machine: 0, sequence: 0 }));
    assert.throws(() => decode(-1n));
    assert.throws(() => decode(1n << 63n));
  });
  test('decode accepts decimal strings', () => {
    assert.deepEqual(decode('4198401'), { timestamp: 1, datacenter: 0, machine: 1, sequence: 1 });
  });
  test('binary form and bit ownership line up', () => {
    const id = compose({ timestamp: 1, datacenter: 31, machine: 0, sequence: 4095 });
    const bits = toBinary(id);
    const owners = bitOwners();
    assert.equal(bits.length, 64);
    assert.equal(owners.length, 64);
    assert.equal(owners[0], 'sign');
    assert.equal(bits[0], '0');
    const read = (field) => [...bits].filter((_, i) => owners[i] === field).join('');
    assert.equal(parseInt(read('datacenter'), 2), 31);
    assert.equal(parseInt(read('machine'), 2), 0);
    assert.equal(parseInt(read('sequence'), 2), 4095);
    assert.equal(parseInt(read('timestamp'), 2), 1);
  });
});

describe('SnowflakeGenerator', () => {
  const start = DEFAULT_EPOCH + 1_000_000;
  const make = (overrides = {}) => new SnowflakeGenerator({ datacenter: 1, machine: 2, ...overrides });

  test('IDs within one millisecond use an increasing sequence', () => {
    const generator = make();
    const ids = [generator.next(start), generator.next(start), generator.next(start)];
    assert.deepEqual(ids.map((r) => r.fields.sequence), [0, 1, 2]);
    assert.ok(ids[0].id < ids[1].id && ids[1].id < ids[2].id);
  });
  test('the sequence restarts when the clock ticks', () => {
    const generator = make();
    generator.next(start); generator.next(start);
    const later = generator.next(start + 1);
    assert.equal(later.fields.sequence, 0);
    assert.equal(later.fields.timestamp, 1_000_001);
  });
  test('IDs are unique and strictly increasing over time', () => {
    const generator = make();
    const ids = [];
    for (let ms = 0; ms < 200; ms += 1) for (let i = 0; i < 25; i += 1) ids.push(generator.next(start + ms).id);
    assert.equal(new Set(ids).size, ids.length);
    for (let i = 1; i < ids.length; i += 1) assert.ok(ids[i] > ids[i - 1]);
  });
  test('exactly 2^sequence IDs fit in one millisecond', () => {
    const generator = make();
    let made = 0;
    let result;
    do { result = generator.next(start); if (result.ok) made += 1; } while (result.ok);
    assert.equal(made, 4096);
    assert.equal(result.reason, 'sequence-exhausted');
    assert.equal(generator.next(start + 1).ok, true);
  });
  test('a clock that moves backwards is refused until it catches up', () => {
    const generator = make();
    generator.next(start + 10);
    const refused = generator.next(start + 5);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'clock-moved-backwards');
    assert.equal(refused.behindMs, 5);
    assert.equal(generator.next(start + 10).ok, true);
    assert.equal(generator.next(start + 11).ok, true);
  });
  test('two generators never collide if their machine identity differs', () => {
    const a = make({ machine: 2 });
    const b = make({ machine: 3 });
    const ids = new Set();
    for (let i = 0; i < 2000; i += 1) { ids.add(a.next(start + (i >> 4)).id); ids.add(b.next(start + (i >> 4)).id); }
    assert.equal(ids.size, 4000);
  });
  test('two generators WITH the same identity do collide', () => {
    assert.equal(make().next(start).id, make().next(start).id);
  });
  test('times outside the representable range are refused', () => {
    assert.equal(make().next(DEFAULT_EPOCH - 1).reason, 'before-epoch');
    assert.equal(make().next(DEFAULT_EPOCH + 2 ** 41).reason, 'timestamp-overflow');
    const tiny = make({ datacenter: 0, machine: 0, layout: { timestamp: 23, datacenter: 10, machine: 10, sequence: 20 } });
    assert.equal(tiny.next(DEFAULT_EPOCH + 2 ** 23).reason, 'timestamp-overflow');
  });
  test('machine identity must fit its field', () => {
    assert.throws(() => make({ datacenter: 32 }));
    assert.throws(() => make({ machine: -1 }));
  });
});

describe('alternatives', () => {
  test('multi-master sequences interleave without overlap', () => {
    assert.deepEqual(multiMasterIds(1, 3, 4), [1, 4, 7, 10]);
    assert.deepEqual(multiMasterIds(3, 3, 3), [3, 6, 9]);
    const all = [1, 2, 3].flatMap((server) => multiMasterIds(server, 3, 100));
    assert.equal(new Set(all).size, 300);
    assert.throws(() => multiMasterIds(4, 3, 1));
  });
  test('collision probability follows the birthday bound', () => {
    assert.ok(Math.abs(collisionProbability(23, Math.log2(365)) - 0.5) < 0.01);
    assert.ok(collisionProbability(1e9, 122) < 1e-18);
    assert.ok(collisionProbability(1e6, 32) > 0.99);
    assert.equal(collisionProbability(1, 32), 0);
  });
});
