// Topic 6 simulators: a quorum lab and a vector clock lab.

import { h, add, setChildren } from '../../core/dom.js';
import { createRng, randomSeed } from '../../core/rng.js';
import { pct } from '../../core/format.js';
import { slider, toggle, button, stats, note, plot, chip, simLayout } from '../../ui/widgets.js';
import { QuorumCluster, quorumProfile, staleReadRate, staleProbability, VersionedValue, vcCompare, vcToString } from './logic.js';

/* ---------- Quorum lab ---------- */

export function mountQuorum(root) {
  const rng = createRng(randomSeed());
  const state = { n: 3, w: 2, r: 2, repair: false };
  let cluster;
  let log;
  let lastAcks = [];
  let lastRead = [];
  let measured = null;
  const out = h('div', { class: 'sim-out' });
  let wSlider;
  let rSlider;

  function reset() {
    cluster = new QuorumCluster({ n: state.n, rng });
    cluster.put('v1', state.n);
    log = ['Cluster started. Every replica holds version 1.'];
    lastAcks = [];
    lastRead = [];
    measured = null;
  }

  function say(line) { log.push(line); if (log.length > 9) log.shift(); }

  function render() {
    const profile = quorumProfile(state.n, state.w, state.r);
    setChildren(out,
      stats([
        { label: `W + R ${profile.strong ? '>' : '≤'} N`, value: profile.strong ? 'Strong' : 'Eventual', tone: profile.strong ? 'good' : 'warn',
          note: profile.strong ? `read and write sets share at least ${profile.overlap}` : 'a read can miss the latest write' },
        { label: 'Writes survive', value: `${profile.writeTolerance} down` },
        { label: 'Reads survive', value: `${profile.readTolerance} down` },
        { label: 'Replication in flight', value: String(cluster.pending.length), note: 'messages not yet applied' },
      ]),
      plot('Replicas. Click one to take it down or bring it back.',
        h('div', { class: 'nodes' }, cluster.replicas.map((replica) => {
          const current = replica.version === cluster.committed;
          return h('button', {
            type: 'button', class: `node ${replica.up ? (current ? 'good' : 'warn') : 'down'}`,
            'aria-pressed': String(!replica.up),
            onclick: () => { cluster.setUp(replica.id, !replica.up); say(`${replica.id} is now ${replica.up ? 'up' : 'down'}.`); render(); },
          },
          h('span', { class: 'node-name' }, replica.id),
          h('span', { class: 'node-meta' }, `version ${replica.version}${current ? '' : ' (behind)'}`),
          h('span', { class: 'node-meta' }, replica.up ? 'up' : 'down'),
          h('span', { class: 'node-meta' }, [lastAcks.includes(replica.id) && 'acked last write', lastRead.includes(replica.id) && 'answered last read'].filter(Boolean).join(', ') || ' '));
        }))),
      h('pre', { class: 'log', 'aria-live': 'polite' }, log.join('\n')),
      measured && note(`Reading straight after a write, before replication catches up: ${pct(measured.rate, 0)} of ${measured.trials} reads returned old data. Theory predicts ${pct(measured.theory, 0)}.`, measured.theory === 0 ? 'good' : 'warn'),
    );
  }

  function clampQuorums() {
    state.w = Math.min(state.w, state.n);
    state.r = Math.min(state.r, state.n);
    wSlider.set(state.w);
    rSlider.set(state.r);
  }

  wSlider = slider({ label: 'W: acknowledgements a write waits for', min: 1, max: 7, value: state.w, onInput: (v) => { state.w = v; clampQuorums(); measured = null; render(); } });
  rSlider = slider({ label: 'R: replicas a read consults', min: 1, max: 7, value: state.r, onInput: (v) => { state.r = v; clampQuorums(); measured = null; render(); } });

  reset();
  add(root, simLayout([
    slider({ label: 'N: replicas of each key', min: 3, max: 7, value: state.n, onInput: (v) => { state.n = v; clampQuorums(); reset(); render(); } }),
    wSlider,
    rSlider,
    h('div', { class: 'btn-row' },
      button('Write a new value', () => {
        const result = cluster.put(`v${cluster.committed + 1}`, state.w);
        lastAcks = result.acks;
        say(result.ok ? `Write of version ${result.version} acknowledged by ${result.acks.join(', ')}.` : `Write failed: ${result.reason}.`);
        render();
      }, 'primary'),
      button('Read', () => {
        const result = cluster.get(state.r, { repair: state.repair });
        lastRead = result.contacted;
        say(result.ok
          ? `Read asked ${result.contacted.join(', ')} and returned version ${result.version}${result.stale ? `: STALE, latest is ${result.latest}` : ': up to date'}${result.repaired ? `; repaired ${result.repaired}` : ''}.`
          : `Read failed: ${result.reason}.`);
        render();
      })),
    h('div', { class: 'btn-row' },
      button('Let replication catch up', () => { say(`Delivered ${cluster.deliver()} replication message(s).`); render(); }, 'small'),
      button('Measure stale reads', () => {
        measured = { trials: 500, rate: staleReadRate({ n: state.n, w: state.w, r: state.r, trials: 500, rng }), theory: staleProbability(state.n, state.w, state.r) };
        render();
      }, 'small')),
    toggle({ label: 'Read repair', checked: state.repair, onChange: (v) => { state.repair = v; }, hint: 'A read updates any replica it finds behind.' }),
  ], out));
  render();
}

