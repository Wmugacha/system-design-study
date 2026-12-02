import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  ALPHABET, base62Encode, base62Decode, codeSpace, minLength, yearsUntilFull,
  expectedCollisions, collisionProbability, hashCode, Shortener, serverHits, randomUrl,
} from '../../public/js/topics/08-url-shortener/logic.js';

describe('base 62', () => {
  test('alphabet has 62 distinct characters', () => {
    assert.equal(new Set(ALPHABET).size, 62);
  });
  test('known values', () => {
    assert.equal(base62Encode(0), '0');
    assert.equal(base62Encode(61), 'Z');
    assert.equal(base62Encode(62), '10');
    assert.equal(base62Encode(11157), '2TX'); // 2*62^2 + 55*62 + 59
    assert.equal(base62Decode('2TX'), 11157n);
  });
  test('round trip, including values beyond 2^53', () => {
    const rng = createRng(1);
    for (let i = 0; i < 500; i += 1) {
      const n = BigInt(rng.int(0, 2 ** 31)) * BigInt(rng.int(1, 2 ** 31));
      assert.equal(base62Decode(base62Encode(n)), n);
    }
    const huge = (1n << 63n) - 1n;
    assert.equal(base62Decode(base62Encode(huge)), huge);
  });
  test('encoding preserves numeric order for equal-length codes', () => {
    assert.ok(base62Encode(1000) < base62Encode(1001));
  });
  test('invalid input is rejected', () => {
    assert.throws(() => base62Encode(-1));
    assert.throws(() => base62Decode('ab-c'));
  });
});

describe('code space arithmetic', () => {
  test('codeSpace', () => {
    assert.equal(codeSpace(1), 62);
    assert.equal(codeSpace(7), 3_521_614_606_208);
    assert.equal(codeSpace(3, 10), 1000);
  });
  test('minLength picks the smallest sufficient length', () => {
    assert.equal(minLength(1), 1);
    assert.equal(minLength(62), 1);
    assert.equal(minLength(63), 2);
    assert.equal(minLength(365e9), 7);
    assert.equal(minLength(56_800_235_584), 6);
    assert.equal(minLength(56_800_235_585), 7);
    assert.equal(minLength(365e9, 10), 12);
  });
  test('yearsUntilFull', () => {
    assert.ok(Math.abs(yearsUntilFull(7, 100e6) - 96.5) < 0.1);
  });
  test('collision estimates', () => {
    assert.ok(Math.abs(expectedCollisions(1e6, codeSpace(6)) - 8.8) < 0.1);
    assert.ok(collisionProbability(1e6, codeSpace(6)) > 0.999);
    assert.ok(collisionProbability(1000, codeSpace(7)) < 1e-6);
    assert.equal(collisionProbability(1, 10), 0);
  });
});

describe('hashCode', () => {
  test('has the requested length and only base-62 characters', () => {
    for (const length of [1, 3, 7, 10]) {
      const code = hashCode('https://example.com/a', length);
      assert.equal(code.length, length);
      assert.ok([...code].every((c) => ALPHABET.includes(c)));
    }
  });
  test('is deterministic, and the salt changes the result', () => {
    assert.equal(hashCode('https://example.com/a', 7), hashCode('https://example.com/a', 7));
    assert.notEqual(hashCode('https://example.com/a', 7, 0), hashCode('https://example.com/a', 7, 1));
  });
  test('spreads URLs across the space', () => {
    const codes = new Set(Array.from({ length: 2000 }, (_, i) => hashCode(`https://example.com/${i}`, 7)));
    assert.equal(codes.size, 2000);
  });
});

describe('Shortener: counter mode', () => {
  test('codes are base 62 of consecutive IDs and never collide', () => {
    const shortener = new Shortener({ mode: 'counter', firstId: 100 });
    const a = shortener.shorten('https://a.example');
    const b = shortener.shorten('https://b.example');
    assert.equal(a.code, base62Encode(100));
    assert.equal(b.code, base62Encode(101));
    assert.equal(shortener.collisions, 0);
  });
  test('the same URL returns the same code without using an ID', () => {
    const shortener = new Shortener({ mode: 'counter' });
    const first = shortener.shorten('https://a.example');
    const again = shortener.shorten('https://a.example');
    assert.equal(again.code, first.code);
    assert.equal(again.existing, true);
    assert.equal(shortener.size, 1);
    assert.equal(shortener.nextId, 2);
  });
  test('resolve', () => {
    const shortener = new Shortener();
    const { code } = shortener.shorten('https://a.example');
    assert.equal(shortener.resolve(code), 'https://a.example');
    assert.equal(shortener.resolve('nope'), null);
  });
});

describe('Shortener: hash mode', () => {
  test('every stored URL resolves to itself even after collisions', () => {
    const rng = createRng(7);
    const shortener = new Shortener({ mode: 'hash', length: 2 }); // 3,844 codes
    const urls = Array.from({ length: 1500 }, () => randomUrl(rng));
    const codes = urls.map((url) => shortener.shorten(url).code);
    assert.equal(new Set(codes).size, new Set(urls).size);
    urls.forEach((url, i) => assert.equal(shortener.resolve(codes[i]), url));
    assert.ok(shortener.collisions > 0, 'a 39% full space must have produced collisions');
  });
  test('collisions are counted per insert', () => {
    const shortener = new Shortener({ mode: 'hash', length: 1 });
    let total = 0;
    for (let i = 0; i < 40; i += 1) total += shortener.shorten(`https://example.com/${i}`).collisions;
    assert.equal(total, shortener.collisions);
  });
  test('a full code space is reported instead of looping forever', () => {
    const shortener = new Shortener({ mode: 'hash', length: 1 });
    for (let i = 0; i < 62; i += 1) assert.ok(shortener.shorten(`https://example.com/${i}`).code);
    const overflow = shortener.shorten('https://example.com/one-too-many');
    assert.equal(overflow.full, true);
    assert.equal(overflow.code, null);
    assert.equal(shortener.size, 62);
  });
  test('unknown modes are rejected', () => {
    assert.throws(() => new Shortener({ mode: 'magic' }));
  });
});

describe('redirects', () => {
  test('a 301 is cached per browser; a 302 is not', () => {
    assert.equal(serverHits({ visitors: 1000, clicksEach: 3, status: 301 }), 1000);
    assert.equal(serverHits({ visitors: 1000, clicksEach: 3, status: 302 }), 3000);
    assert.throws(() => serverHits({ visitors: 1, clicksEach: 1, status: 307 }));
  });
});
