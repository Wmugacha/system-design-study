// Topic 9 simulators: step through a crawl, and size a Bloom filter.

import { h, add, setChildren } from '../../core/dom.js';
import { createRng, randomSeed } from '../../core/rng.js';
import { approx, bytes, compact, exact, pct } from '../../core/format.js';
import { slider, segmented, toggle, button, stats, note, plot, simLayout } from '../../ui/widgets.js';
import { Crawler, generateWeb, hostOf, TRAP_HOST, BloomFilter, bloomFalsePositiveRate, optimalHashes } from './logic.js';

/* ---------- Crawl ---------- */

const MAX_TICKS = 400;
const NO_DEPTH_LIMIT = 13;

export function mountCrawl(root) {
  const state = { strategy: 'bfs', politeness: 2, workers: 3, maxDepth: NO_DEPTH_LIMIT, trap: false, seed: randomSeed() };
  let web;
  let crawler;
  let lastFetched = [];
  let timer = null;
  const out = h('div', { class: 'sim-out' });
  const runButton = button('Run', () => (timer ? stop() : start()), 'primary');

  function reset() {
    stop();
    web = generateWeb(createRng(state.seed), { hosts: 5, pagesPerHost: 8, trap: state.trap });
    crawler = new Crawler(web, {
      strategy: state.strategy, politeness: state.politeness, workers: state.workers,
      maxDepth: state.maxDepth >= NO_DEPTH_LIMIT ? Infinity : state.maxDepth,
    });
    lastFetched = [];
  }

  function stop() { clearInterval(timer); timer = null; runButton.textContent = 'Run'; }
  function start() {
    if (crawler.done) reset();
    runButton.textContent = 'Pause';
    timer = setInterval(() => { stepOnce(); render(); }, 180);
  }
  function stepOnce() {
    if (crawler.done || crawler.tick >= MAX_TICKS) { stop(); return; }
    lastFetched = crawler.step();
    if (crawler.done || crawler.tick >= MAX_TICKS) stop();
  }

  function hostRow(host) {
    const fetchIndex = new Map(crawler.fetched.map((record, i) => [record.url, i + 1]));
    const queuedUrls = new Set(crawler.hosts.get(host)?.queue.map((item) => item.url) ?? []);
    const justNow = new Set(lastFetched.map((record) => record.url));
    let urls;
    if (host === TRAP_HOST) {
      const known = [...crawler.seen].filter((url) => hostOf(url) === TRAP_HOST);
      urls = known.slice(0, 22);
    } else {
      urls = Array.from({ length: web.pagesPerHost }, (_, i) => `https://${host}/p${i}`);
    }
    const resting = crawler.politeness > 0 && (crawler.hosts.get(host)?.nextAllowed ?? 0) > crawler.tick;
    return h('div', { class: 'cell-row' },
      h('div', { class: 'cell-row-head' }, h('strong', null, host),
        h('span', { class: 'hint' }, `  ${queuedUrls.size} queued${resting ? ', resting' : ''}${host === TRAP_HOST ? `, ${exact([...crawler.seen].filter((url) => hostOf(url) === TRAP_HOST).length)} pages discovered so far` : ''}`)),
      h('div', { class: 'cells wrap' }, urls.map((url) => {
        const order = fetchIndex.get(url);
        const cls = order ? 'hit' : queuedUrls.has(url) ? 'queued' : 'future';
        return h('span', { class: `cell wide ${cls} ${justNow.has(url) ? 'now' : ''}`.trim(), title: `${url}: ${order ? `fetch number ${order}` : queuedUrls.has(url) ? 'in the frontier' : 'not discovered yet'}` }, order ?? '');
      })));
  }

  function render() {
    const { stats: s } = crawler;
    const capped = crawler.tick >= MAX_TICKS && !crawler.done;
    setChildren(out,
      stats([
        { label: 'Pages fetched', value: exact(crawler.fetched.length), note: `of ${web.size} real pages${state.trap ? ' plus the trap' : ''}` },
        { label: 'Time elapsed', value: `${crawler.tick} ticks`, note: `${exact(s.idleSlots)} worker slots idle` },
        { label: 'Duplicate links skipped', value: exact(s.duplicates) },
        { label: 'Most hits on one site in a tick', value: String(s.maxHostHitsPerTick), tone: s.maxHostHitsPerTick > 1 ? 'bad' : 'good', note: s.maxHostHitsPerTick > 1 ? 'impolite' : 'polite' },
      ]),
      plot('Each row is a website. Numbers show the order in which pages were fetched.',
        web.hosts.map(hostRow),
        h('ul', { class: 'legend', style: { marginTop: '.6rem' } },
          h('li', null, h('span', { class: 'cell hit' }, '1'), 'fetched'),
          h('li', null, h('span', { class: 'cell queued' }), 'in the frontier'),
          h('li', null, h('span', { class: 'cell future' }), 'not discovered'))),
      capped
        ? note(`Stopped after ${MAX_TICKS} ticks with the frontier still growing. The trap site invents a new page for every page fetched, so this crawl would never finish. Set a depth limit and run it again.`, 'bad')
        : crawler.done
          ? note(`Crawl finished in ${crawler.tick} ticks.${s.tooDeep ? ` ${exact(s.tooDeep)} link(s) were ignored for being beyond the depth limit.` : ''} Change one setting and compare the tick count and the fetch order.`, 'good')
          : note(state.strategy === 'bfs'
            ? 'Breadth-first: pages are fetched in the order they were discovered, so the crawl widens level by level across all sites.'
            : 'Depth-first: the newest link is followed first, so the crawl dives down one chain of links before it comes back to anything else.'),
    );
  }

  const change = (apply) => (value) => { apply(value); reset(); render(); };
  reset();
  add(root, simLayout([
    h('div', { class: 'btn-row' },
      runButton,
      button('Step', () => { stop(); stepOnce(); render(); }),
      button('New web', () => { state.seed = randomSeed(); reset(); render(); }, 'quiet')),
    segmented({ label: 'Order of the frontier', value: state.strategy, options: [['bfs', 'Breadth-first'], ['dfs', 'Depth-first']], onChange: change((v) => { state.strategy = v; }) }),
    slider({ label: 'Politeness: rest per site between fetches', min: 0, max: 5, value: state.politeness, format: (v) => (v === 0 ? 'none' : `${v} tick${v === 1 ? '' : 's'}`), onInput: change((v) => { state.politeness = v; }) }),
    slider({ label: 'Download workers', min: 1, max: 8, value: state.workers, onInput: change((v) => { state.workers = v; }) }),
    slider({ label: 'Depth limit', min: 1, max: NO_DEPTH_LIMIT, value: state.maxDepth, format: (v) => (v >= NO_DEPTH_LIMIT ? 'none' : `${v} links from a seed`), onInput: change((v) => { state.maxDepth = v; }) }),
    toggle({ label: 'Add a spider trap', checked: state.trap, onChange: change((v) => { state.trap = v; }), hint: 'A site whose every page links to a brand-new page, like an endless calendar.' }),
  ], out));
  render();
  return stop;
}

