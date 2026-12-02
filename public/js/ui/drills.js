// Drills tab: estimation exercises with fresh numbers on every attempt.

import { h, uid, add, setChildren } from '../core/dom.js';
import { createInstance, gradeInstance, DEFAULT_TOLERANCE } from '../core/drill.js';
import { randomSeed } from '../core/rng.js';
import { approx, pct } from '../core/format.js';
import { chip } from './widgets.js';

const VERDICT = {
  correct: 'Correct.',
  close: 'Right ballpark, but outside the tolerance.',
  off: 'More than a factor of two away.',
  invalid: 'That is not a number I can read.',
};

/** "1 servers" -> "1 server": singularise a plural unit when the answer is exactly one. */
function unitFor(part) {
  return part.answer === 1 && /[a-z]s$/.test(part.unit) ? part.unit.slice(0, -1) : part.unit;
}

function drillCard(topic, drill, store) {
  const card = h('section', { class: 'block' });
  let instance;
  let values;
  let result;
  let revealed;

  function fresh() {
    instance = createInstance(drill, randomSeed());
    values = {};
    result = null;
    revealed = false;
    draw();
  }

  function check() {
    if (result || revealed) return;
    result = gradeInstance(instance, values);
    store.recordDrill(topic.id, drill.id, result.allCorrect);
    draw();
  }

  function draw() {
    const saved = store.getTopic(topic.id).drills[drill.id];
    const locked = Boolean(result) || revealed;

    const parts = instance.parts.map((part) => {
      const id = uid('answer');
      const graded = result?.parts.find((p) => p.id === part.id);
      const input = h('input', {
        type: 'text', id, inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false',
        value: values[part.id] ?? '', disabled: locked,
        oninput: () => { values[part.id] = input.value; },
        onkeydown: (event) => { if (event.key === 'Enter') check(); },
      });
      const tolerance = part.tolerance ?? DEFAULT_TOLERANCE;
      return h('div', { class: 'part' },
        h('label', { for: id }, part.label),
        h('div', { class: 'part-input' }, input, h('span', { class: 'unit' }, part.unit)),
        graded && h('div', { class: `feedback ${graded.status}` },
          `${VERDICT[graded.status]} Worked answer: ${approx(part.answer)} ${unitFor(part)} (±${pct(tolerance, 0)} accepted).`),
        !graded && revealed && h('div', { class: 'feedback' }, `Worked answer: ${approx(part.answer)} ${unitFor(part)}.`));
    });

    setChildren(card, 
      h('div', { class: 'block-head' },
        h('h2', null, drill.title),
        saved ? chip(`Solved ${saved.correct} of ${saved.attempts} attempts`, saved.correct > 0 ? 'good' : '') : chip('Not attempted yet')),
      h('div', { class: 'drill-scenario', html: instance.scenario }),
      h('div', { class: 'parts' }, parts),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn primary', disabled: locked, onclick: check }, 'Check answers'),
        h('button', { type: 'button', class: 'btn', disabled: locked, onclick: () => { revealed = true; draw(); } }, 'Show worked solution'),
        h('button', { type: 'button', class: 'btn quiet', onclick: fresh }, 'New numbers')),
      locked && h('div', { class: 'solution' },
        h('h4', null, 'Worked solution'),
        h('ol', null, instance.solution.map((step) => h('li', { html: step })))),
    );
  }

  fresh();
  return card;
}

export function renderDrills(body, topic, { store }) {
  add(body, 
    h('p', { class: 'lede' },
      'The numbers change every time you ask for new ones. Answers within the stated tolerance count as correct, because the skill being practised is landing in the right neighbourhood quickly. You can type 4,500 or 4.5k, 1.2M, 3e9.'),
    topic.drills.map((drill) => drillCard(topic, drill, store)),
  );
  return null;
}
