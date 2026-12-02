// Topic 9 logic: URL normalisation, a Bloom filter, a synthetic web and a
// tick-based crawler with per-host politeness.

import { hash32 } from '../../core/hash.js';

/* ---------- URL normalisation ---------- */

/**
 * Canonical form of a URL so that trivially different spellings are recognised
 * as the same page. Returns null for anything that is not http(s).
 */
export function normalizeUrl(raw, base) {
  let url;
  try { url = new URL(raw, base); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.hash = '';
  const params = [...url.searchParams.entries()]
    .filter(([name]) => !name.toLowerCase().startsWith('utm_'))
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1));
  url.search = new URLSearchParams(params).toString();
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString(); // URL already lower-cases scheme and host and drops default ports
}

/* ---------- Bloom filter ---------- */

export class BloomFilter {
  constructor(bits, hashes) {
    if (!(bits >= 1) || !(hashes >= 1)) throw new Error('A Bloom filter needs at least one bit and one hash');
    this.bits = Math.floor(bits);
    this.hashes = Math.floor(hashes);
    this.words = new Uint32Array(Math.ceil(this.bits / 32));
    this.count = 0;
  }
  positions(item) {
    const a = hash32(item, 0);
    const b = (hash32(item, 1) | 1) >>> 0; // odd step so the probes differ; >>> 0 keeps it unsigned
    return Array.from({ length: this.hashes }, (_, i) => (a + i * b) % this.bits);
  }
  add(item) {
    for (const p of this.positions(item)) this.words[p >>> 5] |= 1 << (p & 31);
    this.count += 1;
  }
  /** False means definitely never added. True means probably added. */
  has(item) {
    return this.positions(item).every((p) => (this.words[p >>> 5] & (1 << (p & 31))) !== 0);
  }
}

/** Expected false-positive rate after `items` insertions. */
export function bloomFalsePositiveRate(bits, items, hashes) {
  return Math.pow(1 - Math.exp((-hashes * items) / bits), hashes);
}

/** Number of hash functions that minimises false positives. */
export function optimalHashes(bits, items) {
  return Math.max(1, Math.round((bits / items) * Math.LN2));
}

/** Bits needed to hold `items` entries at a target false-positive rate. */
export function bitsForRate(items, rate) {
  return Math.ceil((-items * Math.log(rate)) / (Math.LN2 * Math.LN2));
}

/* ---------- A small synthetic web ---------- */

const HOST_NAMES = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
export const TRAP_HOST = 'trap.example';

/**
 * Build a random web: `hosts` sites of `pagesPerHost` pages, each linking to a
 * few others (mostly on the same site). Links are written sloppily (fragments,
 * trailing slashes, tracking parameters) so that normalisation matters.
 * With `trap`, one page links into a site that generates new pages forever.
 */
export function generateWeb(rng, { hosts = 5, pagesPerHost = 8, linksPerPage = 3, crossHostShare = 0.3, trap = false } = {}) {
  const hostNames = HOST_NAMES.slice(0, hosts).map((name) => `${name}.example`);
  const pageUrl = (host, i) => `https://${host}/p${i}`;
  const pages = new Map();
  const messy = (url) => {
    const style = rng.int(0, 5);
    if (style === 0) return `${url}#section`;
    if (style === 1) return `${url}/`;
    if (style === 2) return `${url}?utm_source=feed`;
    return url;
  };
  for (const host of hostNames) {
    for (let i = 0; i < pagesPerHost; i += 1) {
      const links = [];
      for (let k = 0; k < linksPerPage; k += 1) {
        const targetHost = rng.chance(crossHostShare) ? rng.pick(hostNames) : host;
        links.push(messy(pageUrl(targetHost, rng.int(0, pagesPerHost - 1))));
      }
      if (i + 1 < pagesPerHost) links.push(pageUrl(host, i + 1)); // keeps every site reachable from its first page
      pages.set(pageUrl(host, i), { host, links });
    }
  }
  if (trap) pages.get(pageUrl(hostNames[0], 0)).links.push(`https://${TRAP_HOST}/cal/1`);
  return {
    hosts: trap ? [...hostNames, TRAP_HOST] : hostNames,
    pagesPerHost,
    seeds: hostNames.map((host) => pageUrl(host, 0)),
    /** Links found on a page; the trap site invents a new page every time. */
    fetch(url) {
      const trapMatch = url.match(/^https:\/\/trap\.example\/cal\/(\d+)$/);
      if (trapMatch) return [`https://${TRAP_HOST}/cal/${Number(trapMatch[1]) + 1}`];
      return pages.get(url)?.links ?? [];
    },
    size: pages.size,
  };
}

