// Shared building blocks for simulators, so every topic's controls and
// read-outs look and behave the same.

import { h, s, uid } from '../core/dom.js';

/** Colour for the i-th series (0-based). Eight fixed slots; never generate more. */
export function seriesColor(index) {
  return `var(--series-${(index % 8) + 1})`;
}

/** Range slider with a live value read-out. onInput receives a number. */
export function slider({ label, min, max, step = 1, value, format = String, onInput, hint }) {
  const id = uid('range');
  const output = h('output', { class: 'field-value', for: id }, format(value));
  const input = h('input', {
    type: 'range', id, min, max, step, value,
    oninput: () => {
      const v = Number(input.value);
      output.textContent = format(v);
      onInput?.(v);
    },
  });
  const el = h('div', { class: 'field' },
    h('div', { class: 'field-top' }, h('label', { for: id }, label), output),
    input,
    hint && h('div', { class: 'hint' }, hint));
  el.set = (v) => { input.value = v; output.textContent = format(Number(input.value)); };
  return el;
}

/** One-of-many choice shown as joined buttons. options: [[value, label], ...] */
export function segmented({ label, options, value, onChange }) {
  const name = uid('seg');
  const group = h('div', { class: 'seg' }, options.map(([optionValue, optionLabel]) =>
    h('label', null,
      h('input', {
        type: 'radio', name, value: optionValue, checked: optionValue === value,
        onchange: () => onChange?.(optionValue),
      }),
      h('span', null, optionLabel))));
  return h('fieldset', { class: 'field' }, label && h('legend', null, label), group);
}

/** Drop-down. options: [[value, label], ...] */
export function select({ label, options, value, onChange }) {
  const id = uid('select');
  const el = h('select', { id, onchange: () => onChange?.(el.value) },
    options.map(([optionValue, optionLabel]) => h('option', { value: optionValue, selected: optionValue === value }, optionLabel)));
  return h('div', { class: 'field' }, h('label', { for: id }, label), el);
}

/** Checkbox with a label. */
export function toggle({ label, checked = false, onChange, hint }) {
  const id = uid('toggle');
  const input = h('input', { type: 'checkbox', id, checked, onchange: () => onChange?.(input.checked) });
  return h('div', { class: 'field' },
    h('div', { style: { display: 'flex', gap: '.5rem', alignItems: 'flex-start' } }, input, h('label', { for: id }, label)),
    hint && h('div', { class: 'hint' }, hint));
}

export function button(label, onClick, variant = '') {
  return h('button', { type: 'button', class: `btn ${variant}`.trim(), onclick: onClick }, label);
}

/** Row of headline numbers. items: [{ label, value, note, tone }] (tone: good | bad | warn) */
export function stats(items) {
  return h('div', { class: 'stats' }, items.filter(Boolean).map((item) =>
    h('div', { class: `stat ${item.tone ?? ''}`.trim() },
      h('div', { class: 'stat-label' }, item.label),
      h('div', { class: 'stat-value' }, item.value),
      item.note && h('div', { class: 'stat-note' }, item.note))));
}

/** Horizontal bar chart with direct value labels. items: [{ label, value, color, display }]. `wide` gives long labels room to wrap. */
export function bars(items, { max, format = String, wide = false } = {}) {
  const top = max ?? Math.max(1e-9, ...items.map((item) => item.value));
  return h('div', { class: wide ? 'bars wide' : 'bars', role: 'list' }, items.map((item) => {
    const shown = item.display ?? format(item.value);
    return h('div', { class: 'bar-row', role: 'listitem', title: `${item.label}: ${shown}` },
      h('div', { class: 'bar-label' }, item.label),
      h('div', { class: 'bar-track' },
        h('div', { class: 'bar-fill', style: { width: `${Math.max(0, Math.min(100, (item.value / top) * 100))}%`, background: item.color ?? 'var(--series-1)' } })),
      h('div', { class: 'bar-value' }, shown));
  }));
}

/** Colour key. items: [{ label, color, round }] */
export function legend(items) {
  return h('ul', { class: 'legend' }, items.map((item) =>
    h('li', null, h('span', { class: `swatch ${item.round ? 'round' : ''}`.trim(), style: { background: item.color } }), item.label)));
}

export function chip(text, tone = '') {
  return h('span', { class: `chip ${tone}`.trim() }, text);
}

/** Highlighted remark. tone: '' | good | bad | warn. Content may be text or nodes. */
export function note(content, tone = '') {
  return h('div', { class: `note ${tone}`.trim() }, content);
}

