// Topic page: header, section tabs, and the Concepts and Simulator tabs.
// Drills, quiz and prompts each have their own module.

import { h, add, setChildren } from '../core/dom.js';
import { TABS, topicHash } from '../core/router.js';
import { note } from './widgets.js';
import { renderDrills } from './drills.js';
import { renderQuiz } from './quiz.js';
import { renderPrompts } from './prompts.js';

function renderConcepts(body, topic, hasSimulator) {
  add(body, 
    h('article', { class: 'prose' }, topic.concepts.map((section) => [
      h('h2', null, section.title),
      h('div', { html: section.html }),
    ])),
    h('aside', { class: 'takeaways' },
      h('h2', null, 'What to remember'),
      h('ul', null, topic.takeaways.map((item) => h('li', { html: item })))),
    h('p', { class: 'next-step' },
      hasSimulator
        ? h('a', { class: 'btn primary', href: topicHash(topic.id, 'simulator') }, 'Try the simulator')
        : h('a', { class: 'btn primary', href: topicHash(topic.id, 'drills') }, 'Go to the drills')),
  );
  return null;
}

function renderSimulators(body, topic) {
  const cleanups = [];
  for (const sim of topic.simulators) {
    const stage = h('div');
    add(body, h('section', { class: 'block' },
      h('div', { class: 'block-head' }, h('h2', null, sim.title)),
      h('p', { class: 'block-blurb' }, sim.blurb),
      stage));
    try {
      const cleanup = sim.mount(stage);
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    } catch (error) {
      console.error(error);
      setChildren(stage, note(`This simulator could not start: ${error.message}`, 'bad'));
    }
  }
  return () => cleanups.forEach((fn) => fn());
}

export function renderTopic(main, topic, requestedTab, ctx) {
  const hasSimulator = topic.simulators.length > 0;
  const tabs = TABS.filter((tab) => tab.id !== 'simulator' || hasSimulator);
  const tab = tabs.some((t) => t.id === requestedTab) ? requestedTab : 'concepts';
  const counts = {
    simulator: topic.simulators.length > 1 ? topic.simulators.length : null,
    drills: topic.drills.length,
    quiz: topic.quiz.mcq.length + topic.quiz.short.length,
    prompts: topic.prompts.length,
  };

  const index = ctx.topics.indexOf(topic);
  const previous = ctx.topics[index - 1];
  const next = ctx.topics[index + 1];
  const body = h('div', { class: 'tab-body' });

  setChildren(main, h('div', { class: 'page' },
    h('header', { class: 'topic-head' },
      h('div', { class: 'topic-num', 'aria-hidden': 'true' }, topic.number),
      h('div', null,
        h('h1', null, h('span', { class: 'visually-hidden' }, `Topic ${topic.number}: `), topic.title),
        h('p', { class: 'topic-tag' }, topic.tagline))),
    h('nav', { class: 'tabs', 'aria-label': 'Sections of this topic' }, tabs.map((t) =>
      h('a', { class: 'tab', href: topicHash(topic.id, t.id), 'aria-current': t.id === tab ? 'page' : null },
        t.label,
        counts[t.id] != null && h('span', { class: 'tab-count' }, counts[t.id])))),
    body,
    h('div', { class: 'btn-row', style: { marginTop: '3rem', justifyContent: 'space-between' } },
      previous ? h('a', { class: 'btn small quiet', href: topicHash(previous.id) }, `Previous: ${previous.short ?? previous.title}`) : h('span'),
      next ? h('a', { class: 'btn small quiet', href: topicHash(next.id) }, `Next: ${next.short ?? next.title}`) : h('span')),
  ));

  switch (tab) {
    case 'simulator': return renderSimulators(body, topic);
    case 'drills': return renderDrills(body, topic, ctx);
    case 'quiz': return renderQuiz(body, topic, ctx);
    case 'prompts': return renderPrompts(body, topic, ctx);
    default: return renderConcepts(body, topic, hasSimulator);
  }
}
