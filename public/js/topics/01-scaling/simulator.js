// Topic 1 simulators: growing an architecture, and a cache eviction lab.

import { h, s, add, setChildren } from '../../core/dom.js';
import { createRng, randomSeed } from '../../core/rng.js';
import { approx, compact, pct } from '../../core/format.js';
import { slider, select, button, stats, bars, note, plot, chip, simLayout, seriesColor } from '../../ui/widgets.js';
import { planCapacity, survivesFailures, STAGES, stageIndexFor, POLICIES, PATTERNS, simulateCache, makeSequence, parseSequence } from './logic.js';

/* ---------- Grow the system ---------- */

// Fixed positions for every component the system eventually has. `from` is the
// index in STAGES at which the component first appears.
const NODES = [
  { id: 'users', x: 310, y: 34, w: 120, from: 0, label: () => 'Users' },
  { id: 'dns', x: 95, y: 34, w: 150, from: 0, label: (i) => (i >= 5 ? 'GeoDNS' : 'DNS') },
  { id: 'cdn', x: 525, y: 34, w: 150, from: 3, label: () => 'CDN (static files)' },
  { id: 'lb', x: 310, y: 106, w: 160, from: 2, label: () => 'Load balancer' },
  { id: 'web', x: 310, y: 178, w: 180, from: 0,
    label: (i, plan) => (i === 0 ? 'Web app + database' : i < 2 ? 'Web server' : `Web servers × ${plan.webServers}`) },
  { id: 'sessions', x: 95, y: 178, w: 150, from: 4, label: () => 'Session store' },
  { id: 'mq', x: 525, y: 178, w: 150, from: 6, label: () => 'Message queue' },
  { id: 'cache', x: 95, y: 250, w: 150, from: 3, label: () => 'Cache' },
  { id: 'db', x: 247, y: 250, w: 116, from: 1, label: (i) => (i >= 7 ? 'Shard primaries' : 'Primary DB') },
  { id: 'replicas', x: 373, y: 250, w: 116, from: 2, label: (i, plan) => `Replicas × ${plan.readReplicas}` },
  { id: 'workers', x: 525, y: 250, w: 150, from: 6, label: () => 'Workers' },
  { id: 'dc2', x: 310, y: 318, w: 580, from: 5, label: () => 'Second data center: same stack, data replicated between regions' },
];
const EDGES = [
  ['users', 'dns', 0], ['users', 'web', 0], ['users', 'cdn', 3], ['web', 'sessions', 4], ['web', 'mq', 6],
  ['mq', 'workers', 6], ['web', 'cache', 3], ['web', 'db', 1], ['web', 'replicas', 2],
];

function architectureDiagram(stage, plan) {
  const byId = Object.fromEntries(NODES.map((node) => [node.id, node]));
  const lines = EDGES.map(([a, b, from]) => s('line', {
    x1: byId[a].x, y1: byId[a].y, x2: byId[b].x, y2: byId[b].y,
    stroke: 'var(--ink-3)', 'stroke-width': 1.5, opacity: stage >= from ? 1 : 0.18,
    'stroke-dasharray': stage >= from ? null : '4 4',
  }));
  const boxes = NODES.map((node) => {
    const active = stage >= node.from;
    const isNew = stage === node.from && stage > 0;
    return s('g', { opacity: active ? 1 : 0.3 },
      s('rect', {
        x: node.x - node.w / 2, y: node.y - 18, width: node.w, height: 36, rx: 3,
        fill: 'var(--sheet)', stroke: isNew ? 'var(--accent)' : 'var(--ink)',
        'stroke-width': isNew ? 3 : 1.5, 'stroke-dasharray': active ? null : '5 4',
      }),
      s('text', { x: node.x, y: node.y + 4, 'text-anchor': 'middle', class: active ? 'strong' : null }, node.label(stage, plan)));
  });
  return s('svg', { viewBox: '0 0 620 346', width: 620, role: 'img', 'aria-label': `Architecture at this size: ${STAGES[stage].title}` }, lines, boxes);
}

