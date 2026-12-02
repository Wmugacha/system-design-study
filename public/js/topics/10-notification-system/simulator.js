// Topic 10 simulators: queues in front of providers, and retry arithmetic.

import { h, add, setChildren } from '../../core/dom.js';
import { createRng } from '../../core/rng.js';
import { approx, duration, exact, pct } from '../../core/format.js';
import { slider, segmented, toggle, stats, bars, note, table, plot, simLayout, seriesColor, lineChart } from '../../ui/widgets.js';
import { CHANNELS, CHANNEL_IDS, simulatePipeline, backoffSchedule, deliveryProbability, expectedAttempts } from './logic.js';

/* ---------- Pipeline ---------- */

const TICKS = 60;
const OUTAGE = { channel: 'sms', from: 10, to: 30 };

export function mountPipeline(root) {
  const state = { shared: 'separate', perTick: 20, workers: 2, failure: 0.05, retries: 3, outage: true };
  const out = h('div', { class: 'sim-out' });
  const RATE = 12; // sends one worker completes per tick

  function render() {
    const result = simulatePipeline({
      ticks: TICKS,
      arrivals: () => Object.fromEntries(CHANNEL_IDS.map((channel) => [channel, state.perTick])),
      workersPerChannel: state.workers, rate: RATE, failureRate: state.failure,
      outage: state.outage ? OUTAGE : null, maxRetries: state.retries, shared: state.shared === 'shared', rng: createRng(42),
    });
    const all = Object.values(result.summary);
    const arrived = all.reduce((sum, c) => sum + c.arrived, 0);
    const delivered = all.reduce((sum, c) => sum + c.delivered, 0);
    const dead = all.reduce((sum, c) => sum + c.dead, 0);
    const healthy = CHANNEL_IDS.filter((channel) => !(state.outage && channel === OUTAGE.channel));
    const worstHealthyDelay = Math.max(...healthy.map((channel) => result.summary[channel].avgDelay));
    const capacity = state.workers * RATE;

    setChildren(out,
      stats([
        { label: 'Delivered', value: pct(delivered / arrived, 0), note: `${exact(delivered)} of ${exact(arrived)}` },
        { label: 'Given up on', value: exact(dead), tone: dead > 0 ? 'bad' : 'good', note: 'sent to the dead-letter queue' },
        { label: state.outage ? 'Delay on healthy channels' : 'Worst average delay', value: `${approx(worstHealthyDelay, 2)} ticks`, tone: worstHealthyDelay > 3 ? 'bad' : 'good', note: 'average wait before delivery' },
        { label: 'Capacity per channel', value: `${capacity} /tick`, tone: capacity < state.perTick ? 'bad' : '', note: `${state.perTick} arriving per tick` },
      ]),
      plot('Messages waiting (queued or backing off) over time',
        lineChart({ series: CHANNEL_IDS.map((channel, i) => ({ name: CHANNELS[channel], color: seriesColor(i), values: result.timeline.map((point) => point.depth[channel]) })), xLabel: 'tick', yFormat: (v) => exact(v) })),
      table(['Channel', 'Delivered', 'Retries', 'Dead-lettered', 'Still waiting', 'Average delay'],
        CHANNEL_IDS.map((channel) => {
          const c = result.summary[channel];
          return [CHANNELS[channel], exact(c.delivered), exact(c.retries), exact(c.dead), exact(c.pending), `${approx(c.avgDelay, 2)} ticks`];
        }), { numeric: [1, 2, 3, 4, 5] }),
      note(state.outage
        ? (state.shared === 'shared'
          ? 'With one shared queue, workers stuck waiting on the failed SMS provider are not available for anything else, so push and email back up behind SMS: one provider\'s outage has become everyone\'s outage.'
          : 'With a queue and workers per channel, the SMS outage fills only the SMS queue. Push and email carry on as if nothing had happened. Once the provider returns, the SMS backlog drains only as fast as the spare capacity allows: add workers and watch it clear sooner.')
        : 'No outage: the queues only absorb random failures and retries. Switch the outage on, then compare the two queue layouts.',
      state.outage && state.shared === 'shared' ? 'bad' : ''),
    );
  }

  const set = (key) => (value) => { state[key] = value; render(); };
  add(root, simLayout([
    segmented({ label: 'Queue layout', value: state.shared, options: [['separate', 'One per channel'], ['shared', 'One shared']], onChange: set('shared') }),
    toggle({ label: 'SMS provider is down from tick 10 to 30', checked: state.outage, onChange: set('outage') }),
    slider({ label: 'Arrivals per channel', min: 5, max: 60, step: 5, value: state.perTick, format: (v) => `${v} per tick`, onInput: set('perTick') }),
    slider({ label: 'Workers per channel', min: 1, max: 6, value: state.workers, format: (v) => `${v} (${v * RATE} sends per tick)`, onInput: set('workers') }),
    slider({ label: 'Chance a send fails', min: 0, max: 0.5, step: 0.01, value: state.failure, format: (v) => pct(v, 0), onInput: set('failure') }),
    slider({ label: 'Retries before giving up', min: 0, max: 6, value: state.retries, onInput: set('retries') }),
    h('p', { class: 'hint' }, 'In the shared layout the same total number of workers serves one combined queue. A send to a provider that is down ties its worker up for the whole tick while it waits for a timeout.'),
  ], out));
  render();
}