/* ---------- Bloom filter ---------- */

export function mountBloom(root) {
  const state = { itemsExp: 9, bitsPerItem: 10, urlBytes: 80 };
  const out = h('div', { class: 'sim-out' });
  let measured = null;

  function render() {
    const items = Number((10 ** state.itemsExp).toPrecision(2));
    const bits = items * state.bitsPerItem;
    const hashes = optimalHashes(bits, items);
    const rate = bloomFalsePositiveRate(bits, items, hashes);
    const rawBytes = items * state.urlBytes;
    setChildren(out,
      stats([
        { label: 'Filter size', value: bytes(bits / 8), note: `${state.bitsPerItem} bits per URL` },
        { label: 'False positives', value: pct(rate, rate < 0.001 ? 3 : 2), note: 'new URLs wrongly reported as seen', tone: rate > 0.05 ? 'warn' : 'good' },
        { label: 'Hash functions', value: String(hashes), note: 'the optimum for this size' },
        { label: 'Storing the URLs instead', value: bytes(rawBytes), note: `${approx(rawBytes / (bits / 8), 2)}× larger, at ${state.urlBytes} bytes each` },
      ]),
      note('A Bloom filter never misses a URL it has seen. Its only error is the false positive: occasionally a new URL is skipped because its bits happen to be set already. For a crawler that means a few pages are never fetched, which is usually an acceptable price for the memory saved.'),
      measured && note(`Check with a real filter: ${exact(measured.items)} URLs added, then ${exact(measured.probes)} unseen URLs tested. ${exact(measured.wrong)} were wrongly reported as seen: ${pct(measured.wrong / measured.probes, 2)} measured, ${pct(measured.predicted, 2)} predicted.`, 'good'),
    );
  }

  function measure() {
    const items = 5000;
    const bits = items * state.bitsPerItem;
    const hashes = optimalHashes(bits, items);
    const filter = new BloomFilter(bits, hashes);
    for (let i = 0; i < items; i += 1) filter.add(`https://seen.example/${i}`);
    const probes = 20000;
    let wrong = 0;
    for (let i = 0; i < probes; i += 1) if (filter.has(`https://new.example/${i}`)) wrong += 1;
    measured = { items, probes, wrong, predicted: bloomFalsePositiveRate(bits, items, hashes) };
  }

  add(root, simLayout([
    slider({ label: 'URLs to remember', min: 6, max: 11, step: 0.1, value: state.itemsExp, format: (v) => compact(Number((10 ** v).toPrecision(2))), onInput: (v) => { state.itemsExp = v; render(); } }),
    slider({ label: 'Bits per URL', min: 2, max: 24, value: state.bitsPerItem, onInput: (v) => { state.bitsPerItem = v; measured = null; render(); } }),
    slider({ label: 'Average URL length', min: 40, max: 200, step: 10, value: state.urlBytes, format: (v) => `${v} bytes`, onInput: (v) => { state.urlBytes = v; render(); } }),
    h('div', { class: 'btn-row' }, button('Test a real filter at this setting', () => { measure(); render(); })),
  ], out));
  render();
}
