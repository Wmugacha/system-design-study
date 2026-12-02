import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  simulatePolling, simulateLongPolling, simulateWebSocket, randomArrivals,
  isOnline, presenceSpans, generateHeartbeats, presenceAccuracy,
  ChannelSequence, messagesAfter, routeMessage, connectionCapacity,
} from '../../public/js/topics/12-chat-system/logic.js';

describe('polling', () => {
  test('requests happen every interval and most are empty when messages are rare', () => {
    const run = simulatePolling({ arrivals: [12_000], intervalMs: 5000, durationMs: 60_000 });
    assert.equal(run.requests, 12);
    assert.equal(run.emptyRequests, 11);
    assert.deepEqual(run.deliveries, [{ arrivedAt: 12_000, deliveredAt: 15_000 }]);
    assert.equal(run.avgDelay, 3000);
    assert.equal(run.maxDelay, 3000);
  });
  test('a message arriving exactly at a poll is delivered by it; several can share one poll', () => {
    const run = simulatePolling({ arrivals: [1000, 4000, 5000, 5001], intervalMs: 5000, durationMs: 10_000 });
    assert.deepEqual(run.deliveries.map((d) => d.deliveredAt), [5000, 5000, 5000, 10_000]);
    assert.equal(run.emptyRequests, 0);
  });
  test('delay never exceeds the interval and averages about half of it', () => {
    const arrivals = randomArrivals(createRng(3), { perMinute: 600, durationMs: 600_000 });
    const run = simulatePolling({ arrivals, intervalMs: 4000, durationMs: 600_000 });
    assert.ok(run.maxDelay <= 4000);
    assert.ok(Math.abs(run.avgDelay - 2000) < 150, `average ${run.avgDelay}`);
  });
});

describe('long polling', () => {
  test('with no messages it only makes one request per timeout', () => {
    const run = simulateLongPolling({ arrivals: [], timeoutMs: 30_000, durationMs: 60_000, reconnectMs: 0 });
    assert.equal(run.requests, 2);
    assert.equal(run.emptyRequests, 2);
  });
  test('a message completes the held request at once and the client reconnects', () => {
    const run = simulateLongPolling({ arrivals: [10_000], timeoutMs: 30_000, durationMs: 60_000, reconnectMs: 50 });
    assert.deepEqual(run.deliveries, [{ arrivedAt: 10_000, deliveredAt: 10_000 }]);
    assert.deepEqual(run.requestTimes.slice(0, 2), [0, 10_050]);
  });
  test('a message that arrives during a reconnect waits for the next request', () => {
    const run = simulateLongPolling({ arrivals: [10_000, 10_020], timeoutMs: 30_000, durationMs: 20_000, reconnectMs: 50 });
    assert.deepEqual(run.deliveries, [{ arrivedAt: 10_000, deliveredAt: 10_000 }, { arrivedAt: 10_020, deliveredAt: 10_050 }]);
    assert.equal(run.maxDelay, 30);
  });
  test('roughly one request per message under load', () => {
    const arrivals = randomArrivals(createRng(5), { perMinute: 30, durationMs: 600_000 });
    const run = simulateLongPolling({ arrivals, timeoutMs: 30_000, durationMs: 600_000 });
    assert.equal(run.delivered, arrivals.length);
    assert.ok(run.requests >= arrivals.length * 0.9 && run.requests <= arrivals.length + 30);
  });
});

describe('WebSocket and comparison', () => {
  test('one handshake, zero delay', () => {
    const run = simulateWebSocket({ arrivals: [5, 500, 59_000], durationMs: 60_000 });
    assert.equal(run.requests, 1);
    assert.equal(run.avgDelay, 0);
    assert.equal(run.delivered, 3);
    assert.equal(run.heartbeats, 2);
  });
  test('on the same traffic: polling is slowest, WebSocket uses the fewest requests', () => {
    const durationMs = 300_000;
    const arrivals = randomArrivals(createRng(9), { perMinute: 20, durationMs });
    const polling = simulatePolling({ arrivals, intervalMs: 5000, durationMs });
    const long = simulateLongPolling({ arrivals, timeoutMs: 30_000, durationMs });
    const socket = simulateWebSocket({ arrivals, durationMs });
    assert.ok(polling.avgDelay > long.avgDelay && long.avgDelay >= socket.avgDelay);
    assert.ok(socket.requests < long.requests && socket.requests < polling.requests);
  });
  test('randomArrivals is ascending, in range and close to the requested rate', () => {
    const arrivals = randomArrivals(createRng(1), { perMinute: 60, durationMs: 600_000 });
    for (let i = 1; i < arrivals.length; i += 1) assert.ok(arrivals[i] >= arrivals[i - 1]);
    assert.ok(arrivals.at(-1) < 600_000);
    assert.ok(Math.abs(arrivals.length - 600) < 90, `count ${arrivals.length}`);
  });
});

