// Topic 5 logic: a consistent hash ring with virtual nodes, plus the
// modulo-N scheme it replaces, so the two can be compared on the same keys.

import { hash32 } from '../../core/hash.js';

export const RING_SIZE = 2 ** 32;

/** Position of a key (or virtual node label) on the ring: an integer in [0, 2^32). */
export function ringPosition(label) {
  return hash32(label);
}

export class HashRing {
  constructor({ vnodes = 1 } = {}) {
    this.vnodes = vnodes;
    this.servers = [];
    this.points = []; // [{ position, server }] sorted by position
  }

  rebuild() {
    this.points = [];
    for (const server of this.servers) {
      for (let i = 0; i < this.vnodes; i += 1) this.points.push({ position: ringPosition(`${server}#${i}`), server });
    }
    this.points.sort((a, b) => a.position - b.position || (a.server < b.server ? -1 : 1));
  }

  addServer(name) {
    if (this.servers.includes(name)) return false;
    this.servers.push(name);
    this.rebuild();
    return true;
  }

  removeServer(name) {
    if (!this.servers.includes(name)) return false;
    this.servers = this.servers.filter((server) => server !== name);
    this.rebuild();
    return true;
  }

  setVnodes(count) {
    this.vnodes = count;
    this.rebuild();
  }

  /** Index of the first ring point at or after `position`, wrapping to 0. Binary search. */
  successorIndex(position) {
    let low = 0;
    let high = this.points.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.points[mid].position < position) low = mid + 1; else high = mid;
    }
    return low === this.points.length ? 0 : low;
  }

  /** The server that owns a key: the first one found walking clockwise from the key's position. */
  lookup(key) {
    if (this.points.length === 0) return null;
    return this.points[this.successorIndex(ringPosition(key))].server;
  }

  /**
   * The first `count` distinct servers clockwise from the key: the owner followed
   * by the servers that would hold its replicas.
   */
  preferenceList(key, count) {
    const result = [];
    if (this.points.length === 0) return result;
    const start = this.successorIndex(ringPosition(key));
    for (let i = 0; i < this.points.length && result.length < Math.min(count, this.servers.length); i += 1) {
      const { server } = this.points[(start + i) % this.points.length];
      if (!result.includes(server)) result.push(server);
    }
    return result;
  }

  /** Map of key -> owning server. */
  assign(keys) {
    return new Map(keys.map((key) => [key, this.lookup(key)]));
  }

  /** Fraction of the ring each server owns, by arc length. */
  arcShares() {
    const shares = Object.fromEntries(this.servers.map((server) => [server, 0]));
    const n = this.points.length;
    for (let i = 0; i < n; i += 1) {
      const previous = this.points[(i - 1 + n) % n].position;
      const arc = n === 1 ? RING_SIZE : (this.points[i].position - previous + RING_SIZE) % RING_SIZE;
      shares[this.points[i].server] += arc / RING_SIZE;
    }
    return shares;
  }
}

/** The naive scheme: hash(key) mod N over an ordered list of servers. */
export function modNAssign(keys, servers) {
  return new Map(keys.map((key) => [key, servers.length ? servers[ringPosition(key) % servers.length] : null]));
}

/** How many keys have a different owner in `after` than in `before`. */
export function countMoved(before, after) {
  let moved = 0;
  for (const [key, owner] of before) if (after.get(key) !== owner) moved += 1;
  return moved;
}

/** Keys per server, including servers that own none. */
export function countByServer(assignment, servers) {
  const counts = Object.fromEntries(servers.map((server) => [server, 0]));
  for (const owner of assignment.values()) if (owner in counts) counts[owner] += 1;
  return counts;
}

/** Mean, standard deviation and extremes of a list of counts. `cv` is stdDev / mean. */
export function spread(values) {
  if (values.length === 0) return { mean: 0, stdDev: 0, min: 0, max: 0, cv: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  const stdDev = Math.sqrt(variance);
  return { mean, stdDev, min: Math.min(...values), max: Math.max(...values), cv: mean ? stdDev / mean : 0 };
}

/** Deterministic sample keys: "key-0", "key-1", ... */
export function sampleKeys(count, prefix = 'key') {
  return Array.from({ length: count }, (_, i) => `${prefix}-${i}`);
}
