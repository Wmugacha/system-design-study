// Topic 5 simulator: an interactive hash ring.

import { h, s, add, setChildren } from '../../core/dom.js';
import { approx, pct } from '../../core/format.js';
import { slider, button, stats, bars, note, plot, simLayout, seriesColor } from '../../ui/widgets.js';
import { HashRing, RING_SIZE, ringPosition, modNAssign, countMoved, countByServer, spread, sampleKeys } from './logic.js';

const VNODE_STEPS = [1, 2, 5, 10, 20, 50, 100, 200];
const MAX_SERVERS = 8;
const SIZE = 400;
const CENTER = SIZE / 2;
const RADIUS = 150;

function polar(position, radius) {
  const angle = (position / RING_SIZE) * 2 * Math.PI - Math.PI / 2;
  return [CENTER + radius * Math.cos(angle), CENTER + radius * Math.sin(angle)];
}

export function mountRing(root) {
  const state = { vnodeIndex: 0, keyCount: 400, nextId: 1 };
  const ring = new HashRing({ vnodes: VNODE_STEPS[state.vnodeIndex] });
  const slots = new Map(); // server name -> colour slot, so a server keeps its colour for life
  let last = null;
  const out = h('div', { class: 'sim-out' });
  const addButton = button('Add a server', () => change('add'), 'primary');

  const freeSlot = () => { for (let i = 0; i < MAX_SERVERS; i += 1) if (![...slots.values()].includes(i)) return i; return 0; };
  const colorOf = (server) => seriesColor(slots.get(server) ?? 0);

  function change(action, name) {
    const keys = sampleKeys(state.keyCount);
    const beforeServers = [...ring.servers];
    const beforeRing = ring.assign(keys);
    const beforeMod = modNAssign(keys, beforeServers);
    if (action === 'add') {
      if (ring.servers.length >= MAX_SERVERS) return;
      name = `S${state.nextId}`;
      state.nextId += 1;
      slots.set(name, freeSlot());
      ring.addServer(name);
    } else {
      if (ring.servers.length <= 1) return;
      ring.removeServer(name);
      slots.delete(name);
    }
    last = {
      action, name, total: keys.length,
      ring: countMoved(beforeRing, ring.assign(keys)),
      mod: countMoved(beforeMod, modNAssign(keys, ring.servers)),
      ideal: keys.length / Math.max(beforeServers.length, ring.servers.length),
    };
    render();
  }

  function seed(count) {
    for (let i = 0; i < count; i += 1) {
      const name = `S${state.nextId}`;
      state.nextId += 1;
      slots.set(name, freeSlot());
      ring.addServer(name);
    }
  }

  function render() {
    const keys = sampleKeys(state.keyCount);
    const assignment = ring.assign(keys);
    const counts = countByServer(assignment, ring.servers);
    const load = spread(Object.values(counts));
    const shares = ring.arcShares();
    const showLabels = ring.vnodes <= 2;

    const svg = s('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, width: SIZE, role: 'img', 'aria-label': `Hash ring with ${ring.servers.length} servers and ${keys.length} keys` },
      s('circle', { cx: CENTER, cy: CENTER, r: RADIUS, fill: 'none', stroke: 'var(--ink-3)', 'stroke-width': 1.5 }),
      keys.map((key) => {
        const [x, y] = polar(ringPosition(key), RADIUS - 16 - (ringPosition(`${key}!`) % 3) * 7);
        return s('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 2.2, fill: colorOf(assignment.get(key)), opacity: 0.85 });
      }),
      ring.points.map((point, i) => {
        const [x1, y1] = polar(point.position, RADIUS - 8);
        const [x2, y2] = polar(point.position, RADIUS + 8);
        const [tx, ty] = polar(point.position, RADIUS + 22 + (i % 2) * 14); // alternate distance so neighbouring labels do not overprint
        return [
          s('line', { x1: x1.toFixed(1), y1: y1.toFixed(1), x2: x2.toFixed(1), y2: y2.toFixed(1), stroke: colorOf(point.server), 'stroke-width': ring.vnodes <= 20 ? 4 : 2, 'stroke-linecap': 'round' }, s('title', null, point.server)),
          showLabels && s('text', { x: tx.toFixed(1), y: (ty + 4).toFixed(1), 'text-anchor': 'middle', class: 'strong' }, point.server),
        ];
      }),
      s('text', { x: CENTER, y: CENTER - 4, 'text-anchor': 'middle', class: 'strong' }, 'Keys travel clockwise'),
      s('text', { x: CENTER, y: CENTER + 14, 'text-anchor': 'middle' }, 'to the next server mark'));

    setChildren(out,
      stats([
        { label: 'Servers', value: String(ring.servers.length), note: `${ring.points.length} marks on the ring` },
        { label: 'Busiest server', value: `${approx(load.mean ? load.max / load.mean : 0, 3)}× average`, tone: load.max / load.mean > 1.5 ? 'warn' : 'good' },
        { label: 'Spread of load', value: pct(load.cv, 0), note: 'standard deviation ÷ mean' },
      ]),
      plot(null, svg),
      h('div', null,
        h('p', { class: 'plot-title' }, 'Keys per server'),
        bars(ring.servers.map((server) => ({ label: `${server} (${pct(shares[server], 0)} of ring)`, value: counts[server], color: colorOf(server) })), { max: Math.max(...Object.values(counts), 1) }),
        h('div', { class: 'btn-row' }, ring.servers.map((server) => {
          const b = button(`Remove ${server}`, () => change('remove', server), 'small quiet');
          b.disabled = ring.servers.length <= 1;
          return b;
        }))),
      last
        ? note(`${last.action === 'add' ? 'Adding' : 'Removing'} ${last.name} moved ${last.ring} of ${last.total} keys (${pct(last.ring / last.total, 0)}) on the ring. With hash mod N the same change would have moved ${last.mod} (${pct(last.mod / last.total, 0)}). The unavoidable minimum is about ${approx(last.ideal, 3)}.`, last.ring < last.mod ? 'good' : '')
        : note('Add or remove a server to see how many keys change owner, compared with the hash mod N scheme.'),
    );
    addButton.disabled = ring.servers.length >= MAX_SERVERS;
  }

  seed(4);
  add(root, simLayout([
    h('div', { class: 'btn-row' }, addButton),
    slider({ label: 'Virtual nodes per server', min: 0, max: VNODE_STEPS.length - 1, value: state.vnodeIndex, format: (v) => String(VNODE_STEPS[v]), onInput: (v) => { state.vnodeIndex = v; ring.setVnodes(VNODE_STEPS[v]); last = null; render(); }, hint: 'More marks per server evens out the arcs each one owns.' }),
    slider({ label: 'Keys', min: 100, max: 2000, step: 100, value: state.keyCount, onInput: (v) => { state.keyCount = v; last = null; render(); } }),
    h('p', { class: 'hint' }, 'Each dot is a key, coloured by the server that owns it. Each mark on the circle is a server, or one of its virtual nodes. Up to eight servers.'),
  ], out));
  render();
}
