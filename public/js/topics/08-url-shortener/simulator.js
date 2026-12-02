// Topic 8 simulators: a working shortener you can fill up, and a code-length calculator.

import { h, add, setChildren } from '../../core/dom.js';
import { createRng, randomSeed } from '../../core/rng.js';
import { approx, compact, exact, pct } from '../../core/format.js';
import { slider, segmented, button, stats, note, table, simLayout, chip } from '../../ui/widgets.js';
import { Shortener, codeSpace, minLength, yearsUntilFull, expectedCollisions, randomUrl, REDIRECTS, serverHits } from './logic.js';

/* ---------- Shortener ---------- */

export function mountShortener(root) {
  const rng = createRng(randomSeed());
  const state = { mode: 'hash', length: 2, status: '302' };
  let shortener;
  let recent;
  let message;
  const out = h('div', { class: 'sim-out' });
  const lengthField = h('div');

  function reset() {
    shortener = new Shortener({ mode: state.mode, length: state.length, firstId: 1 });
    recent = [];
    message = null;
  }

  function shorten(url) {
    const result = shortener.shorten(url);
    if (result.full) { message = { tone: 'bad', text: 'Every code of this length is taken. A real system would need longer codes well before this point.' }; return false; }
    recent.unshift({ url, ...result });
    recent = recent.slice(0, 7);
    return true;
  }

  function render() {
    const space = codeSpace(state.length);
    const hits = serverHits({ visitors: 1000, clicksEach: 3, status: Number(state.status) });
    setChildren(out,
      stats(state.mode === 'hash'
        ? [
          { label: 'URLs stored', value: exact(shortener.size), note: `of ${compact(space)} possible ${state.length}-character codes` },
          { label: 'Code space used', value: pct(shortener.size / space, 1), tone: shortener.size / space > 0.5 ? 'warn' : '' },
          { label: 'Collisions resolved', value: exact(shortener.collisions), tone: shortener.collisions > 0 ? 'warn' : 'good', note: 'each one cost an extra lookup' },
        ]
        : [
          { label: 'URLs stored', value: exact(shortener.size) },
          { label: 'Next ID', value: exact(shortener.nextId), note: 'codes grow longer as IDs grow' },
          { label: 'Collisions', value: '0', tone: 'good', note: 'impossible: every ID is unique' },
        ]),
      message && note(message.text, message.tone),
      recent.length === 0
        ? note('Shorten a URL, or add a batch of random ones to fill the code space.')
        : table(['Short code', 'Long URL', 'What happened'], recent.map((entry) => [
          h('span', { class: 'mono' }, entry.code),
          h('span', { class: 'mono', style: { wordBreak: 'break-all' } }, entry.url),
          entry.existing ? chip('already stored: same code returned') : entry.collisions > 0 ? chip(`${entry.collisions} collision${entry.collisions === 1 ? '' : 's'}, re-hashed`, 'warn') : chip('new', 'good'),
        ])),
      h('div', null,
        h('p', { class: 'plot-title' }, `Redirect with ${REDIRECTS[state.status].name}`),
        h('p', { class: 'hint', style: { marginBottom: '.5rem' } }, `${REDIRECTS[state.status].summary} If 1,000 people each click a link three times, the shortener receives ${exact(hits)} requests.`)),
    );
  }

  function rebuildLengthField() {
    setChildren(lengthField, state.mode === 'hash' && slider({
      label: 'Code length', min: 1, max: 6, value: state.length, format: (v) => `${v} characters`,
      onInput: (v) => { state.length = v; reset(); render(); }, hint: 'Kept short here so you can see collisions. Real services use 7 or more.',
    }));
  }

  const input = h('input', { type: 'text', value: 'https://en.wikipedia.org/wiki/Systems_design', 'aria-label': 'Long URL to shorten', onkeydown: (event) => { if (event.key === 'Enter') submit(); } });
  function submit() {
    const url = input.value.trim();
    if (!url) { message = { tone: 'warn', text: 'Type a URL first.' }; render(); return; }
    message = null;
    shorten(url);
    render();
  }

  reset();
  rebuildLengthField();
  add(root, simLayout([
    segmented({ label: 'How codes are made', value: state.mode, options: [['hash', 'Hash of the URL'], ['counter', 'ID in base 62']], onChange: (v) => { state.mode = v; reset(); rebuildLengthField(); render(); } }),
    lengthField,
    h('div', { class: 'field' }, h('label', null, 'Long URL'), input),
    h('div', { class: 'btn-row' },
      button('Shorten', submit, 'primary'),
      button('Add 200 random URLs', () => {
        message = null;
        for (let i = 0; i < 200; i += 1) if (!shorten(randomUrl(rng))) break;
        render();
      })),
    h('div', { class: 'btn-row' }, button('Empty the store', () => { reset(); render(); }, 'small quiet')),
    segmented({ label: 'Redirect status', value: state.status, options: [['302', '302'], ['301', '301']], onChange: (v) => { state.status = v; render(); } }),
  ], out));
  render();
}

/* ---------- Code length ---------- */

export function mountLength(root) {
  const state = { perDayExp: 8, years: 10 };
  const out = h('div', { class: 'sim-out' });
  const perDay = () => Number((10 ** state.perDayExp).toPrecision(2));

  function render() {
    const total = perDay() * 365 * state.years;
    const needed = minLength(total);
    setChildren(out,
      stats([
        { label: 'URLs to store', value: compact(total), note: `${compact(perDay())} a day for ${state.years} years` },
        { label: 'Shortest workable code', value: `${needed} characters`, tone: 'good', note: `62^${needed} = ${compact(codeSpace(needed))}` },
        { label: 'Random-code collisions', value: compact(expectedCollisions(total, codeSpace(needed))), note: `expected pairs if codes of length ${needed} were chosen at random` },
      ]),
      table(['Length', 'Distinct codes', `Lasts at ${compact(perDay())} a day`, 'Enough?'],
        [4, 5, 6, 7, 8, 9, 10].map((length) => [
          String(length), compact(codeSpace(length)), `${approx(yearsUntilFull(length, perDay()), 3)} years`,
          codeSpace(length) >= total ? chip('yes', 'good') : chip('no'),
        ]), { numeric: [1, 2] }),
      note('Each extra character multiplies the space by 62. With a counter the space fills exactly; with random or hashed codes, collisions become common long before it is full, which is the argument for an extra character or two.'),
    );
  }

  add(root, simLayout([
    slider({ label: 'New URLs per day', min: 4, max: 10, step: 0.1, value: state.perDayExp, format: (v) => compact(Number((10 ** v).toPrecision(2))), onInput: (v) => { state.perDayExp = v; render(); } }),
    slider({ label: 'Years of operation', min: 1, max: 30, value: state.years, onInput: (v) => { state.years = v; render(); } }),
  ], out));
  render();
}
