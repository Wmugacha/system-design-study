// Seeded pseudo-random numbers (mulberry32). Drills and simulators take an
// rng so the same seed always produces the same numbers — which is what
// makes them unit-testable.

export function createRng(seed = Date.now()) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    /** Float in [0, 1). */
    next,
    /** Integer in [min, max], inclusive. */
    int(min, max) { return min + Math.floor(next() * (max - min + 1)); },
    /** Float in [min, max). */
    float(min, max) { return min + next() * (max - min); },
    /** One element of a non-empty array. */
    pick(list) { return list[Math.floor(next() * list.length)]; },
    /** True with probability p. */
    chance(p) { return next() < p; },
    /** New array with the same elements in random order. */
    shuffle(list) {
      const out = list.slice();
      for (let i = out.length - 1; i > 0; i -= 1) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}

/** A fresh, unpredictable 32-bit seed. */
export function randomSeed() {
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}
