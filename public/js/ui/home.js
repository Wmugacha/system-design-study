// Home page: where to continue, a progress ledger for all topics, and backup.

import { h, setChildren } from '../core/dom.js';
import { topicHash, TABS } from '../core/router.js';
import { summarizeAll } from '../core/progress.js';
import { pct } from '../core/format.js';

function fractionCell(done, total) {
  return h('td', { class: done === 0 ? 'zero' : null }, `${done} / ${total}`);
}

function nextStep(topics, summary, state) {
  const last = state.lastRoute;
  if (last?.id) {
    const topic = topics.find((t) => t.id === last.id);
    const tab = TABS.find((t) => t.id === last.tab);
    if (topic && tab) {
      return { text: `You were last on topic ${topic.number}, ${topic.title} (${tab.label.toLowerCase()}).`, href: topicHash(topic.id, tab.id), label: 'Continue there' };
    }
  }
  const first = topics.find((t) => summary.perTopic[t.id].overall < 0.999) ?? topics[0];
  return { text: `Start with topic ${first.number}, ${first.title}.`, href: topicHash(first.id), label: 'Open topic' };
}

export function renderHome(main, { topics, store, sync }) {
  const page = h('div', { class: 'page' });
  setChildren(main, page);
  let flash = '';

  function draw() {
    const state = store.getState();
    const summary = summarizeAll(topics, state);
    const step = nextStep(topics, summary, state);

    const rows = topics.map((topic) => {
      const s = summary.perTopic[topic.id];
      return h('tr', null,
        h('td', { class: 'n' }, topic.number),
        h('td', { class: 't' }, h('a', { href: topicHash(topic.id) }, topic.title)),
        fractionCell(s.mcq.best, s.mcq.total),
        h('td', { class: `hide-sm ${s.short.rated === 0 ? 'zero' : ''}`.trim() }, `${s.short.rated} / ${s.short.total}`),
        fractionCell(s.drills.solved, s.drills.total),
        h('td', { class: `hide-sm ${s.prompts.evaluated === 0 ? 'zero' : ''}`.trim() }, `${s.prompts.evaluated} / ${s.prompts.total}`),
        h('td', { class: 'm' },
          h('div', { class: 'meter', role: 'img', 'aria-label': `${pct(s.overall, 0)} complete` }, h('span', { style: { width: pct(s.overall, 0) } })),
          h('span', { class: 'ledger-pct' }, pct(s.overall, 0))));
    });

    const message = h('p', { class: 'saved', role: 'status' }, flash);
    flash = '';
    const fileInput = h('input', {
      type: 'file', accept: 'application/json,.json', class: 'visually-hidden', tabindex: '-1',
      onchange: async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
          store.importJson(await file.text());
          flash = 'Progress imported.';
          draw();
        } catch (error) {
          message.textContent = `Import failed. ${error.message}`;
        }
      },
    });

    setChildren(page, 
      h('header', { class: 'home-head' },
        h('h1', null, 'System design, from one server to planet scale'),
        h('p', { class: 'lede' }, 'Each topic has a short explanation, a simulator you can break, estimation drills with fresh numbers every time, a quiz, and open design prompts with a checklist to mark yourself against.')),
      h('div', { class: 'resume' },
        h('div', { class: 'resume-text' }, step.text),
        h('a', { class: 'btn primary', href: step.href }, step.label)),
      h('div', { class: 'table-scroll' },
        h('table', { class: 'ledger' },
          h('thead', null, h('tr', null,
            h('th', { scope: 'col' }, h('span', { class: 'visually-hidden' }, 'Number')),
            h('th', { scope: 'col' }, 'Topic'),
            h('th', { scope: 'col' }, 'Quiz best'),
            h('th', { scope: 'col', class: 'hide-sm' }, 'Short answers'),
            h('th', { scope: 'col' }, 'Drills solved'),
            h('th', { scope: 'col', class: 'hide-sm' }, 'Prompts reviewed'),
            h('th', { scope: 'col' }, 'Progress'))),
          h('tbody', null, rows))),
      h('section', { class: 'backup' },
        h('h2', null, 'Back up your progress'),
        h('p', { class: 'hint' }, synced()
          ? 'Progress is synced to your server, so every browser you sign in from sees the same progress. Export keeps a copy as a file. Import replaces progress on every device.'
          : 'Progress is saved in this browser only. Export it to a file to move it to another browser or keep a copy.'),
        h('div', { class: 'btn-row' },
          h('button', {
            type: 'button', class: 'btn small',
            onclick: () => {
              const url = URL.createObjectURL(new Blob([store.exportJson()], { type: 'application/json' }));
              const link = h('a', { href: url, download: 'system-design-progress.json' });
              document.body.append(link);
              link.click();
              link.remove();
              URL.revokeObjectURL(url);
              message.textContent = 'Exported system-design-progress.json.';
            },
          }, 'Export to file'),
          h('button', { type: 'button', class: 'btn small', onclick: () => fileInput.click() }, 'Import from file'),
          h('button', {
            type: 'button', class: 'btn small quiet',
            onclick: (event) => {
              const button = event.currentTarget;
              if (button.dataset.armed) { store.reset(); flash = 'All progress erased.'; draw(); return; }
              button.dataset.armed = '1';
              button.textContent = synced() ? 'Click again to erase all progress on every device' : 'Click again to erase all progress';
            },
          }, 'Reset progress'),
          fileInput),
        message),
    );
  }

  const synced = () => ['synced', 'syncing'].includes(sync?.getStatus().status);
  draw();
  // Redraw when progress arrives from another device or the sync status changes.
  const stopStore = store.subscribe((_, source) => { if (source === 'sync') draw(); });
  let lastSynced = synced();
  const stopStatus = sync?.onStatus(() => { if (synced() !== lastSynced) { lastSynced = synced(); draw(); } });
  return () => { stopStore(); stopStatus?.(); };
}
