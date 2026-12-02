// Topic 1: Scale from zero to millions of users.

import { approx, bytes, compact, exact, pct } from '../../core/format.js';
import { planCapacity } from './logic.js';
import { mountGrowth, mountCacheLab } from './simulator.js';

const concepts = [
  {
    title: 'Start with one box, then split by job',
    html: `
      <p>Almost every large system began as one server running the web app, the database and the file storage together. That is the right first design: it is cheap, and you do not yet know where the load will land.</p>
      <p>The first split is to give the database its own machine. After that you have two ways to add capacity. <strong>Vertical scaling</strong> means a bigger machine: no code changes, but there is a hard ceiling and still only one of everything. <strong>Horizontal scaling</strong> means more machines: no ceiling in principle, but now requests must be spread across them and no machine may hold anything the others need.</p>
      <table>
        <thead><tr><th></th><th>Scale up (bigger)</th><th>Scale out (more)</th></tr></thead>
        <tbody>
          <tr><td>Effort</td><td>None in the application</td><td>Load balancing, shared state, deployment tooling</td></tr>
          <tr><td>Limit</td><td>Largest machine you can buy</td><td>Usually the database, not the web tier</td></tr>
          <tr><td>Failure</td><td>One machine down means everything is down</td><td>One machine down means less capacity</td></tr>
        </tbody>
      </table>`,
  },
  {
    title: 'Remove every single point of failure',
    html: `
      <p>A <strong>load balancer</strong> gives users one address and forwards each request to a healthy web server. Servers sit on private addresses behind it; health checks take a failed server out of rotation, and adding capacity is just registering another server.</p>
      <p>The database gets the same treatment through <strong>replication</strong>. One primary accepts writes and streams its changes to replicas that serve reads. Most applications read far more than they write, so this also multiplies read capacity. If a replica dies, reads move to the others. If the primary dies, a replica is promoted, and any writes it had not yet received are at risk.</p>
      <p>Replication is usually asynchronous, so replicas trail the primary by a moment. A user who saves a change and reloads may see the old value unless you send their own reads to the primary for a short while.</p>`,
  },
  {
    title: 'Stop doing the same work twice',
    html: `
      <p>A <strong>cache</strong> keeps the results of expensive reads in memory. The common pattern is read-through: look in the cache, and on a miss read the database and store the result with an expiry time. Decisions you must make:</p>
      <ul>
        <li><strong>What to cache:</strong> data read often and changed rarely. A cache is not a database; anything in it can vanish.</li>
        <li><strong>Expiry:</strong> too short and the database is hit again and again; too long and users see stale data.</li>
        <li><strong>Consistency:</strong> the cache and database are updated separately, so decide which stale windows you can live with.</li>
        <li><strong>Eviction:</strong> when memory is full something has to go. LRU is the usual default; the simulator shows where it fails.</li>
        <li><strong>Failure:</strong> one cache server is another single point of failure, and a cold cache after a restart sends the full load to the database.</li>
      </ul>
      <p>A <strong>CDN</strong> is a cache for static files that lives near the user. Images, scripts, styles and video are served from an edge location and never reach your servers. You pay per byte delivered, you need a way to replace a file before its expiry (versioned file names are the simplest), and the site should still work from the origin if the CDN has an outage.</p>`,
  },
  {
    title: 'Make the web tier stateless',
    html: `
      <p>If a web server keeps session data in its own memory, the user must return to that same server. Sticky sessions at the load balancer make this work, but servers can no longer be added, removed or replaced freely, and a crash logs people out.</p>
      <p>The fix is to move session state into a shared store such as a key-value database. Every web server is then interchangeable, and the tier can grow and shrink automatically with traffic. This single change is what makes autoscaling possible.</p>`,
  },
  {
    title: 'Survive losing a data center',
    html: `
      <p>With two or more regions, <strong>geoDNS</strong> sends each user to the nearest one, and if a region fails all traffic is redirected to the survivors. The hard parts are not the routing:</p>
      <ul>
        <li><strong>Data:</strong> each region needs the data, so it must be replicated across regions, usually asynchronously. Decide what happens to writes that had not crossed over when a region failed.</li>
        <li><strong>Capacity:</strong> the surviving region must be able to carry everyone, so each runs well below its limit.</li>
        <li><strong>Sameness:</strong> deployments, configuration and tests must cover every region, or the standby will not work on the day it is needed.</li>
      </ul>`,
  },
  {
    title: 'Decouple with queues, shard last',
    html: `
      <p>A <strong>message queue</strong> sits between the part of the system that accepts work and the part that does it. The web tier publishes a job and returns straight away; workers consume at their own pace. Each side scales on its own, and a burst or a slow consumer becomes a longer queue instead of failed requests.</p>
      <p>By this point the system has many moving parts, so <strong>logs, metrics and automated deployment</strong> stop being optional: you cannot fix what you cannot see.</p>
      <p><strong>Sharding</strong> splits one database into many, each holding the rows for part of the key space. It is the last resort because of what it costs: joins across shards disappear (you denormalise instead), moving data when a shard fills is painful (consistent hashing in topic 5 helps), and one very popular key can overload its shard. The choice of shard key decides how even the split is.</p>`,
  },
];

