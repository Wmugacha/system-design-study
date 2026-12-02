// Topic 10 logic: retries and backoff, deduplication, send rules, and a
// tick-based simulation of queues and workers in front of third-party providers.

export const CHANNELS = { ios: 'iOS push', android: 'Android push', sms: 'SMS', email: 'Email' };
export const CHANNEL_IDS = Object.keys(CHANNELS);

/* ---------- Retries ---------- */

/** Delays before each retry: base × factor^n, capped at maxMs. */
export function backoffSchedule({ baseMs = 1000, factor = 2, maxMs = 60_000, retries = 5 } = {}) {
  return Array.from({ length: retries }, (_, i) => Math.min(maxMs, baseMs * factor ** i));
}

/** "Full jitter": each delay becomes a random time between zero and the scheduled delay. */
export function withJitter(delays, rng) {
  return delays.map((delay) => rng.next() * delay);
}

/** Chance that a message gets through within the first attempt plus `retries` retries. */
export function deliveryProbability(failureRate, retries) {
  return 1 - failureRate ** (retries + 1);
}

/** Average number of send attempts per message, including the first. */
export function expectedAttempts(failureRate, retries) {
  if (failureRate >= 1) return retries + 1;
  return (1 - failureRate ** (retries + 1)) / (1 - failureRate);
}

/* ---------- Deduplication and send rules ---------- */

/** Remembers event IDs for a while so the same event is not sent twice. */
export class Deduper {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.seen = new Map(); // eventId -> first time seen
  }
  /** True if this event ID was already seen inside the window; otherwise records it. */
  isDuplicate(eventId, now) {
    const first = this.seen.get(eventId);
    if (first !== undefined && now - first < this.windowMs) return true;
    this.seen.set(eventId, now);
    return false;
  }
  /** Drop entries older than the window (call periodically). */
  prune(now) {
    for (const [id, time] of this.seen) if (now - time >= this.windowMs) this.seen.delete(id);
  }
}

/**
 * The checks made before a notification is queued for a channel.
 * user: { optIn: { channel: boolean }, hasAddress: { channel: boolean }, sentToday: number }
 */
export function sendDecision(user, channel, { dailyCap = Infinity } = {}) {
  if (!user.hasAddress?.[channel]) return { send: false, reason: 'no device token or address for this channel' };
  if (!user.optIn?.[channel]) return { send: false, reason: 'user has opted out of this channel' };
  if ((user.sentToday ?? 0) >= dailyCap) return { send: false, reason: 'daily frequency cap reached' };
  return { send: true, reason: 'ok' };
}

/* ---------- Pipeline simulation ---------- */

/**
 * Simulate notifications flowing through queues to third-party providers.
 *
 * Each tick, `arrivals(tick)` returns { channel: count } new messages.
 * Each worker has `rate` units of send capacity per tick; a normal send costs 1,
 * a send to a provider that is down costs the whole tick (it waits for a timeout).
 * Failed sends are retried after 2^attempt ticks, up to maxRetries, then dead-lettered.
 *
 * shared = false: one queue and its own workers per channel.
 * shared = true:  one queue and one worker pool for everything.
 */
export function simulatePipeline({
  ticks, arrivals, workersPerChannel, rate, failureRate = 0, outage = null, maxRetries = 3, shared = false, rng,
}) {
  const makeTotals = () => Object.fromEntries(CHANNEL_IDS.map((channel) => [channel, 0]));
  const totals = { arrived: makeTotals(), delivered: makeTotals(), dead: makeTotals(), retries: makeTotals(), delaySum: makeTotals() };
  const queues = shared ? { all: [] } : Object.fromEntries(CHANNEL_IDS.map((channel) => [channel, []]));
  const queueFor = (channel) => (shared ? queues.all : queues[channel]);
  const waiting = []; // messages backing off before a retry
  const timeline = [];
  const isDown = (channel, tick) => Boolean(outage) && outage.channel === channel && tick >= outage.from && tick < outage.to;

  function process(queue, workers, tick) {
    for (let worker = 0; worker < workers; worker += 1) {
      let capacity = rate;
      while (capacity > 0 && queue.length > 0) {
        const message = queue.shift();
        const down = isDown(message.channel, tick);
        capacity -= down ? capacity : 1; // a timeout burns the rest of this worker's tick
        if (!down && !rng.chance(failureRate)) {
          totals.delivered[message.channel] += 1;
          totals.delaySum[message.channel] += tick - message.createdAt;
        } else if (message.attempts >= maxRetries) {
          totals.dead[message.channel] += 1;
        } else {
          message.attempts += 1;
          totals.retries[message.channel] += 1;
          waiting.push({ ...message, readyAt: tick + 2 ** message.attempts });
        }
      }
    }
  }

  for (let tick = 0; tick < ticks; tick += 1) {
    for (let i = waiting.length - 1; i >= 0; i -= 1) {
      if (waiting[i].readyAt <= tick) queueFor(waiting[i].channel).push(...waiting.splice(i, 1));
    }
    const incoming = arrivals(tick);
    for (const channel of CHANNEL_IDS) {
      const count = incoming[channel] ?? 0;
      totals.arrived[channel] += count;
      for (let i = 0; i < count; i += 1) queueFor(channel).push({ channel, attempts: 0, createdAt: tick });
    }
    if (shared) process(queues.all, workersPerChannel * CHANNEL_IDS.length, tick);
    else for (const channel of CHANNEL_IDS) process(queues[channel], workersPerChannel, tick);

    const depth = makeTotals();
    for (const queue of Object.values(queues)) for (const message of queue) depth[message.channel] += 1;
    for (const message of waiting) depth[message.channel] += 1;
    timeline.push({ tick, depth });
  }

  const summary = Object.fromEntries(CHANNEL_IDS.map((channel) => [channel, {
    arrived: totals.arrived[channel],
    delivered: totals.delivered[channel],
    dead: totals.dead[channel],
    retries: totals.retries[channel],
    pending: timeline.at(-1)?.depth[channel] ?? 0,
    avgDelay: totals.delivered[channel] ? totals.delaySum[channel] / totals.delivered[channel] : 0,
  }]));
  return { timeline, summary };
}