/* ---------- Retry arithmetic ---------- */

export function mountRetries(root) {
  const state = { failure: 0.2, retries: 4, base: 1, factor: 2, cap: 60 };
  const out = h('div', { class: 'sim-out' });

  function render() {
    const schedule = backoffSchedule({ baseMs: state.base * 1000, factor: state.factor, maxMs: state.cap * 1000, retries: state.retries });
    const success = deliveryProbability(state.failure, state.retries);
    const attempts = expectedAttempts(state.failure, state.retries);
    const total = schedule.reduce((sum, delay) => sum + delay, 0);
    setChildren(out,
      stats([
        { label: 'Eventually delivered', value: pct(success, success > 0.999 ? 3 : 1), tone: success >= 0.999 ? 'good' : 'warn' },
        { label: 'Lost per million', value: exact((1 - success) * 1e6), note: 'go to the dead-letter queue' },
        { label: 'Sends per message', value: approx(attempts, 3), note: `${pct(attempts - 1, 0)} extra load on the provider` },
        { label: 'Longest wait', value: duration(total / 1000), note: 'if every retry is needed' },
      ]),
      schedule.length > 0 && h('div', null,
        h('p', { class: 'plot-title' }, 'Delay before each retry'),
        bars(schedule.map((delay, i) => ({ label: `Retry ${i + 1}`, value: delay, display: duration(delay / 1000), color: seriesColor(0) })))),
      note('Exponential backoff gives a struggling provider room to recover instead of hammering it. Adding random jitter to each delay stops thousands of failed sends from all retrying at the same instant.'),
    );
  }

  const set = (key) => (value) => { state[key] = value; render(); };
  add(root, simLayout([
    slider({ label: 'Chance one attempt fails', min: 0.01, max: 0.6, step: 0.01, value: state.failure, format: (v) => pct(v, 0), onInput: set('failure') }),
    slider({ label: 'Retries', min: 0, max: 8, value: state.retries, onInput: set('retries') }),
    slider({ label: 'First retry after', min: 0.5, max: 10, step: 0.5, value: state.base, format: (v) => `${v} s`, onInput: set('base') }),
    slider({ label: 'Each delay multiplies by', min: 1, max: 4, step: 0.5, value: state.factor, format: (v) => `${v}×`, onInput: set('factor') }),
    slider({ label: 'Longest single delay', min: 10, max: 600, step: 10, value: state.cap, format: (v) => duration(v), onInput: set('cap') }),
  ], out));
  render();
}
