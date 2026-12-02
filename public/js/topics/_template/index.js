// Template topic. `npm run new-topic -- <slug> "<Title>"` copies this folder,
// fills in the id, number and title, and registers the new topic.
// The shape of a topic is documented in public/js/core/schema.js.

import { approx, compact } from '../../core/format.js';
import { perSecond } from './logic.js';
import { mountExample } from './simulator.js';

const concepts = [
  {
    title: 'First idea',
    html: `
      <p>Explain the idea in a paragraph or two. HTML is allowed: <strong>bold</strong>, lists and tables all pick up the site's styles.</p>`,
  },
];

const takeaways = [
  'One sentence the reader should remember.',
];

const drills = [
  {
    id: 'example-drill',
    title: 'Example drill',
    // Use rng for every random choice so that the drill is reproducible in tests.
    generate(rng) {
      const perDay = rng.pick([1e6, 10e6, 50e6, 100e6, 500e6, 1e9]);
      const rate = perSecond(perDay);
      return {
        scenario: `A service receives <strong>${compact(perDay)}</strong> requests a day, spread evenly.`,
        parts: [
          { id: 'rate', label: 'Average request rate', unit: 'per second', answer: rate },
        ],
        solution: [
          `${compact(perDay)} ÷ 86,400 seconds ≈ <strong>${approx(rate)} per second</strong>.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'example-question',
      q: 'Which option is correct?',
      options: ['The correct option', 'A plausible wrong option', 'Another wrong option', 'A third wrong option'],
      answer: 0, // index of the correct option; options are shuffled when shown
      why: 'Explain why the correct option is right.',
    },
  ],
  short: [
    {
      id: 'example-short',
      q: 'A question to answer in a few sentences.',
      model: 'A model answer to compare against.',
      points: ['A point a full answer mentions', 'Another point'],
    },
  ],
};

const prompts = [
  {
    id: 'example-prompt-one',
    title: 'First design prompt',
    brief: '<p>Describe the system to design and its constraints.</p>',
    checklist: ['First thing a good answer covers', 'Second thing', 'Third thing', 'Fourth thing'],
  },
  {
    id: 'example-prompt-two',
    title: 'Second design prompt',
    brief: '<p>A variation that stresses a different part of the design.</p>',
    checklist: ['First thing a good answer covers', 'Second thing', 'Third thing', 'Fourth thing'],
  },
];

export default {
  id: 'template-topic',
  number: 99,
  title: 'Template topic',
  short: 'Template topic',
  tagline: 'One line that says what this topic is about.',
  concepts,
  takeaways,
  simulators: [
    { id: 'example', title: 'Example simulator', blurb: 'Say what the reader can do here and what to look for.', mount: mountExample },
  ],
  drills,
  quiz,
  prompts,
};
