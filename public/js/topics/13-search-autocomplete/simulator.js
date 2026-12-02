// Topic 13 simulator: type a prefix and watch the trie answer.

import { h, add, setChildren } from '../../core/dom.js';
import { approx, exact } from '../../core/format.js';
import { button, stats, bars, note, plot, simLayout, chip } from '../../ui/widgets.js';
import { buildTrie, normalizeQuery, SAMPLE_QUERIES } from './logic.js';

export function mountAutocomplete(root) {
  let trie = buildTrie(SAMPLE_QUERIES, { k: 5 });
  let message = null;
  const out = h('div', { class: 'sim-out' });
  const input = h('input', {
    type: 'text', value: 'ca', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search prefix',
    placeholder: 'Start typing, for example: ca', style: { width: '100%' },
    oninput: () => { message = null; render(); },
    onkeydown: (event) => { if (event.key === 'Enter') search(); },
  });

  function search() {
    const query = normalizeQuery(input.value);
    if (!query) return;
    const before = trie.frequencyOf(query);
    trie.add(query, 500);
    message = before === 0
      ? `"${query}" was not in the data. It has been added with 500 searches, and every node on its path updated its cached list.`
      : `Recorded 500 more searches for "${query}" (now ${exact(trie.frequencyOf(query))}). Only the nodes along its path were touched.`;
    render();
  }

  function render() {
    const prefix = normalizeQuery(input.value);
    const cached = trie.topK(prefix, { useCache: true });
    const scanned = trie.topK(prefix, { useCache: false });
    const path = trie.describePath(prefix);
    const top = Math.max(1, ...cached.results.map((item) => item.frequency));

    setChildren(out,
      stats([
        { label: 'With cached top 5', value: `${exact(cached.nodesVisited)} nodes`, tone: 'good', note: 'walk down the prefix, read the list' },
        { label: 'Without the cache', value: `${exact(scanned.nodesVisited)} nodes`, tone: scanned.nodesVisited > cached.nodesVisited * 5 ? 'warn' : '', note: 'walk down, then visit the whole subtree and sort' },
        { label: 'Trie size', value: `${exact(trie.nodeCount)} nodes`, note: `${exact(trie.queryCount)} distinct queries` },
      ]),
      h('div', null,
        h('p', { class: 'plot-title' }, prefix ? `Suggestions for "${prefix}"` : 'Most popular overall (empty prefix)'),
        cached.results.length === 0
          ? note('No stored query starts with this. Press "Search for this" to add it.', 'warn')
          : bars(cached.results.map((item) => ({ label: item.query, value: item.frequency, display: exact(item.frequency) })), { max: top, wide: true })),
      message && note(message, 'good'),
      path.length > 0 && plot('What each node on the way down has cached',
        h('div', { class: 'nodes' }, path.slice(0, 12).map((step) => h('div', { class: 'node', style: { minWidth: '8.5rem' } },
          h('span', { class: 'node-name mono' }, step.prefix),
          step.top.slice(0, 3).map((item) => h('span', { class: 'node-meta' }, `${item.query} (${approx(item.frequency / 1000, 2)}k)`)))),
        path.length > 12 && chip(`and ${path.length - 12} more`)),
        h('p', { class: 'hint', style: { margin: '.6rem 0 0' } }, 'Top three of each cached list shown. The answer to a lookup is simply the list on the last box.')),
    );
  }

  add(root, simLayout([
    h('div', { class: 'field' }, h('label', null, 'Search box'), input, h('div', { class: 'hint' }, 'Suggestions update on every keystroke.')),
    h('div', { class: 'btn-row' },
      button('Search for this', search, 'primary'),
      button('Reset data', () => { trie = buildTrie(SAMPLE_QUERIES, { k: 5 }); message = null; render(); }, 'quiet')),
    h('p', { class: 'hint' }, `The trie starts with ${SAMPLE_QUERIES.length} sample queries and invented weekly counts. Pressing "Search for this" updates the trie at once so you can see the effect; a real system would collect searches in logs and rebuild the trie on a schedule.`),
  ], out));
  render();
}