export function mountGrowth(root) {
  const state = { exponent: 4, requestsPerUser: 30, serverQps: 500, cacheHit: 0.9, peakFactor: 2 };
  const out = h('div', { class: 'sim-out' });
  const usersOf = (exponent) => Number((10 ** exponent).toPrecision(2));

  function render() {
    const users = usersOf(state.exponent);
    const stage = stageIndexFor(users);
    const plan = planCapacity({
      dau: users, requestsPerUser: state.requestsPerUser, peakFactor: state.peakFactor,
      serverQps: state.serverQps, cacheHitRatio: stage >= 3 ? state.cacheHit : 0,
    });
    const hasBalancer = stage >= 2;
    const deployed = hasBalancer ? plan.webServers : 1;
    const overloaded = deployed * state.serverQps < plan.peakQps;
    const next = STAGES[stage + 1];

    setChildren(out, 
      stats([
        { label: 'Average load', value: `${approx(plan.avgQps)} QPS` },
        { label: 'Peak load', value: `${approx(plan.peakQps)} QPS`, note: `${state.peakFactor}× average` },
        { label: 'Web servers', value: String(deployed), tone: overloaded ? 'bad' : 'good',
          note: hasBalancer ? `${plan.serversForLoad} for peak + 1 spare` : 'no load balancer yet' },
        { label: 'Database reads at peak', value: `${approx(plan.dbReadQps)} /s`,
          note: stage >= 3 ? `after ${pct(state.cacheHit, 0)} cache hits` : 'no cache yet' },
      ]),
      plot(null, architectureDiagram(stage, plan)),
      overloaded
        ? note(`One server handles ${approx(state.serverQps)} QPS but peak load is ${approx(plan.peakQps)} QPS. This overload is the symptom that forces the next step.`, 'bad')
        : hasBalancer && note(survivesFailures(deployed, state.serverQps, plan.peakQps, 1)
          ? 'Losing any one web server still leaves enough capacity for peak load.'
          : 'Losing one web server would overload the rest.', 'good'),
      h('div', null,
        h('h3', null, `Step ${stage + 1} of ${STAGES.length}: ${STAGES[stage].title}`),
        h('p', { class: 'block-blurb', style: { marginTop: '.4rem' } }, h('strong', null, 'What hurts: '), STAGES[stage].symptom, ' ', h('strong', null, 'What changes: '), STAGES[stage].change),
        next && h('p', { class: 'hint' }, `Next step, at roughly ${compact(next.users)} users: ${next.title}. Boxes with a heavy outline are what this step added; dashed boxes are still to come.`)),
    );
  }

  add(root, simLayout([
    slider({ label: 'Daily active users', min: 2, max: 8, step: 0.1, value: state.exponent, format: (v) => compact(usersOf(v)), onInput: (v) => { state.exponent = v; render(); }, hint: 'Logarithmic scale: each notch multiplies the user count.' }),
    slider({ label: 'Requests per user per day', min: 5, max: 200, step: 5, value: state.requestsPerUser, onInput: (v) => { state.requestsPerUser = v; render(); } }),
    slider({ label: 'Peak load compared with average', min: 1, max: 5, step: 0.5, value: state.peakFactor, format: (v) => `${v}×`, onInput: (v) => { state.peakFactor = v; render(); } }),
    slider({ label: 'One web server handles', min: 100, max: 2000, step: 100, value: state.serverQps, format: (v) => `${v} QPS`, onInput: (v) => { state.serverQps = v; render(); } }),
    slider({ label: 'Cache hit ratio', min: 0, max: 0.99, step: 0.01, value: state.cacheHit, format: (v) => pct(v, 0), onInput: (v) => { state.cacheHit = v; render(); }, hint: 'Applies once the cache tier exists.' }),
  ], out));
  render();
}

/* ---------- Cache eviction lab ---------- */

const PATTERN_NOTES = {
  skewed: 'A handful of keys get most of the traffic. LRU and LFU both learn to keep them; FIFO throws a popular key out as soon as its turn comes.',
  uniform: 'With no popular keys there is nothing to learn: every policy lands near cache size ÷ number of keys.',
  loop: 'The key about to be requested is always the one just evicted. LRU and FIFO score zero here: a reminder that every policy has a worst case.',
  scan: 'A one-off scan through cold keys flushes the hot keys out of an LRU cache. LFU protects them because they have been used far more often.',
  custom: 'Your own sequence. Try to construct one where FIFO beats LRU.',
};

