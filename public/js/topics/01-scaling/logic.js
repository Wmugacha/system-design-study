// Topic 1 logic: capacity planning, architecture stages, cache eviction.
// Pure functions and classes only — no DOM — so everything here is unit-tested.

import { SECONDS_PER_DAY } from '../../core/format.js';

/* ---------- Capacity planning ---------- */

/**
 * Rough sizing for a read-heavy web application.
 * `redundancy` is the number of spare web servers kept beyond what peak load needs (N+1 by default).
 */
export function planCapacity({
  dau, requestsPerUser, peakFactor = 2, serverQps,
  readFraction = 0.9, cacheHitRatio = 0, replicaQps = 1000, redundancy = 1,
}) {
  const avgQps = (dau * requestsPerUser) / SECONDS_PER_DAY;
  const peakQps = avgQps * peakFactor;
  const serversForLoad = Math.max(1, Math.ceil(peakQps / serverQps));
  const readQps = peakQps * readFraction;
  const writeQps = peakQps - readQps;
  const dbReadQps = readQps * (1 - cacheHitRatio);
  return {
    avgQps,
    peakQps,
    serversForLoad,
    webServers: serversForLoad + redundancy,
    readQps,
    writeQps,
    dbReadQps,
    readReplicas: Math.max(1, Math.ceil(dbReadQps / replicaQps)),
  };
}

/** Can the web tier still carry peak load with `failed` servers down? */
export function survivesFailures(servers, serverQps, peakQps, failed = 1) {
  return (servers - failed) * serverQps >= peakQps;
}

/**
 * The usual order in which a growing system picks up components.
 * The user counts are illustrative thresholds for the simulator, not rules:
 * in practice each step is triggered by the symptom, not the head count.
 */
export const STAGES = [
  { id: 'single', users: 0, title: 'One server does everything',
    symptom: 'Nothing yet. Web app, database and files share one machine.',
    change: 'Ship the product. One box is cheap, simple and enough for early traffic.' },
  { id: 'split-db', users: 1_000, title: 'Database moves to its own server',
    symptom: 'The app and the database fight over the same CPU, memory and disk.',
    change: 'Give the database its own machine so each tier can be sized and scaled separately.' },
  { id: 'load-balancer', users: 10_000, title: 'Load balancer and database replicas',
    symptom: 'One web server is a single point of failure, and so is one database.',
    change: 'Put two or more web servers behind a load balancer. Add read replicas: writes go to the primary, reads spread across replicas.' },
  { id: 'cache-cdn', users: 100_000, title: 'Cache tier and CDN',
    symptom: 'The same queries and the same static files are served again and again.',
    change: 'Keep hot query results in an in-memory cache and push images, scripts and video to a CDN close to users.' },
  { id: 'stateless', users: 500_000, title: 'Stateless web tier with autoscaling',
    symptom: 'Sessions live in web-server memory, so servers cannot be added or removed freely.',
    change: 'Move session state to a shared store. Any server can now handle any request, so the tier can scale on demand.' },
  { id: 'multi-dc', users: 1_000_000, title: 'More than one data center',
    symptom: 'A regional outage takes everything down, and far-away users see slow responses.',
    change: 'Run in two or more regions, route users with geoDNS and replicate data between them.' },
  { id: 'queue', users: 5_000_000, title: 'Message queues, workers and observability',
    symptom: 'Slow jobs (email, image processing) hold up requests; nobody can see what is failing.',
    change: 'Hand slow work to queues consumed by workers that scale on their own. Add logs, metrics and automated deploys.' },
  { id: 'sharding', users: 10_000_000, title: 'Database sharding',
    symptom: 'Writes and data volume exceed what one primary can hold, however large.',
    change: 'Split data across shards by a well-chosen key. Accept the cost: harder joins, resharding and hot keys.' },
];

/** Index of the furthest stage reached at a given user count. */
export function stageIndexFor(users) {
  let index = 0;
  STAGES.forEach((stage, i) => { if (users >= stage.users) index = i; });
  return index;
}

/* ---------- Cache eviction ---------- */

class FifoCache {
  constructor(capacity) { this.capacity = capacity; this.items = new Set(); }
  access(key) {
    if (this.items.has(key)) return { hit: true, evicted: null };
    let evicted = null;
    if (this.items.size >= this.capacity) {
      evicted = this.items.values().next().value; // oldest insertion
      this.items.delete(evicted);
    }
    this.items.add(key);
    return { hit: false, evicted };
  }
  /** Keys in eviction order: the first one is next to go. */
  keys() { return [...this.items]; }
}

