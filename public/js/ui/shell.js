// Sidebar: brand, overall progress, table of contents, theme switch.

import { h, setChildren } from '../core/dom.js';
import { topicHash } from '../core/router.js';
import { summarizeAll } from '../core/progress.js';
import { pct } from '../core/format.js';

const THEME_KEY = 'sds.theme';

function currentTheme() {
  const forced = document.documentElement.getAttribute('data-theme');
  if (forced) return forced;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function createShell(sidebar, { topics, store, sync }) {
  const meterFill = h('span');
  const overallText = h('span');
  const links = new Map();
  const badges = new Map();

  const list = h('ol', null, topics.map((topic) => {
    const badge = h('span', { class: 'toc-p' });
    const link = h('a', { href: topicHash(topic.id) },
      h('span', { class: 'toc-n' }, topic.number),
      h('span', { class: 'toc-t' }, topic.short ?? topic.title),
      badge);
    links.set(topic.id, link);
    badges.set(topic.id, badge);
    return h('li', null, link);
  }));

  const tocWrap = h('details', { class: 'toc-wrap' }, h('summary', null, 'Topics'), h('nav', { class: 'toc', 'aria-label': 'Topics' }, list));
  const wide = window.matchMedia?.('(min-width: 60.01rem)');
  const syncToc = () => { tocWrap.open = wide ? wide.matches : true; };
  syncToc();
  wide?.addEventListener?.('change', syncToc);

  const syncLine = h('p', { class: 'sync-status', role: 'status' });
  const showSync = ({ status, message }) => {
    syncLine.textContent = message;
    syncLine.dataset.status = status;
  };
  if (sync) { showSync(sync.getStatus()); sync.onStatus(showSync); }

  const themeButton = h('button', {
    type: 'button', class: 'btn small quiet',
    onclick: () => {
      const next = currentTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem(THEME_KEY, next); } catch { /* not saved; still applies for this visit */ }
      labelTheme();
    },
  });
  const labelTheme = () => { themeButton.textContent = currentTheme() === 'dark' ? 'Switch to light' : 'Switch to dark'; };
  labelTheme();

  setChildren(sidebar, 
    h('a', { class: 'brand', href: '#/' }, 'System design study'),
    h('div', { class: 'overall' }, h('div', { class: 'meter' }, meterFill), overallText, syncLine),
    tocWrap,
    h('div', { class: 'side-foot' }, themeButton),
  );

  function refreshProgress() {
    const summary = summarizeAll(topics, store.getState());
    meterFill.style.width = pct(summary.overall, 0);
    overallText.textContent = `${pct(summary.overall, 0)} complete, ${summary.started} of ${topics.length} topics started`;
    for (const topic of topics) {
      const value = summary.perTopic[topic.id].overall;
      const badge = badges.get(topic.id);
      badge.textContent = value > 0 ? pct(value, 0) : '';
      badge.classList.toggle('done', value >= 0.999);
    }
  }

  function setActive(route) {
    for (const [id, link] of links) {
      if (route.name === 'topic' && route.id === id) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (wide && !wide.matches) tocWrap.open = false;
  }

  store.subscribe(refreshProgress);
  refreshProgress();
  return { setActive, refreshProgress };
}
