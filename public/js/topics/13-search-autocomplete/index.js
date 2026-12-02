// Topic 13: Design a search autocomplete system.

import { approx, bytes, compact } from '../../core/format.js';
import { mountAutocomplete } from './simulator.js';

const concepts = [
  {
    title: 'Two services with opposite needs',
    html: `
      <p>As a user types, the search box offers the most popular queries beginning with what has been typed so far. Suggestions must appear within roughly 100 ms or typing feels sticky, they must be relevant and ordered by popularity, and the system must take a request on almost every keystroke from every user.</p>
      <p>The design splits into two services. The <strong>query service</strong> answers "what are the top k completions of this prefix?" and must be extremely fast. The <strong>data gathering service</strong> works out which queries are popular and can be slow, because popularity does not change from minute to minute for most products.</p>`,
  },
  {
    title: 'The data structure: a trie with answers stored in it',
    html: `
      <p>Looking up prefixes in a relational table with <code>LIKE 'prefix%'</code> works for small data and falls over at scale. The standard structure is a <strong>trie</strong>: a tree where each node is a prefix, the root is the empty string, and each child extends its parent by one character. Nodes that end a real query carry its frequency.</p>
      <p>A plain trie is still too slow: find the prefix node, visit every node beneath it to collect complete queries, then sort them. Two changes make lookup effectively constant-time:</p>
      <ul>
        <li><strong>Limit prefix length.</strong> Nobody types hundreds of characters into a search box, so cap it at a small number such as 50. Finding the prefix node is then a bounded number of steps.</li>
        <li><strong>Cache the top k at every node.</strong> Each node stores the k most frequent queries beneath it. A lookup walks to the prefix node and returns its list, with no traversal and no sorting.</li>
      </ul>
      <p>The price is memory: every node now carries a list. That is the classic exchange of space for time, and here it is clearly worth it.</p>`,
  },
  {
    title: 'Keeping the trie up to date',
    html: `
      <p>Updating the trie on every search would slow the query service down and achieve little, because the top suggestions for most prefixes are stable. Instead the pipeline is offline:</p>
      <ol>
        <li><strong>Analytics logs</strong> record raw searches, append-only.</li>
        <li><strong>Aggregators</strong> roll the logs up into (query, count) per period. A week is a typical period; a product driven by current events needs a much shorter one.</li>
        <li><strong>Workers</strong> build a new trie from the aggregated counts and write it to the trie database.</li>
        <li>A <strong>trie cache</strong> in memory serves reads and is refreshed from the database, for example from a weekly snapshot.</li>
      </ol>
      <p>The trie database can be a document store holding serialised snapshots, or a key-value store where each prefix is a key and the node's data is the value.</p>`,
  },
  {
    title: 'A fast query path',
    html: `
      <p>A request goes through the load balancer to an API server, which reads the prefix node from the trie cache, falling back to the trie database on a miss. Further savings come from the client:</p>
      <ul>
        <li><strong>Asynchronous requests</strong> fetch suggestions without reloading the page.</li>
        <li><strong>Browser caching.</strong> Suggestions for a prefix change slowly, so responses can be cached in the browser for an hour or so.</li>
        <li><strong>Sampling.</strong> Logging every search is expensive; logging one in every N is usually enough to rank popularity.</li>
      </ul>
      <p>A <strong>filter layer</strong> in front of the cache removes suggestions that are hateful, violent, explicit or dangerous. They are removed from the stored trie asynchronously so the next build is clean.</p>`,
  },
  {
    title: 'Scaling the storage',
    html: `
      <p>When the trie outgrows one server it is sharded by prefix. Splitting on the first letter is the obvious scheme, and a poor one on its own: far more queries begin with "s" than with "x". A <strong>shard map</strong> built from historical query distribution assigns ranges so that each shard holds a similar amount, for example giving "s" its own shard while "u" to "z" share one.</p>
      <p>Extensions that come up in interviews: other languages (store Unicode characters in nodes), different top queries per country (separate tries, served from nearby), and trending queries (a faster pipeline with more weight on recent searches, since a weekly rebuild cannot keep up).</p>`,
  },
];