export const hostOf = (url) => new URL(url).host;

/* ---------- Crawler ---------- */

export class Crawler {
  /**
   * strategy: 'bfs' (oldest discovered first) or 'dfs' (newest first).
   * politeness: ticks a host must rest between two fetches (0 = no limit).
   * workers: fetches attempted per tick. maxDepth: links followed from a seed.
   */
  constructor(web, { strategy = 'bfs', politeness = 2, workers = 2, maxDepth = Infinity } = {}) {
    this.web = web;
    this.strategy = strategy;
    this.politeness = politeness;
    this.workers = workers;
    this.maxDepth = maxDepth;
    this.tick = 0;
    this.order = 0;
    this.hosts = new Map(web.hosts.map((host) => [host, { queue: [], nextAllowed: 0 }]));
    this.seen = new Set();
    this.fetched = []; // [{ url, depth, tick }] in fetch order
    this.stats = { duplicates: 0, tooDeep: 0, idleSlots: 0, maxHostHitsPerTick: 0 };
    for (const seed of web.seeds) this.enqueue(seed, 0);
  }

  enqueue(rawUrl, depth) {
    const url = normalizeUrl(rawUrl);
    if (!url) return;
    if (this.seen.has(url)) { this.stats.duplicates += 1; return; }
    if (depth > this.maxDepth) { this.stats.tooDeep += 1; return; }
    this.seen.add(url);
    const host = hostOf(url);
    if (!this.hosts.has(host)) this.hosts.set(host, { queue: [], nextAllowed: 0 });
    this.order += 1;
    this.hosts.get(host).queue.push({ url, depth, order: this.order });
  }

  get queued() {
    let total = 0;
    for (const host of this.hosts.values()) total += host.queue.length;
    return total;
  }

  get done() { return this.queued === 0; }

  /** Pick the next URL a worker may fetch this tick, or null if every host with work is resting. */
  pick(hitsThisTick) {
    let best = null;
    for (const [name, host] of this.hosts) {
      if (host.queue.length === 0) continue;
      if (this.politeness > 0 && (host.nextAllowed > this.tick || hitsThisTick.has(name))) continue;
      const candidate = this.strategy === 'dfs' ? host.queue[host.queue.length - 1] : host.queue[0];
      const better = !best || (this.strategy === 'dfs' ? candidate.order > best.item.order : candidate.order < best.item.order);
      if (better) best = { name, host, item: candidate };
    }
    return best;
  }

  /** Advance one tick. Returns the pages fetched during it. */
  step() {
    const hits = new Map();
    const fetchedNow = [];
    for (let worker = 0; worker < this.workers; worker += 1) {
      const choice = this.pick(hits);
      if (!choice) { if (!this.done) this.stats.idleSlots += 1; continue; }
      if (this.strategy === 'dfs') choice.host.queue.pop(); else choice.host.queue.shift();
      hits.set(choice.name, (hits.get(choice.name) ?? 0) + 1);
      choice.host.nextAllowed = this.tick + this.politeness;
      const record = { url: choice.item.url, depth: choice.item.depth, tick: this.tick };
      this.fetched.push(record);
      fetchedNow.push(record);
      for (const link of this.web.fetch(choice.item.url)) this.enqueue(link, choice.item.depth + 1);
    }
    for (const count of hits.values()) this.stats.maxHostHitsPerTick = Math.max(this.stats.maxHostHitsPerTick, count);
    this.tick += 1;
    return fetchedNow;
  }

  /** Step until the frontier is empty or `maxTicks` have passed. */
  run(maxTicks = 500) {
    while (!this.done && this.tick < maxTicks) this.step();
    return this;
  }
}
