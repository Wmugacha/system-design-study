// Topic 5: Design consistent hashing.

import { approx, bytes, compact, exact, pct } from '../../core/format.js';
import { mountRing } from './simulator.js';

const concepts = [
  {
    title: 'The rehashing problem',
    html: `
      <p>To spread keys across N servers, the obvious rule is <code>server = hash(key) mod N</code>. It balances well and needs no lookup table. It also has a serious flaw: N is baked into every answer. Add or remove one server and almost every key maps to a different server.</p>
      <p>For a cache cluster that means nearly every lookup misses at once and the full load lands on the database. For a storage cluster it means moving almost all the data. The goal of consistent hashing is that a change in membership moves only the keys that have to move: about one N-th of them.</p>`,
  },
  {
    title: 'The ring',
    html: `
      <p>Picture the whole output range of the hash function bent into a circle. Hash each server's name to place it on the circle. To find the server for a key, hash the key to a point on the same circle and walk clockwise until you meet a server.</p>
      <ul>
        <li><strong>Adding a server</strong> takes over only the keys between it and the previous server on the ring. Every other key stays where it was.</li>
        <li><strong>Removing a server</strong> hands only its keys to the next server clockwise.</li>
      </ul>
      <p>In code the ring is a sorted list of positions, and a lookup is a binary search for the first position at or after the key's hash.</p>`,
  },
  {
    title: 'Why the basic ring is not enough',
    html: `
      <p>With one position per server, two things go wrong. The arcs between servers are random lengths, so some servers own several times more of the ring than others. And when a server leaves, its entire arc is dumped on one neighbour, which may then fail in turn.</p>
      <p><strong>Virtual nodes</strong> fix both. Each real server is placed on the ring many times under different labels. A server's share is now the sum of many small arcs, which averages out, and when it leaves, its load is scattered across many neighbours instead of one. As a rule of thumb the spread of load shrinks roughly with the square root of the number of virtual nodes: around 100 per server gives a spread near 10% of the mean.</p>
      <table>
        <thead><tr><th>More virtual nodes</th><th>Fewer virtual nodes</th></tr></thead>
        <tbody>
          <tr><td>More even load</td><td>Less metadata to store and gossip</td></tr>
          <tr><td>Failures spread across many servers</td><td>Faster ring rebuilds</td></tr>
          <tr><td>Easy to weight servers by capacity (give big machines more)</td><td>Simpler to reason about and debug</td></tr>
        </tbody>
      </table>`,
  },
  {
    title: 'Where it is used, and what it does not solve',
    html: `
      <p>Consistent hashing is the partitioning scheme behind many key-value stores and distributed caches, it is used by some load balancers to keep a client on the same backend, and it decides replica placement: the replicas of a key live on the next few distinct servers clockwise.</p>
      <p>It does not fix a single very hot key. One celebrity key still lands on one server, however even the ring is. That needs a different remedy: splitting the key, caching it locally, or giving it dedicated capacity.</p>`,
  },
];

const takeaways = [
  'hash mod N remaps almost every key when N changes; a hash ring remaps about one N-th.',
  'Lookup: hash the key, walk clockwise to the first server. Implemented as a binary search over sorted positions.',
  'Virtual nodes even out load and spread the impact of a failure; they cost metadata.',
  'Replicas go on the next distinct servers clockwise.',
  'An even ring does not help with one extremely hot key.',
];