const takeaways = [
  'Split fast reads (query service) from slow, offline updates (data gathering).',
  'A trie with the top k cached at each node, plus a cap on prefix length, answers a lookup in constant time.',
  'Rebuild the trie periodically from aggregated, possibly sampled, logs; do not update it per search.',
  'Use asynchronous requests and browser caching; filter unsafe suggestions before returning them.',
  'Shard by prefix using a map derived from real query distribution, not by first letter alone.',
];

const drills = [
  {
    id: 'qps',
    title: 'Requests per keystroke',
    generate(rng) {
      const dau = rng.pick([1e6, 10e6, 50e6, 100e6]);
      const searches = rng.pick([5, 10, 20]);
      const chars = rng.pick([10, 15, 20]);
      const perDay = dau * searches * chars;
      const qps = perDay / 86_400;
      return {
        scenario: `A search product has <strong>${compact(dau)}</strong> daily active users who each run <strong>${searches}</strong> searches a day. A search is typed as about <strong>${chars}</strong> characters, and the client requests suggestions after every character. Peak traffic is twice the average.`,
        parts: [
          { id: 'day', label: 'Suggestion requests per day', unit: 'billion', answer: perDay / 1e9 },
          { id: 'avg', label: 'Average request rate', unit: 'per second', answer: qps },
          { id: 'peak', label: 'Peak request rate', unit: 'per second', answer: qps * 2 },
        ],
        solution: [
          `Requests per day = ${compact(dau)} × ${searches} × ${chars} = <strong>${compact(perDay)}</strong>.`,
          `Average = ${compact(perDay)} ÷ 86,400 ≈ <strong>${approx(qps)} per second</strong>; peak ≈ <strong>${approx(qps * 2)} per second</strong>.`,
          `The multiplier that surprises people is the ${chars}: autocomplete traffic is the search traffic times the query length. Waiting for a short pause in typing before sending a request cuts this substantially.`,
        ],
      };
    },
  },
  {
    id: 'new-data',
    title: 'New query data per day',
    generate(rng) {
      const dau = rng.pick([10e6, 50e6, 100e6]);
      const searches = rng.pick([5, 10, 20]);
      const queryBytes = rng.pick([20, 30, 40]);
      const newShare = rng.pick([0.1, 0.2, 0.3]);
      const perDay = dau * searches * queryBytes * newShare;
      return {
        scenario: `<strong>${compact(dau)}</strong> users make <strong>${searches}</strong> searches a day. A query averages <strong>${queryBytes} bytes</strong>, and <strong>${Math.round(newShare * 100)}%</strong> of each day's searches are queries never seen before.`,
        parts: [
          { id: 'day', label: 'New query text per day', unit: 'GB', answer: perDay / 1e9 },
          { id: 'year', label: 'New query text per year', unit: 'GB', answer: (perDay * 365) / 1e9 },
        ],
        solution: [
          `Searches per day = ${compact(dau)} × ${searches} = ${compact(dau * searches)}; of which new = × ${Math.round(newShare * 100)}% = ${compact(dau * searches * newShare)}.`,
          `New text = ${compact(dau * searches * newShare)} × ${queryBytes} bytes = <strong>${bytes(perDay)}</strong> a day.`,
          `Per year ≈ <strong>${bytes(perDay * 365)}</strong>. Small compared with most systems: the data is not the hard part here, the latency is.`,
        ],
      };
    },
  },
  {
    id: 'cache-memory',
    title: 'What the top-k cache costs',
    generate(rng) {
      const nodes = rng.pick([50e6, 200e6, 1e9]);
      const k = rng.pick([5, 10]);
      const entryBytes = rng.pick([12, 16]);
      const baseBytes = rng.pick([32, 48]);
      const base = nodes * baseBytes;
      const cache = nodes * k * entryBytes;
      return {
        scenario: `A trie has <strong>${compact(nodes)}</strong> nodes. Without any cached lists a node takes about <strong>${baseBytes} bytes</strong>. Caching the top <strong>${k}</strong> at every node adds ${k} entries of <strong>${entryBytes} bytes</strong> each (a reference to the query and its count).`,
        parts: [
          { id: 'base', label: 'Trie memory without cached lists', unit: 'GB', answer: base / 1e9 },
          { id: 'cache', label: 'Extra memory for the cached lists', unit: 'GB', answer: cache / 1e9 },
          { id: 'factor', label: 'Total memory compared with the plain trie', unit: 'times', answer: (base + cache) / base },
        ],
        solution: [
          `Plain trie = ${compact(nodes)} × ${baseBytes} bytes = <strong>${bytes(base)}</strong>.`,
          `Cached lists = ${compact(nodes)} × ${k} × ${entryBytes} bytes = <strong>${bytes(cache)}</strong>.`,
          `Total = ${bytes(base + cache)}, which is <strong>${approx((base + cache) / base, 3)}×</strong> the plain trie. In exchange a lookup no longer walks a subtree that could hold millions of nodes.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'cache-topk',
      q: 'Why store the top k queries at every trie node?',
      options: [
        'A lookup can return the list at the prefix node without traversing and sorting the subtree',
        'It reduces the memory used by the trie',
        'It makes inserting new queries faster',
        'It removes the need for a hash function',
      ],
      answer: 0,
      why: 'Space is traded for time: more memory per node, but the read path becomes a walk down the prefix and one read.',
    },
    {
      id: 'prefix-cap',
      q: 'What does capping the prefix length at, say, 50 characters achieve?',
      options: [
        'Finding the prefix node takes a bounded number of steps, so it is effectively constant time',
        'It prevents users from typing long queries',
        'It halves the size of the trie',
        'It makes suggestions more relevant',
      ],
      answer: 0,
      why: 'The walk down the trie is proportional to prefix length. With a small fixed cap, that cost is a constant.',
    },
    {
      id: 'no-realtime',
      q: 'Why is the trie usually rebuilt periodically instead of being updated on every search?',
      options: [
        'Per-search updates would slow the read path, and top suggestions change little from one search to the next',
        'Tries cannot be modified once built',
        'Search logs are not available until the end of the week',
        'Users prefer outdated suggestions',
      ],
      answer: 0,
      why: 'The read path must stay fast, and popularity is stable for most prefixes, so an offline rebuild from aggregated logs is cheaper and good enough.',
    },
    {
      id: 'pipeline',
      q: 'What is the correct order of stages in the data gathering pipeline?',
      options: [
        'Analytics logs, aggregators, workers build the trie, trie database, trie cache',
        'Trie cache, trie database, analytics logs, aggregators',
        'Aggregators, analytics logs, trie cache, workers',
        'Workers, trie cache, aggregators, analytics logs',
      ],
      answer: 0,
      why: 'Raw searches are logged, rolled up into counts, turned into a trie by workers, persisted, and then loaded into memory for serving.',
    },
    {
      id: 'browser-cache',
      q: 'Which client-side technique most reduces repeated suggestion requests for the same prefix?',
      options: [
        'Caching responses in the browser for a period such as an hour',
        'Encrypting the request',
        'Sending the whole search history with each request',
        'Opening a new connection for each keystroke',
      ],
      answer: 0,
      why: 'Suggestions for a prefix change slowly, so a cached response can be reused. A short pause before sending while the user is still typing helps further.',
    },
    {
      id: 'filter',
      q: 'Where are harmful suggestions removed so that they are never shown?',
      options: [
        'In a filter layer in front of the trie cache, with asynchronous removal from stored data',
        'In the user\'s browser only',
        'They cannot be removed until the next weekly rebuild',
        'In the analytics logs, by deleting the raw searches',
      ],
      answer: 0,
      why: 'The filter acts immediately on the read path. Physically removing the entries from the trie database happens in the background.',
    },
    {
      id: 'sharding',
      q: 'Why is sharding the trie by first letter alone a poor scheme?',
      options: [
        'Queries are very unevenly distributed across letters, so shards end up very different in size and load',
        'Letters cannot be used as shard keys',
        'It makes lookups slower than a full scan',
        'It prevents the use of a cache',
      ],
      answer: 0,
      why: 'A shard map based on observed distribution can give a busy letter its own shard and group rare letters together.',
    },
  ],
  short: [
    {
      id: 'trie',
      q: 'Explain how the trie is optimised to return suggestions in constant time.',
      model: 'A basic trie lookup has three steps: find the prefix node, traverse its subtree to collect complete queries, and sort them by frequency. Two optimisations remove the expensive parts. Limiting prefix length to a small constant bounds the first step. Caching the top k queries at every node removes the traversal and sort, because the answer is already stored on the prefix node. The cost is extra memory per node.',
      points: ['Three steps: find prefix, traverse subtree, sort', 'Cap on prefix length bounds the walk', 'Top k cached at each node removes traversal and sorting', 'Space traded for time'],
    },
    {
      id: 'gathering',
      q: 'Describe the data gathering service and say when its batch design is not good enough.',
      model: 'Searches are appended to analytics logs. Aggregators roll them up into counts per query for a period, often a week. Workers build a fresh trie from the aggregated data and store it in the trie database, from which the in-memory trie cache is refreshed. Sampling the logs keeps costs down. The batch design fails when popularity changes within hours, as with breaking news: then you need shorter aggregation windows or a streaming layer that weights recent searches and is merged with the slower trie.',
      points: ['Logs, aggregation, trie-building workers', 'Trie database and in-memory cache', 'Sampling', 'Weekly cadence suits stable popularity', 'Trending queries need a faster, recency-weighted path'],
    },
    {
      id: 'scale',
      q: 'How would you scale the trie beyond one server, and what extensions might be asked for?',
      model: 'Shard by prefix. First-letter sharding is uneven, so use a shard map manager that assigns prefix ranges according to historical query volume. Replicate each shard for availability and read capacity. Common extensions are multi-language support by storing Unicode in nodes, per-country tries served from nearby locations because top queries differ by country, and support for trending queries through a faster update path.',
      points: ['Shard by prefix ranges', 'Shard map from historical distribution', 'Replication', 'Unicode for other languages', 'Per-country tries; trending queries'],
    },
  ],
};

const prompts = [
  {
    id: 'classic',
    title: 'Autocomplete for a search engine',
    brief: `<p>Design search autocomplete that returns the five most popular completions for whatever the user has typed, matching only at the start of the query, for English lower-case input. There are 10 million daily active users and suggestions must appear within about 100 ms.</p>`,
    checklist: [
      'Estimates requests per second, noting one request per keystroke',
      'Splits the system into a query service and a data gathering service',
      'Chooses a trie and explains why a relational prefix query does not scale',
      'Caps prefix length and caches the top k at each node',
      'Describes the offline pipeline: logs, aggregation, trie build, storage, cache',
      'States the update cadence and why real-time updates are unnecessary here',
      'Adds client-side savings: asynchronous requests, browser caching, a short typing delay',
      'Includes a filter for unsafe suggestions',
      'Explains sharding with a distribution-aware shard map',
    ],
  },
  {
    id: 'trending',
    title: 'Suggestions that keep up with breaking news',
    brief: `<p>A news search product rebuilds its autocomplete trie weekly. When a major story breaks, the relevant queries do not appear in suggestions for days.</p>
      <p>Redesign the update path so that a query which becomes popular is suggested within five minutes, without losing the stability of the existing system.</p>`,
    checklist: [
      'Keeps the weekly trie as the stable base layer',
      'Adds a streaming aggregation of recent searches over short windows',
      'Weights recent counts more heavily, with decay over time',
      'Merges the fast layer with the base layer at read time or through frequent small updates',
      'Bounds the size of the fast layer (top prefixes only)',
      'Protects against manipulation: bots inflating a query, spam, coordinated abuse',
      'Applies the safety filter to the fast layer as well',
      'Shortens or bypasses browser caching for prefixes that are changing quickly',
      'States how freshness is measured and monitored',
    ],
  },
];

export default {
  id: 'search-autocomplete',
  number: 13,
  title: 'Design a search autocomplete system',
  short: 'Search autocomplete',
  tagline: 'Answer on every keystroke by storing the answers in the tree.',
  concepts,
  takeaways,
  simulators: [
    { id: 'trie', title: 'Type-ahead on a trie', blurb: 'Type a prefix. Compare the work with and without the cached lists, and look at what each node on the path has stored.', mount: mountAutocomplete },
  ],
  drills,
  quiz,
  prompts,
};
