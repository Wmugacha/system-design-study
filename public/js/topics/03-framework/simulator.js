// Topic 3 simulator: a mock-interview timer that walks through the four phases.

import { h, add, setChildren } from '../../core/dom.js';
import { createRng, randomSeed } from '../../core/rng.js';
import { segmented, button, note, simLayout, seriesColor } from '../../ui/widgets.js';
import { allocatePhases, phaseAt, formatClock, pickQuestion } from './logic.js';

export function mountInterviewTimer(root) {
  const rng = createRng(randomSeed());
  const state = { minutes: 45, question: pickQuestion(rng), elapsed: 0, running: false, startedAt: 0, base: 0 };
  let schedule = allocatePhases(state.minutes);
  let ticker = null;
  const out = h('div', { class: 'sim-out' });
  const controls = h('div', { class: 'btn-row' });

  const now = () => performance.now() / 1000;
  const elapsed = () => (state.running ? state.base + (now() - state.startedAt) : state.base);

  function setRunning(running) {
    if (running === state.running) return;
    if (running) { state.startedAt = now(); ticker = setInterval(render, 250); }
    else { state.base = elapsed(); clearInterval(ticker); ticker = null; }
    state.running = running;
    renderControls();
    render();
  }

  function reset() {
    setRunning(false);
    state.base = 0;
    schedule = allocatePhases(state.minutes);
    renderControls();
    render();
  }

  function renderControls() {
    const where = phaseAt(elapsed(), schedule);
    setChildren(controls,
      button(state.running ? 'Pause' : (state.base > 0 ? 'Resume' : 'Start the clock'), () => setRunning(!state.running), 'primary'),
      button('Skip to next phase', () => {
        const current = phaseAt(elapsed(), schedule);
        if (current.finished) return;
        state.base = schedule[current.index].endMinute * 60;
        state.startedAt = now();
        renderControls();
        render();
      }, where.finished ? 'quiet' : ''),
      button('Reset', reset, 'quiet'));
  }

  function render() {
    const seconds = elapsed();
    const where = phaseAt(seconds, schedule);
    if (where.finished && state.running) { setRunning(false); return; }
    const phase = schedule[where.index];
    const total = schedule.at(-1).endMinute;

    const track = h('div', { style: { display: 'flex', gap: '2px', height: '1.1rem' }, role: 'img', 'aria-label': `Phase ${where.index + 1} of ${schedule.length}` },
      schedule.map((p, i) => {
        const done = seconds >= p.endMinute * 60 ? 1 : seconds <= p.startMinute * 60 ? 0 : (seconds - p.startMinute * 60) / (p.minutes * 60);
        return h('div', { title: `${p.title}: ${p.minutes} min`, style: { flex: `${p.minutes} 0 0`, border: '1.5px solid var(--ink)', borderRadius: '2px', background: 'var(--sheet)', overflow: 'hidden' } },
          h('div', { style: { width: `${done * 100}%`, height: '100%', background: seriesColor(i) } }));
      }));

    setChildren(out,
      h('div', { class: 'plot plain' },
        h('p', { class: 'hint', style: { margin: '0 0 .2rem' } }, 'Your question'),
        h('p', { style: { fontSize: '1.5rem', fontWeight: '600', margin: '0 0 1rem', lineHeight: '1.15' } }, state.question),
        track,
        h('div', { style: { display: 'flex', gap: '2px', marginTop: '.25rem' } }, schedule.map((p, i) =>
          h('div', { class: 'hint', style: { flex: `${p.minutes} 0 0`, fontWeight: i === where.index && !where.finished ? '600' : '500', color: i === where.index && !where.finished ? 'var(--ink)' : null } }, `${p.minutes} min`)))),
      where.finished
        ? note('Time is up. Before you look anything up, write down the two weakest parts of your design and what you would ask if you could start again.', 'good')
        : h('div', null,
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '.3rem 1.5rem' } },
            h('h3', { style: { fontSize: '1.35rem' } }, `Phase ${where.index + 1} of ${schedule.length}: ${phase.title}`),
            h('div', { role: 'timer', style: { fontSize: '1.35rem', fontWeight: '600', fontVariantNumeric: 'tabular-nums', color: 'var(--accent)' } }, `${formatClock(where.secondsLeftInPhase)} left in this phase`),
            h('div', { class: 'hint' }, `${formatClock(where.secondsLeftTotal)} of ${total}:00 left overall`)),
          h('p', { class: 'block-blurb', style: { margin: '.5rem 0 .8rem' } }, phase.aim),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(15rem, 1fr))', gap: '1rem 2rem' } },
            h('div', null, h('h4', null, 'Do'), h('ul', { class: 'plain-list' }, phase.doThis.map((item) => h('li', null, item)))),
            h('div', null, h('h4', null, 'Avoid'), h('ul', { class: 'plain-list' }, phase.avoid.map((item) => h('li', null, item)))))),
    );
  }

  add(root, simLayout([
    segmented({ label: 'Interview length', value: String(state.minutes), options: [['30', '30 min'], ['45', '45 min'], ['60', '60 min']], onChange: (v) => { state.minutes = Number(v); reset(); } }),
    h('div', { class: 'btn-row' }, button('Give me another question', () => { state.question = pickQuestion(rng, state.question); render(); })),
    controls,
    h('p', { class: 'hint' }, 'Talk out loud and sketch on paper as you would in the real thing. The clock only tells you when to move on.'),
  ], out));
  renderControls();
  render();
  return () => clearInterval(ticker);
}
