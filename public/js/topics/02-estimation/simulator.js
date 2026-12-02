// Topic 2 simulators: estimation scratchpad, availability, latency budget.

import { h, add, setChildren } from '../../core/dom.js';
import { approx, bitrate, bytes, compact, duration } from '../../core/format.js';
import { slider, stats, bars, note, table, simLayout } from '../../ui/widgets.js';
import { estimateQps, estimateStorage, estimateBandwidth, downtime, seriesAvailability, parallelAvailability, LATENCIES, latencyBudget } from './logic.js';

const round2 = (value) => Number(value.toPrecision(2));

/* ---------- Scratchpad ---------- */

export function mountScratchpad(root) {
  const state = { dauExp: 7, writes: 2, readsPerWrite: 50, sizeExp: 3.3, years: 5, copies: 3, peak: 2 };
  const out = h('div', { class: 'sim-out' });

  function render() {
    const dau = round2(10 ** state.dauExp);
    const itemBytes = round2(10 ** state.sizeExp);
    const write = estimateQps({ dau, actionsPerUser: state.writes, peakFactor: state.peak });
    const readQps = write.avgQps * state.readsPerWrite;
    const storage = estimateStorage({ itemsPerDay: write.daily, bytesPerItem: itemBytes, years: state.years, replication: state.copies });
    const ingress = estimateBandwidth({ qps: write.avgQps, bytesPerRequest: itemBytes });
    const egress = estimateBandwidth({ qps: readQps, bytesPerRequest: itemBytes });
    setChildren(out,
      stats([
        { label: 'Writes', value: `${approx(write.avgQps)} /s`, note: `${approx(write.peakQps)} /s at peak` },
        { label: 'Reads', value: `${approx(readQps)} /s`, note: `${approx(readQps * state.peak)} /s at peak` },
        { label: 'New data per day', value: bytes(storage.perDay), note: `${state.copies} copies of ${compact(write.daily)} items` },
        { label: `Stored after ${state.years} years`, value: bytes(storage.total) },
        { label: 'Inbound traffic', value: bitrate(ingress.bitsPerSecond), note: 'average' },
        { label: 'Outbound traffic', value: bitrate(egress.bitsPerSecond), note: 'average, if every read returns one item' },
      ]),
      note(`The chain to say out loud: ${compact(dau)} users × ${state.writes} writes = ${compact(write.daily)} a day; ÷ 86,400 ≈ ${approx(write.avgQps)} per second; × ${bytes(itemBytes)} × ${state.copies} copies = ${bytes(storage.perDay)} a day; × 365 × ${state.years} = ${bytes(storage.total)}.`),
    );
  }

  add(root, simLayout([
    slider({ label: 'Daily active users', min: 3, max: 9.5, step: 0.1, value: state.dauExp, format: (v) => compact(round2(10 ** v)), onInput: (v) => { state.dauExp = v; render(); } }),
    slider({ label: 'Writes per user per day', min: 0.5, max: 50, step: 0.5, value: state.writes, onInput: (v) => { state.writes = v; render(); } }),
    slider({ label: 'Reads for every write', min: 1, max: 500, step: 1, value: state.readsPerWrite, format: (v) => `${v} : 1`, onInput: (v) => { state.readsPerWrite = v; render(); } }),
    slider({ label: 'Size of one stored item', min: 2, max: 7, step: 0.1, value: state.sizeExp, format: (v) => bytes(round2(10 ** v)), onInput: (v) => { state.sizeExp = v; render(); } }),
    slider({ label: 'Years of data kept', min: 1, max: 10, value: state.years, onInput: (v) => { state.years = v; render(); } }),
    slider({ label: 'Copies kept (replication)', min: 1, max: 5, value: state.copies, onInput: (v) => { state.copies = v; render(); } }),
    slider({ label: 'Peak compared with average', min: 1, max: 10, step: 0.5, value: state.peak, format: (v) => `${v}×`, onInput: (v) => { state.peak = v; render(); } }),
  ], out));
  render();
}

/* ---------- Availability ---------- */

const LEVELS = [0.9, 0.95, 0.99, 0.995, 0.999, 0.9995, 0.9999, 0.99999, 0.999999];
const availabilityText = (a) => `${parseFloat((a * 100).toFixed(6))}%`;

