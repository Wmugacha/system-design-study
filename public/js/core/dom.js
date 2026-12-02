// Tiny DOM helpers. No framework: views build real elements with h()/s()
// and re-render by replacing children.

const SVG_NS = 'http://www.w3.org/2000/svg';
const AS_PROPERTY = new Set(['value', 'checked', 'disabled', 'selected', 'open', 'hidden', 'indeterminate']);

function append(parent, child) {
  if (child == null || child === false || child === true) return;
  if (Array.isArray(child)) { child.forEach((c) => append(parent, c)); return; }
  parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
}

function build(el, attrs, children) {
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'html') el.innerHTML = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'style' && typeof value === 'object') {
      for (const [prop, v] of Object.entries(value)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, v); else el.style[prop] = v;
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (AS_PROPERTY.has(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

/** Create an HTML element: h('button', { class: 'btn', onclick }, 'Label') */
export function h(tag, attrs, ...children) {
  return build(document.createElement(tag), attrs, children);
}

/** Create an SVG element: s('circle', { cx: 10, cy: 10, r: 4 }) */
export function s(tag, attrs, ...children) {
  return build(document.createElementNS(SVG_NS, tag), attrs, children);
}

/** Append children (nodes, text, arrays; null/false are skipped) to an existing element. */
export function add(parent, ...children) {
  append(parent, children);
  return parent;
}

/** Replace an element's children. Same child rules as h(). */
export function setChildren(parent, ...children) {
  parent.replaceChildren();
  append(parent, children);
  return parent;
}

let counter = 0;
/** Unique id for wiring <label for> to inputs. */
export function uid(prefix = 'id') {
  counter += 1;
  return `${prefix}-${counter}`;
}
