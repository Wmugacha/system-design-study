// Topic 11: Design a news feed system.

import { approx, bytes, compact, duration, exact } from '../../core/format.js';
import { mountNetwork, mountFanout } from './simulator.js';

const concepts = [
  {
    title: 'Two flows',
    html: `
      <p>A news feed is the constantly updated list of posts from the people and pages you follow. The system has two flows with very different loads. <strong>Publishing:</strong> a user writes a post, it is stored, and it must find its way into followers' feeds. <strong>Reading:</strong> a user opens the app and expects their feed at once. Reads are far more frequent than posts, so the design is judged mostly on how cheap a feed read is.</p>
      <p>Two endpoints cover it: one to publish a post and one to retrieve the feed, both authenticated.</p>`,
  },
  {
    title: 'The central decision: when is the feed built?',
    html: `
      <p><strong>Fan-out on write (push).</strong> When a post is published, immediately insert a reference to it into the cached feed of every follower. Reading is then a single fetch of a ready-made list.</p>
      <p><strong>Fan-out on read (pull).</strong> Do nothing at publish time. When a user opens the feed, collect recent posts from everyone they follow and merge them.</p>
      <table>
        <thead><tr><th></th><th>Push</th><th>Pull</th></tr></thead>
        <tbody>
          <tr><td>Feed read</td><td>Fast: precomputed</td><td>Slow: gathered and merged on demand</td></tr>
          <tr><td>Publish</td><td>Costs one write per follower</td><td>Costs almost nothing</td></tr>
          <tr><td>Accounts with millions of followers</td><td>One post triggers millions of writes and takes a long time to reach everyone</td><td>No special problem</td></tr>
          <tr><td>Inactive users</td><td>Feeds are computed for people who never look</td><td>No work is wasted</td></tr>
        </tbody>
      </table>
      <p><strong>Hybrid.</strong> Most systems push for ordinary accounts, because fast reads matter most, and pull for the few accounts with huge followings, merging those posts in at read time. Consistent hashing helps spread the hot keys that remain.</p>`,
  },
  {
    title: 'The publish path',
    html: `
      <ol>
        <li><strong>Web servers</strong> authenticate the request and apply rate limits to hold back spam.</li>
        <li>The <strong>post service</strong> stores the post in the database and the post cache.</li>
        <li>The <strong>fan-out service</strong> fetches the author's follower IDs from a graph database, checks the user cache to filter out followers who have muted the author or should not see the post, and puts the work on a <strong>message queue</strong>.</li>
        <li><strong>Fan-out workers</strong> consume the queue and write to the <strong>news feed cache</strong>.</li>
        <li>A notification service tells followers that something new exists.</li>
      </ol>
      <p>The feed cache stores only pairs of post ID and user ID, not whole posts. That keeps memory small, and a per-user cap on the list is safe because almost nobody scrolls back thousands of entries.</p>`,
  },
  {
    title: 'The read path',
    html: `
      <p>The request passes the load balancer to a web server, which asks the news feed service for the feed. That service reads the list of post IDs from the feed cache, then <strong>hydrates</strong> them: it looks up each post in the post cache and each author's name and picture in the user cache, and returns the assembled feed. Images and video are served by a CDN.</p>
      <p>Caching is layered by what changes together: the feed itself (IDs), content (with popular posts in a hot tier), the social graph (follower and following lists), actions (who liked or replied) and counters (likes, replies, followers).</p>`,
  },
  {
    title: 'Scaling notes',
    html: `
      <ul>
        <li>Keep the web tier stateless and cache as much as you can.</li>
        <li>Scale the databases by read replicas first, then sharding.</li>
        <li>Because the feed holds IDs and hydration happens at read time, deleted posts and privacy changes can be honoured at read time without rewriting every cached feed.</li>
        <li>Monitor fan-out lag (time from publish to the last follower's feed) and feed read latency.</li>
      </ul>`,
  },
];

const takeaways = [
  'Push makes reads fast and writes expensive; pull is the reverse. Hybrid pushes for most accounts and pulls for celebrities.',
  'Publish path: web servers, post service, fan-out service, message queue, workers, feed cache.',
  'The feed cache holds post IDs only; posts and authors are hydrated from their own caches at read time.',
  'Fan-out is asynchronous work behind a queue, measured by its lag.',
  'Reading IDs and hydrating late keeps deletions and privacy rules enforceable.',
];

