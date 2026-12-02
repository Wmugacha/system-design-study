// Topic 4 simulators: replay one traffic pattern through all five algorithms,
// and a live version you drive by clicking.

import { h, s, add, setChildren } from '../../core/dom.js';
import { createRng, randomSeed } from '../../core/rng.js';
import { slider, select, button, note, table, plot, chip, legend, simLayout } from '../../ui/widgets.js';
import { ALGORITHMS, TRAFFIC, createLimiter, simulate, makeTraffic } from './logic.js';

const KEYS = Object.keys(ALGORITHMS);
const WIDTH = 600;
const PAD = 12;

/** One request on a timeline: a filled dot if accepted, a cross if rejected. */
function mark(x, y, ok, title) {
  const tip = s('title', null, title);
  if (ok) return s('circle', { cx: x, cy: y, r: 4.5, fill: 'var(--good)', stroke: 'var(--sheet)', 'stroke-width': 1 }, tip);
  return s('g', { stroke: 'var(--bad)', 'stroke-width': 2.2, 'stroke-linecap': 'round' },
    s('line', { x1: x - 4, y1: y - 4, x2: x + 4, y2: y + 4 }),
    s('line', { x1: x - 4, y1: y + 4, x2: x + 4, y2: y - 4 }),
    s('rect', { x: x - 5, y: y - 5, width: 10, height: 10, fill: 'transparent', stroke: 'none' }, tip));
}

const markLegend = () => h('ul', { class: 'legend' },
  h('li', null, s('svg', { width: 14, height: 14, viewBox: '0 0 14 14' }, mark(7, 7, true, 'accepted')), 'accepted'),
  h('li', null, s('svg', { width: 14, height: 14, viewBox: '0 0 14 14' }, mark(7, 7, false, 'rejected')), 'rejected'));

/* ---------- Compare on a fixed traffic pattern ---------- */

const PATTERN_NOTES = {
  boundary: 'The two bursts fall in different clock windows, so the fixed window counter accepts every request: twice the limit inside less than one window length. The sliding log holds the line exactly. The sliding counter lets a few extra through because it assumes the first burst was spread evenly over its window. The two buckets admit a full bucket plus whatever refilled or drained in between, which is how they are meant to behave.',
  bursts: 'Token bucket and the window algorithms accept a burst up to the limit at once. Leaky bucket also admits a full queue, but hands requests on at a steady rate, which protects whatever sits behind it.',
  steady: 'Under steady overload every algorithm settles at the allowed rate. They differ in which requests they reject, not in how many.',
  random: 'With irregular arrivals the algorithms disagree on individual requests. Compare the last column: only the sliding log guarantees the limit over every window-length span. The buckets can pass up to a full bucket plus one window of refill.',
};

export function mountCompare(root) {
  const state = { limit: 5, windowSec: 2, pattern: 'boundary', seed: randomSeed() };
  const out = h('div', { class: 'sim-out' });

  function render() {
    const config = { limit: state.limit, windowMs: state.windowSec * 1000 };
    const windows = 4;
    const duration = config.windowMs * windows;
    const times = makeTraffic(state.pattern, createRng(state.seed), { ...config, windows });
    const results = Object.fromEntries(KEYS.map((key) => [key, simulate(key, config, times)]));
    const x = (t) => PAD + (t / duration) * (WIDTH - 2 * PAD);
    const rowHeight = 44;
    const height = KEYS.length * rowHeight + 26;

    const svg = s('svg', { viewBox: `0 0 ${WIDTH} ${height}`, width: WIDTH, role: 'img', 'aria-label': 'Accepted and rejected requests over time for each algorithm' },
      Array.from({ length: windows + 1 }, (_, w) => [
        s('line', { x1: x(w * config.windowMs), y1: 0, x2: x(w * config.windowMs), y2: height - 18, stroke: 'var(--ink-3)', 'stroke-width': 1, 'stroke-dasharray': '3 3' }),
        s('text', { x: x(w * config.windowMs), y: height - 4, 'text-anchor': w === 0 ? 'start' : w === windows ? 'end' : 'middle' }, `${w * state.windowSec} s`),
      ]),
      KEYS.map((key, row) => {
        const y = row * rowHeight;
        return s('g', null,
          s('text', { x: PAD, y: y + 14, class: 'strong' }, ALGORITHMS[key].name),
          s('line', { x1: PAD, y1: y + 30, x2: WIDTH - PAD, y2: y + 30, stroke: 'var(--rule)', 'stroke-width': 1 }),
          times.map((t, i) => mark(x(t), y + 30, results[key].decisions[i], `${(t / 1000).toFixed(2)} s: ${results[key].decisions[i] ? 'accepted' : 'rejected'}`)));
      }));

    setChildren(out,
      plot(`${times.length} requests, limit ${state.limit} per ${state.windowSec} s. Dashed lines are clock-aligned window boundaries.`, svg, h('div', { style: { marginTop: '.6rem' } }, markLegend())),
      table(['Algorithm', 'Accepted', 'Rejected', `Most accepted in any ${state.windowSec} s span`],
        KEYS.map((key) => [
          ALGORITHMS[key].name, results[key].accepted, results[key].rejected,
          results[key].maxInWindow > state.limit
            ? h('span', null, `${results[key].maxInWindow} `, chip(`more than ${state.limit}`, 'warn'))
            : String(results[key].maxInWindow),
        ]), { numeric: [1, 2] }),
      note(PATTERN_NOTES[state.pattern]),
    );
  }

  add(root, simLayout([
    select({ label: 'Traffic pattern', value: state.pattern, options: Object.entries(TRAFFIC).reverse(), onChange: (v) => { state.pattern = v; render(); } }),
    slider({ label: 'Limit', min: 2, max: 12, value: state.limit, format: (v) => `${v} requests`, onInput: (v) => { state.limit = v; render(); } }),
    slider({ label: 'Per window of', min: 1, max: 10, value: state.windowSec, format: (v) => `${v} s`, onInput: (v) => { state.windowSec = v; render(); } }),
    h('div', { class: 'btn-row' }, button('New random traffic', () => { state.seed = randomSeed(); render(); })),
    h('p', { class: 'hint' }, 'Token and leaky buckets are sized to match: capacity equals the limit, and the refill or drain rate is the limit spread over one window.'),
  ], out));
  render();
}

