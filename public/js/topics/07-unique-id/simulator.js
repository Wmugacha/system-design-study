// Topic 7 simulator: generate, inspect and break Snowflake-style IDs.

import { h, add, setChildren } from '../../core/dom.js';
import { approx, compact, exact } from '../../core/format.js';
import { slider, button, stats, note, table, plot, simLayout, seriesColor } from '../../ui/widgets.js';
import { SnowflakeGenerator, DEFAULT_EPOCH, FIELDS, layoutCapacity, fieldMax, decode, toBinary, bitOwners } from './logic.js';

const FIELD_COLOR = { sign: 'var(--ink-3)', timestamp: seriesColor(0), datacenter: seriesColor(1), machine: seriesColor(2), sequence: seriesColor(3) };
const FIELD_LABEL = { sign: 'unused', timestamp: 'timestamp', datacenter: 'datacenter', machine: 'machine', sequence: 'sequence' };

function bitStrip(id, layout) {
  const bits = toBinary(id);
  const owners = bitOwners(layout);
  const fields = decode(id, layout);
  const groups = [];
  let start = 0;
  for (const field of ['sign', ...FIELDS]) {
    const width = field === 'sign' ? 1 : layout[field];
    if (width === 0) continue;
    groups.push(h('div', { class: 'bit-group', style: { '--c': FIELD_COLOR[field] } },
      h('div', { class: 'bit-run', 'aria-hidden': 'true' }, [...bits.slice(start, start + width)].map((bit) => h('span', { class: 'bit' }, bit))),
      h('div', { class: 'hint' }, field === 'sign' ? '1 bit unused' : `${FIELD_LABEL[field]}: ${width} bits = ${exact(fields[field])}`)));
    start += width;
  }
  return h('div', { class: 'bits', role: 'img', 'aria-label': `Bit layout of ID ${id}: ${owners.length} bits` }, groups);
}

export function mountSnowflake(root) {
  const state = { datacenterBits: 5, machineBits: 5, sequenceBits: 12, datacenter: 3, machine: 17 };
  let clock = Date.now();
  let generator;
  let recent = [];
  let message = null;
  const out = h('div', { class: 'sim-out' });
  const idSliders = h('div');

  const layout = () => ({
    timestamp: 63 - state.datacenterBits - state.machineBits - state.sequenceBits,
    datacenter: state.datacenterBits, machine: state.machineBits, sequence: state.sequenceBits,
  });

  function rebuild() {
    const max = fieldMax(layout());
    state.datacenter = Math.min(state.datacenter, max.datacenter);
    state.machine = Math.min(state.machine, max.machine);
    generator = new SnowflakeGenerator({ datacenter: state.datacenter, machine: state.machine, layout: layout() });
    recent = [];
    message = null;
    setChildren(idSliders,
      slider({ label: 'This generator\'s datacenter ID', min: 0, max: Math.max(max.datacenter, 0), value: state.datacenter, onInput: (v) => { state.datacenter = v; rebuild(); render(); } }),
      slider({ label: 'This generator\'s machine ID', min: 0, max: Math.max(max.machine, 0), value: state.machine, onInput: (v) => { state.machine = v; rebuild(); render(); } }));
  }

  function generate(count) {
    const batch = [];
    let refused = null;
    for (let i = 0; i < count; i += 1) {
      const result = generator.next(clock);
      if (!result.ok) { refused = result; break; }
      batch.push(result);
    }
    const made = batch.length;
    recent = [...batch.slice(-6).reverse(), ...recent].slice(0, 6);
    if (!refused) message = { tone: 'good', text: count === 1 ? 'Generated one ID.' : `Generated ${exact(made)} IDs in the same millisecond.` };
    else if (refused.reason === 'sequence-exhausted') {
      message = { tone: 'warn', text: `Generated ${exact(made)} of ${exact(count)}. The sequence field is full for this millisecond, so the remaining ${exact(count - made)} must wait for the clock to tick.` };
    } else if (refused.reason === 'clock-moved-backwards') {
      message = { tone: 'bad', text: `Refused. The clock is ${refused.behindMs} ms behind the last ID issued. Generating now could repeat an ID, so the generator waits until the clock catches up.` };
    } else {
      message = { tone: 'bad', text: refused.reason === 'timestamp-overflow'
        ? 'Refused. The timestamp field is too narrow to hold the current time: this layout ran out of timestamps long ago. Give the timestamp more bits.'
        : `Refused: ${refused.reason.replaceAll('-', ' ')}.` };
    }
  }

  function render() {
    const capacity = layoutCapacity(layout());
    const latest = recent[0];
    setChildren(out,
      stats([
        { label: `Timestamp: ${layout().timestamp} bits`, value: `${approx(capacity.years, 3)} years`, note: 'of milliseconds before it wraps', tone: capacity.years < 20 ? 'warn' : '' },
        { label: 'Machines', value: capacity.totalMachines < 1e5 ? exact(capacity.totalMachines) : compact(capacity.totalMachines, { short: true }), note: `${exact(capacity.datacenters)} datacenters × ${exact(capacity.machinesPerDatacenter)}` },
        { label: 'IDs per machine', value: `${capacity.idsPerTick < 1e5 ? exact(capacity.idsPerTick) : compact(capacity.idsPerTick, { short: true })} /ms`, note: `${compact(capacity.idsPerSecondPerMachine)} per second` },
      ]),
      plot(latest ? `Latest ID: ${latest.id}` : 'No IDs yet. Generate one to see its bits.',
        latest && bitStrip(latest.id, layout())),
      message && note(message.text, message.tone),
      recent.length > 0 && table(['ID', 'ms since epoch', 'Datacenter', 'Machine', 'Sequence'],
        recent.map((entry) => [h('span', { class: 'mono' }, String(entry.id)), exact(entry.fields.timestamp), entry.fields.datacenter, entry.fields.machine, exact(entry.fields.sequence)]),
        { numeric: [1, 2, 3, 4] }),
      h('p', { class: 'hint' }, `Simulated clock: ${new Date(clock).toISOString()}. Epoch: ${new Date(DEFAULT_EPOCH).toISOString().slice(0, 10)}. IDs made later are always larger, so sorting by ID sorts by time.`),
    );
  }

  const act = (fn) => () => { fn(); render(); };
  rebuild();
  add(root, simLayout([
    h('div', { class: 'btn-row' },
      button('Generate an ID', act(() => generate(1)), 'primary'),
      button('Generate 5,000 at once', act(() => generate(5000)))),
    h('div', { class: 'btn-row' },
      button('Advance clock 1 ms', act(() => { clock += 1; message = { tone: '', text: 'Clock advanced by 1 ms. The sequence starts again from zero.' }; }), 'small'),
      button('Set clock back 5 ms', act(() => { clock -= 5; message = { tone: 'warn', text: 'Clock set back 5 ms, as a time-sync correction might do. Now try to generate.' }; }), 'small')),
    slider({ label: 'Datacenter bits', min: 0, max: 10, value: state.datacenterBits, onInput: (v) => { state.datacenterBits = v; rebuild(); render(); } }),
    slider({ label: 'Machine bits', min: 0, max: 10, value: state.machineBits, onInput: (v) => { state.machineBits = v; rebuild(); render(); } }),
    slider({ label: 'Sequence bits', min: 1, max: 20, value: state.sequenceBits, onInput: (v) => { state.sequenceBits = v; rebuild(); render(); }, hint: 'Whatever is left of the 63 usable bits goes to the timestamp.' }),
    idSliders,
  ], out));
  render();
}
