// Entry point: wires the topic registry, progress store, sidebar and router.

import { topics } from './topics/index.js';
import { h, setChildren } from './core/dom.js';
import { parseHash } from './core/router.js';
import { createProgressStore } from './core/progress.js';
import { createSync } from './core/sync.js';
import { createShell } from './ui/shell.js';
import { renderHome } from './ui/home.js';
import { renderTopic } from './ui/topic.js';

const SITE = 'System design study';
const main = document.getElementById('main');
const store = createProgressStore();
const sync = createSync(store);
const ctx = { topics, store, sync };
const shell = createShell(document.getElementById('sidebar'), ctx);

let cleanup = null;
let firstRender = true;

function notFound() {
  document.title = SITE;
  setChildren(main, h('div', { class: 'page' },
    h('h1', null, 'That page does not exist'),
    h('p', { class: 'lede' }, 'The address may be mistyped, or the topic may have been renamed.'),
    h('a', { class: 'btn primary', href: '#/' }, 'Go to the topic list')));
}

function render() {
  const route = parseHash(window.location.hash);
  if (typeof cleanup === 'function') {
    try { cleanup(); } catch (error) { console.error(error); }
  }
  cleanup = null;
  shell.setActive(route);

  const topic = route.name === 'topic' ? topics.find((t) => t.id === route.id) : null;
  if (route.name === 'home') {
    document.title = SITE;
    cleanup = renderHome(main, ctx);
  } else if (topic) {
    document.title = `${topic.title} | ${SITE}`;
    cleanup = renderTopic(main, topic, route.tab, ctx);
    store.setLastRoute({ id: topic.id, tab: route.tab });
  } else {
    notFound();
  }

  window.scrollTo(0, 0);
  if (!firstRender) main.focus({ preventScroll: true });
  firstRender = false;
}

window.addEventListener('hashchange', render);
render();

// Sync with the server, if it offers sync. If the first exchange brings in
// progress from another device, redraw once so the page shows it.
let interacted = false;
const markInteracted = () => { interacted = true; };
window.addEventListener('pointerdown', markInteracted, { once: true, capture: true });
window.addEventListener('keydown', markInteracted, { once: true, capture: true });
const stopFirstRedraw = store.subscribe((_, source) => {
  if (source !== 'sync') return;
  stopFirstRedraw();
  if (!interacted) render();
});
sync.start().finally(() => setTimeout(stopFirstRedraw, 0));
window.addEventListener('online', () => sync.retryNow());
window.addEventListener('focus', () => sync.retryNow()); // pick up work done on another device
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') sync.flush();
  else sync.retryNow();
});
