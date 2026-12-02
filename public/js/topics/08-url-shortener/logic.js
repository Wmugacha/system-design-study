// Topic 8 logic: base-62 codes, the two ways of generating them, and the
// arithmetic of code length and collisions.

import { hash32 } from '../../core/hash.js';

export const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const BASE = BigInt(ALPHABET.length);

/** Non-negative integer (number or BigInt) to base 62. */
export function base62Encode(value) {
  let n = BigInt(value);
  if (n < 0n) throw new Error('Cannot encode a negative number');
  if (n === 0n) return ALPHABET[0];
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % BASE)] + out;
    n /= BASE;
  }
  return out;
}

/** Base-62 string back to a BigInt. */
export function base62Decode(code) {
  let n = 0n;
  for (const char of String(code)) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) throw new Error(`"${char}" is not a base-62 character`);
    n = n * BASE + BigInt(digit);
  }
  return n;
}

/** How many distinct codes of exactly `length` characters exist. */
export function codeSpace(length, alphabetSize = ALPHABET.length) {
  return alphabetSize ** length;
}

/** Shortest code length whose space holds at least `count` URLs. */
export function minLength(count, alphabetSize = ALPHABET.length) {
  let length = 1;
  while (codeSpace(length, alphabetSize) < count) length += 1;
  return length;
}

/** Years until codes of a given length run out at a steady creation rate. */
export function yearsUntilFull(length, urlsPerDay) {
  return codeSpace(length) / urlsPerDay / 365;
}

/** Expected number of colliding pairs when n random codes are drawn from `space` possibilities. */
export function expectedCollisions(n, space) {
  return (n * (n - 1)) / (2 * space);
}

/** Probability of at least one collision among n random codes (birthday bound). */
export function collisionProbability(n, space) {
  return -Math.expm1(-expectedCollisions(n, space));
}

/**
 * A `length`-character code derived from the URL's hash. A different `salt`
 * gives a different code for the same URL, which is how collisions are resolved.
 */
export function hashCode(url, length, salt = 0) {
  const wide = (BigInt(hash32(url, salt * 2)) << 32n) | BigInt(hash32(url, salt * 2 + 1));
  return base62Encode(wide).padStart(11, ALPHABET[0]).slice(-length);
}

export class Shortener {
  /** mode 'counter': base 62 of an increasing ID. mode 'hash': hash prefix with collision resolution. */
  constructor({ mode = 'counter', length = 7, firstId = 1 } = {}) {
    if (mode !== 'counter' && mode !== 'hash') throw new Error(`Unknown mode: ${mode}`);
    this.mode = mode;
    this.length = length;
    this.nextId = firstId;
    this.byCode = new Map();
    this.byUrl = new Map();
    this.collisions = 0;
  }

  get size() { return this.byCode.size; }

  /**
   * Returns { code, existing, collisions }. The same long URL always gets the same code.
   * In hash mode `collisions` is how many candidate codes were already taken by other URLs;
   * if the space is exhausted the result is { code: null, full: true }.
   */
  shorten(longUrl) {
    const known = this.byUrl.get(longUrl);
    if (known) return { code: known, existing: true, collisions: 0 };
    let code;
    let collisions = 0;
    if (this.mode === 'counter') {
      code = base62Encode(this.nextId);
      this.nextId += 1;
    } else {
      if (this.size >= codeSpace(this.length)) return { code: null, existing: false, collisions: 0, full: true };
      code = hashCode(longUrl, this.length, 0);
      while (this.byCode.has(code)) {
        collisions += 1;
        code = hashCode(longUrl, this.length, collisions);
        if (collisions > 10_000) return { code: null, existing: false, collisions, full: true };
      }
      this.collisions += collisions;
    }
    this.byCode.set(code, longUrl);
    this.byUrl.set(longUrl, code);
    return { code, existing: false, collisions };
  }

  /** The long URL for a code, or null. */
  resolve(code) {
    return this.byCode.get(code) ?? null;
  }
}

export const REDIRECTS = {
  301: { name: '301 Moved Permanently', cached: true, summary: 'Browsers remember the destination and skip the shortener on later clicks.' },
  302: { name: '302 Found (temporary)', cached: false, summary: 'Every click comes back through the shortener, so every click can be counted.' },
};

/** Requests that reach the shortener when each visitor clicks the same link several times. */
export function serverHits({ visitors, clicksEach, status }) {
  if (!REDIRECTS[status]) throw new Error(`Unsupported redirect status: ${status}`);
  return REDIRECTS[status].cached ? visitors : visitors * clicksEach;
}

/** A plausible random URL for bulk tests. */
export function randomUrl(rng) {
  const hosts = ['example.com', 'news.example.org', 'shop.example.net', 'docs.example.io'];
  const words = ['article', 'product', 'post', 'item', 'page', 'video', 'guide', 'report'];
  return `https://${rng.pick(hosts)}/${rng.pick(words)}/${rng.int(1, 1e9)}?ref=${rng.int(1, 999)}`;
}
