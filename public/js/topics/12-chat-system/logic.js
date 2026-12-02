// Topic 12 logic: comparing client-server transports, presence by heartbeat,
// per-channel message ordering and device sync.

/* ---------- Transports ---------- */

function summarise(deliveries) {
  const delays = deliveries.map((d) => d.deliveredAt - d.arrivedAt);
  return {
    delivered: deliveries.length,
    avgDelay: delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length : 0,
    maxDelay: delays.length ? Math.max(...delays) : 0,
  };
}

/**
 * Short polling: the client asks "anything new?" every `intervalMs`.
 * `arrivals` are the times (ms, ascending) at which messages reach the server.
 */
export function simulatePolling({ arrivals, intervalMs, durationMs }) {
  const deliveries = [];
  const requestTimes = [];
  let next = 0;
  let empty = 0;
  for (let t = intervalMs; t <= durationMs; t += intervalMs) {
    requestTimes.push(t);
    const before = next;
    while (next < arrivals.length && arrivals[next] <= t) { deliveries.push({ arrivedAt: arrivals[next], deliveredAt: t }); next += 1; }
    if (next === before) empty += 1;
  }
  return { requests: requestTimes.length, emptyRequests: empty, requestTimes, deliveries, ...summarise(deliveries) };
}

/**
 * Long polling: the server holds each request open until a message arrives or
 * `timeoutMs` passes; the client then reconnects, which takes `reconnectMs`.
 */
export function simulateLongPolling({ arrivals, timeoutMs, durationMs, reconnectMs = 50 }) {
  const deliveries = [];
  const requestTimes = [];
  let next = 0;
  let empty = 0;
  let t = 0;
  while (t < durationMs) {
    requestTimes.push(t);
    if (next < arrivals.length && arrivals[next] <= t) {
      // Messages that arrived while the client was reconnecting are returned at once.
      while (next < arrivals.length && arrivals[next] <= t) { deliveries.push({ arrivedAt: arrivals[next], deliveredAt: t }); next += 1; }
      t += reconnectMs;
    } else if (next < arrivals.length && arrivals[next] < t + timeoutMs && arrivals[next] < durationMs) {
      const at = arrivals[next];
      deliveries.push({ arrivedAt: at, deliveredAt: at });
      next += 1;
      t = at + reconnectMs;
    } else {
      empty += 1;
      t += timeoutMs + reconnectMs;
    }
  }
  return { requests: requestTimes.length, emptyRequests: empty, requestTimes, deliveries, ...summarise(deliveries) };
}

/** WebSocket: one handshake, then the server pushes each message as it arrives. */
export function simulateWebSocket({ arrivals, durationMs, heartbeatMs = 30_000 }) {
  const deliveries = arrivals.filter((t) => t <= durationMs).map((t) => ({ arrivedAt: t, deliveredAt: t }));
  return { requests: 1, emptyRequests: 0, requestTimes: [0], heartbeats: Math.floor(durationMs / heartbeatMs), deliveries, ...summarise(deliveries) };
}

/** Random message arrival times (a Poisson process) for the comparisons above. */
export function randomArrivals(rng, { perMinute, durationMs }) {
  const meanGap = 60_000 / perMinute;
  const times = [];
  for (let t = -Math.log(1 - rng.next()) * meanGap; t < durationMs; t += -Math.log(1 - rng.next()) * meanGap) times.push(Math.round(t));
  return times;
}

/* ---------- Presence ---------- */

/** A client is shown as online if a heartbeat arrived within the last `timeoutMs`. */
export function isOnline(heartbeats, t, timeoutMs) {
  return heartbeats.some((beat) => beat <= t && t - beat < timeoutMs);
}

/**
 * Turn heartbeat times into the online/offline spans other users would see.
 * Returns [{ from, to, online }] covering 0..durationMs.
 */
export function presenceSpans(heartbeats, timeoutMs, durationMs) {
  const spans = [];
  let cursor = 0;
  const push = (from, to, online) => {
    if (to <= from) return;
    const last = spans[spans.length - 1];
    if (last && last.online === online && last.to === from) last.to = to; else spans.push({ from, to, online });
  };
  for (const beat of [...heartbeats].sort((a, b) => a - b)) {
    if (beat >= durationMs) break;
    if (beat > cursor) push(cursor, beat, false);
    const until = Math.min(durationMs, beat + timeoutMs);
    push(Math.max(cursor, beat), until, true);
    cursor = Math.max(cursor, until);
  }
  push(cursor, durationMs, false);
  return spans;
}

/**
 * Heartbeats a client manages to deliver: one every `intervalMs` while really
 * connected, each lost with probability `lossRate`.
 * `connected` is a list of [from, to] spans when the client truly has a connection.
 */
export function generateHeartbeats(rng, { intervalMs, durationMs, lossRate = 0, connected = [[0, Infinity]] }) {
  const beats = [];
  for (let t = 0; t < durationMs; t += intervalMs) {
    const up = connected.some(([from, to]) => t >= from && t < to);
    if (up && !rng.chance(lossRate)) beats.push(t);
  }
  return beats;
}

/** Compare what others see with the truth: number of status changes, and time shown wrongly. */
export function presenceAccuracy(spans, connected, durationMs, stepMs = 100) {
  let wrongMs = 0;
  for (let t = 0; t < durationMs; t += stepMs) {
    const truth = connected.some(([from, to]) => t >= from && t < to);
    const shown = spans.some((span) => span.online && t >= span.from && t < span.to);
    if (truth !== shown) wrongMs += stepMs;
  }
  return { flips: Math.max(0, spans.length - 1), wrongMs };
}

/* ---------- Message IDs and sync ---------- */

/** IDs that only need to be unique and increasing inside one channel. */
export class ChannelSequence {
  constructor() { this.last = new Map(); }
  next(channel) {
    const id = (this.last.get(channel) ?? 0) + 1;
    this.last.set(channel, id);
    return id;
  }
}

/** Messages a device is missing, given the highest message ID it already holds. */
export function messagesAfter(messages, cursor) {
  return messages.filter((message) => message.id > cursor).sort((a, b) => a.id - b.id);
}

/** Where a message for `recipient` goes: straight down their connection, or to push notification. */
export function routeMessage(recipient, connections) {
  const server = connections.get(recipient);
  return server ? { via: 'websocket', server } : { via: 'push-notification', server: null };
}

/* ---------- Capacity ---------- */

export function connectionCapacity({ concurrentUsers, connectionsPerServer, bytesPerConnection }) {
  return {
    servers: Math.ceil(concurrentUsers / connectionsPerServer),
    memoryPerServer: connectionsPerServer * bytesPerConnection,
    totalMemory: concurrentUsers * bytesPerConnection,
  };
}
