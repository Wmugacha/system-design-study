// Topic 6: Design a key-value store.

import { approx, bytes, compact, exact } from '../../core/format.js';
import { quorumLatency, gossipRounds } from './logic.js';
import { mountQuorum, mountClocks } from './simulator.js';

const concepts = [
  {
    title: 'From one machine to many',
    html: `
      <p>A key-value store offers two operations: <code>put(key, value)</code> and <code>get(key)</code>. On one machine it is a hash table in memory, perhaps with compression and with cold data pushed to disk. That design ends when the data no longer fits or the machine fails, and from then on every decision is about distribution.</p>
      <p>The <strong>CAP theorem</strong> frames the choice. A distributed store wants consistency (every client sees the same data), availability (every request gets an answer) and partition tolerance (it keeps working when the network splits). Networks do split, so partition tolerance is not optional, and during a split you must give up one of the other two: refuse some requests to stay consistent (CP), or answer everything and reconcile later (AP).</p>`,
  },
  {
    title: 'Partitioning and replication',
    html: `
      <p>Data is spread over servers with <strong>consistent hashing</strong> (topic 5), so servers can be added and removed with little data movement and can be weighted by capacity.</p>
      <p>Each key is then <strong>replicated</strong> to N servers: its owner on the ring and the next N − 1 distinct servers clockwise, ideally in different racks or data centers so that one failure cannot take every copy.</p>`,
  },
  {
    title: 'Tunable consistency: N, W and R',
    html: `
      <p>With N copies of each key, a coordinator sends every operation to all N replicas but only waits for some of them. <strong>W</strong> is how many must acknowledge a write; <strong>R</strong> is how many must answer a read.</p>
      <table>
        <thead><tr><th>Setting</th><th>Effect</th></tr></thead>
        <tbody>
          <tr><td>W + R &gt; N</td><td>Every read set overlaps every write set, so a read always sees the latest acknowledged write</td></tr>
          <tr><td>W + R ≤ N</td><td>A read may miss the latest write; replicas converge later (eventual consistency)</td></tr>
          <tr><td>R = 1, W = N</td><td>Fast reads, slow and fragile writes</td></tr>
          <tr><td>W = 1, R = N</td><td>Fast writes, slow and fragile reads</td></tr>
          <tr><td>N = 3, W = 2, R = 2</td><td>The common balanced choice</td></tr>
        </tbody>
      </table>
      <p>Latency follows the same numbers: an operation is as slow as the slowest replica it waits for, so smaller W and R are faster and survive more failures, at the price of weaker guarantees.</p>`,
  },
  {
    title: 'Versions and conflicts',
    html: `
      <p>If the store stays available during a partition, two clients can update the same key on different replicas. The store must notice that the two versions conflict instead of silently keeping one.</p>
      <p>A <strong>vector clock</strong> does this. Each version carries a list of (server, counter) pairs. A server that handles a write adds one to its own counter. If every counter in version X is less than or equal to the matching counter in version Y, then Y descends from X and replaces it. If each has a counter the other lacks or is behind on, the versions are concurrent: both are kept and handed to the next reader, which merges them and writes back.</p>
      <p>The costs are that clients must contain merge logic, and that clocks grow as more servers handle writes, so real systems cap their length and accept an occasional lost ordering.</p>`,
  },
  {
    title: 'Detecting and surviving failures',
    html: `
      <ul>
        <li><strong>Detection: gossip.</strong> Every node keeps a membership list with a heartbeat counter per node, increments its own, and periodically sends the list to a few random peers. A node whose counter has not advanced for a while is treated as down. No single node's opinion decides.</li>
        <li><strong>Temporary failure: sloppy quorum and hinted handoff.</strong> Instead of failing the operation, the coordinator uses the first healthy servers on the ring. A stand-in holds the write with a hint and passes it on when the intended replica returns.</li>
        <li><strong>Permanent failure: anti-entropy.</strong> Replicas compare their data and repair differences. A <strong>Merkle tree</strong>, a tree of hashes over key ranges, lets two replicas find the ranges that differ by comparing a handful of hashes instead of all the data.</li>
        <li><strong>Data center outage:</strong> replicate across data centers so another can serve.</li>
      </ul>`,
  },
  {
    title: 'Inside one node: the write and read paths',
    html: `
      <p><strong>Write:</strong> append to a commit log on disk for durability, then update an in-memory table (the memtable). When the memtable is full it is written out as a sorted, immutable file (an SSTable), and old files are merged in the background.</p>
      <p><strong>Read:</strong> check the memtable. On a miss, a <strong>Bloom filter</strong> per SSTable says which files might hold the key, with no false negatives, so only those are read from disk.</p>`,
  },
];

