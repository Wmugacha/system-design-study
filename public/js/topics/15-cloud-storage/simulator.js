// Topic 15 simulators: block-level sync with deduplication, and sync conflicts.

import { h, add, setChildren } from '../../core/dom.js';
import { exact, pct } from '../../core/format.js';
import { slider, segmented, button, stats, note, table, plot, simLayout, chip } from '../../ui/widgets.js';
import { BlockStore, CHUNKERS, SyncServer } from './logic.js';

const SAMPLE = 'A file sync service splits every file into blocks and stores each block once. '
  + 'When you edit a document, only the blocks that changed are uploaded again, which saves bandwidth. '
  + 'Other devices download just those blocks and rebuild the file locally. '
  + 'Old versions stay cheap because they share most of their blocks with newer ones. '
  + 'Identical blocks from different files are also stored only once.';

/* ---------- Block sync ---------- */

export function mountBlockSync(root) {
  const state = { mode: 'fixed', size: 24 };
  let store;
  let history;
  let last;
  const out = h('div', { class: 'sim-out' });
  const textarea = h('textarea', { rows: '7', 'aria-label': 'File contents', spellcheck: 'false' });
  textarea.value = SAMPLE;

  function save(what) {
    last = store.saveVersion('notes.txt', CHUNKERS[state.mode].split(textarea.value, state.size));
    history.unshift({ ...last, what });
    history = history.slice(0, 6);
  }

  function reset(text = textarea.value) {
    textarea.value = text;
    store = new BlockStore();
    history = [];
    save('first upload');
  }

  function render() {
    const share = last.totalBytes ? last.uploadedBytes / last.totalBytes : 0;
    setChildren(out,
      stats([
        { label: 'Uploaded for this save', value: `${exact(last.uploadedBytes)} bytes`, tone: share < 0.5 ? 'good' : 'warn', note: `${pct(share, 0)} of the ${exact(last.totalBytes)}-byte file` },
        { label: 'Blocks reused', value: `${last.reusedBlocks} of ${last.blocks.length}` },
        { label: 'Versions kept', value: String(store.versionCount('notes.txt')) },
        { label: 'Stored on the server', value: `${exact(store.physicalBytes)} bytes`, note: `${exact(store.logicalBytes)} if every version were stored whole` },
      ]),
      plot(`Version ${last.version}, block by block`,
        h('div', { class: 'cells wrap' }, last.blocks.map((block, i) => h('span', {
          class: `cell ${block.uploaded ? 'queued' : 'hit'}`, style: { width: `${Math.max(14, block.size * 3)}px` },
          title: `Block ${i + 1}: ${block.size} bytes, ${block.uploaded ? 'uploaded' : 'already stored'}`,
        }, block.size))),
        h('ul', { class: 'legend', style: { marginTop: '.6rem' } },
          h('li', null, h('span', { class: 'cell hit' }), 'already on the server, not sent'),
          h('li', null, h('span', { class: 'cell queued' }), 'new or changed, uploaded'))),
      table(['Version', 'Edit', 'Uploaded', 'Of'], history.map((entry) => [`v${entry.version}`, entry.what, `${exact(entry.uploadedBytes)} bytes`, `${exact(entry.totalBytes)} bytes`]), { numeric: [2, 3] }),
      note(state.mode === 'fixed'
        ? 'Fixed-size blocks are cut at set positions. Change a word without changing the length and one block differs. Insert even one character near the start and every later boundary shifts, so almost every block looks new. Try "Insert at the start", then switch to content-defined blocks and do the same.'
        : 'Content-defined blocks end where the content itself says so, not at fixed positions. After an insertion the boundaries downstream fall in the same places as before, so only the blocks around the edit are uploaded.'),
    );
  }

  function edit(what, change) {
    textarea.value = change(textarea.value);
    save(what);
    render();
  }

  reset();
  add(root, simLayout([
    segmented({ label: 'How the file is cut into blocks', value: state.mode, options: [['fixed', 'Fixed size'], ['content', 'Content-defined']], onChange: (v) => { state.mode = v; reset(SAMPLE); render(); } }),
    slider({ label: 'Block size', min: 8, max: 64, step: 4, value: state.size, format: (v) => `about ${v} bytes`, onInput: (v) => { state.size = v; reset(SAMPLE); render(); } }),
    h('div', { class: 'field' }, h('label', null, 'The file (edit it freely)'), textarea),
    h('div', { class: 'btn-row' }, button('Save a new version', () => { save('your edit'); render(); }, 'primary')),
    h('div', { class: 'btn-row' },
      button('Insert at the start', () => edit('inserted a word at the start', (text) => `Note: ${text}`), 'small'),
      button('Change a word', () => edit('replaced a word with one of the same length', (text) => (text.includes('bandwidth') ? text.replace('bandwidth', 'broadband') : text.replace('broadband', 'bandwidth'))), 'small'),
      button('Append a sentence', () => edit('appended a sentence', (text) => `${text} Sharing a file adds a pointer, not a copy.`), 'small')),
    h('div', { class: 'btn-row' }, button('Start again', () => { reset(SAMPLE); render(); }, 'small quiet')),
  ], out));
  render();
}

