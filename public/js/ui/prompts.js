// Design prompts tab: open-ended questions, a place for your notes, and a
// checklist to compare your design against once you have committed to one.

import { h, uid, add, setChildren } from '../core/dom.js';
import { chip } from './widgets.js';

function promptCard(topic, prompt, store, flushers) {
  const card = h('section', { class: 'block' });
  const notesId = uid('notes');
  let timer = null;
  let pending = null;

  const saved = () => store.getTopic(topic.id).prompts[prompt.id] ?? { notes: '', checked: [], revealed: false };

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (pending !== null) { store.savePrompt(topic.id, prompt.id, { notes: pending }); pending = null; }
  }
  flushers.push(flush);

  function draw() {
    const state = saved();
    const status = h('span', { class: 'saved', role: 'status' }, state.notes ? 'Notes saved in this browser.' : '');
    const textarea = h('textarea', {
      id: notesId, rows: '8',
      placeholder: 'Sketch your design here: requirements you would confirm, rough numbers, components, data model, the two or three hardest problems and how you would handle them.',
      oninput: () => {
        pending = textarea.value;
        status.textContent = 'Saving…';
        clearTimeout(timer);
        timer = setTimeout(() => { flush(); status.textContent = 'Notes saved in this browser.'; }, 500);
      },
      onblur: flush,
    });
    textarea.value = pending ?? state.notes;

    const total = prompt.checklist.length;
    const coverage = chip('Not reviewed yet');
    const showCoverage = (covered) => {
      coverage.textContent = `${covered} of ${total} points covered`;
      coverage.className = `chip ${covered === total ? 'good' : 'accent'}`;
    };
    if (state.revealed) showCoverage(state.checked.length);

    setChildren(card, 
      h('div', { class: 'block-head' },
        h('h2', null, prompt.title),
        coverage),
      h('div', { class: 'brief', html: prompt.brief }),
      h('label', { for: notesId, class: 'visually-hidden' }, `Your design notes for: ${prompt.title}`),
      textarea,
      h('div', { class: 'btn-row' },
        !state.revealed && h('button', {
          type: 'button', class: 'btn primary',
          onclick: () => { flush(); store.savePrompt(topic.id, prompt.id, { revealed: true }); draw(); },
        }, 'Compare with the checklist'),
        status),
      state.revealed && h('div', null,
        h('h4', null, 'Tick what your design covered'),
        h('ul', { class: 'checklist' }, prompt.checklist.map((item, index) =>
          h('li', null, h('label', null,
            h('input', {
              type: 'checkbox', checked: state.checked.includes(index),
              onchange: (event) => {
                const current = new Set(saved().checked);
                if (event.target.checked) current.add(index); else current.delete(index);
                flush();
                store.savePrompt(topic.id, prompt.id, { checked: [...current].sort((a, b) => a - b) });
                showCoverage(current.size);
              },
            }),
            h('span', null, item))))),
        h('p', { class: 'hint', style: { marginTop: '.8rem' } }, 'Anything left unticked is what to add when you redo this prompt.')),
    );
  }

  draw();
  return card;
}

export function renderPrompts(body, topic, { store }) {
  const flushers = [];
  add(body, 
    h('p', { class: 'lede' },
      'There is no single right design. Give yourself 30 to 45 minutes per prompt, write down a design you would defend, and only then open the checklist.'),
    topic.prompts.map((prompt) => promptCard(topic, prompt, store, flushers)),
  );
  return () => flushers.forEach((flush) => flush());
}