const takeaways = [
  'Scale in response to a symptom you can name, in roughly this order: split the database, balance and replicate, cache, go stateless, add regions, add queues, shard.',
  'Redundancy at every tier: any single machine should be able to fail without users noticing.',
  'Keep web servers stateless; push state into stores built to hold it.',
  'Cache what is read often and changes rarely, and decide in advance how stale is acceptable.',
  'Sharding is powerful and expensive. Exhaust replicas, caching and bigger hardware first.',
];

const drills = [
  {
    id: 'web-tier',
    title: 'Size the web tier',
    generate(rng) {
      const dau = rng.pick([200e3, 500e3, 1e6, 2e6, 5e6, 10e6]);
      const requestsPerUser = rng.pick([10, 20, 30, 50]);
      const peakFactor = rng.pick([2, 3, 4]);
      const serverQps = rng.pick([200, 400, 500, 800]);
      const plan = planCapacity({ dau, requestsPerUser, peakFactor, serverQps });
      return {
        scenario: `A web application has <strong>${compact(dau)}</strong> daily active users. Each makes about <strong>${requestsPerUser}</strong> requests a day. Peak traffic is <strong>${peakFactor}×</strong> the daily average, and one web server comfortably handles <strong>${serverQps}</strong> requests per second.`,
        parts: [
          { id: 'avg', label: 'Average load', unit: 'QPS', answer: plan.avgQps },
          { id: 'peak', label: 'Peak load', unit: 'QPS', answer: plan.peakQps },
          { id: 'servers', label: 'Web servers to run, including one spare', unit: 'servers', answer: plan.webServers, tolerance: 0.34 },
        ],
        solution: [
          `Requests per day = ${compact(dau)} users × ${requestsPerUser} = <strong>${compact(dau * requestsPerUser)}</strong>.`,
          `A day has 86,400 seconds (round to 10<sup>5</sup> for speed). Average = ${compact(dau * requestsPerUser)} ÷ 86,400 ≈ <strong>${approx(plan.avgQps)} QPS</strong>.`,
          `Peak = ${approx(plan.avgQps)} × ${peakFactor} ≈ <strong>${approx(plan.peakQps)} QPS</strong>.`,
          `Servers for peak = ${approx(plan.peakQps)} ÷ ${serverQps}, rounded up = ${plan.serversForLoad}. Add one spare so a failure does not cause an overload: <strong>${plan.webServers} servers</strong>.`,
        ],
      };
    },
  },
  {
    id: 'cache-offload',
    title: 'What a cache buys the database',
    generate(rng) {
      const readQps = rng.pick([2000, 5000, 10000, 20000, 50000]);
      const hit = rng.pick([0.8, 0.9, 0.95, 0.99]);
      const replicaQps = rng.pick([500, 1000, 2000]);
      const dbReads = readQps * (1 - hit);
      const before = Math.ceil(readQps / replicaQps);
      const after = Math.max(1, Math.ceil(dbReads / replicaQps));
      return {
        scenario: `At peak the application issues <strong>${exact(readQps)}</strong> read queries per second. One read replica can serve <strong>${exact(replicaQps)}</strong> queries per second. You add a cache that achieves a <strong>${pct(hit, 0)}</strong> hit ratio.`,
        parts: [
          { id: 'before', label: 'Replicas needed with no cache', unit: 'replicas', answer: before },
          { id: 'db', label: 'Reads still reaching the database', unit: 'queries/s', answer: dbReads },
          { id: 'after', label: 'Replicas needed with the cache', unit: 'replicas', answer: after, tolerance: 0.34 },
        ],
        solution: [
          `Without a cache every read hits a replica: ${exact(readQps)} ÷ ${exact(replicaQps)} = <strong>${before} replicas</strong>.`,
          `With a ${pct(hit, 0)} hit ratio only the misses reach the database: ${exact(readQps)} × ${pct(1 - hit, 0)} = <strong>${exact(dbReads)} queries/s</strong>.`,
          `${exact(dbReads)} ÷ ${exact(replicaQps)}, rounded up = <strong>${after} replica${after === 1 ? '' : 's'}</strong>. In practice keep at least two for availability.`,
          `Note the leverage: the miss rate, not the hit rate, sets database load. Going from 90% to 99% hits cuts database reads tenfold.`,
        ],
      };
    },
  },
  {
    id: 'cache-memory',
    title: 'How much memory for the cache?',
    generate(rng) {
      const dailyReads = rng.pick([10e6, 50e6, 100e6, 500e6]);
      const objectBytes = rng.pick([500, 1000, 2000, 5000]);
      const serverGb = rng.pick([16, 32, 64]);
      const memory = dailyReads * 0.2 * objectBytes;
      const servers = Math.max(1, Math.ceil(memory / (serverGb * 1e9)));
      return {
        scenario: `A service answers <strong>${compact(dailyReads)}</strong> read requests a day and the average response is <strong>${bytes(objectBytes)}</strong>. Following the 80/20 rule of thumb, you decide to cache the responses for 20% of a day's requests. Cache servers have <strong>${serverGb} GB</strong> of memory each.`,
        parts: [
          { id: 'memory', label: 'Cache memory needed', unit: 'GB', answer: memory / 1e9 },
          { id: 'servers', label: 'Cache servers needed', unit: 'servers', answer: servers, tolerance: 0.34 },
        ],
        solution: [
          `Responses to keep = ${compact(dailyReads)} × 20% = <strong>${compact(dailyReads * 0.2)}</strong>.`,
          `Memory = ${compact(dailyReads * 0.2)} × ${bytes(objectBytes)} = <strong>${bytes(memory)}</strong>.`,
          `${bytes(memory)} ÷ ${serverGb} GB per server, rounded up = <strong>${servers} server${servers === 1 ? '' : 's'}</strong>. Add replicas if losing the cache would overload the database.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'sticky',
      q: 'Two web servers sit behind a load balancer and keep login sessions in their own memory. You switch on autoscaling. What goes wrong first?',
      options: [
        'Users are logged out whenever a request lands on a server that does not hold their session',
        'The load balancer can no longer run health checks',
        'The database receives twice as many writes',
        'Static files stop being cached by the CDN',
      ],
      answer: 0,
      why: 'Session state held on one server ties the user to that server. New or replaced servers do not have it, so the session must move to a shared store before the tier can scale freely.',
    },
    {
      id: 'lag',
      q: 'A user edits their profile, the page reloads, and the old value is shown. Reads are served by replicas. What is the most direct fix?',
      options: [
        'Serve that user\'s reads of their own data from the primary for a short time after they write',
        'Add more read replicas',
        'Increase the cache expiry time',
        'Move the web servers closer to the user',
      ],
      answer: 0,
      why: 'This is replication lag. More replicas do not shorten it. Reading your own writes from the primary (or from a replica known to be caught up) hides the lag from the person who made the change.',
    },
    {
      id: 'cdn-fit',
      q: 'Which content benefits least from a CDN?',
      options: [
        'A per-user account balance fetched on every page view',
        'Product images',
        'A JavaScript bundle with a version number in its file name',
        'Video segments',
      ],
      answer: 0,
      why: 'CDNs excel at content that is identical for many users and changes rarely. A per-user value that must be fresh cannot be shared between users or cached for long.',
    },
    {
      id: 'miss-rate',
      q: 'A cache currently has a 90% hit ratio. Tuning raises it to 99%. How does the read load on the database change?',
      options: [
        'It falls to one tenth of what it was',
        'It falls by 9%',
        'It falls by half',
        'It does not change, because writes dominate',
      ],
      answer: 0,
      why: 'The database sees the misses. Misses drop from 10% of reads to 1%, a tenfold reduction.',
    },
    {
      id: 'shard-key',
      q: 'You must shard a users table. Why is hashing the user ID usually a better shard key than the user\'s country?',
      options: [
        'It spreads rows and traffic evenly, while country sizes differ enormously',
        'Countries cannot be stored in an index',
        'Hashing makes cross-shard joins possible',
        'It removes the need for replication',
      ],
      answer: 0,
      why: 'A good shard key distributes data and load evenly. Sharding by country puts the largest countries on overloaded shards while others sit nearly empty.',
    },
    {
      id: 'queue',
      q: 'What is the main reason to put a message queue between the web tier and a photo-processing service?',
      options: [
        'The web tier can accept uploads even when processing is slow or briefly down, and each side scales separately',
        'Queues make each photo process faster',
        'It guarantees photos are processed in under a second',
        'It removes the need to store the original photo',
      ],
      answer: 0,
      why: 'A queue decouples producers from consumers. It absorbs bursts and outages as backlog; it does not make the work itself faster.',
    },
  ],
  short: [
    {
      id: 'vertical',
      q: 'Why is vertical scaling attractive early on, and what eventually pushes a system to scale horizontally?',
      model: 'A bigger machine needs no change to the application or its operations, so it is the cheapest move while it lasts. It runs out for two reasons: there is a largest machine you can buy (and the price climbs steeply near it), and one machine is still a single point of failure with no redundancy or failover.',
      points: ['No application changes needed', 'Hard hardware ceiling and rising cost', 'No redundancy: a single point of failure'],
    },
    {
      id: 'stateless',
      q: 'What does it mean for the web tier to be stateless, and what has to change to get there?',
      model: 'Any web server can handle any request because no server keeps data between requests that another would need. Session data (and anything like it, such as uploaded files on local disk) moves to shared storage that every server reads. The payoff is that servers can be added, removed or replaced at will, which is what autoscaling and painless failover need.',
      points: ['Any server can serve any request', 'Session state moves to a shared store', 'Enables autoscaling and simple failover', 'Sticky sessions are the workaround being replaced'],
    },
    {
      id: 'sharding-costs',
      q: 'Name three problems sharding introduces and how each is usually handled.',
      model: 'Resharding: when a shard fills or load is uneven, data must move; consistent hashing limits how much. Hot keys: one very popular entity can overload its shard; give it a dedicated shard or split it further. Joins and transactions across shards: they become slow or impossible, so data is denormalised so that one query touches one shard.',
      points: ['Resharding and rebalancing', 'Hot or celebrity keys', 'Cross-shard joins, handled by denormalising', 'Choice of shard key drives all three'],
    },
  ],
};

const prompts = [
  {
    id: 'growth-year',
    title: 'Plan a hundredfold growth year',
    brief: `<p>A marketplace runs on one virtual machine (web app, PostgreSQL and uploaded images on local disk) and serves 5,000 daily active users. Marketing expects 500,000 within twelve months.</p>
      <p>Describe the sequence of architecture changes you would make, what symptom or measurement would trigger each one, and what you would deliberately not build yet.</p>`,
    checklist: [
      'Estimates average and peak QPS at 500,000 users before choosing anything',
      'Moves the database and the uploaded files off the web server',
      'Adds a load balancer with at least two web servers and health checks',
      'Adds database replicas, with a plan for primary failover and for replication lag',
      'Introduces a cache with a stated expiry or invalidation approach',
      'Serves images and static files from object storage through a CDN',
      'Makes the web tier stateless by moving sessions to a shared store',
      'Adds metrics and alerting early enough to know which step is needed next',
      'States what is not needed yet (sharding, multiple regions) and why',
    ],
  },
  {
    id: 'flash-sale',
    title: 'Get ready for a one-hour flash sale',
    brief: `<p>An online shop that normally sees 300 requests per second expects roughly twenty times that for one hour when a limited-stock sale opens. Overselling stock is unacceptable; a slower site is tolerable.</p>
      <p>Design the changes you would make for the event and explain how the system behaves if traffic is double your estimate.</p>`,
    checklist: [
      'Works out peak QPS and which tier saturates first',
      'Pre-scales the web tier instead of relying on autoscaling to react in time',
      'Serves product pages and static files from cache and CDN',
      'Protects the database: connection limits, read replicas, cached reads',
      'Keeps stock correct with an atomic decrement or a single source of truth, not the cache',
      'Puts order submission behind a queue or waiting room so bursts become backlog',
      'Makes order submission idempotent so retries do not create duplicate orders',
      'Plans graceful degradation: which features are switched off under pressure',
      'Includes a load test and a rollback plan before the day',
    ],
  },
  {
    id: 'two-regions',
    title: 'Add a second region',
    brief: `<p>A collaboration product runs in one European data center. A third of its users are now in East Asia and complain about latency, and last quarter a network outage took the whole product down for two hours.</p>
      <p>Design the move to two regions. Be specific about where data lives and what happens during a regional failure.</p>`,
    checklist: [
      'Routes users by location or latency (geoDNS or equivalent) with health-based failover',
      'Chooses a data strategy: one write region with remote replicas, or writes in both with conflict handling',
      'States the consistency users get, including what they see just after a write',
      'Says what happens to writes not yet replicated when a region is lost',
      'Sizes each region to carry the full load alone, and accounts for the cost',
      'Keeps sessions and caches usable after failover, or accepts re-login explicitly',
      'Deploys and tests identically in both regions, including rehearsed failovers',
      'Considers data-residency rules for where user data may be stored',
    ],
  },
];

export default {
  id: 'scaling',
  number: 1,
  title: 'Scale from zero to millions of users',
  short: 'Scaling from zero to millions',
  tagline: 'How one server grows, step by step, into a system that survives failure and heavy load.',
  concepts,
  takeaways,
  simulators: [
    { id: 'growth', title: 'Grow the system', blurb: 'Drag the user count upward and watch which components appear, what symptom forced each one, and how the capacity numbers move.', mount: mountGrowth },
    { id: 'cache-lab', title: 'Cache eviction lab', blurb: 'The same request sequence runs through three eviction policies at once. Change the traffic pattern to find where each policy wins and where it falls apart.', mount: mountCacheLab },
  ],
  drills,
  quiz,
  prompts,
};
