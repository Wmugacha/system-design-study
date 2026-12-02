// Quiz tab: multiple choice (auto-marked) and short answer (self-marked
// against a model answer).

import { h, uid, add, setChildren } from '../core/dom.js';
import { prepareQuestion, scoreMcq } from '../core/quiz.js';
import { createRng, randomSeed } from '../core/rng.js';
import { chip } from './widgets.js';

const RATINGS = [['got', 'Got it'], ['partial', 'Partly'], ['missed', 'Missed it']];

function multipleChoice(topic, store) {
  const section = h('section', { class: 'block' });
  let prepared;
  let selections;
  let score;

  function fresh() {
    const rng = createRng(randomSeed());
    prepared = topic.quiz.mcq.map((question) => prepareQuestion(question, rng));
    selections = {};
    score = null;
    draw();
  }

  function draw() {
    const saved = store.getTopic(topic.id).quiz;
    const questions = prepared.map((question, number) => {
      const name = uid('q');
      const outcome = score?.results[question.id];
      return h('fieldset', { class: 'q' },
        h('legend', null, h('span', { class: 'q-n' }, `${number + 1}.`), question.q),
        question.options.map((option, index) => {
          const isCorrect = outcome && index === outcome.correctIndex;
          const isWrongPick = outcome && outcome.selected === index && !outcome.isCorrect;
          return h('label', { class: `opt ${isCorrect ? 'correct' : ''} ${isWrongPick ? 'wrong' : ''}`.trim() },
            h('input', {
              type: 'radio', name, checked: selections[question.id] === index, disabled: Boolean(score),
              onchange: () => { selections[question.id] = index; },
            }),
            h('span', null, option),
            isCorrect && h('span', { class: 'opt-mark' }, 'Correct answer'),
            isWrongPick && h('span', { class: 'opt-mark' }, 'Your answer'));
        }),
        outcome && h('p', { class: 'why' }, outcome.selected === null ? 'Not answered. ' : '', question.why));
    });

    setChildren(section, 
      h('div', { class: 'block-head' },
        h('h2', null, 'Multiple choice'),
        saved ? chip(`Best ${saved.best} of ${saved.bestTotal}, ${saved.attempts} attempt${saved.attempts === 1 ? '' : 's'}`, saved.best === saved.bestTotal ? 'good' : '') : chip('Not attempted yet')),
      questions,
      score && h('p', { class: 'score', role: 'status' }, `You scored ${score.correct} of ${score.total}.`),
      h('div', { class: 'btn-row' },
        !score && h('button', {
          type: 'button', class: 'btn primary',
          onclick: () => {
            score = scoreMcq(prepared, selections);
            store.recordQuiz(topic.id, score.correct, score.total);
            draw();
            section.querySelector('.score')?.scrollIntoView({ block: 'center' });
          },
        }, 'Check answers'),
        score && h('button', { type: 'button', class: 'btn primary', onclick: () => { fresh(); section.scrollIntoView(); } }, 'Try again, reshuffled')),
    );
  }

  fresh();
  return section;
}

function shortAnswer(topic, question, number, store) {
  const card = h('div', { class: 'q' });
  const id = uid('short');
  let revealed = false;
  let draft = '';

  function draw() {
    const rating = store.getTopic(topic.id).short[question.id];
    const groupName = uid('rate');
    const textarea = h('textarea', { id, placeholder: 'Write your answer before you look at the model answer.', oninput: () => { draft = textarea.value; } });
    textarea.value = draft;
    setChildren(card, 
      h('label', { class: 'q-text', for: id, style: { display: 'block' } }, h('span', { class: 'q-n' }, `${number}.`), question.q),
      textarea,
      !revealed && h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn', onclick: () => { revealed = true; draw(); } }, 'Show model answer'),
        rating && chip(`Last time: ${RATINGS.find(([value]) => value === rating)[1].toLowerCase()}`, rating === 'got' ? 'good' : '')),
      revealed && h('div', { class: 'model' },
        h('h4', null, 'Model answer'),
        h('p', null, question.model),
        h('h4', null, 'A full answer mentions'),
        h('ul', null, question.points.map((point) => h('li', null, point))),
        h('fieldset', { class: 'field', style: { marginBottom: '0' } },
          h('legend', null, 'How did your answer compare?'),
          h('div', { class: 'seg' }, RATINGS.map(([value, label]) =>
            h('label', null,
              h('input', { type: 'radio', name: groupName, checked: rating === value, onchange: () => { store.rateShort(topic.id, question.id, value); } }),
              h('span', null, label)))))),
    );
  }

  draw();
  return card;
}

export function renderQuiz(body, topic, { store }) {
  add(body, 
    multipleChoice(topic, store),
    h('section', { class: 'block' },
      h('div', { class: 'block-head' }, h('h2', null, 'Short answer')),
      h('p', { class: 'block-blurb' }, 'Answer in a few sentences, as you would out loud in an interview, then compare with the model answer and mark yourself honestly.'),
      topic.quiz.short.map((question, index) => shortAnswer(topic, question, index + 1, store))),
  );
  return null;
}