export function mountAvailability(root) {
  const state = { level: 4, chain: 1, copies: 1 };
  const out = h('div', { class: 'sim-out' });

  function render() {
    const each = LEVELS[state.level];
    const chain = seriesAvailability(new Array(state.chain).fill(each));
    const overall = parallelAvailability(new Array(state.copies).fill(chain));
    const down = downtime(overall);
    setChildren(out,
      stats([
        { label: 'Whole system', value: availabilityText(overall), tone: overall >= each ? 'good' : 'warn',
          note: overall >= each ? 'at least as good as one component' : 'worse than any single component' },
        { label: 'Down per year', value: duration(down.perYear) },
        { label: 'Down per 30 days', value: duration(down.perMonth) },
        { label: 'Down per day', value: duration(down.perDay) },
      ]),
      note(state.chain > 1 && state.copies === 1
        ? `A request needs all ${state.chain} components, so their availabilities multiply: ${availabilityText(each)} to the power ${state.chain}. Long dependency chains are fragile.`
        : state.copies > 1
          ? `With ${state.copies} independent copies the system is down only when every copy is down at once. This assumes failures are independent, which shared power, networks and deploys often break.`
          : 'Add components in series to see availability erode, then add redundant copies to win it back.',
      state.chain > 1 && state.copies === 1 ? 'warn' : ''),
      table(['Availability', 'Per year', 'Per 30 days', 'Per day'],
        LEVELS.map((a) => { const d = downtime(a); return [availabilityText(a), duration(d.perYear), duration(d.perMonth), duration(d.perDay)]; }),
        { numeric: [1, 2, 3] }),
    );
  }

  add(root, simLayout([
    slider({ label: 'Availability of one component', min: 0, max: LEVELS.length - 1, value: state.level, format: (v) => availabilityText(LEVELS[v]), onInput: (v) => { state.level = v; render(); } }),
    slider({ label: 'Components a request depends on', min: 1, max: 12, value: state.chain, format: (v) => `${v} in series`, onInput: (v) => { state.chain = v; render(); } }),
    slider({ label: 'Redundant copies of that chain', min: 1, max: 4, value: state.copies, format: (v) => (v === 1 ? 'none' : `${v} in parallel`), onInput: (v) => { state.copies = v; render(); } }),
  ], out));
  render();
}

/* ---------- Latency ---------- */

const BUDGET_OPS = [
  ['dc', 'Round trips inside the data center', 100, 4],
  ['mem1mb', 'Sequential 1 MB reads from memory', 100, 0],
  ['seek', 'Disk seeks', 50, 2],
  ['disk1mb', 'Sequential 1 MB reads from disk', 20, 0],
  ['intercontinental', 'Round trips between continents', 5, 0],
];

export function mountLatency(root) {
  const counts = Object.fromEntries(BUDGET_OPS.map(([id, , , start]) => [id, start]));
  const target = 200e6; // 200 ms in nanoseconds
  const out = h('div', { class: 'sim-out' });
  const logWidth = (ns) => Math.log10(ns) + 1; // 0.1 ns maps to zero width

  function render() {
    const budget = latencyBudget(counts);
    const labelOf = Object.fromEntries(BUDGET_OPS.map(([id, label]) => [id, label]));
    setChildren(out,
      stats([
        { label: 'Total for this request', value: duration(budget.totalNs / 1e9), tone: budget.totalNs <= target ? 'good' : 'bad',
          note: budget.totalNs <= target ? 'inside a 200 ms budget' : 'over a 200 ms budget' },
        { label: 'Share of a 200 ms budget', value: `${approx((budget.totalNs / target) * 100, 3)}%` },
      ]),
      budget.breakdown.length > 0 && h('div', null,
        h('p', { class: 'plot-title' }, 'Where the time goes'),
        bars(budget.breakdown.map((row) => ({ label: `${row.count} × ${labelOf[row.id].toLowerCase()}`, value: row.ns, display: duration(row.ns / 1e9) })), { max: Math.max(target, budget.totalNs), wide: true })),
      h('div', null,
        h('p', { class: 'plot-title' }, 'The reference numbers'),
        h('p', { class: 'hint', style: { marginBottom: '.6rem' } }, 'Bar length is logarithmic: each equal step is ten times slower. The second figure rescales time so that 1 ns lasts one second.'),
        bars(LATENCIES.map((row) => ({ label: row.label, value: logWidth(row.ns), color: 'var(--series-7)', display: `${duration(row.ns / 1e9)} (${duration(row.ns)})` })), { max: logWidth(150e6), wide: true })),
    );
  }

  add(root, simLayout(
    BUDGET_OPS.map(([id, label, max, start]) => slider({ label, min: 0, max, value: start, onInput: (v) => { counts[id] = v; render(); } })),
    out));
  render();
}
