// Template topic simulator. A simulator is a function that receives an empty
// element, builds its interface inside it, and may return a clean-up function
// (for example to stop a timer) that runs when the reader leaves the page.

import { h, add, setChildren } from '../../core/dom.js';
import { approx, compact } from '../../core/format.js';
import { slider, stats, simLayout } from '../../ui/widgets.js';
import { perSecond } from './logic.js';

export function mountExample(root) {
  const state = { exponent: 7 };
  const out = h('div', { class: 'sim-out' });

  function render() {
    const perDay = 10 ** state.exponent;
    setChildren(out, stats([
      { label: 'Requests per day', value: compact(perDay) },
      { label: 'Requests per second', value: approx(perSecond(perDay)) },
    ]));
  }

  add(root, simLayout([
    slider({ label: 'Daily requests', min: 3, max: 10, step: 0.1, value: state.exponent, format: (v) => compact(10 ** v), onInput: (v) => { state.exponent = v; render(); } }),
  ], out));
  render();
}
