// Topic 4 logic: five rate-limiting algorithms behind one interface.
// Every limiter has allow(nowMs) -> boolean and describe(nowMs) -> text.
// Time is always passed in, never read from a clock, so behaviour is testable.

const EPSILON = 1e-9;

/** Tokens drip in at a steady rate up to a cap; each request spends one. */
export class TokenBucket {
  constructor({ capacity, refillPerSec }) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.tokens = capacity;
    this.last = null;
  }
  refill(now) {
    if (this.last === null) this.last = now;
    const elapsed = Math.max(0, now - this.last) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSec);
    this.last = Math.max(this.last, now);
  }
  allow(now) {
    this.refill(now);
    if (this.tokens < 1 - EPSILON) return false;
    this.tokens -= 1;
    return true;
  }
  describe(now) {
    this.refill(now);
    return `${this.tokens.toFixed(1)} of ${this.capacity} tokens available`;
  }
}

/** Requests join a bounded queue that drains at a fixed rate; a full queue rejects. */
export class LeakyBucket {
  constructor({ capacity, leakPerSec }) {
    this.capacity = capacity;
    this.leakPerSec = leakPerSec;
    this.level = 0;
    this.last = null;
    this.lastDelayMs = 0;
  }
  drain(now) {
    if (this.last === null) this.last = now;
    const elapsed = Math.max(0, now - this.last) / 1000;
    this.level = Math.max(0, this.level - elapsed * this.leakPerSec);
    this.last = Math.max(this.last, now);
  }
  allow(now) {
    this.drain(now);
    if (this.level + 1 > this.capacity + EPSILON) return false;
    this.lastDelayMs = (this.level / this.leakPerSec) * 1000; // time until this request is processed
    this.level += 1;
    return true;
  }
  describe(now) {
    this.drain(now);
    return `${this.level.toFixed(1)} of ${this.capacity} queue slots in use`;
  }
}

/** One counter per clock-aligned window; it resets when the window changes. */
export class FixedWindow {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.window = null;
    this.count = 0;
  }
  roll(now) {
    const window = Math.floor(now / this.windowMs);
    if (window !== this.window) { this.window = window; this.count = 0; }
  }
  allow(now) {
    this.roll(now);
    if (this.count >= this.limit) return false;
    this.count += 1;
    return true;
  }
  describe(now) {
    this.roll(now);
    return `${this.count} of ${this.limit} used in the current window`;
  }
}

/** Keeps the timestamp of every accepted request from the last window. Exact, but memory-hungry. */
export class SlidingLog {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.log = [];
  }
  trim(now) {
    const cutoff = now - this.windowMs;
    while (this.log.length > 0 && this.log[0] <= cutoff) this.log.shift();
  }
  allow(now) {
    this.trim(now);
    if (this.log.length >= this.limit) return false;
    this.log.push(now);
    return true;
  }
  describe(now) {
    this.trim(now);
    return `${this.log.length} of ${this.limit} timestamps in the log`;
  }
}

/** Two counters: the current window, plus the previous one weighted by how much of it the rolling window still covers. */
export class SlidingCounter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.window = null;
    this.current = 0;
    this.previous = 0;
  }
  roll(now) {
    const window = Math.floor(now / this.windowMs);
    if (this.window === null) this.window = window;
    if (window !== this.window) {
      this.previous = window === this.window + 1 ? this.current : 0;
      this.current = 0;
      this.window = window;
    }
  }
  estimate(now) {
    this.roll(now);
    const elapsed = (now % this.windowMs) / this.windowMs;
    return this.current + this.previous * (1 - elapsed);
  }
  allow(now) {
    // Standard rule: admit while the weighted estimate is still below the limit.
    if (this.estimate(now) > this.limit - EPSILON) return false;
    this.current += 1;
    return true;
  }
  describe(now) {
    return `estimated ${this.estimate(now).toFixed(1)} of ${this.limit} in the rolling window`;
  }
}

