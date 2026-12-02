// Topic 4: Design a rate limiter.

import { approx, bytes, compact, exact } from '../../core/format.js';
import { mountCompare, mountLive } from './simulator.js';

const concepts = [
  {
    title: 'What a rate limiter is for',
    html: `
      <p>A rate limiter caps how many requests a client may make in a period and rejects or delays the rest. It protects a service from being overwhelmed, whether by an attack, a buggy client or one heavy customer; it keeps costs down when each request spends money on a downstream API; and it keeps usage fair between clients.</p>
      <p>Three questions shape the design: <strong>what is counted</strong> (per user, per API key, per IP address, per endpoint), <strong>where it runs</strong>, and <strong>which algorithm</strong> decides.</p>`,
  },
  {
    title: 'Where to put it',
    html: `
      <p>Limiting in the client is unreliable because clients can be modified. Limiting inside each application server works but duplicates the logic everywhere. The usual home is a layer in front of the services: an API gateway or middleware that checks every request before it reaches application code. If your platform already has a gateway, adding limits there is far cheaper than building a separate service.</p>`,
  },
  {
    title: 'The five algorithms',
    html: `
      <table>
        <thead><tr><th>Algorithm</th><th>How it decides</th><th>Strength</th><th>Weakness</th></tr></thead>
        <tbody>
          <tr><td>Token bucket</td><td>Tokens refill at a fixed rate up to a cap; a request spends one</td><td>Simple, small state, allows short bursts</td><td>Two parameters to tune per rule</td></tr>
          <tr><td>Leaky bucket</td><td>Requests queue and are released at a fixed rate; a full queue rejects</td><td>Perfectly smooth outflow</td><td>A burst fills the queue with old requests and delays new ones</td></tr>
          <tr><td>Fixed window counter</td><td>Count per clock window; reset at the boundary</td><td>One counter, trivial to implement</td><td>Bursts on both sides of a boundary pass twice the limit</td></tr>
          <tr><td>Sliding window log</td><td>Keep a timestamp per request; count those inside the last window</td><td>Exact</td><td>Memory grows with the limit</td></tr>
          <tr><td>Sliding window counter</td><td>Current count plus a weighted share of the previous window</td><td>Close to exact with two counters</td><td>Assumes the previous window's requests were evenly spread</td></tr>
        </tbody>
      </table>
      <p>Token bucket is the common default for public APIs because bursts are normal and it tolerates them. Choose leaky bucket when the thing being protected needs a steady feed. Choose a sliding window when the limit must be honoured over any period, not just clock-aligned ones. One detail to know: some descriptions of the sliding log also record rejected requests in the log, which keeps a client that never stops hammering locked out; the version in the simulator records accepted requests only.</p>`,
  },
  {
    title: 'Making it work across many servers',
    html: `
      <p>Counters must be shared, or a client could multiply its limit by the number of servers. They are normally kept in a fast in-memory store such as Redis, with an expiry so idle clients cost nothing. Two problems follow.</p>
      <p><strong>Races.</strong> If two servers read a counter, both see room, and both write, one request too many gets through. The fix is to make check-and-increment a single atomic operation in the store (an atomic increment or a small server-side script), not to add locks around it.</p>
      <p><strong>Synchronisation.</strong> With several limiter nodes or several regions, every node must see the same counts. Sticky routing avoids the question but does not scale or survive failures; a shared store, or stores that converge quickly, is the workable answer. Across regions, slightly stale counts are usually acceptable.</p>`,
  },
  {
    title: 'What the client sees, and what happens when the limiter fails',
    html: `
      <p>A throttled request gets HTTP status 429. Good limiters also tell clients where they stand with response headers: how many requests remain, what the limit is, and how long to wait before retrying. Depending on the use case, rejected requests can be dropped or placed on a queue to be processed later.</p>
      <p>Rules (which key, how many, per what period) live in configuration that the limiter caches. Decide in advance what happens if the counter store is unreachable: <strong>fail open</strong> and let traffic through unprotected, or <strong>fail closed</strong> and reject everything. Most public APIs fail open, because an outage of the limiter should not become an outage of the product. Monitor how often limits fire; a rule that never triggers or triggers constantly is the wrong rule.</p>`,
  },
];

const takeaways = [
  'Decide what is counted, where the check runs and which algorithm before anything else.',
  'Token bucket: bursts allowed. Leaky bucket: smooth output. Fixed window: simple but leaky at boundaries. Sliding log: exact but costly. Sliding counter: a good approximation.',
  'Share counters in a fast store and make check-and-increment atomic.',
  'Reply with 429 and headers that say when to retry.',
  'Choose fail-open or fail-closed deliberately, and monitor the rules.',
];

