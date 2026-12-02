// Topic 2 logic: the arithmetic behind back-of-envelope estimation.

import { SECONDS_PER_DAY } from '../../core/format.js';

export const SECONDS_PER_YEAR = SECONDS_PER_DAY * 365;

/** Powers of two worth knowing by heart, with their decimal approximations. */
export const POWERS_OF_TWO = [
  { power: 10, approx: 'a thousand', unit: '1 KB' },
  { power: 20, approx: 'a million', unit: '1 MB' },
  { power: 30, approx: 'a billion', unit: '1 GB' },
  { power: 40, approx: 'a trillion', unit: '1 TB' },
  { power: 50, approx: 'a quadrillion', unit: '1 PB' },
];

/**
 * The classic reference latencies, in nanoseconds. Modern hardware is faster in
 * places (SSDs especially), but the ratios between the rows are the lesson.
 */
export const LATENCIES = [
  { id: 'l1', label: 'L1 cache reference', ns: 0.5 },
  { id: 'branch', label: 'Branch mispredict', ns: 5 },
  { id: 'l2', label: 'L2 cache reference', ns: 7 },
  { id: 'mutex', label: 'Mutex lock and unlock', ns: 100 },
  { id: 'memory', label: 'Main memory reference', ns: 100 },
  { id: 'compress', label: 'Compress 1 KB (fast codec)', ns: 10_000 },
  { id: 'send2k', label: 'Send 2 KB over a 1 Gbps link', ns: 20_000 },
  { id: 'mem1mb', label: 'Read 1 MB sequentially from memory', ns: 250_000 },
  { id: 'dc', label: 'Round trip inside a data center', ns: 500_000 },
  { id: 'seek', label: 'Disk seek', ns: 10_000_000 },
  { id: 'net1mb', label: 'Read 1 MB sequentially from the network', ns: 10_000_000 },
  { id: 'disk1mb', label: 'Read 1 MB sequentially from disk', ns: 30_000_000 },
  { id: 'intercontinental', label: 'Packet round trip between continents', ns: 150_000_000 },
];

const latencyNs = Object.fromEntries(LATENCIES.map((row) => [row.id, row.ns]));

/**
 * Total time for a request that performs the given operations one after another.
 * `counts` maps a LATENCIES id to how many times it happens. Returns nanoseconds.
 */
export function latencyBudget(counts) {
  const breakdown = Object.entries(counts)
    .filter(([id, count]) => id in latencyNs && count > 0)
    .map(([id, count]) => ({ id, count, ns: latencyNs[id] * count }));
  return { totalNs: breakdown.reduce((sum, row) => sum + row.ns, 0), breakdown };
}

/** Availability with n nines, as a fraction: nines(3) = 0.999. */
export function nines(n) {
  return 1 - Math.pow(10, -n);
}

/** Allowed downtime in seconds for an availability fraction (0.999 = "three nines"). */
export function downtime(availability) {
  const down = 1 - availability;
  return {
    perDay: down * SECONDS_PER_DAY,
    perWeek: down * SECONDS_PER_DAY * 7,
    perMonth: down * SECONDS_PER_DAY * 30,
    perYear: down * SECONDS_PER_YEAR,
  };
}

/** Components that must all work (a chain): availabilities multiply. */
export function seriesAvailability(list) {
  return list.reduce((product, a) => product * a, 1);
}

/** Redundant copies where any one suffices: unavailabilities multiply. */
export function parallelAvailability(list) {
  return 1 - list.reduce((product, a) => product * (1 - a), 1);
}

/** Requests per second from user activity. */
export function estimateQps({ dau, actionsPerUser, peakFactor = 2 }) {
  const daily = dau * actionsPerUser;
  const avgQps = daily / SECONDS_PER_DAY;
  return { daily, avgQps, peakQps: avgQps * peakFactor };
}

/** Storage growth in bytes. */
export function estimateStorage({ itemsPerDay, bytesPerItem, years = 1, replication = 1 }) {
  const perDay = itemsPerDay * bytesPerItem * replication;
  return { perDay, perYear: perDay * 365, total: perDay * 365 * years };
}

/** Network throughput for a request rate and payload size. */
export function estimateBandwidth({ qps, bytesPerRequest }) {
  const bytesPerSecond = qps * bytesPerRequest;
  return { bytesPerSecond, bitsPerSecond: bytesPerSecond * 8 };
}

/** Fewest bits that can give each of n items a distinct value. */
export function bitsToCount(n) {
  if (!(n >= 1)) throw new Error('n must be at least 1');
  return Math.max(1, Math.ceil(Math.log2(n)));
}