export const ALGORITHMS = {
  token: { name: 'Token bucket', create: ({ limit, windowMs }) => new TokenBucket({ capacity: limit, refillPerSec: limit / (windowMs / 1000) }) },
  leaky: { name: 'Leaky bucket', create: ({ limit, windowMs }) => new LeakyBucket({ capacity: limit, leakPerSec: limit / (windowMs / 1000) }) },
  fixed: { name: 'Fixed window counter', create: (config) => new FixedWindow(config) },
  log: { name: 'Sliding window log', create: (config) => new SlidingLog(config) },
  counter: { name: 'Sliding window counter', create: (config) => new SlidingCounter(config) },
};

/** Build a limiter that allows `limit` requests per `windowMs` using the named algorithm. */
export function createLimiter(algorithm, config) {
  if (!ALGORITHMS[algorithm]) throw new Error(`Unknown algorithm: ${algorithm}`);
  if (!(config.limit >= 1) || !(config.windowMs > 0)) throw new Error('limit must be >= 1 and windowMs > 0');
  return ALGORITHMS[algorithm].create(config);
}

/** Largest number of timestamps that fall inside any span of `windowMs` (inclusive start, exclusive end). */
export function maxInRollingWindow(times, windowMs) {
  let best = 0;
  let start = 0;
  for (let end = 0; end < times.length; end += 1) {
    while (times[end] - times[start] >= windowMs) start += 1;
    best = Math.max(best, end - start + 1);
  }
  return best;
}

/** Replay request timestamps (ascending, in ms) through one algorithm. */
export function simulate(algorithm, config, timestamps) {
  const limiter = createLimiter(algorithm, config);
  const decisions = timestamps.map((time) => limiter.allow(time));
  const acceptedTimes = timestamps.filter((_, i) => decisions[i]);
  return {
    decisions,
    accepted: acceptedTimes.length,
    rejected: timestamps.length - acceptedTimes.length,
    maxInWindow: maxInRollingWindow(acceptedTimes, config.windowMs),
  };
}

export const TRAFFIC = {
  steady: 'Steady, 1.5× the allowed rate',
  random: 'Random arrivals, about 1.5× the allowed rate',
  bursts: 'Quiet, with a sudden burst each window',
  boundary: 'Two bursts either side of a window boundary',
};

/** Generate ascending request timestamps (ms) for a named traffic pattern. */
export function makeTraffic(pattern, rng, { limit, windowMs, windows = 4 }) {
  const duration = windowMs * windows;
  const times = [];
  if (pattern === 'steady') {
    const gap = windowMs / (limit * 1.5);
    for (let t = gap / 2; t < duration; t += gap) times.push(t);
  } else if (pattern === 'random') {
    const meanGap = windowMs / (limit * 1.5);
    for (let t = -Math.log(1 - rng.next()) * meanGap; t < duration; t += -Math.log(1 - rng.next()) * meanGap) times.push(t);
  } else if (pattern === 'bursts') {
    for (let w = 0; w < windows; w += 1) {
      const start = w * windowMs + windowMs * rng.float(0.2, 0.6);
      for (let i = 0; i < limit * 2; i += 1) times.push(start + i * (windowMs * 0.01));
    }
  } else if (pattern === 'boundary') {
    // `limit` requests late in one window and `limit` more early in the next:
    // 2 × limit requests inside a span shorter than one window.
    const edge = windowMs * 2;
    for (let i = 0; i < limit; i += 1) times.push(edge - windowMs * 0.4 + i * (windowMs * 0.35) / limit);
    for (let i = 0; i < limit; i += 1) times.push(edge + windowMs * 0.05 + i * (windowMs * 0.35) / limit);
  } else {
    throw new Error(`Unknown traffic pattern: ${pattern}`);
  }
  return times.map((t) => Math.round(t * 1000) / 1000).sort((a, b) => a - b);
}