/* ---------- Live: click to send requests ---------- */

export function mountLive(root) {
  const config = { limit: 5, windowMs: 5000 };
  const span = 15000; // how much history the timelines show
  let limiters;
  let events;
  const rows = h('div', { class: 'sim-out' });
  const now = () => performance.now();

  function reset() {
    limiters = Object.fromEntries(KEYS.map((key) => [key, createLimiter(key, config)]));
    events = [];
  }

  function send(count) {
    const base = now();
    for (let i = 0; i < count; i += 1) {
      const t = base + i * 0.01;
      events.push({ t, decisions: Object.fromEntries(KEYS.map((key) => [key, limiters[key].allow(t)])) });
    }
    render();
  }

  function render() {
    const t = now();
    events = events.filter((event) => t - event.t <= span);
    const x = (time) => WIDTH - PAD - ((t - time) / span) * (WIDTH - 2 * PAD);
    const boundaries = [];
    for (let edge = Math.floor(t / config.windowMs) * config.windowMs; t - edge <= span; edge -= config.windowMs) boundaries.push(edge);

    setChildren(rows, KEYS.map((key) => {
      const last = events.at(-1);
      return h('div', { class: 'plot', style: { padding: '.6rem .8rem' } },
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '.2rem .8rem', alignItems: 'baseline' } },
          h('strong', null, ALGORITHMS[key].name),
          h('span', { class: 'hint' }, limiters[key].describe(t)),
          last && chip(last.decisions[key] ? 'last request accepted' : 'last request rejected', last.decisions[key] ? 'good' : 'bad')),
        s('svg', { viewBox: `0 0 ${WIDTH} 30`, width: WIDTH, role: 'img', 'aria-label': `${ALGORITHMS[key].name}: recent requests` },
          key === 'fixed' || key === 'counter'
            ? boundaries.map((edge) => s('line', { x1: x(edge), y1: 2, x2: x(edge), y2: 28, stroke: 'var(--ink-3)', 'stroke-dasharray': '3 3' }))
            : null,
          s('line', { x1: PAD, y1: 15, x2: WIDTH - PAD, y2: 15, stroke: 'var(--rule)' }),
          events.map((event) => mark(x(event.t), 15, event.decisions[key], event.decisions[key] ? 'accepted' : 'rejected'))));
    }));
  }

  reset();
  add(root, simLayout([
    h('p', { class: 'block-blurb', style: { marginBottom: '.8rem' } }, `Every limiter allows ${config.limit} requests per ${config.windowMs / 1000} seconds. Time runs right to left; the newest request is at the right edge.`),
    h('div', { class: 'btn-row' },
      button('Send one request', () => send(1), 'primary'),
      button(`Send a burst of ${config.limit}`, () => send(config.limit))),
    h('div', { class: 'btn-row' }, button('Start again', () => { reset(); render(); }, 'quiet')),
    markLegend(),
    h('p', { class: 'hint', style: { marginTop: '.8rem' } }, 'Things to try: empty the token bucket, then wait and watch it refill. Send a burst just before a dashed boundary and another just after it.'),
  ], rows));
  render();
  const timer = setInterval(render, 200);
  return () => clearInterval(timer);
}