describe('presence', () => {
  test('isOnline looks back one timeout', () => {
    assert.equal(isOnline([0, 5000], 9000, 5000), true);
    assert.equal(isOnline([0, 5000], 10_000, 5000), false);
    assert.equal(isOnline([5000], 1000, 5000), false);
  });
  test('regular heartbeats give one unbroken online span', () => {
    assert.deepEqual(presenceSpans([0, 5000, 10_000, 15_000], 6000, 20_000), [{ from: 0, to: 20_000, online: true }]);
  });
  test('a gap longer than the timeout shows as offline', () => {
    assert.deepEqual(presenceSpans([0, 5000, 30_000], 10_000, 45_000), [
      { from: 0, to: 15_000, online: true },
      { from: 15_000, to: 30_000, online: false },
      { from: 30_000, to: 40_000, online: true },
      { from: 40_000, to: 45_000, online: false },
    ]);
  });
  test('no heartbeats means offline throughout', () => {
    assert.deepEqual(presenceSpans([], 5000, 10_000), [{ from: 0, to: 10_000, online: false }]);
  });
  test('heartbeats stop while disconnected and a share is lost in transit', () => {
    const connected = [[0, 20_000], [40_000, 60_000]];
    const all = generateHeartbeats(createRng(1), { intervalMs: 5000, durationMs: 60_000, connected });
    assert.deepEqual(all, [0, 5000, 10_000, 15_000, 40_000, 45_000, 50_000, 55_000]);
    const lossy = generateHeartbeats(createRng(1), { intervalMs: 1000, durationMs: 600_000, lossRate: 0.3 });
    assert.ok(Math.abs(lossy.length / 600 - 0.7) < 0.06);
  });
  test('a longer timeout reduces flapping on a lossy link but hides a real disconnect for longer', () => {
    const connected = [[0, 60_000], [80_000, 120_000]];
    let shortFlips = 0;
    let longFlips = 0;
    let shortWrong = 0;
    let longWrong = 0;
    for (let seed = 1; seed <= 30; seed += 1) {
      const beats = generateHeartbeats(createRng(seed), { intervalMs: 5000, durationMs: 120_000, lossRate: 0.3, connected });
      const short = presenceAccuracy(presenceSpans(beats, 6000, 120_000), connected, 120_000);
      const long = presenceAccuracy(presenceSpans(beats, 60_000, 120_000), connected, 120_000);
      shortFlips += short.flips; longFlips += long.flips;
      shortWrong += short.wrongMs; longWrong += long.wrongMs;
    }
    assert.ok(shortFlips > longFlips * 3, `flips ${shortFlips} vs ${longFlips}`);
    assert.ok(longWrong / 30 >= 15_000, 'a 60 s timeout shows "online" through most of the 20 s outage');
    assert.ok(shortWrong > 0);
  });
});

describe('message IDs and sync', () => {
  test('sequences are independent per channel', () => {
    const sequence = new ChannelSequence();
    assert.deepEqual([sequence.next('a'), sequence.next('a'), sequence.next('b'), sequence.next('a')], [1, 2, 1, 3]);
  });
  test('a device receives only what it has not seen, in order', () => {
    const inbox = [{ id: 5 }, { id: 2 }, { id: 9 }, { id: 7 }];
    assert.deepEqual(messagesAfter(inbox, 5).map((m) => m.id), [7, 9]);
    assert.deepEqual(messagesAfter(inbox, 0).map((m) => m.id), [2, 5, 7, 9]);
    assert.deepEqual(messagesAfter(inbox, 9), []);
  });
  test('routing: connected users get a WebSocket push, others a notification', () => {
    const connections = new Map([['amy', 'chat-3']]);
    assert.deepEqual(routeMessage('amy', connections), { via: 'websocket', server: 'chat-3' });
    assert.deepEqual(routeMessage('bob', connections), { via: 'push-notification', server: null });
  });
});

describe('connectionCapacity', () => {
  test('servers and memory', () => {
    assert.deepEqual(connectionCapacity({ concurrentUsers: 1_000_001, connectionsPerServer: 250_000, bytesPerConnection: 10_000 }), {
      servers: 5, memoryPerServer: 2.5e9, totalMemory: 10_000_010_000,
    });
  });
});
