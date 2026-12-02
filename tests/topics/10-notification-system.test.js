import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  CHANNEL_IDS, backoffSchedule, withJitter, deliveryProbability, expectedAttempts,
  Deduper, sendDecision, simulatePipeline,
} from '../../public/js/topics/10-notification-system/logic.js';

describe('backoff', () => {
  test('doubles from the base and respects the cap', () => {
    assert.deepEqual(backoffSchedule({ baseMs: 1000, factor: 2, maxMs: 10_000, retries: 6 }), [1000, 2000, 4000, 8000, 10_000, 10_000]);
    assert.deepEqual(backoffSchedule({ retries: 0 }), []);
  });
  test('a factor of one is a fixed delay', () => {
    assert.deepEqual(backoffSchedule({ baseMs: 500, factor: 1, retries: 3 }), [500, 500, 500]);
  });
  test('jitter keeps each delay between zero and its scheduled value', () => {
    const schedule = backoffSchedule({ retries: 6 });
    const jittered = withJitter(schedule, createRng(4));
    jittered.forEach((delay, i) => assert.ok(delay >= 0 && delay <= schedule[i]));
    assert.notDeepEqual(jittered, schedule);
  });
});

describe('retry arithmetic', () => {
  test('delivery probability', () => {
    assert.equal(deliveryProbability(0.2, 0), 0.8);
    assert.ok(Math.abs(deliveryProbability(0.2, 2) - 0.992) < 1e-12);
    assert.equal(deliveryProbability(0, 5), 1);
    assert.equal(deliveryProbability(1, 5), 0);
  });
  test('expected attempts', () => {
    assert.equal(expectedAttempts(0, 3), 1);
    assert.ok(Math.abs(expectedAttempts(0.5, 1) - 1.5) < 1e-12);
    assert.ok(Math.abs(expectedAttempts(0.2, 3) - 1.248) < 1e-12);
    assert.equal(expectedAttempts(1, 3), 4);
  });
  test('more retries always help delivery and never reduce load', () => {
    for (let retries = 0; retries < 6; retries += 1) {
      assert.ok(deliveryProbability(0.3, retries + 1) > deliveryProbability(0.3, retries));
      assert.ok(expectedAttempts(0.3, retries + 1) > expectedAttempts(0.3, retries));
    }
  });
});

describe('Deduper', () => {
  test('flags repeats inside the window and forgets after it', () => {
    const deduper = new Deduper(1000);
    assert.equal(deduper.isDuplicate('e1', 0), false);
    assert.equal(deduper.isDuplicate('e1', 500), true);
    assert.equal(deduper.isDuplicate('e2', 500), false);
    assert.equal(deduper.isDuplicate('e1', 1000), false);
  });
  test('prune removes expired entries', () => {
    const deduper = new Deduper(1000);
    deduper.isDuplicate('old', 0);
    deduper.isDuplicate('new', 900);
    deduper.prune(1200);
    assert.deepEqual([...deduper.seen.keys()], ['new']);
  });
});

describe('sendDecision', () => {
  const user = { optIn: { ios: true, sms: false, email: true }, hasAddress: { ios: true, sms: true }, sentToday: 3 };
  test('sends when opted in, reachable and under the cap', () => {
    assert.deepEqual(sendDecision(user, 'ios', { dailyCap: 5 }), { send: true, reason: 'ok' });
  });
  test('refuses for each reason, in order of checking', () => {
    assert.match(sendDecision(user, 'email').reason, /no device token or address/);
    assert.match(sendDecision(user, 'sms').reason, /opted out/);
    assert.match(sendDecision(user, 'ios', { dailyCap: 3 }).reason, /cap/);
    assert.equal(sendDecision({}, 'ios').send, false);
  });
});

describe('simulatePipeline', () => {
  const base = {
    ticks: 60, arrivals: () => Object.fromEntries(CHANNEL_IDS.map((c) => [c, 20])),
    workersPerChannel: 2, rate: 12, failureRate: 0.05, maxRetries: 3,
  };
  const run = (overrides = {}) => simulatePipeline({ ...base, rng: createRng(42), ...overrides });
  const outage = { channel: 'sms', from: 10, to: 30 };

  test('every message is accounted for: delivered, dead-lettered or still waiting', () => {
    for (const shared of [false, true]) {
      const { summary } = run({ shared, outage });
      for (const channel of CHANNEL_IDS) {
        const c = summary[channel];
        assert.equal(c.arrived, 60 * 20);
        assert.equal(c.delivered + c.dead + c.pending, c.arrived, `${channel} shared=${shared}`);
      }
    }
  });

  test('with spare capacity and no failures, everything is delivered immediately', () => {
    const { summary, timeline } = run({ failureRate: 0 });
    for (const channel of CHANNEL_IDS) {
      assert.equal(summary[channel].delivered, 1200);
      assert.equal(summary[channel].avgDelay, 0);
      assert.equal(summary[channel].retries, 0);
    }
    assert.ok(timeline.every((point) => Object.values(point.depth).every((depth) => depth === 0)));
  });

  test('too few workers: the queue grows without bound', () => {
    const { timeline } = run({ workersPerChannel: 1, failureRate: 0 }); // 12 per tick against 20 arriving
    assert.equal(timeline.at(-1).depth.email, 60 * 8);
    assert.ok(timeline[30].depth.email < timeline[59].depth.email);
  });

  test('separate queues contain a provider outage to its own channel', () => {
    const { summary, timeline } = run({ outage, failureRate: 0 });
    for (const channel of ['ios', 'android', 'email']) {
      assert.equal(summary[channel].avgDelay, 0);
      assert.equal(summary[channel].delivered, 1200);
    }
    assert.ok(Math.max(...timeline.map((point) => point.depth.sms)) > 100);
    assert.ok(summary.sms.avgDelay > 0);
  });

  test('a shared queue lets one provider outage delay every channel', () => {
    const separate = run({ outage, failureRate: 0 });
    const shared = run({ outage, failureRate: 0, shared: true });
    for (const channel of ['ios', 'android', 'email']) {
      assert.ok(shared.summary[channel].avgDelay > separate.summary[channel].avgDelay + 1, channel);
    }
    const peak = (result, channel) => Math.max(...result.timeline.map((point) => point.depth[channel]));
    assert.ok(peak(shared, 'email') > 50);
    assert.equal(peak(separate, 'email'), 0);
  });

  test('without retries, failed sends are dead-lettered at about the failure rate', () => {
    const { summary } = run({ maxRetries: 0, failureRate: 0.2 });
    const dead = summary.email.dead / summary.email.arrived;
    assert.ok(dead > 0.15 && dead < 0.25, `dead-letter share ${dead}`);
    assert.equal(summary.email.retries, 0);
  });

  test('retries cut losses sharply', () => {
    const none = run({ maxRetries: 0, failureRate: 0.2 });
    const three = run({ maxRetries: 3, failureRate: 0.2 });
    assert.ok(three.summary.email.dead < none.summary.email.dead / 10);
    assert.ok(three.summary.email.retries > 0);
  });

  test('the same seed gives the same result', () => {
    assert.deepEqual(run({ outage }).summary, run({ outage }).summary);
  });
});