class LruCache extends FifoCache {
  access(key) {
    if (this.items.has(key)) {
      this.items.delete(key); // re-insert to mark as most recently used
      this.items.add(key);
      return { hit: true, evicted: null };
    }
    return super.access(key);
  }
}

class LfuCache {
  constructor(capacity) { this.capacity = capacity; this.entries = new Map(); this.clock = 0; }
  ordered() {
    return [...this.entries].sort(([, a], [, b]) => a.count - b.count || a.lastUsed - b.lastUsed);
  }
  access(key) {
    this.clock += 1;
    const entry = this.entries.get(key);
    if (entry) {
      entry.count += 1;
      entry.lastUsed = this.clock;
      return { hit: true, evicted: null };
    }
    let evicted = null;
    if (this.entries.size >= this.capacity) {
      [evicted] = this.ordered()[0]; // fewest uses; ties broken by least recent
      this.entries.delete(evicted);
    }
    this.entries.set(key, { count: 1, lastUsed: this.clock });
    return { hit: false, evicted };
  }
  keys() { return this.ordered().map(([key]) => key); }
}

export const POLICIES = {
  lru: { name: 'LRU', full: 'Least recently used', create: (capacity) => new LruCache(capacity) },
  lfu: { name: 'LFU', full: 'Least frequently used', create: (capacity) => new LfuCache(capacity) },
  fifo: { name: 'FIFO', full: 'First in, first out', create: (capacity) => new FifoCache(capacity) },
};

export function createCache(policy, capacity) {
  if (!POLICIES[policy]) throw new Error(`Unknown eviction policy: ${policy}`);
  if (!Number.isInteger(capacity) || capacity < 1) throw new Error('Cache capacity must be a positive integer');
  return POLICIES[policy].create(capacity);
}

/** Replay an access sequence through a cache and record what happened at each step. */
export function simulateCache(policy, capacity, sequence) {
  const cache = createCache(policy, capacity);
  let hits = 0;
  let evictions = 0;
  const trace = sequence.map((key) => {
    const { hit, evicted } = cache.access(key);
    if (hit) hits += 1;
    if (evicted !== null) evictions += 1;
    return { key, hit, evicted, contents: cache.keys(), hitsSoFar: hits };
  });
  const total = sequence.length;
  return { hits, misses: total - hits, evictions, hitRatio: total ? hits / total : 0, trace };
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Sample from a Zipf-like distribution: key rank r has weight 1 / r^skew. */
function zipfPicker(rng, keyCount, skew) {
  const weights = Array.from({ length: keyCount }, (_, i) => 1 / Math.pow(i + 1, skew));
  const total = weights.reduce((a, b) => a + b, 0);
  return () => {
    let target = rng.next() * total;
    for (let i = 0; i < keyCount; i += 1) {
      target -= weights[i];
      if (target <= 0) return i;
    }
    return keyCount - 1;
  };
}

export const PATTERNS = {
  skewed: 'A few popular keys (typical web traffic)',
  uniform: 'Every key equally likely',
  loop: 'Repeating loop one key larger than the cache',
  scan: 'Popular keys interrupted by full scans',
};

/** Generate an access sequence of single-letter keys for a named traffic pattern. */
export function makeSequence(pattern, rng, { keys = 10, length = 48, capacity = 4 } = {}) {
  const n = Math.min(keys, LETTERS.length);
  if (pattern === 'uniform') return Array.from({ length }, () => LETTERS[rng.int(0, n - 1)]);
  if (pattern === 'loop') {
    const size = Math.min(capacity + 1, LETTERS.length);
    return Array.from({ length }, (_, i) => LETTERS[i % size]);
  }
  if (pattern === 'scan') {
    // Two hot keys requested constantly; every so often a job walks through cold keys once.
    const out = [];
    while (out.length < length) {
      for (let i = 0; i < 8 && out.length < length; i += 1) out.push(LETTERS[rng.int(0, 1)]);
      for (let i = 2; i < n && out.length < length; i += 1) out.push(LETTERS[i]);
    }
    return out;
  }
  if (pattern === 'skewed') {
    const pick = zipfPicker(rng, n, 1.1);
    return Array.from({ length }, () => LETTERS[pick()]);
  }
  throw new Error(`Unknown pattern: ${pattern}`);
}

/** Turn free text ("A B C A" or "abca") into a key sequence. */
export function parseSequence(text) {
  const tokens = String(text).trim().split(/[\s,]+/).filter(Boolean);
  const keys = tokens.length > 1 ? tokens : [...(tokens[0] ?? '')];
  return keys.map((key) => key.toUpperCase());
}
