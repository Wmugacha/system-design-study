// Topic 12 simulators: polling vs long polling vs WebSocket, and presence by heartbeat.

import { h, s, add, setChildren } from '../../core/dom.js';
import { createRng, randomSeed } from '../../core/rng.js';
import { duration, exact, pct } from '../../core/format.js';
import { slider, button, stats, note, table, plot, simLayout, seriesColor, legend } from '../../ui/widgets.js';
import { simulatePolling, simulateLongPolling, simulateWebSocket, randomArrivals, generateHeartbeats, presenceSpans, presenceAccuracy } from './logic.js';

const WIDTH = 600;
const PAD = 14;

/* ---------- Transports ---------- */

export function mountTransports(root) {
  const state = { perMinute: 10, pollSec: 5, timeoutSec: 30, seed: randomSeed() };
  const durationMs = 60_000;
  const out = h('div', { class: 'sim-out' });
  const x = (t) => PAD + (Math.min(t, durationMs) / durationMs) * (WIDTH - 2 * PAD);

  function render() {
    const arrivals = randomArrivals(createRng(state.seed), { perMinute: state.perMinute, durationMs });
    const runs = [
      ['Polling', simulatePolling({ arrivals, intervalMs: state.pollSec * 1000, durationMs })],
      ['Long polling', simulateLongPolling({ arrivals, timeoutMs: state.timeoutSec * 1000, durationMs })],
      ['WebSocket', simulateWebSocket({ arrivals, durationMs })],
    ];
    const rowHeight = 46;
    const height = 30 + runs.length * rowHeight + 20;

    const svg = s('svg', { viewBox: `0 0 ${WIDTH} ${height}`, width: WIDTH, role: 'img', 'aria-label': 'Requests and message deliveries over one minute for three transports' },
      s('text', { x: PAD, y: 12, class: 'strong' }, 'Messages reach the server'),
      arrivals.map((t) => s('line', { x1: x(t), x2: x(t), y1: 16, y2: 28, stroke: 'var(--ink)', 'stroke-width': 2 })),
      runs.map(([name, run], row) => {
        const y = 30 + row * rowHeight;
        return s('g', null,
          s('text', { x: PAD, y: y + 16, class: 'strong' }, name),
          s('line', { x1: PAD, x2: WIDTH - PAD, y1: y + 32, y2: y + 32, stroke: 'var(--rule)' }),
          run.requestTimes.map((t) => s('line', { x1: x(t), x2: x(t), y1: y + 26, y2: y + 38, stroke: 'var(--ink-3)', 'stroke-width': 1 }, s('title', null, `request at ${(t / 1000).toFixed(1)} s`))),
          run.deliveries.map((d) => [
            d.deliveredAt > d.arrivedAt && s('line', { x1: x(d.arrivedAt), x2: x(d.deliveredAt), y1: y + 32, y2: y + 32, stroke: seriesColor(1), 'stroke-width': 3, opacity: 0.6 }),
            s('circle', { cx: x(d.deliveredAt), cy: y + 32, r: 4, fill: seriesColor(0), stroke: 'var(--sheet)', 'stroke-width': 1 }, s('title', null, `delivered after ${duration((d.deliveredAt - d.arrivedAt) / 1000)}`)),
          ]));
      }),
      s('text', { x: PAD, y: height - 4 }, '0 s'),
      s('text', { x: WIDTH - PAD, y: height - 4, 'text-anchor': 'end' }, '60 s'));

    const [, polling] = runs[0];
    setChildren(out,
      plot(`${arrivals.length} messages in one minute`, svg,
        h('div', { style: { marginTop: '.5rem' } }, legend([
          { label: 'message delivered to the client', color: seriesColor(0), round: true },
          { label: 'time the message waited on the server', color: seriesColor(1) },
        ])),
        h('p', { class: 'hint', style: { margin: '.3rem 0 0' } }, 'Thin grey ticks are HTTP requests made by the client.')),
      table(['Transport', 'Requests', 'Came back empty', 'Average delay', 'Worst delay'],
        runs.map(([name, run]) => [name, exact(run.requests), exact(run.emptyRequests), duration(run.avgDelay / 1000), duration(run.maxDelay / 1000)]),
        { numeric: [1, 2, 3, 4] }),
      note(`Polling every ${state.pollSec} s made ${polling.requests} requests, ${pct(polling.requests ? polling.emptyRequests / polling.requests : 0, 0)} of which found nothing, and still kept messages waiting ${duration(polling.avgDelay / 1000)} on average. Long polling removes most of the waiting but reconnects after every message. A WebSocket connects once and the server pushes each message the moment it arrives.`),
    );
  }

  const set = (key) => (value) => { state[key] = value; render(); };
  add(root, simLayout([
    slider({ label: 'Incoming messages', min: 1, max: 120, value: state.perMinute, format: (v) => `${v} per minute`, onInput: set('perMinute') }),
    slider({ label: 'Polling interval', min: 1, max: 30, value: state.pollSec, format: (v) => `${v} s`, onInput: set('pollSec') }),
    slider({ label: 'Long-poll timeout', min: 5, max: 60, step: 5, value: state.timeoutSec, format: (v) => `${v} s`, onInput: set('timeoutSec') }),
    h('div', { class: 'btn-row' }, button('New random messages', () => { state.seed = randomSeed(); render(); })),
  ], out));
  render();
}

