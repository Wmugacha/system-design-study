// Topic 9: Design a web crawler.

import { approx, bytes, compact, duration, exact, pct } from '../../core/format.js';
import { bloomFalsePositiveRate, optimalHashes } from './logic.js';
import { mountCrawl, mountBloom } from './simulator.js';

const concepts = [
  {
    title: 'What a crawler does, and what makes it hard',
    html: `
      <p>The basic loop is short: take a URL, download the page, extract its links, add the new ones to the list, repeat. Crawlers feed search indexes, archives, data mining and monitoring. At web scale the loop has to be <strong>scalable</strong> (billions of pages, so massively parallel), <strong>robust</strong> (the web is full of broken HTML, dead servers and deliberate traps), <strong>polite</strong> (it must not hammer any one site) and <strong>extensible</strong> (new content types should plug in without a redesign).</p>`,
  },
  {
    title: 'The pipeline',
    html: `
      <ol>
        <li><strong>Seed URLs</strong> start the crawl; choose them to cover the link space (by region, by topic).</li>
        <li>The <strong>URL frontier</strong> holds URLs still to download.</li>
        <li>The <strong>downloader</strong> resolves the host through DNS and fetches the page, obeying the site's robots.txt.</li>
        <li>The <strong>parser</strong> validates the page; malformed pages are dropped.</li>
        <li><strong>Content seen?</strong> compares a hash of the page with those already stored, so identical content under different URLs is kept once.</li>
        <li>The <strong>link extractor</strong> pulls out links and makes relative ones absolute; a <strong>URL filter</strong> removes unwanted types, blocked sites and error links.</li>
        <li><strong>URL seen?</strong> drops links already in the frontier or already crawled, using a Bloom filter or hash table. The rest go back to the frontier.</li>
      </ol>
      <p>Crawling is a graph traversal. Depth-first is a poor fit because the depth of the web is effectively unbounded; breadth-first, a queue, is the usual base.</p>`,
  },
  {
    title: 'The URL frontier: politeness, priority, freshness',
    html: `
      <p>A plain queue has two faults. Links found on one page mostly point to the same site, so a simple queue sends a burst of requests to one host. And it treats a forum post and a major home page as equally urgent.</p>
      <ul>
        <li><strong>Politeness.</strong> Map each host to its own queue, and let each queue be drained by one worker that waits between downloads. No site ever receives parallel requests from you.</li>
        <li><strong>Priority.</strong> In front of those, keep queues by importance (link popularity, traffic, update rate). A selector takes from high-priority queues more often.</li>
        <li><strong>Freshness.</strong> Pages change, so they must be recrawled. Recrawl based on how often a page has changed in the past, and recrawl important pages first.</li>
      </ul>
      <p>The frontier can hold hundreds of millions of URLs, so most of it lives on disk with buffers in memory for the entries about to be used.</p>`,
  },
  {
    title: 'Making it fast and keeping it alive',
    html: `
      <table>
        <thead><tr><th>Concern</th><th>Technique</th></tr></thead>
        <tbody>
          <tr><td>Throughput</td><td>Many crawl servers, each with many download threads, each owning a slice of the URL space</td></tr>
          <tr><td>DNS latency (tens to hundreds of ms, often synchronous)</td><td>Cache host-to-IP mappings and refresh them in the background</td></tr>
          <tr><td>Network distance</td><td>Place crawlers geographically close to the sites they fetch</td></tr>
          <tr><td>Slow or silent servers</td><td>Short timeouts; move on</td></tr>
          <tr><td>Server churn</td><td>Consistent hashing to spread load across downloaders</td></tr>
          <tr><td>Crashes</td><td>Persist crawl state so a restart resumes instead of starting over</td></tr>
        </tbody>
      </table>
      <p><strong>Problem content.</strong> Duplicates (a large share of the web) are caught by content hashes. <strong>Spider traps</strong>, such as endlessly deep directories or calendars with a next link forever, are limited by a maximum URL length or depth and by manual exclusion lists; no automatic rule catches them all. Low-value pages such as spam and advertisements are filtered where they can be recognised.</p>`,
  },
];

const takeaways = [
  'Loop: frontier, download, parse, deduplicate content, extract links, filter, deduplicate URLs, back to the frontier.',
  'Breadth-first, with a frontier that enforces one-request-at-a-time per host and prefers important pages.',
  'A Bloom filter answers "URL seen?" in a fraction of the memory of storing URLs.',
  'Cache DNS, crawl close to the target, time out quickly, checkpoint state.',
  'Defend against duplicates with content hashes and against traps with depth or length limits.',
];