/* ---------- Vector clock lab ---------- */

const SERVERS = ['Sx', 'Sy', 'Sz'];

export function mountClocks(root) {
  let store;
  let contexts;
  let counter;
  let log;
  const out = h('div', { class: 'sim-out' });

  function reset() {
    store = new VersionedValue();
    contexts = { A: {}, B: {} };
    counter = 0;
    log = ['Empty store. Clients A and B have seen nothing yet.'];
  }
  const say = (line) => { log.push(line); if (log.length > 9) log.shift(); };

  function write(client, server) {
    counter += 1;
    const value = `D${counter}`;
    const { clock, siblings } = store.write(contexts[client], server, value);
    contexts[client] = clock;
    say(`Client ${client} wrote ${value} through ${server}: clock ${vcToString(clock)}${siblings > 1 ? `. Now ${siblings} versions that do not descend from each other` : ''}.`);
  }

  function read(client) {
    const { versions, context } = store.read();
    contexts[client] = context;
    say(versions.length === 0 ? `Client ${client} read: nothing stored.`
      : `Client ${client} read ${versions.map((v) => v.value).join(' and ')}; its next write will carry ${vcToString(context)}.`);
  }

  function render() {
    const { versions } = store.read();
    const conflict = versions.length > 1;
    setChildren(out,
      plot('Versions held by the store',
        versions.length === 0
          ? h('p', { class: 'hint' }, 'Nothing written yet.')
          : h('div', { class: 'nodes' }, versions.map((version) => h('div', { class: `node ${conflict ? 'warn' : 'good'}` },
            h('span', { class: 'node-name' }, version.value),
            h('span', { class: 'node-meta mono' }, vcToString(version.clock))))),
        conflict && h('p', { class: 'hint', style: { marginTop: '.6rem' } },
          `${versions[0].value} and ${versions[1].value} are ${vcCompare(versions[0].clock, versions[1].clock)}: neither clock descends from the other, so the store keeps both and a client must reconcile them.`)),
      h('div', { class: 'chips' },
        h('span', { class: 'hint' }, 'What each client last saw:'),
        chip(`A ${vcToString(contexts.A)}`), chip(`B ${vcToString(contexts.B)}`)),
      h('pre', { class: 'log', 'aria-live': 'polite' }, log.join('\n')),
      note(conflict
        ? 'To resolve: have one client read (it receives both versions and a merged clock), then write. The new version descends from both and replaces them.'
        : 'A write replaces every version its clock descends from. To create a conflict, let B write without first reading what A wrote.', conflict ? 'warn' : ''),
    );
  }

  const act = (fn) => () => { fn(); render(); };
  const clientControls = (client) => h('fieldset', { class: 'field' },
    h('legend', null, `Client ${client}`),
    h('div', { class: 'btn-row', style: { margin: '.2rem 0 0' } },
      SERVERS.map((server) => button(`Write via ${server}`, act(() => write(client, server)), 'small')),
      button('Read', act(() => read(client)), 'small quiet')));

  reset();
  add(root, simLayout([
    clientControls('A'),
    clientControls('B'),
    h('div', { class: 'btn-row' },
      button('Show me a conflict', act(() => {
        reset();
        write('A', 'Sx'); write('A', 'Sx'); read('B'); write('A', 'Sy'); write('B', 'Sz');
      }), 'primary'),
      button('Start again', act(reset), 'quiet')),
    h('p', { class: 'hint' }, 'Each write goes through one of three servers, which adds one to its own counter in the clock the client sent.'),
  ], out));
  render();
}