const drills = [
  {
    id: 'memory',
    title: 'Memory for the counters',
    generate(rng) {
      const users = rng.pick([1e6, 5e6, 20e6, 100e6]);
      const limit = rng.pick([50, 100, 500, 1000]);
      const counterBytes = rng.pick([50, 100]);
      const timestampBytes = 8;
      const counterTotal = users * counterBytes;
      const logTotal = users * limit * timestampBytes;
      return {
        scenario: `A limiter tracks <strong>${compact(users)}</strong> active clients, each allowed <strong>${exact(limit)}</strong> requests per window. A counter entry (key plus value plus overhead) costs about <strong>${counterBytes} bytes</strong>. A sliding window log would instead store one <strong>${timestampBytes}-byte</strong> timestamp per request; assume the worst case where every client has used its whole limit, and ignore key overhead for the log.`,
        parts: [
          { id: 'counter', label: 'Memory with one counter per client', unit: 'GB', answer: counterTotal / 1e9 },
          { id: 'log', label: 'Memory with a full sliding log per client', unit: 'GB', answer: logTotal / 1e9 },
          { id: 'ratio', label: 'How many times larger the log is', unit: 'times', answer: logTotal / counterTotal },
        ],
        solution: [
          `Counters: ${compact(users)} × ${counterBytes} bytes = <strong>${bytes(counterTotal)}</strong>.`,
          `Logs: ${compact(users)} × ${exact(limit)} timestamps × ${timestampBytes} bytes = <strong>${bytes(logTotal)}</strong>.`,
          `Ratio = ${exact(limit)} × ${timestampBytes} ÷ ${counterBytes} = <strong>${approx(logTotal / counterTotal)}×</strong>. The log's cost scales with the limit itself, which is why high-limit rules use counters.`,
        ],
      };
    },
  },
  {
    id: 'token-bucket',
    title: 'Token bucket behaviour',
    generate(rng) {
      const capacity = rng.pick([10, 20, 50, 100]);
      const refill = rng.pick([1, 2, 5, 10]);
      const burst = capacity * rng.pick([2, 3, 5]);
      const perHour = capacity + refill * 3600;
      return {
        scenario: `A token bucket holds at most <strong>${capacity}</strong> tokens and refills at <strong>${refill}</strong> token${refill === 1 ? '' : 's'} per second. The bucket is full. A client then sends <strong>${burst}</strong> requests at the same instant, and afterwards sends as fast as it is allowed for a whole hour.`,
        parts: [
          { id: 'accepted', label: 'Requests accepted from the instant burst', unit: 'requests', answer: capacity },
          { id: 'refill', label: 'Time for an empty bucket to refill completely', unit: 'seconds', answer: capacity / refill },
          { id: 'hour', label: 'Most requests accepted in the hour, including the burst', unit: 'requests', answer: perHour },
        ],
        solution: [
          `An instant burst can only spend what is in the bucket: <strong>${capacity} requests</strong> are accepted and ${burst - capacity} are rejected.`,
          `Refill time = ${capacity} tokens ÷ ${refill} per second = <strong>${approx(capacity / refill)} seconds</strong>.`,
          `Over an hour the client gets the initial ${capacity} plus everything that refills: ${capacity} + ${refill} × 3,600 = <strong>${exact(perHour)} requests</strong>. The capacity sets the burst; the refill rate sets the long-run average.`,
        ],
      };
    },
  },
  {
    id: 'store-load',
    title: 'Load on the counter store',
    generate(rng) {
      const qps = rng.pick([5000, 20000, 50000, 200000]);
      const opsPerCheck = rng.pick([1, 2, 3]);
      const nodeOps = rng.pick([50000, 100000]);
      const ops = qps * opsPerCheck;
      const nodes = Math.ceil(ops / nodeOps);
      return {
        scenario: `An API gateway handles <strong>${exact(qps)}</strong> requests per second at peak. Every request is checked against <strong>${opsPerCheck}</strong> rate-limit rule${opsPerCheck === 1 ? '' : 's'}, and each rule check is one atomic operation on the counter store. One store node sustains about <strong>${exact(nodeOps)}</strong> operations per second.`,
        parts: [
          { id: 'ops', label: 'Operations on the counter store', unit: 'per second', answer: ops },
          { id: 'nodes', label: 'Store nodes needed for that load', unit: 'nodes', answer: nodes, tolerance: 0.34 },
        ],
        solution: [
          `Operations = ${exact(qps)} × ${opsPerCheck} = <strong>${exact(ops)} per second</strong>.`,
          `${exact(ops)} ÷ ${exact(nodeOps)}, rounded up = <strong>${nodes} node${nodes === 1 ? '' : 's'}</strong>, before adding replicas for availability.`,
          'Every request now includes a round trip to the store, typically well under a millisecond inside a data center. That overhead is the price of a shared, accurate count.',
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'fixed-edge',
      q: 'What is the well-known flaw of the fixed window counter?',
      options: [
        'A burst at the end of one window and another at the start of the next can pass up to twice the limit',
        'It needs a timestamp for every request',
        'It cannot be implemented in an in-memory store',
        'It rejects all requests for a full window after the limit is hit once',
      ],
      answer: 0,
      why: 'Counts reset at clock boundaries, so two bursts on either side of a boundary are counted separately even though they arrive within a short span.',
    },
    {
      id: 'burst-friendly',
      q: 'An API should allow short bursts but hold clients to an average rate over time. Which algorithm fits most directly?',
      options: ['Token bucket', 'Leaky bucket', 'Sliding window log', 'Fixed window counter'],
      answer: 0,
      why: 'Bucket capacity sets the burst size and the refill rate sets the average. Leaky bucket deliberately removes bursts from the output.',
    },
    {
      id: 'leaky',
      q: 'Which statement about the leaky bucket is true?',
      options: [
        'It passes requests downstream at a constant rate, however they arrive',
        'It lets through unlimited bursts as long as the average is respected',
        'It stores a timestamp per request',
        'It resets its counter at fixed clock boundaries',
      ],
      answer: 0,
      why: 'Leaky bucket is a queue drained at a fixed rate. That steadiness is its purpose and also its cost: after a burst, newer requests wait behind older ones or are rejected.',
    },
    {
      id: 'status',
      q: 'Which HTTP response is appropriate when a client exceeds its rate limit?',
      options: [
        '429 Too Many Requests, with headers saying when to retry',
        '500 Internal Server Error',
        '404 Not Found',
        '200 OK with an empty body',
      ],
      answer: 0,
      why: '429 exists for this purpose. Headers such as a retry delay and the remaining allowance let well-behaved clients back off correctly.',
    },
    {
      id: 'race',
      q: 'Two gateway nodes handle requests from the same client at the same moment and both read a counter of 9 against a limit of 10. How is the resulting over-admission best prevented?',
      options: [
        'Make check-and-increment one atomic operation in the counter store',
        'Give each gateway node its own private counter',
        'Poll the counter more often',
        'Raise the limit to 11',
      ],
      answer: 0,
      why: 'The bug is the gap between read and write. An atomic increment (or a short server-side script) closes it without the latency cost of locks.',
    },
    {
      id: 'log-cost',
      q: 'Why is the sliding window log rarely used for high limits?',
      options: [
        'It stores one timestamp per request, so memory grows with the limit',
        'It is less accurate than a fixed window',
        'It cannot expire old data',
        'It only works on a single server',
      ],
      answer: 0,
      why: 'It is the most accurate of the five, but a limit of 10,000 per hour means up to 10,000 timestamps per client.',
    },
    {
      id: 'fail-open',
      q: 'The counter store becomes unreachable. A public API is configured to "fail open". What happens?',
      options: [
        'Requests are allowed through without rate limiting until the store returns',
        'All requests are rejected with 429',
        'Requests are queued until the store returns',
        'The gateway shuts down',
      ],
      answer: 0,
      why: 'Fail open trades protection for availability. Fail closed does the opposite and suits cases where exceeding the limit is worse than an outage.',
    },
  ],
  short: [
    {
      id: 'compare',
      q: 'Compare token bucket with the sliding window counter. When would you choose each?',
      model: 'Token bucket keeps a token count and a last-refill time; it admits bursts up to its capacity and enforces an average rate through the refill. Sliding window counter keeps two counts and estimates the number of requests in the trailing window, so it enforces "no more than N in any window" approximately and does not favour bursts. Choose token bucket when bursts are legitimate and you want a simple, cheap default; choose the sliding window counter when the limit is contractual over any period and boundary effects must be avoided.',
      points: ['Token bucket allows bursts up to capacity', 'Sliding counter approximates a true rolling window with two counters', 'Both have small, fixed state per client', 'Choice depends on whether bursts are acceptable'],
    },
    {
      id: 'distributed',
      q: 'How do you keep a rate limit accurate when requests for one client are spread across many gateway servers?',
      model: 'Keep the counters in a shared, fast store such as Redis instead of in each server, with expiry on each key. Perform check-and-increment atomically in the store to avoid races. Avoid sticky routing as the mechanism, since it breaks under failure and uneven load. Across regions, replicate or synchronise counters and accept small inaccuracies. Decide whether to fail open or closed if the store is unavailable.',
      points: ['Shared counter store with expiring keys', 'Atomic check-and-increment', 'Not sticky sessions', 'Cross-region counts may be slightly stale', 'Explicit fail-open or fail-closed choice'],
    },
    {
      id: 'client-experience',
      q: 'Describe what a well-designed API returns to a throttled client and how a well-behaved client should respond.',
      model: 'The API returns 429 with headers stating the limit, the remaining allowance and how long to wait before retrying. The client should stop sending until that time, then retry with exponential backoff and some randomness so that many clients do not retry at the same instant, and it should treat repeated 429s as a signal to slow its overall rate.',
      points: ['429 status', 'Headers: limit, remaining, retry delay', 'Client waits, then retries with exponential backoff and jitter', 'Optionally queue requests instead of dropping them'],
    },
  ],
};

const prompts = [
  {
    id: 'public-api',
    title: 'Rate limiter for a public REST API',
    brief: `<p>Design the rate limiting for a public API used by tens of thousands of developers. Limits differ by plan (for example 60 requests a minute on the free plan and 6,000 on a paid plan), and the API is served from several regions by a fleet of stateless gateways.</p>
      <p>Cover the request path, the data kept, and behaviour under failure.</p>`,
    checklist: [
      'Clarifies what is limited: per API key, per endpoint, per IP for unauthenticated calls',
      'Places the limiter in the gateway or middleware, and says why not client-side',
      'Chooses an algorithm and justifies it against at least one alternative',
      'Stores rules in configuration that gateways cache, with a way to update them',
      'Keeps counters in a shared in-memory store with expiry',
      'Makes check-and-increment atomic to avoid races',
      'Addresses multiple regions: shared or synchronised counters and the accuracy trade-off',
      'Returns 429 with limit, remaining and retry headers',
      'States fail-open or fail-closed behaviour when the store is down',
      'Adds monitoring of throttle rates and a way to tune rules',
    ],
  },
  {
    id: 'login',
    title: 'Throttle a login endpoint under attack',
    brief: `<p>Attackers are trying leaked passwords against your login endpoint from thousands of IP addresses, a few attempts from each. Legitimate users sometimes mistype a password several times.</p>
      <p>Design limits that slow the attack without locking real users out or letting an attacker lock a victim out on purpose.</p>`,
    checklist: [
      'Limits on more than one key: per account, per IP, and globally for failed logins',
      'Recognises that per-IP limits alone fail against a distributed attack',
      'Uses escalating delays or challenges instead of hard lockouts',
      'Considers the denial-of-service risk of account lockout and mitigates it',
      'Counts failures, not all requests, and resets on success with care',
      'Adds a secondary check (CAPTCHA, device recognition, second factor) when thresholds trip',
      'Keeps counters in a shared store with sensible expiry windows',
      'Monitors failure rates and alerts on spikes across many accounts',
    ],
  },
  {
    id: 'tiers',
    title: 'Burst limits plus a monthly quota',
    brief: `<p>A paid data API wants two controls per customer: a short-term limit that permits bursts (say 100 requests a second for a few seconds, 20 a second sustained) and a monthly quota of total requests that is used for billing.</p>
      <p>Design both, and explain why they need different treatment.</p>`,
    checklist: [
      'Separates the rate limit (protective, approximate) from the quota (commercial, must be accurate)',
      'Uses a token bucket with capacity and refill set from the plan for the short-term limit',
      'Stores quota usage durably, not only in a cache that can be lost',
      'Explains how fast counters are reconciled with the durable quota record',
      'Handles plan changes and limit updates without restarting gateways',
      'Defines behaviour at quota exhaustion: hard stop, overage billing or grace',
      'Exposes usage to customers through headers or a dashboard',
      'Considers accuracy across regions and what double-counting or under-counting would cost',
    ],
  },
];

export default {
  id: 'rate-limiter',
  number: 4,
  title: 'Design a rate limiter',
  short: 'Rate limiter',
  tagline: 'Five ways to say "slow down", and how to make any of them work across a fleet.',
  concepts,
  takeaways,
  simulators: [
    { id: 'compare', title: 'Five algorithms, one traffic pattern', blurb: 'The same requests are replayed through every algorithm with equivalent settings. Start with the boundary pattern to see why the fixed window counter has a bad reputation.', mount: mountCompare },
    { id: 'live', title: 'Send requests yourself', blurb: 'Click to send requests in real time and watch each algorithm decide. The state shown under each name updates as time passes.', mount: mountLive },
  ],
  drills,
  quiz,
  prompts,
};