const drills = [
  {
    id: 'rate-storage',
    title: 'Crawl rate and storage',
    generate(rng) {
      const pagesPerMonth = rng.pick([100e6, 500e6, 1e9, 5e9]);
      const pageBytes = rng.pick([200e3, 500e3, 1e6]);
      const years = rng.pick([3, 5]);
      const qps = pagesPerMonth / (30 * 86_400);
      const perMonth = pagesPerMonth * pageBytes;
      const total = perMonth * 12 * years;
      return {
        scenario: `A crawler must download <strong>${compact(pagesPerMonth)}</strong> pages a month. The average page is <strong>${bytes(pageBytes)}</strong> and content is kept for <strong>${years} years</strong>.`,
        parts: [
          { id: 'qps', label: 'Average download rate', unit: 'pages/s', answer: qps },
          { id: 'month', label: 'Storage added per month', unit: 'TB', answer: perMonth / 1e12 },
          { id: 'total', label: `Storage after ${years} years`, unit: 'PB', answer: total / 1e15 },
        ],
        solution: [
          `A 30-day month has about 2.6 million seconds. Rate = ${compact(pagesPerMonth)} ÷ 2.6 million ≈ <strong>${approx(qps)} pages per second</strong>. Plan for a peak of about twice that.`,
          `Per month = ${compact(pagesPerMonth)} × ${bytes(pageBytes)} = <strong>${bytes(perMonth)}</strong>.`,
          `Over ${years} years = ${bytes(perMonth)} × 12 × ${years} = <strong>${bytes(total)}</strong>.`,
        ],
      };
    },
  },
  {
    id: 'bloom',
    title: 'Memory for "URL seen?"',
    generate(rng) {
      const urls = rng.pick([1e9, 5e9, 20e9, 100e9]);
      const bitsPer = rng.pick([8, 10, 12, 16]);
      const urlBytes = rng.pick([60, 80, 100]);
      const filterBytes = (urls * bitsPer) / 8;
      const rawBytes = urls * urlBytes;
      const hashes = optimalHashes(urls * bitsPer, urls);
      const rate = bloomFalsePositiveRate(urls * bitsPer, urls, hashes);
      return {
        scenario: `A crawler needs to remember <strong>${compact(urls)}</strong> URLs it has already seen. Compare a Bloom filter using <strong>${bitsPer} bits</strong> per URL with storing every URL in full at an average of <strong>${urlBytes} bytes</strong>.`,
        parts: [
          { id: 'filter', label: 'Size of the Bloom filter', unit: 'GB', answer: filterBytes / 1e9 },
          { id: 'raw', label: 'Size of the full URL set', unit: 'GB', answer: rawBytes / 1e9 },
          { id: 'ratio', label: 'How many times smaller the filter is', unit: 'times', answer: rawBytes / filterBytes },
        ],
        solution: [
          `Filter = ${compact(urls)} × ${bitsPer} bits ÷ 8 = <strong>${bytes(filterBytes)}</strong>.`,
          `Full URLs = ${compact(urls)} × ${urlBytes} bytes = <strong>${bytes(rawBytes)}</strong>, before any index overhead.`,
          `Ratio = ${urlBytes} × 8 ÷ ${bitsPer} = <strong>${approx(rawBytes / filterBytes, 3)}×</strong>. The price: with ${hashes} hash functions about ${pct(rate, 2)} of new URLs are wrongly treated as seen and skipped.`,
        ],
      };
    },
  },
  {
    id: 'politeness',
    title: 'What politeness costs',
    generate(rng) {
      const pages = rng.pick([50e3, 200e3, 1e6, 5e6]);
      const delay = rng.pick([1, 2, 5, 10]);
      const target = rng.pick([200, 400, 1000, 2000]);
      const seconds = pages * delay;
      const hostsNeeded = target * delay;
      return {
        scenario: `Your crawler waits <strong>${delay} second${delay === 1 ? '' : 's'}</strong> between requests to the same site and never makes two requests to one site at once. One large site has <strong>${compact(pages)}</strong> pages. Overall you want to sustain <strong>${exact(target)}</strong> pages per second.`,
        parts: [
          { id: 'days', label: 'Time to crawl the large site once', unit: 'days', answer: seconds / 86_400 },
          { id: 'hosts', label: 'Fewest different sites that must be in progress at once', unit: 'sites', answer: hostsNeeded },
        ],
        solution: [
          `One page every ${delay} s: ${compact(pages)} × ${delay} s = ${compact(seconds)} s ≈ <strong>${duration(seconds)}</strong>. Politeness, not bandwidth, bounds how fresh a big site can be kept.`,
          `Each site yields at most 1 ÷ ${delay} pages per second, so ${exact(target)} pages per second needs at least ${exact(target)} × ${delay} = <strong>${exact(hostsNeeded)} sites</strong> being crawled in parallel.`,
          'This is why the frontier is organised by host: throughput comes from breadth across many sites, never from pushing harder on one.',
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'bfs',
      q: 'Why is breadth-first traversal usually preferred to depth-first for web crawling?',
      options: [
        'Depth-first can descend almost without limit down one chain of links before visiting anything else',
        'Breadth-first uses no memory',
        'Depth-first cannot detect duplicate URLs',
        'Breadth-first downloads each page faster',
      ],
      answer: 0,
      why: 'The web\'s link depth is effectively unbounded and full of traps. Breadth-first keeps the crawl broad; its queue is the starting point for the frontier.',
    },
    {
      id: 'plain-queue',
      q: 'What goes wrong if the frontier is one plain first-in, first-out queue?',
      options: [
        'Links from one page mostly target the same site, so that site receives a burst of requests; and all URLs are treated as equally important',
        'URLs are downloaded in random order',
        'The queue cannot hold more than a few thousand URLs',
        'Pages are downloaded twice',
      ],
      answer: 0,
      why: 'Two separate faults: impoliteness and no prioritisation. Per-host queues fix the first; priority queues in front fix the second.',
    },
    {
      id: 'polite',
      q: 'How does a well-designed frontier guarantee politeness?',
      options: [
        'Each host maps to one queue, consumed by a single worker that pauses between downloads',
        'It crawls only at night',
        'It asks each site for permission before every request',
        'It downloads all of a site\'s pages in one parallel batch to finish quickly',
      ],
      answer: 0,
      why: 'One queue and one worker per host means at most one request to a site at a time, with a delay you control.',
    },
    {
      id: 'url-seen',
      q: 'Which structure lets a crawler check whether a URL has been seen using far less memory than storing the URLs?',
      options: ['A Bloom filter', 'A linked list', 'A message queue', 'A trie of page contents'],
      answer: 0,
      why: 'A Bloom filter uses a few bits per URL. It never forgets a seen URL but sometimes reports a new one as seen.',
    },
    {
      id: 'content-seen',
      q: 'Two different URLs return byte-for-byte identical pages. How is the duplicate detected efficiently?',
      options: [
        'Compare a hash of the page content with hashes already stored',
        'Compare the two URLs character by character',
        'Compare the pages character by character against every stored page',
        'It cannot be detected',
      ],
      answer: 0,
      why: 'A fixed-size hash of the content can be looked up in constant time. Comparing full pages against billions of others is not feasible.',
    },
    {
      id: 'trap',
      q: 'A site generates an endless sequence of calendar pages, each linking to the next month. What limits the damage?',
      options: [
        'A cap on URL depth or length, plus exclusion lists for known offenders',
        'A larger Bloom filter',
        'More download workers',
        'Caching DNS lookups',
      ],
      answer: 0,
      why: 'Every trap URL is new, so deduplication does not help. Bounds on depth or URL length stop the descent; persistent traps are excluded by hand.',
    },
    {
      id: 'dns',
      q: 'Why do large crawlers keep their own DNS cache?',
      options: [
        'Lookups take tens to hundreds of milliseconds and can block other threads, so repeating them for every URL is a bottleneck',
        'DNS servers refuse requests from crawlers',
        'Cached DNS entries never change',
        'To avoid having to obey robots.txt',
      ],
      answer: 0,
      why: 'Resolution is slow compared with everything else in the loop and is repeated for every URL on a host. A cache refreshed in the background removes it from the hot path.',
    },
  ],
  short: [
    {
      id: 'flow',
      q: 'Describe the path of a URL through a crawler, from the frontier back to the frontier.',
      model: 'The frontier releases the URL to a downloader, which resolves the host through a DNS cache, checks robots.txt and fetches the page. The parser validates it. A content-seen check compares the page\'s hash with stored hashes and discards duplicates; new content goes to storage. The link extractor collects links and makes them absolute, the URL filter drops unwanted ones, and a URL-seen check drops those already known. What remains is added to the frontier.',
      points: ['Frontier to downloader, with DNS and robots.txt', 'Parse and validate', 'Content-seen check by hash, then store', 'Extract and filter links', 'URL-seen check, then back to the frontier'],
    },
    {
      id: 'frontier',
      q: 'How does the URL frontier reconcile politeness with priority?',
      model: 'It uses two stages of queues. Front queues are ordered by priority: a prioritiser assigns each URL to a queue by importance and a selector draws more often from higher queues. Back queues enforce politeness: each holds URLs for one host only, a mapping table routes each URL to its host\'s queue, and each back queue is served by one worker that waits between requests. Priority decides what is wanted next; politeness decides when it may be fetched.',
      points: ['Front queues by priority with a biased selector', 'Back queues one per host', 'Mapping table from host to queue', 'One worker per back queue with a delay', 'Priority and politeness are separate stages'],
    },
    {
      id: 'robust',
      q: 'Name three performance techniques and three robustness techniques for a large crawler.',
      model: 'Performance: distribute the crawl over many servers and threads; cache DNS results; place crawlers near the sites they fetch; use short timeouts. Robustness: spread load with consistent hashing so servers can be added or removed; checkpoint crawl state so a failed crawl resumes; handle exceptions without stopping the system; validate data and guard against traps and duplicates.',
      points: ['Distributed crawling', 'DNS cache', 'Locality and short timeouts', 'Consistent hashing across downloaders', 'Saved crawl state', 'Exception handling and validation'],
    },
  ],
};

const prompts = [
  {
    id: 'search-crawler',
    title: 'A crawler for a search index',
    brief: `<p>Design a crawler that collects a billion HTML pages a month for a search engine. It must pick up new and changed pages, keep content for five years, and ignore duplicate content.</p>`,
    checklist: [
      'Estimates pages per second, storage per month and over five years',
      'Lays out the pipeline from seeds to storage and back to the frontier',
      'Chooses breadth-first and explains why not depth-first',
      'Designs the frontier for politeness (per-host queues with delay)',
      'Adds prioritisation and a recrawl policy for freshness',
      'Detects duplicate content by hash and seen URLs with a Bloom filter or equivalent',
      'Obeys robots.txt and caches it',
      'Covers performance: distribution, DNS cache, locality, timeouts',
      'Covers robustness: checkpoints, consistent hashing, traps, bad data',
    ],
  },
  {
    id: 'price-monitor',
    title: 'Price monitoring across 5,000 shops',
    brief: `<p>A price-comparison service tracks 40 million product pages across 5,000 online shops. Popular products should be at most an hour stale; the long tail may be a day old. Shops range from tiny to very large, and some render prices with JavaScript.</p>
      <p>Design the crawl scheduling and fetching. Assume you have permission to crawl.</p>`,
    checklist: [
      'Computes the fetch rate implied by the freshness targets',
      'Checks the targets against per-shop politeness: can the largest shop\'s hot products really be refreshed hourly?',
      'Schedules recrawls by priority and observed change rate, not uniformly',
      'Sets per-shop rate limits and backs off on errors or slow responses',
      'Separates cheap HTTP fetches from expensive browser rendering and uses rendering only where needed',
      'Detects unchanged pages cheaply (conditional requests, content hash)',
      'Handles extraction breaking when a shop changes its page layout',
      'Monitors freshness per shop and alerts when a target is being missed',
    ],
  },
];

export default {
  id: 'web-crawler',
  number: 9,
  title: 'Design a web crawler',
  short: 'Web crawler',
  tagline: 'A simple loop that only works at scale if it is polite, selective and hard to trap.',
  concepts,
  takeaways,
  simulators: [
    { id: 'crawl', title: 'Crawl a small web', blurb: 'Five sites of eight pages each. Run the crawl, then change the order, the politeness delay and the number of workers. Add the spider trap and find the setting that contains it.', mount: mountCrawl },
    { id: 'bloom', title: 'Bloom filter sizing', blurb: 'How much memory does "have I seen this URL?" take, and how often is the answer wrong?', mount: mountBloom },
  ],
  drills,
  quiz,
  prompts,
};