const drills = [
  {
    id: 'moved',
    title: 'How many keys move?',
    generate(rng) {
      const keys = rng.pick([1e6, 10e6, 100e6, 1e9]);
      const n = rng.pick([4, 9, 19, 49, 99]);
      const ringMoved = keys / (n + 1);
      const modMoved = keys * (n / (n + 1));
      return {
        scenario: `A cache cluster holds <strong>${compact(keys)}</strong> keys spread evenly over <strong>${n}</strong> servers. You add one more server. Estimate how many keys change owner under consistent hashing, and under <code>hash(key) mod N</code>.`,
        parts: [
          { id: 'ring', label: 'Keys moved with consistent hashing', unit: 'keys', answer: ringMoved },
          { id: 'mod', label: 'Keys moved with hash mod N', unit: 'keys', answer: modMoved },
        ],
        solution: [
          `On a ring, the new server takes its fair share and nothing else moves: ${compact(keys)} ÷ ${n + 1} ≈ <strong>${compact(ringMoved)}</strong> (${pct(1 / (n + 1), 1)}).`,
          `With mod N, a key stays put only if its hash gives the same remainder for ${n} and ${n + 1}, which happens for about 1 in ${n + 1} keys. So about ${pct(n / (n + 1), 0)} move: <strong>${compact(modMoved)}</strong>.`,
          `The ratio between the two is ${n}: the larger the cluster, the worse mod N looks.`,
        ],
      };
    },
  },
  {
    id: 'ring-metadata',
    title: 'Cost of the ring itself',
    generate(rng) {
      const servers = rng.pick([20, 50, 200, 1000]);
      const vnodes = rng.pick([100, 200, 500]);
      const entryBytes = rng.pick([16, 24, 32]);
      const entries = servers * vnodes;
      const steps = Math.ceil(Math.log2(entries));
      return {
        scenario: `A cluster has <strong>${exact(servers)}</strong> servers, each placed on the ring <strong>${vnodes}</strong> times. Every ring entry (position plus server reference) takes <strong>${entryBytes} bytes</strong>, and lookups use binary search.`,
        parts: [
          { id: 'entries', label: 'Entries on the ring', unit: 'entries', answer: entries },
          { id: 'memory', label: 'Memory for the ring table', unit: 'KB', answer: (entries * entryBytes) / 1e3 },
          { id: 'steps', label: 'Comparisons per lookup, worst case', unit: 'steps', answer: steps, tolerance: 0.15 },
        ],
        solution: [
          `Entries = ${exact(servers)} × ${vnodes} = <strong>${exact(entries)}</strong>.`,
          `Memory = ${exact(entries)} × ${entryBytes} bytes = <strong>${bytes(entries * entryBytes)}</strong>. Small enough for every client to hold a copy.`,
          `Binary search needs about log<sub>2</sub>(${exact(entries)}) ≈ ${Math.log2(entries).toFixed(1)}, so <strong>${steps} comparisons</strong>. Virtual nodes are cheap to look up; their real cost is rebuilding and distributing the table when membership changes.`,
        ],
      };
    },
  },
  {
    id: 'failure-load',
    title: 'Load after a server fails',
    generate(rng) {
      const n = rng.pick([4, 5, 8, 10, 20]);
      const utilisation = rng.pick([40, 50, 60, 70]);
      const withVnodes = (utilisation * n) / (n - 1);
      const neighbour = utilisation * 2;
      return {
        scenario: `<strong>${n}</strong> servers share load evenly and each runs at <strong>${utilisation}%</strong> of its capacity. One server fails. Compare a ring with many virtual nodes, where the lost load spreads evenly over the survivors, with a ring that has one position per server, where it all falls on the next server clockwise.`,
        parts: [
          { id: 'spread', label: 'Utilisation of each survivor, with virtual nodes', unit: '%', answer: withVnodes, tolerance: 0.1 },
          { id: 'neighbour', label: 'Utilisation of the unlucky neighbour, without', unit: '%', answer: neighbour, tolerance: 0.1 },
        ],
        solution: [
          `Total load is ${n} × ${utilisation}% = ${n * utilisation}% of one server. Spread over ${n - 1} survivors: ${n * utilisation} ÷ ${n - 1} ≈ <strong>${approx(withVnodes, 3)}%</strong> each.`,
          `Without virtual nodes the neighbour carries its own load plus all of the failed server's: ${utilisation}% + ${utilisation}% = <strong>${neighbour}%</strong>.`,
          neighbour > 100
            ? 'Over 100% means the neighbour is overloaded and likely to fail as well, pushing an even larger load onto the next server: a cascading failure.'
            : 'The neighbour survives here, but with far less headroom than its peers. At higher starting utilisation it would be pushed past 100% and the failure would cascade.',
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'rehash',
      q: 'A cache cluster routes with hash(key) mod N. One of ten servers is removed. What happens?',
      options: [
        'Most keys now map to a different server, so most lookups miss',
        'Only the keys from the removed server are affected',
        'Nothing changes until the cache is restarted',
        'Exactly half the keys move',
      ],
      answer: 0,
      why: 'Changing N changes the remainder for almost every hash value. Roughly nine keys in ten land somewhere new.',
    },
    {
      id: 'which-move',
      q: 'On a hash ring, a new server is placed between servers A and B (going clockwise: A, new, B). Which keys move?',
      options: [
        'Keys located between A and the new server, which used to belong to B',
        'All keys that belonged to A',
        'All keys that belonged to B',
        'A random tenth of all keys',
      ],
      answer: 0,
      why: 'Keys go clockwise to the first server. Those between A and the new server now meet the new server before B. Keys between the new server and B still reach B.',
    },
    {
      id: 'vnodes',
      q: 'What is the main purpose of virtual nodes?',
      options: [
        'To make each server\'s share of the ring more even and spread the effect of a failure',
        'To encrypt keys on the ring',
        'To reduce the memory needed for the ring',
        'To remove the need for a hash function',
      ],
      answer: 0,
      why: 'One position per server gives random, uneven arcs. Many positions average out. They cost more metadata, not less.',
    },
    {
      id: 'fraction',
      q: 'With consistent hashing, about what fraction of keys moves when a cluster grows from N to N + 1 servers?',
      options: ['1 / (N + 1)', '1 / 2', 'N / (N + 1)', 'None'],
      answer: 0,
      why: 'The new server should end up with an equal share, and those are the only keys that need to move.',
    },
    {
      id: 'lookup',
      q: 'How is a key\'s server found efficiently on a ring with thousands of positions?',
      options: [
        'Binary search over the sorted positions for the first one at or after the key\'s hash',
        'Linear scan of every server',
        'A modulo by the number of positions',
        'Asking each server whether it owns the key',
      ],
      answer: 0,
      why: 'The ring is kept as a sorted array or tree, so a lookup is logarithmic in the number of positions, wrapping to the first entry past the end.',
    },
    {
      id: 'hot-key',
      q: 'One key receives 30% of all traffic. Does consistent hashing with many virtual nodes balance the load?',
      options: [
        'No: a single key always maps to a single server',
        'Yes: virtual nodes split a key across servers',
        'Yes: the key moves to the least loaded server automatically',
        'Only if the number of virtual nodes is prime',
      ],
      answer: 0,
      why: 'The ring balances the number of keys, not the traffic per key. A hot key needs its own treatment, such as replication for reads or splitting the key.',
    },
    {
      id: 'weights',
      q: 'Half of the machines in a cluster have twice the capacity of the rest. How can a hash ring account for that?',
      options: [
        'Give the larger machines twice as many virtual nodes',
        'Place the larger machines at even positions',
        'Use a faster hash function for the larger machines',
        'It cannot; all servers must be identical',
      ],
      answer: 0,
      why: 'A server\'s share of the ring is proportional to its number of positions, so virtual node counts double as weights.',
    },
  ],
  short: [
    {
      id: 'explain',
      q: 'Explain the rehashing problem and how consistent hashing avoids it.',
      model: 'With hash(key) mod N the number of servers is part of the formula, so adding or removing a server changes the result for nearly every key, causing mass cache misses or data movement. Consistent hashing places servers and keys on the same circular hash space and assigns each key to the first server clockwise. A membership change then affects only the arc next to the server that joined or left, about one N-th of the keys.',
      points: ['mod N ties every mapping to the server count', 'Servers and keys hashed onto one ring', 'Key belongs to the next server clockwise', 'Only neighbouring keys move: about K / N'],
    },
    {
      id: 'vnode-tradeoff',
      q: 'What two problems does the basic ring have, and what is the cost of the usual fix?',
      model: 'Arcs between servers are uneven, so load is unbalanced; and when a server fails its whole load lands on a single neighbour, risking a cascade. Virtual nodes solve both by giving each server many positions. The cost is a larger ring table to store, synchronise and rebuild on every membership change.',
      points: ['Uneven partition sizes', 'Failure load dumped on one neighbour', 'Virtual nodes give many positions per server', 'Cost: more metadata and heavier rebalancing'],
    },
    {
      id: 'replicas',
      q: 'How does a ring decide where replicas of a key are stored, and what must you watch for with virtual nodes?',
      model: 'The key is stored on the first server clockwise and replicated to the following servers until the required number of copies is reached. With virtual nodes, consecutive positions may belong to the same physical machine, so the walk must skip positions until it has found distinct servers, ideally in different racks or data centers.',
      points: ['Owner is the first server clockwise', 'Replicas on the next servers clockwise', 'Skip virtual nodes of a machine already chosen', 'Prefer distinct racks or data centers'],
    },
  ],
};

const prompts = [
  {
    id: 'cache-routing',
    title: 'Client-side routing for a cache cluster',
    brief: `<p>An application tier of 300 servers reads from a cache cluster of 40 nodes. Cache nodes are added a few at a time as traffic grows and occasionally fail. Today the clients route with hash mod N, and every change to the cluster causes a spike of database load.</p>
      <p>Design the routing scheme and the way clients learn about membership.</p>`,
    checklist: [
      'Explains why mod N causes a miss storm on every membership change',
      'Uses a hash ring with virtual nodes and gives a rough count per node',
      'Estimates the fraction of keys that move when a node is added',
      'Describes how all 300 clients get the same view of the ring (configuration service, versioning)',
      'Handles a failed node: detection, removal, and what happens to its keys',
      'Addresses a returning or new node starting cold (warming, gradual weight increase)',
      'Considers nodes of different sizes through weights',
      'Mentions hot keys as a separate problem and proposes a mitigation',
      'Monitors per-node load and hit ratio to verify balance',
    ],
  },
  {
    id: 'reshard',
    title: 'Grow a sharded database from 8 to 12 shards',
    brief: `<p>A user database is split across 8 shards by <code>user_id mod 8</code>. The shards are nearly full. You need to reach 12 shards with minimal downtime, and you expect to grow again within a year.</p>
      <p>Design the new partitioning scheme and the migration.</p>`,
    checklist: [
      'Quantifies how much data mod 12 would move compared with a ring or logical-shard scheme',
      'Chooses a scheme that makes the next growth step cheap (ring with virtual nodes, or many logical shards mapped to physical ones)',
      'Describes the migration: copy, catch up, verify, switch',
      'Keeps reads and writes correct while data is in motion (dual writes or a routing table with per-range state)',
      'Throttles the migration to protect production traffic',
      'Has a rollback path at each stage',
      'Explains how application servers learn the new mapping atomically',
      'Verifies data after the move and cleans up the old copies',
    ],
  },
  {
    id: 'sticky-connections',
    title: 'Spread long-lived connections over chat servers',
    brief: `<p>A chat product holds a persistent connection from every online user to one of several hundred connection servers. Other services need to find which server holds a given user's connection, and servers are regularly drained for deploys.</p>
      <p>Evaluate consistent hashing on user ID as the placement rule, and design what you would actually build.</p>`,
    checklist: [
      'States the benefit: any service can compute a user\'s server without a lookup',
      'Works out what happens on server add or removal: about 1/N of users reconnect',
      'Notes that the ring balances user counts, not message volume',
      'Handles draining for deploys without a reconnect storm (stagger, backoff with jitter)',
      'Compares with the alternative: least-loaded placement plus a user-to-server lookup table',
      'Covers failure detection and how quickly routing reflects it',
      'Considers bounded load so that no server exceeds a cap',
      'Chooses one approach and justifies it against the other',
    ],
  },
];

export default {
  id: 'consistent-hashing',
  number: 5,
  title: 'Design consistent hashing',
  short: 'Consistent hashing',
  tagline: 'Spread keys over servers so that adding or losing one disturbs as little as possible.',
  concepts,
  takeaways,
  simulators: [
    { id: 'ring', title: 'Hash ring', blurb: 'Add and remove servers and watch which keys change owner. Start with one position per server to see the imbalance, then raise the number of virtual nodes.', mount: mountRing },
  ],
  drills,
  quiz,
  prompts,
};