export function mountCacheLab(root) {
  const state = { capacity: 4, pattern: 'skewed', seed: randomSeed(), step: 0, custom: 'A B C D A B E A B C D E' };
  const out = h('div', { class: 'sim-out' });
  let sequence = [];
  let results = {};
  let stepSlider;

  function recompute() {
    sequence = state.pattern === 'custom'
      ? parseSequence(state.custom).slice(0, 60)
      : makeSequence(state.pattern, createRng(state.seed), { keys: 10, length: 32, capacity: state.capacity });
    results = Object.fromEntries(Object.keys(POLICIES).map((policy) => [policy, simulateCache(policy, state.capacity, sequence)]));
    state.step = sequence.length;
    rebuildStepSlider();
    render();
  }

  function row(policy) {
    const { trace } = results[policy];
    const at = trace[state.step - 1];
    const cells = trace.map((entry, i) => h('span', {
      class: `cell ${i >= state.step ? 'future' : entry.hit ? 'hit' : 'miss'} ${i === state.step - 1 ? 'now' : ''}`.trim(),
      title: `Request ${i + 1}: ${entry.key}, ${entry.hit ? 'hit' : 'miss'}${entry.evicted ? `, evicted ${entry.evicted}` : ''}`,
    }, entry.key));
    return h('div', { class: 'cell-row' },
      h('div', { class: 'cell-row-head' },
        h('strong', null, POLICIES[policy].name), ` ${POLICIES[policy].full.toLowerCase()}`,
        h('span', { class: 'hint' }, at ? `  ${at.hitsSoFar} hits in ${state.step} requests` : '  no requests yet')),
      h('div', { class: 'cells wrap' }, cells),
      h('div', { class: 'chips', style: { marginTop: '.35rem' } },
        h('span', { class: 'hint' }, 'In cache, next to be evicted first:'),
        at ? at.contents.map((key, i) => chip(key, i === 0 && at.contents.length === state.capacity ? 'warn' : '')) : chip('empty'),
        at?.evicted && h('span', { class: 'hint' }, `(just evicted ${at.evicted})`)));
  }

  function render() {
    if (sequence.length === 0) { setChildren(out, note('Type at least one key to run the cache.', 'warn')); return; }
    setChildren(out, 
      plot(null, Object.keys(POLICIES).map(row)),
      h('div', null,
        h('p', { class: 'plot-title' }, 'Hit ratio over the whole sequence'),
        bars(Object.keys(POLICIES).map((policy, i) => ({ label: POLICIES[policy].name, value: results[policy].hitRatio, color: seriesColor(i), display: pct(results[policy].hitRatio, 0) })), { max: 1 })),
      note(PATTERN_NOTES[state.pattern]),
    );
  }

  const stepHolder = h('div');
  function rebuildStepSlider() {
    stepSlider = slider({ label: 'Replay position', min: 0, max: sequence.length, value: state.step, format: (v) => `request ${v} of ${sequence.length}`, onInput: (v) => { state.step = v; render(); }, hint: 'Drag to step through the requests one at a time.' });
    setChildren(stepHolder, stepSlider);
  }

  const customInput = h('input', { type: 'text', value: state.custom, 'aria-label': 'Custom key sequence', style: { width: '100%' }, oninput: () => { state.custom = customInput.value; if (state.pattern === 'custom') recompute(); } });
  const customField = h('div', { class: 'field', hidden: true }, h('label', null, 'Your sequence of keys'), customInput, h('div', { class: 'hint' }, 'Letters or words separated by spaces.'));

  add(root, simLayout([
    select({ label: 'Traffic pattern', value: state.pattern, options: [...Object.entries(PATTERNS), ['custom', 'Type your own sequence']], onChange: (v) => { state.pattern = v; customField.hidden = v !== 'custom'; recompute(); } }),
    customField,
    slider({ label: 'Cache capacity', min: 2, max: 8, value: state.capacity, format: (v) => `${v} items`, onInput: (v) => { state.capacity = v; recompute(); } }),
    stepHolder,
    h('div', { class: 'btn-row' }, button('New random sequence', () => { state.seed = randomSeed(); recompute(); })),
    h('ul', { class: 'legend' },
      h('li', null, h('span', { class: 'cell hit' }, 'A'), 'hit'),
      h('li', null, h('span', { class: 'cell miss' }, 'A'), 'miss')),
  ], out));
  recompute();
}
