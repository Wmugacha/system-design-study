// Small, fast, non-cryptographic 32-bit hashing shared by several topics
// (hash ring, URL shortener, Bloom filter, block fingerprints).

/** FNV-1a over the UTF-16 code units of a string. */
export function fnv1a(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Murmur3 finaliser: spreads similar inputs across the whole 32-bit range. */
export function mix32(value) {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Well-mixed 32-bit hash of a string. Different seeds give independent hashes. */
export function hash32(str, seed = 0) {
  return mix32((fnv1a(String(str)) + Math.imul(seed + 1, 0x9e3779b9)) >>> 0);
}

/** 8-character lowercase hex form of hash32. */
export function hashHex(str, seed = 0) {
  return hash32(str, seed).toString(16).padStart(8, '0');
}