/* ---------- Conflicts ---------- */

export function mountConflict(root) {
  let server;
  let clients;
  let log;
  let edits;
  const out = h('div', { class: 'sim-out' });

  function reset() {
    server = new SyncServer('Agenda: budget');
    clients = { Laptop: { base: 1, content: server.content, dirty: false }, Phone: { base: 1, content: server.content, dirty: false } };
    log = ['Both devices hold version 1.'];
    edits = 0;
  }
  const say = (line) => { log.push(line); if (log.length > 8) log.shift(); };

  function editOffline(name) {
    edits += 1;
    const client = clients[name];
    client.content = `${client.content}, ${name.toLowerCase()} item ${edits}`;
    client.dirty = true;
    say(`${name} edited the file while offline (still based on version ${client.base}).`);
  }

  function sync(name) {
    const client = clients[name];
    if (!client.dirty) {
      const behind = client.base < server.version;
      client.base = server.version;
      client.content = server.content;
      say(behind ? `${name} had no changes of its own and downloaded version ${server.version}.` : `${name} is already up to date.`);
      return;
    }
    const result = server.commit(name, client.base, client.content);
    if (result.ok) {
      client.base = result.version;
      client.dirty = false;
      say(`${name} synced first: the server accepted its change as version ${result.version}.`);
    } else {
      say(`${name} synced second: CONFLICT. Its change was based on version ${client.base} but the server is at ${result.serverVersion}. Saved as "${result.conflictCopy}".`);
      client.base = server.version;
      client.content = server.content;
      client.dirty = false;
    }
  }

  function render() {
    setChildren(out,
      plot('Server',
        h('div', { class: 'nodes' },
          h('div', { class: 'node accent', style: { minWidth: '14rem' } },
            h('span', { class: 'node-name' }, `Version ${server.version}`),
            h('span', { class: 'node-meta' }, server.content)),
          server.conflictCopies.map((copy) => h('div', { class: 'node warn', style: { minWidth: '14rem' } },
            h('span', { class: 'node-name' }, 'Conflicted copy'),
            h('span', { class: 'node-meta' }, copy.content))))),
      plot('Devices',
        h('div', { class: 'nodes' }, Object.entries(clients).map(([name, client]) => h('div', { class: `node ${client.dirty ? 'warn' : client.base === server.version ? 'good' : ''}`.trim(), style: { minWidth: '14rem' } },
          h('span', { class: 'node-name' }, name),
          h('span', { class: 'node-meta' }, `based on version ${client.base}${client.dirty ? ', unsynced changes' : client.base < server.version ? ', out of date' : ', in sync'}`),
          h('span', { class: 'node-meta' }, client.content),
          h('span', { style: { display: 'flex', gap: '.3rem', marginTop: '.4rem' } },
            button('Edit offline', () => { editOffline(name); render(); }, 'small'),
            button('Sync', () => { sync(name); render(); }, 'small quiet')))))),
      h('pre', { class: 'log', 'aria-live': 'polite' }, log.join('\n')),
      server.conflictCopies.length > 0
        ? note('The first change to reach the server became the new version. The later one was not merged and not discarded: it is kept beside the file so that a person can decide what to do with it.', 'warn')
        : note('Edit on both devices before either syncs, then sync them one after the other.'),
    );
  }

  reset();
  add(root, simLayout([
    h('p', { class: 'block-blurb', style: { marginBottom: '.8rem' } }, 'Two devices share one file. Each remembers which server version its copy is based on.'),
    h('div', { class: 'btn-row' },
      button('Show me a conflict', () => { reset(); editOffline('Laptop'); editOffline('Phone'); sync('Laptop'); sync('Phone'); render(); }, 'primary'),
      button('Start again', () => { reset(); render(); }, 'quiet')),
    chip('First writer wins'),
  ], out));
  render();
}