const takeaways = [
  'During a partition you choose between consistency and availability; partition tolerance is a given.',
  'Consistent hashing places data; each key is replicated to the next N distinct servers.',
  'W + R > N gives strong consistency; smaller W or R buys speed and availability.',
  'Vector clocks detect concurrent writes; the client resolves them.',
  'Gossip detects failures, hinted handoff covers short ones, Merkle-tree anti-entropy repairs long ones.',
  'Writes: commit log, memtable, SSTable. Reads: memtable, Bloom filter, SSTable.',
];

const drills = [
  {
    id: 'cluster-size',
    title: 'Size the cluster',
    generate(rng) {
      const keys = rng.pick([1e9, 5e9, 20e9, 100e9]);
      const pairBytes = rng.pick([500, 1000, 2000, 5000]);
      const n = rng.pick([3, 3, 5]);
      const nodeTb = rng.pick([1, 2, 4]);
      const raw = keys * pairBytes;
      const replicated = raw * n;
      const nodes = Math.ceil(replicated / (nodeTb * 1e12));
      return {
        scenario: `A store must hold <strong>${compact(keys)}</strong> key-value pairs averaging <strong>${bytes(pairBytes)}</strong> each, with <strong>${n}</strong> copies of every pair. Each server contributes <strong>${nodeTb} TB</strong> of usable disk.`,
        parts: [
          { id: 'raw', label: 'Data before replication', unit: 'TB', answer: raw / 1e12 },
          { id: 'replicated', label: 'Data including all copies', unit: 'TB', answer: replicated / 1e12 },
          { id: 'nodes', label: 'Servers needed for storage alone', unit: 'servers', answer: nodes },
        ],
        solution: [
          `One copy = ${compact(keys)} × ${bytes(pairBytes)} = <strong>${bytes(raw)}</strong>.`,
          `With ${n} copies = <strong>${bytes(replicated)}</strong>.`,
          `${bytes(replicated)} ÷ ${nodeTb} TB per server, rounded up = <strong>${exact(nodes)} servers</strong>. Leave headroom on top: compaction and rebalancing need free space, so running disks more than about two-thirds full is risky.`,
        ],
      };
    },
  },
  {
    id: 'quorum-latency',
    title: 'Quorum latency',
    generate(rng) {
      const n = rng.pick([3, 5]);
      const latencies = Array.from({ length: n }, (_, i) => rng.int(2, 9) * (i + 1) + rng.int(0, 4)).sort((a, b) => a - b);
      latencies[n - 1] += rng.pick([40, 80, 150]); // one replica is far away or slow
      const w = rng.int(2, n);
      const r = rng.int(1, n - 1);
      const writeLatency = quorumLatency(latencies, w);
      const readLatency = quorumLatency(latencies, r);
      return {
        scenario: `A key has <strong>${n}</strong> replicas. From the coordinator, they respond in <strong>${latencies.join(' ms, ')} ms</strong>. The coordinator sends each request to all replicas at once and returns as soon as enough have answered. The store is configured with <strong>W = ${w}</strong> and <strong>R = ${r}</strong>.`,
        parts: [
          { id: 'write', label: 'Latency of a write', unit: 'ms', answer: writeLatency, tolerance: 0.05 },
          { id: 'read', label: 'Latency of a read', unit: 'ms', answer: readLatency, tolerance: 0.05 },
          { id: 'all', label: 'Latency of a write if W were raised to N', unit: 'ms', answer: latencies[n - 1], tolerance: 0.05 },
        ],
        solution: [
          `A write returns when the ${w}${['th', 'st', 'nd', 'rd'][w] ?? 'th'} fastest replica has acknowledged: <strong>${writeLatency} ms</strong>.`,
          `A read returns when the ${r}${['th', 'st', 'nd', 'rd'][r] ?? 'th'} fastest replica has answered: <strong>${readLatency} ms</strong>.`,
          `With W = N the write must wait for the slowest replica: <strong>${latencies[n - 1]} ms</strong>. One distant or struggling replica then sets the latency of every write.`,
          `For reference, W + R = ${w + r} against N = ${n}, so the configuration as given is ${w + r > n ? 'strongly consistent' : 'eventually consistent'}.`,
        ],
      };
    },
  },
  {
    id: 'gossip',
    title: 'How fast does gossip spread?',
    generate(rng) {
      const nodes = rng.pick([100, 500, 1000, 5000, 10000]);
      const fanout = rng.pick([1, 2, 3]);
      const intervalMs = rng.pick([200, 500, 1000]);
      const rounds = gossipRounds(nodes, fanout);
      return {
        scenario: `In a cluster of <strong>${exact(nodes)}</strong> nodes, every node that knows a piece of news tells <strong>${fanout}</strong> randomly chosen node${fanout === 1 ? '' : 's'} once every <strong>${intervalMs} ms</strong>. One node learns that a peer has failed. Ignore wasted messages to nodes that already know.`,
        parts: [
          { id: 'rounds', label: 'Gossip rounds until every node knows', unit: 'rounds', answer: rounds, tolerance: 0.15 },
          { id: 'time', label: 'Time for the news to reach everyone', unit: 'seconds', answer: (rounds * intervalMs) / 1000, tolerance: 0.25 },
        ],
        solution: [
          `Each round the informed group multiplies by ${fanout + 1} (everyone who knows, plus the ${fanout} they each tell).`,
          `Rounds = log<sub>${fanout + 1}</sub>(${exact(nodes)}) ≈ ${approx(Math.log(nodes) / Math.log(fanout + 1), 3)}, rounded up to <strong>${rounds} rounds</strong>.`,
          `Time = ${rounds} × ${intervalMs} ms = <strong>${approx((rounds * intervalMs) / 1000)} s</strong>. Growth is exponential, so even a tenfold larger cluster adds only a few rounds. Real gossip takes a little longer because some messages land on nodes that already know.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'cap',
      q: 'A network partition separates two replicas. What does a system that favours consistency (CP) do?',
      options: [
        'Refuses some operations until the partition heals, so that clients never see conflicting data',
        'Accepts writes on both sides and merges them later',
        'Returns whatever each side has, even if stale',
        'Deletes the smaller side\'s data',
      ],
      answer: 0,
      why: 'Choosing consistency under a partition means sacrificing availability: the system would sooner return an error than risk divergent data. An AP system does the opposite.',
    },
    {
      id: 'strong',
      q: 'A store uses N = 3, W = 2, R = 2. Is a read guaranteed to see the latest acknowledged write?',
      options: [
        'Yes, because W + R > N forces the read set and write set to share a replica',
        'No, because W is less than N',
        'Only if all three replicas are up',
        'Only if the client retries',
      ],
      answer: 0,
      why: 'Two replicas acknowledged the write and two are read; among three replicas those sets must overlap in at least one.',
    },
    {
      id: 'fast-read',
      q: 'Which configuration gives the fastest reads while keeping strong consistency?',
      options: ['R = 1, W = N', 'R = N, W = 1', 'R = 1, W = 1', 'R = N, W = N'],
      answer: 0,
      why: 'Reading one replica is as fast as it gets; to stay consistent every replica must then have every write. The cost is slow writes that fail if any replica is down.',
    },
    {
      id: 'clocks',
      q: 'Two versions of a key carry the vector clocks [Sx:2, Sy:1] and [Sx:2, Sz:1]. How are they related?',
      options: [
        'They are concurrent: a conflict that must be reconciled',
        'The first is an ancestor of the second',
        'The second is an ancestor of the first',
        'They are the same version',
      ],
      answer: 0,
      why: 'Each has a counter the other lacks (Sy in one, Sz in the other), so neither descends from the other. Both are kept as siblings until a client merges them.',
    },
    {
      id: 'hinted',
      q: 'What is hinted handoff?',
      options: [
        'A healthy node accepts writes for an unreachable replica and forwards them when it returns',
        'A client is told which node to retry on',
        'A replica asks its neighbours for missing ranges using hashes',
        'A node hands its whole key range to a new node when it retires',
      ],
      answer: 0,
      why: 'It keeps writes available through short outages. Repair after long outages is the job of anti-entropy.',
    },
    {
      id: 'merkle',
      q: 'Why do replicas compare Merkle trees during anti-entropy?',
      options: [
        'To find the key ranges that differ by exchanging a few hashes instead of all the data',
        'To decide which replica becomes the leader',
        'To compress data on disk',
        'To detect failed nodes faster than gossip',
      ],
      answer: 0,
      why: 'If two root hashes match, the replicas are identical. If not, they descend only into the subtrees whose hashes differ, so the work is proportional to the differences.',
    },
    {
      id: 'write-path',
      q: 'On a single storage node, what is the usual order of steps for a write?',
      options: [
        'Append to the commit log, update the memtable, later flush to an SSTable',
        'Write the SSTable, then the memtable, then the commit log',
        'Update the Bloom filter, then the SSTable',
        'Write to every SSTable that contains the key',
      ],
      answer: 0,
      why: 'The commit log makes the write durable at once; the memtable makes it readable; flushing to sorted files happens in the background.',
    },
  ],
  short: [
    {
      id: 'nwr',
      q: 'Explain N, W and R and how you would set them for a read-heavy workload that must not return stale data.',
      model: 'N is the number of replicas of each key, W the number that must acknowledge a write and R the number that must answer a read. Strong consistency needs W + R > N so that the sets overlap. For a read-heavy workload make reads cheap: a small R with a correspondingly large W, for example N = 3, R = 1, W = 3, accepting slower writes that fail when a replica is down; N = 3, R = 2, W = 2 is the safer middle ground.',
      points: ['Definitions of N, W, R', 'W + R > N for strong consistency', 'Small R, large W favours reads', 'Trade-off: write latency and write availability'],
    },
    {
      id: 'vector-clocks',
      q: 'How do vector clocks detect conflicting writes, and what are their drawbacks?',
      model: 'Each version carries a counter per server that has coordinated a write to it. If one clock is greater than or equal to another in every position, it descends from it and supersedes it. If each is ahead in some position, the writes were concurrent and both versions are kept for a client to merge. Drawbacks: the client must implement reconciliation, and clocks grow with the number of coordinating servers, so they are truncated at some threshold, which can lose ancestry information.',
      points: ['Per-server counters attached to each version', 'Descendant if every counter is at least as large', 'Otherwise concurrent: keep siblings', 'Client-side merge logic required', 'Clock growth and truncation'],
    },
    {
      id: 'failures',
      q: 'Contrast how a Dynamo-style store handles a replica that is down for a minute with one that is down for a day.',
      model: 'For a short outage the coordinator uses a sloppy quorum: it sends the write to the next healthy node, which stores it with a hint and hands it back when the original replica returns, so availability is preserved. For a long outage hints are not enough; the returning replica is synchronised by anti-entropy, comparing Merkle trees with its peers to find and copy only the ranges that differ. In both cases gossip is what tells the cluster the node is down or back.',
      points: ['Gossip-based failure detection', 'Sloppy quorum and hinted handoff for temporary failures', 'Anti-entropy with Merkle trees for permanent or long failures', 'Only differing ranges are transferred'],
    },
  ],
};

const prompts = [
  {
    id: 'dynamo-style',
    title: 'A distributed key-value store',
    brief: `<p>Design a key-value store for small values (under 10 KB) that must hold far more data than one machine can, stay available through server and network failures, scale by adding machines, and let each application choose how consistent it needs to be.</p>`,
    checklist: [
      'States the CAP position and why availability or consistency is favoured',
      'Partitions data with consistent hashing and virtual nodes',
      'Replicates each key to N distinct servers, across racks or data centers',
      'Explains N, W, R and gives at least two configurations with their trade-offs',
      'Handles concurrent writes: vector clocks or another versioning scheme, and who resolves conflicts',
      'Detects failures with gossip or an equivalent decentralised method',
      'Covers temporary failures (sloppy quorum, hinted handoff) and permanent ones (anti-entropy, Merkle trees)',
      'Describes the write path (commit log, memtable, SSTable) and read path (Bloom filter)',
      'Has no single coordinator whose failure stops the cluster',
    ],
  },
  {
    id: 'session-store',
    title: 'A session store for sign-in',
    brief: `<p>A sign-in service keeps one session record per logged-in device: about 200 million sessions, read on every API call and written at login, logout and periodic refresh. When a user logs out or an account is locked, the session must stop working everywhere within a second or two. The service runs in three regions.</p>
      <p>Design the store and choose its consistency settings operation by operation.</p>`,
    checklist: [
      'Estimates read and write rates and the memory needed for 200 million records',
      'Recognises the workload is read-dominated and latency-sensitive',
      'Chooses replication and quorum settings for reads, and justifies them',
      'Treats revocation (logout, lock) as needing stronger guarantees than ordinary refreshes',
      'Explains how a revocation propagates across regions and what the worst-case delay is',
      'Uses expiry (TTL) so abandoned sessions clean themselves up',
      'Says what happens to sign-in when one region is partitioned from the others',
      'Considers a local cache in front of the store and how revocation invalidates it',
    ],
  },
  {
    id: 'cart',
    title: 'A shopping cart that never loses an item',
    brief: `<p>An online shop wants "add to cart" to succeed always, even when data centers cannot talk to each other. A customer might add items from a phone and a laptop at the same time while a partition is in progress.</p>
      <p>Design how the cart is stored, how conflicting versions arise and how they are merged. Be explicit about what can go wrong with your merge rule.</p>`,
    checklist: [
      'Chooses availability over consistency and says why that suits a cart',
      'Uses small W and R with replication across data centers',
      'Explains how two versions of one cart come to exist',
      'Detects the conflict with vector clocks or equivalent version metadata',
      'Defines a merge rule (for example, union of items) and where it runs',
      'Identifies the weakness of the merge rule, such as removed items reappearing',
      'Proposes a fix or mitigation (tombstones, per-item operations, a mergeable data type)',
      'Keeps payment and stock reservation out of this eventually consistent path',
    ],
  },
];

export default {
  id: 'key-value-store',
  number: 6,
  title: 'Design a key-value store',
  short: 'Key-value store',
  tagline: 'Partitioning, replication, quorums and conflict handling in one system.',
  concepts,
  takeaways,
  simulators: [
    { id: 'quorum', title: 'Quorum lab', blurb: 'Set N, W and R, take replicas down, then write and read. Replication to the replicas that did not acknowledge is delayed until you let it through, which is when stale reads become possible.', mount: mountQuorum },
    { id: 'clocks', title: 'Vector clock lab', blurb: 'Two clients write to the same key through three servers. Watch the clocks grow, create a conflict, then resolve it.', mount: mountClocks },
  ],
  drills,
  quiz,
  prompts,
};