const drills = [
  {
    id: 'fanout-volume',
    title: 'Fan-out volume',
    generate(rng) {
      const dau = rng.pick([1e6, 10e6, 50e6, 200e6]);
      const posts = rng.pick([0.5, 1, 2]);
      const followers = rng.pick([100, 200, 400]);
      const postsPerDay = dau * posts;
      const writesPerDay = postsPerDay * followers;
      return {
        scenario: `A feed product has <strong>${compact(dau)}</strong> daily active users who publish <strong>${posts}</strong> post${posts === 1 ? '' : 's'} a day each on average. The average account has <strong>${followers}</strong> followers, and the system fans out on write.`,
        parts: [
          { id: 'posts', label: 'Posts published', unit: 'per second', answer: postsPerDay / 86_400 },
          { id: 'writes', label: 'Feed-cache writes', unit: 'per second', answer: writesPerDay / 86_400 },
          { id: 'day', label: 'Feed-cache writes per day', unit: 'billion', answer: writesPerDay / 1e9 },
        ],
        solution: [
          `Posts = ${compact(dau)} × ${posts} = ${compact(postsPerDay)} a day ≈ <strong>${approx(postsPerDay / 86_400)} per second</strong>.`,
          `Each post is written to ${followers} feeds: ${approx(postsPerDay / 86_400)} × ${followers} ≈ <strong>${approx(writesPerDay / 86_400)} writes per second</strong>.`,
          `Per day = ${compact(postsPerDay)} × ${followers} = <strong>${compact(writesPerDay)}</strong>. Fan-out multiplies the write rate by the average follower count, which is why it runs on queues and worker pools.`,
        ],
      };
    },
  },
  {
    id: 'celebrity',
    title: 'One post from a very large account',
    generate(rng) {
      const followers = rng.pick([5e6, 20e6, 50e6, 150e6]);
      const workers = rng.pick([20, 50, 100]);
      const rate = rng.pick([2000, 5000, 10000]);
      const seconds = followers / (workers * rate);
      const activeShare = rng.pick([0.1, 0.2, 0.3]);
      return {
        scenario: `An account with <strong>${compact(followers)}</strong> followers publishes a post. The fan-out fleet has <strong>${workers}</strong> workers, each able to perform <strong>${exact(rate)}</strong> feed-cache writes per second, and nothing else is queued. Only <strong>${Math.round(activeShare * 100)}%</strong> of the followers will open the app today.`,
        parts: [
          { id: 'time', label: 'Time until the last follower\'s feed is updated', unit: 'seconds', answer: seconds },
          { id: 'wasted', label: 'Writes made for followers who never look', unit: 'million', answer: (followers * (1 - activeShare)) / 1e6 },
        ],
        solution: [
          `Fleet throughput = ${workers} × ${exact(rate)} = ${compact(workers * rate)} writes per second.`,
          `Time = ${compact(followers)} ÷ ${compact(workers * rate)} = <strong>${duration(seconds)}</strong>, during which every other user's fan-out waits in the same queue.`,
          `Wasted = ${compact(followers)} × ${Math.round((1 - activeShare) * 100)}% = <strong>${compact(followers * (1 - activeShare))}</strong> writes. Pulling this account's posts at read time costs each active follower one extra lookup instead.`,
        ],
      };
    },
  },
  {
    id: 'cache-memory',
    title: 'Memory for the feed cache',
    generate(rng) {
      const users = rng.pick([10e6, 50e6, 200e6, 500e6]);
      const entries = rng.pick([200, 500, 1000]);
      const entryBytes = rng.pick([8, 16, 24]);
      const total = users * entries * entryBytes;
      const nodeGb = rng.pick([64, 128, 256]);
      const nodes = Math.ceil(total / (nodeGb * 1e9));
      return {
        scenario: `Cached feeds are kept for <strong>${compact(users)}</strong> users. Each feed holds up to <strong>${exact(entries)}</strong> entries, and an entry (a post ID with a little overhead) takes <strong>${entryBytes} bytes</strong>. Cache servers have <strong>${nodeGb} GB</strong> of memory.`,
        parts: [
          { id: 'total', label: 'Memory if every feed is full', unit: 'TB', answer: total / 1e12 },
          { id: 'nodes', label: 'Cache servers needed (one copy)', unit: 'servers', answer: nodes, tolerance: 0.25 },
        ],
        solution: [
          `One feed = ${exact(entries)} × ${entryBytes} bytes = ${bytes(entries * entryBytes)}.`,
          `All feeds = ${compact(users)} × ${bytes(entries * entryBytes)} = <strong>${bytes(total)}</strong>.`,
          `${bytes(total)} ÷ ${nodeGb} GB, rounded up = <strong>${exact(nodes)} servers</strong>. Storing whole posts instead of IDs would multiply this by a hundred or more, which is why the feed cache keeps references only.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'push-benefit',
      q: 'What is the main advantage of fan-out on write?',
      options: [
        'Reading a feed is fast because it was computed in advance',
        'Publishing a post costs nothing',
        'Inactive users cost nothing',
        'It needs no cache',
      ],
      answer: 0,
      why: 'Push moves the work to publish time so that the frequent operation, reading, is a single lookup.',
    },
    {
      id: 'push-problem',
      q: 'Which situation is the classic weakness of fan-out on write?',
      options: [
        'An account with millions of followers publishes a post',
        'A user follows only two accounts',
        'A user opens the feed many times a day',
        'A post contains only text',
      ],
      answer: 0,
      why: 'Every post triggers one write per follower. For huge accounts that is slow, expensive and delays everyone else\'s fan-out: the hot-key problem.',
    },
    {
      id: 'pull-benefit',
      q: 'Why can fan-out on read be the better choice for users who rarely open the app?',
      options: [
        'No feed is computed for them until they ask for one',
        'Their feeds are stored on cheaper disks',
        'Their posts are delivered faster',
        'They are excluded from the social graph',
      ],
      answer: 0,
      why: 'Push spends writes on every follower whether or not they ever look. Pull spends nothing until a feed is requested.',
    },
    {
      id: 'hybrid',
      q: 'How does a hybrid feed treat a post from an account with 40 million followers?',
      options: [
        'It is not fanned out; followers fetch it when they read, and it is merged with their precomputed feed',
        'It is fanned out twice for reliability',
        'It is dropped unless a follower searches for it',
        'It is fanned out only to followers who are online',
      ],
      answer: 0,
      why: 'Hybrid keeps push for the many ordinary accounts and uses pull for the few whose fan-out would be enormous.',
    },
    {
      id: 'cache-content',
      q: 'What does the news feed cache store for each user?',
      options: [
        'A capped list of post IDs (with author IDs)',
        'Complete posts including images',
        'The user\'s password hash',
        'Every post ever written by anyone they follow',
      ],
      answer: 0,
      why: 'IDs are tiny. Full posts and user profiles are fetched from their own caches when the feed is read.',
    },
    {
      id: 'queue',
      q: 'Why does the fan-out service place work on a message queue instead of writing to feed caches directly?',
      options: [
        'Fan-out is large and bursty; a queue lets workers absorb it without slowing the publish request',
        'Queues guarantee that posts are never deleted',
        'Feed caches cannot be written by services',
        'To make feeds strictly consistent',
      ],
      answer: 0,
      why: 'The publish call returns as soon as the post is stored. The potentially millions of feed writes happen asynchronously at the pace the workers can sustain.',
    },
    {
      id: 'hydrate',
      q: 'A post is deleted after it has been fanned out to a million feeds. What makes this manageable?',
      options: [
        'Feeds hold IDs and are hydrated at read time, so a missing post is simply skipped',
        'All million feed entries must be rewritten before the delete returns',
        'Deleted posts cannot be removed from feeds',
        'The whole feed cache is flushed',
      ],
      answer: 0,
      why: 'Because content is looked up when the feed is read, a deletion or privacy change takes effect at once. Stale IDs can be cleaned up lazily.',
    },
  ],
  short: [
    {
      id: 'models',
      q: 'Compare fan-out on write with fan-out on read, and describe the hybrid most systems use.',
      model: 'Fan-out on write copies a reference to each new post into every follower\'s cached feed. Reads are fast, but publishing costs one write per follower, which is slow for accounts with huge followings and wasted on inactive followers. Fan-out on read does nothing at publish time and assembles the feed when requested, so writes are cheap and nothing is wasted, but reads are slow. The hybrid pushes for ordinary accounts and pulls for celebrity accounts, merging their recent posts into the precomputed feed at read time.',
      points: ['Push: fast reads, write per follower', 'Push: hot-key problem and wasted work', 'Pull: cheap writes, slow reads', 'Hybrid: push for most, pull for celebrities, merge on read'],
    },
    {
      id: 'publish',
      q: 'Walk through what happens between a user pressing "post" and the post appearing in followers\' feeds.',
      model: 'The request reaches a web server, which authenticates and rate-limits it. The post service writes the post to the database and post cache. The fan-out service gets the author\'s follower IDs from the graph store, filters them using settings in the user cache (mutes, visibility), and enqueues fan-out tasks. Workers take tasks from the queue and add the post ID to each follower\'s feed in the feed cache. A notification may be sent. The author gets a response as soon as the post is stored.',
      points: ['Authentication and rate limiting', 'Post stored in database and cache', 'Follower IDs from the graph store, filtered', 'Tasks on a message queue', 'Workers write post IDs into feed caches', 'Asynchronous from the author\'s point of view'],
    },
    {
      id: 'read',
      q: 'Describe the read path for a feed and the caches involved.',
      model: 'The client calls the feed endpoint through the load balancer and a web server. The news feed service reads the user\'s list of post IDs from the feed cache, fetches the post bodies from the content cache and the authors\' names and pictures from the user cache, adds counters such as likes, and returns the result. Media URLs point at a CDN. Caches are separated by kind: feed, content, social graph, actions and counters.',
      points: ['Feed cache returns post IDs', 'Hydration from post and user caches', 'Counters and actions from their own caches', 'Media from a CDN', 'Database only on cache misses'],
    },
  ],
};

const prompts = [
  {
    id: 'classic',
    title: 'A news feed for ten million daily users',
    brief: `<p>Design the feed for a social app on web and mobile: users publish posts with text, images or video and see their friends' posts in reverse chronological order. There are 10 million daily active users and a user can have up to 5,000 friends.</p>`,
    checklist: [
      'Defines the publish and read endpoints',
      'Estimates post rate, feed-read rate and fan-out write rate',
      'Chooses push, pull or hybrid and justifies it with the 5,000-friend limit in mind',
      'Draws the publish path: post service, fan-out service, queue, workers, feed cache',
      'Uses a graph store for relationships',
      'Stores only IDs in the feed cache and caps its length',
      'Draws the read path with hydration from post and user caches',
      'Serves media through a CDN',
      'Covers scaling: stateless web tier, replicas, sharding, cache layers',
    ],
  },
  {
    id: 'ranked',
    title: 'From chronological to ranked',
    brief: `<p>The product team wants the feed ordered by predicted interest instead of time. A scoring model takes a (user, post) pair and returns a score in about a millisecond.</p>
      <p>Redesign the feed pipeline. Pay attention to latency, freshness and what happens when the user scrolls.</p>`,
    checklist: [
      'Separates candidate generation (which posts could appear) from ranking (in what order)',
      'Bounds the number of candidates scored per request to fit the latency budget',
      'Decides what is precomputed at write time and what is scored at read time',
      'Keeps new posts eligible quickly, so ranking does not make the feed stale',
      'Keeps pagination stable when scores change between pages',
      'Caches features or scores and says when they are invalidated',
      'Falls back to chronological order if the ranking service is slow or down',
      'Measures the change: engagement metrics and guardrails',
    ],
  },
  {
    id: 'deletes',
    title: 'Deletes, blocks and privacy changes',
    brief: `<p>In a push-based feed, references to a post are already sitting in up to a million cached feeds when the author deletes it, blocks a follower, or changes the post's audience from public to friends only.</p>
      <p>Design how the system guarantees that nobody sees content they should no longer see, and how the caches are eventually cleaned.</p>`,
    checklist: [
      'Enforces visibility at read time during hydration, not by trusting the cached feed',
      'Makes the delete or privacy change take effect immediately in the source of truth and post cache',
      'Cleans stale references from feed caches lazily or asynchronously',
      'Handles blocks in both directions and for future fan-out',
      'Considers the cost of the read-time check and how it is cached',
      'Invalidates CDN-cached media for deleted posts',
      'Covers derived data: notifications, search indexes, counters',
      'States the worst-case exposure window and why it is acceptable',
    ],
  },
];

export default {
  id: 'news-feed',
  number: 11,
  title: 'Design a news feed system',
  short: 'News feed',
  tagline: 'Build the feed when people post, or when people read: the choice that shapes everything else.',
  concepts,
  takeaways,
  simulators: [
    { id: 'network', title: 'Push, pull and hybrid on a small network', blurb: 'Eight accounts, one of them followed by everybody. Post and read under each model and count the work.', mount: mountNetwork },
    { id: 'fanout', title: 'Fan-out at scale', blurb: 'Scale one author\'s follower count up to hundreds of millions and see what a single post costs under push, and what a feed view costs under pull.', mount: mountFanout },
  ],
  drills,
  quiz,
  prompts,
};