/** Simple data table. rows are arrays of cell content; numeric columns right-align. */
export function table(headers, rows, { numeric = [] } = {}) {
  const cls = (i) => (numeric.includes(i) ? 'num' : null);
  return h('div', { class: 'table-scroll' },
    h('table', { class: 'data-table' },
      h('thead', null, h('tr', null, headers.map((header, i) => h('th', { class: cls(i), scope: 'col' }, header)))),
      h('tbody', null, rows.map((row) => h('tr', null, row.map((cell, i) => h('td', { class: cls(i) }, cell)))))));
}

/** Grid-paper drawing surface. */
export function plot(title, ...children) {
  return h('div', { class: 'plot' }, title && h('p', { class: 'plot-title' }, title), children);
}

/** Standard two-column simulator layout: controls on the left, output on the right. */
export function simLayout(controls, output) {
  return h('div', { class: 'sim-grid' }, h('div', { class: 'sim-controls' }, controls), output);
}

function niceCeiling(value) {
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 5, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

/**
 * Line chart for a few series that share an x axis (one value per step).
 * series: [{ name, color, values: [numbers] }]. Includes a legend, labels at the
 * line ends, and a readout that follows the pointer.
 */
export function lineChart({ series, xLabel = 'step', yFormat = String, height = 230 }) {
  const width = 600;
  const margin = { left: 46, right: 92, top: 12, bottom: 30 };
  const count = Math.max(1, ...series.map((line) => line.values.length));
  const top = niceCeiling(Math.max(1, ...series.flatMap((line) => line.values)));
  const x = (i) => margin.left + (count <= 1 ? 0 : (i / (count - 1)) * (width - margin.left - margin.right));
  const y = (value) => height - margin.bottom - (value / top) * (height - margin.top - margin.bottom);

  // Nudge end labels apart so they do not overprint each other.
  const ends = series.map((line, i) => ({ i, y: y(line.values.at(-1) ?? 0) })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k += 1) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 14);
  const labelY = Object.fromEntries(ends.map((end) => [end.i, end.y]));

  const crosshair = s('line', { y1: margin.top, y2: height - margin.bottom, stroke: 'var(--ink-3)', 'stroke-width': 1, visibility: 'hidden' });
  const readout = h('p', { class: 'hint', style: { margin: '.3rem 0 0', minHeight: '1.3em' } });
  const describe = (i) => `${xLabel} ${i}: ${series.map((line) => `${line.name} ${yFormat(line.values[i] ?? 0)}`).join(', ')}`;
  readout.textContent = `Move the pointer over the chart to read values. At the end, ${describe(count - 1)}`;

  const svg = s('svg', {
    viewBox: `0 0 ${width} ${height}`, width, role: 'img',
    'aria-label': `Line chart over ${count} ${xLabel}s: ${series.map((line) => line.name).join(', ')}`,
    onmousemove: (event) => {
      const box = svg.getBoundingClientRect();
      const px = ((event.clientX - box.left) / box.width) * width;
      const i = Math.max(0, Math.min(count - 1, Math.round(((px - margin.left) / (width - margin.left - margin.right)) * (count - 1))));
      crosshair.setAttribute('x1', x(i));
      crosshair.setAttribute('x2', x(i));
      crosshair.setAttribute('visibility', 'visible');
      readout.textContent = describe(i);
    },
    onmouseleave: () => { crosshair.setAttribute('visibility', 'hidden'); },
  },
  [0, 0.5, 1].map((fraction) => [
    s('line', { x1: margin.left, x2: width - margin.right, y1: y(top * fraction), y2: y(top * fraction), stroke: 'var(--rule)', 'stroke-width': 1 }),
    s('text', { x: margin.left - 6, y: y(top * fraction) + 4, 'text-anchor': 'end' }, yFormat(top * fraction)),
  ]),
  s('text', { x: margin.left, y: height - 8 }, `${xLabel} 0`),
  s('text', { x: width - margin.right, y: height - 8, 'text-anchor': 'end' }, `${xLabel} ${count - 1}`),
  series.map((line, i) => [
    s('polyline', { points: line.values.map((value, k) => `${x(k).toFixed(1)},${y(value).toFixed(1)}`).join(' '), fill: 'none', stroke: line.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }),
    s('text', { x: width - margin.right + 6, y: labelY[i] + 4, class: 'strong' }, line.name),
  ]),
  crosshair);

  return h('div', { class: 'chart' }, legend(series.map((line) => ({ label: line.name, color: line.color }))), svg, readout);
}