/* ---------- Presence ---------- */

export function mountPresence(root) {
  const state = { timeoutSec: 15, loss: 0.2, seed: randomSeed() };
  const durationMs = 120_000;
  const intervalMs = 5000;
  const connected = [[0, 60_000], [80_000, durationMs]];
  const out = h('div', { class: 'sim-out' });
  const x = (t) => PAD + (t / durationMs) * (WIDTH - 2 * PAD);

  function bar(y, spans, onColor, label) {
    return s('g', null,
      s('text', { x: PAD, y: y - 5, class: 'strong' }, label),
      s('rect', { x: PAD, y, width: WIDTH - 2 * PAD, height: 16, fill: 'none', stroke: 'var(--rule)' }),
      spans.filter((span) => span.online).map((span) => s('rect', { x: x(span.from), y, width: Math.max(1, x(span.to) - x(span.from)), height: 16, fill: onColor, rx: 2 },
        s('title', null, `online from ${(span.from / 1000).toFixed(0)} s to ${(span.to / 1000).toFixed(0)} s`))));
  }

  function render() {
    const beats = generateHeartbeats(createRng(state.seed), { intervalMs, durationMs, lossRate: state.loss, connected });
    const spans = presenceSpans(beats, state.timeoutSec * 1000, durationMs);
    const accuracy = presenceAccuracy(spans, connected, durationMs);
    const lastBeforeDrop = Math.max(...beats.filter((beat) => beat < 60_000), 0);
    const noticed = Math.max(0, lastBeforeDrop + state.timeoutSec * 1000 - 60_000);
    const truth = connected.map(([from, to]) => ({ from, to, online: true }));

    const svg = s('svg', { viewBox: `0 0 ${WIDTH} 150`, width: WIDTH, role: 'img', 'aria-label': 'Real connection state compared with the presence status friends see' },
      bar(24, truth, 'var(--ink-3)', 'Really connected'),
      s('text', { x: PAD, y: 62, class: 'strong' }, 'Heartbeats that arrived'),
      beats.map((beat) => s('line', { x1: x(beat), x2: x(beat), y1: 66, y2: 80, stroke: 'var(--ink)', 'stroke-width': 2 })),
      bar(106, spans, 'var(--good)', 'Shown as online to friends'),
      s('text', { x: PAD, y: 144 }, '0 s'),
      s('text', { x: x(60_000), y: 144, 'text-anchor': 'middle' }, 'connection drops at 60 s, returns at 80 s'),
      s('text', { x: WIDTH - PAD, y: 144, 'text-anchor': 'end' }, '120 s'));

    setChildren(out,
      stats([
        { label: 'Status changes friends saw', value: String(accuracy.flips), tone: accuracy.flips > 2 ? 'bad' : 'good', note: 'the truth has 2' },
        { label: 'Time shown wrongly', value: duration(accuracy.wrongMs / 1000), note: `of ${durationMs / 1000} s` },
        { label: 'Real drop noticed after', value: duration(noticed / 1000), tone: noticed > 20_000 ? 'warn' : '' },
      ]),
      plot(`A heartbeat every ${intervalMs / 1000} s; ${pct(state.loss, 0)} are lost on the way`, svg),
      note(accuracy.flips > 2
        ? 'The timeout is short compared with the gaps that lost heartbeats create, so the status flickers while the user is connected the whole time. Each flicker is also a fan-out to every friend. Lengthen the timeout.'
        : state.timeoutSec > 30
          ? 'No flicker, but friends go on seeing "online" long after the connection has really gone. A long timeout hides flaky networks and slows the detection of real disconnects.'
          : 'A timeout of a few heartbeat intervals rides out lost heartbeats without leaving a disconnected user shown as online for long.', accuracy.flips > 2 ? 'bad' : ''),
    );
  }

  const set = (key) => (value) => { state[key] = value; render(); };
  add(root, simLayout([
    slider({ label: 'Offline after no heartbeat for', min: 5, max: 60, step: 5, value: state.timeoutSec, format: (v) => `${v} s`, onInput: set('timeoutSec') }),
    slider({ label: 'Heartbeats lost in transit', min: 0, max: 0.6, step: 0.05, value: state.loss, format: (v) => pct(v, 0), onInput: set('loss') }),
    h('div', { class: 'btn-row' }, button('New random losses', () => { state.seed = randomSeed(); render(); })),
    h('p', { class: 'hint' }, 'The user is on a mobile network: connected for the first minute, in a tunnel for twenty seconds, then connected again.'),
  ], out));
  render();
}
