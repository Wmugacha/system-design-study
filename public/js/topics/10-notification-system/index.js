// Topic 10: Design a notification system.

import { approx, compact, exact, pct } from '../../core/format.js';
import { deliveryProbability, expectedAttempts } from './logic.js';
import { mountPipeline, mountRetries } from './simulator.js';

const concepts = [
  {
    title: 'Three channels, each with its own middleman',
    html: `
      <p>A notification system sends alerts on behalf of other services: a shipping update, a security code, a friend request. There are three main formats, and for each of them the last hop is somebody else's infrastructure:</p>
      <table>
        <thead><tr><th>Channel</th><th>Delivered through</th><th>What you need for each user</th></tr></thead>
        <tbody>
          <tr><td>iOS push</td><td>Apple's push service</td><td>A device token</td></tr>
          <tr><td>Android push</td><td>Google's cloud messaging service</td><td>A device token</td></tr>
          <tr><td>SMS</td><td>A commercial SMS provider</td><td>A phone number</td></tr>
          <tr><td>Email</td><td>A commercial email provider or your own mail servers</td><td>An email address</td></tr>
        </tbody>
      </table>
      <p>Tokens, numbers and addresses are collected when a user installs the app or signs up, and stored against the user. One user can have several devices, so device tokens live in their own table.</p>`,
  },
  {
    title: 'The first design and why it falls over',
    html: `
      <p>The simplest design is one notification server: services call its API, it looks up the contact details, builds the message and calls the right provider. It works, and it has three problems. It is a single point of failure. It cannot scale its parts separately, since the database, cache and sending logic all share one box. And its performance is hostage to the slowest provider: sending is network-bound and bursty, and everything queues inside that one process.</p>`,
  },
  {
    title: 'The design that holds: queues between you and the providers',
    html: `
      <ol>
        <li>Services call the <strong>notification servers</strong>, a stateless, horizontally scaled tier that authenticates the caller, validates the request, and fetches the user's contact details, settings and the message template (from cache, then database).</li>
        <li>The server places an event on a <strong>message queue, one per channel</strong>.</li>
        <li><strong>Workers</strong> for each channel pull events, call the provider and handle the response.</li>
      </ol>
      <p>The queues are the heart of the design. They absorb bursts so producers are never blocked, they let each channel's workers scale independently, and they isolate failures: if the SMS provider is down, only the SMS queue grows. The simulator shows what happens without that separation.</p>`,
  },
  {
    title: 'Reliability: do not lose it, try not to send it twice',
    html: `
      <ul>
        <li><strong>No data loss.</strong> Persist each notification in a log before sending. A notification may be late or out of order; it may not vanish.</li>
        <li><strong>Retry.</strong> When a provider fails, put the event back on the queue with increasing delay. After a set number of attempts, move it to a dead-letter queue and alert.</li>
        <li><strong>Deduplicate.</strong> Retries and distributed delivery mean the same event can arrive twice. Exactly-once delivery is not achievable in general; give every event an ID and have workers drop IDs they have already handled, which makes duplicates rare.</li>
      </ul>`,
  },
  {
    title: 'Respecting the person on the other end',
    html: `
      <ul>
        <li><strong>Templates</strong> keep format consistent and save building each message from scratch; parameters fill in the specifics.</li>
        <li><strong>Settings.</strong> Store per-user, per-channel opt-in, and check it before queueing anything.</li>
        <li><strong>Rate limiting.</strong> Cap how many notifications one user receives. People who feel spammed switch notifications off altogether.</li>
        <li><strong>Security.</strong> Only authenticated clients, identified by an app key and secret, may send.</li>
        <li><strong>Monitoring and tracking.</strong> Watch queue depth: a growing queue means too few workers. Track sent, delivered, opened and clicked events to understand whether notifications work.</li>
      </ul>`,
  },
];

const takeaways = [
  'Every channel ends at a third-party provider you do not control.',
  'Put a queue per channel between your servers and the providers: it buffers bursts, decouples scaling and isolates outages.',
  'Persist, retry with backoff, dead-letter after a limit, and deduplicate by event ID.',
  'Check opt-in settings and frequency caps before sending.',
  'Queue depth is the key health metric.',
];

const drills = [
  {
    id: 'volume',
    title: 'Volume by channel',
    generate(rng) {
      const push = rng.pick([5e6, 10e6, 50e6, 100e6]);
      const sms = rng.pick([0.5e6, 1e6, 5e6]);
      const email = rng.pick([2e6, 5e6, 20e6]);
      const peak = rng.pick([3, 5, 10]);
      const total = push + sms + email;
      const avg = total / 86_400;
      return {
        scenario: `Each day a notification system sends <strong>${compact(push)}</strong> push notifications, <strong>${compact(sms)}</strong> SMS messages and <strong>${compact(email)}</strong> emails. During the busiest minute traffic reaches <strong>${peak}×</strong> the average.`,
        parts: [
          { id: 'total', label: 'Notifications per day, all channels', unit: 'million', answer: total / 1e6 },
          { id: 'avg', label: 'Average send rate', unit: 'per second', answer: avg },
          { id: 'peak', label: 'Peak send rate', unit: 'per second', answer: avg * peak },
          { id: 'sms', label: 'Peak SMS rate alone', unit: 'per second', answer: (sms / 86_400) * peak },
        ],
        solution: [
          `Total = ${compact(push)} + ${compact(sms)} + ${compact(email)} = <strong>${compact(total)}</strong>.`,
          `Average = ${compact(total)} ÷ 86,400 ≈ <strong>${approx(avg)} per second</strong>.`,
          `Peak = ${approx(avg)} × ${peak} ≈ <strong>${approx(avg * peak)} per second</strong>.`,
          `SMS alone at peak = ${compact(sms)} ÷ 86,400 × ${peak} ≈ <strong>${approx((sms / 86_400) * peak)} per second</strong>. Size each channel separately: providers impose their own rate limits and SMS costs money per message.`,
        ],
      };
    },
  },
  {
    id: 'retries',
    title: 'What retries buy',
    generate(rng) {
      const failure = rng.pick([0.1, 0.2, 0.3]);
      const retries = rng.pick([1, 2, 3, 4]);
      const perDay = rng.pick([10e6, 50e6, 100e6]);
      const success = deliveryProbability(failure, retries);
      const lost = perDay * (1 - success);
      const attempts = expectedAttempts(failure, retries);
      return {
        scenario: `Each attempt to send through a provider fails independently <strong>${pct(failure, 0)}</strong> of the time. A message is tried once and then retried up to <strong>${retries}</strong> time${retries === 1 ? '' : 's'} before it is moved to the dead-letter queue. The system sends <strong>${compact(perDay)}</strong> messages a day.`,
        parts: [
          { id: 'lost', label: 'Messages dead-lettered per day', unit: 'messages', answer: lost, tolerance: 0.25 },
          { id: 'attempts', label: 'Average attempts per message', unit: 'attempts', answer: attempts, tolerance: 0.1 },
          { id: 'calls', label: 'Provider calls per day', unit: 'million', answer: (perDay * attempts) / 1e6 },
        ],
        solution: [
          `A message is lost only if all ${retries + 1} attempts fail: ${pct(failure, 0)}<sup>${retries + 1}</sup> = ${approx(failure ** (retries + 1), 2)}. Lost per day = ${compact(perDay)} × ${approx(failure ** (retries + 1), 2)} ≈ <strong>${exact(lost)}</strong>.`,
          `Attempts = 1 + p + p² + … for ${retries + 1} terms ≈ <strong>${approx(attempts, 3)}</strong>. For small p this is close to 1 ÷ (1 − p) = ${approx(1 / (1 - failure), 3)}.`,
          `Provider calls = ${compact(perDay)} × ${approx(attempts, 3)} ≈ <strong>${compact(perDay * attempts)}</strong>. Retries turn a ${pct(failure, 0)} failure rate into a ${pct(1 - success, 3)} loss rate for about ${pct(attempts - 1, 0)} more traffic.`,
        ],
      };
    },
  },
  {
    id: 'workers',
    title: 'Workers for one channel',
    generate(rng) {
      const perDay = rng.pick([5e6, 20e6, 100e6]);
      const peak = rng.pick([3, 5, 8]);
      const latencyMs = rng.pick([50, 100, 200, 400]);
      const concurrency = rng.pick([10, 20, 50]);
      const peakRate = (perDay / 86_400) * peak;
      const perWorker = (1000 / latencyMs) * concurrency;
      const workers = Math.ceil(peakRate / perWorker);
      return {
        scenario: `A push channel sends <strong>${compact(perDay)}</strong> notifications a day with a peak of <strong>${peak}×</strong> the average. A call to the provider takes <strong>${latencyMs} ms</strong>, and one worker process keeps <strong>${concurrency}</strong> calls in flight at a time.`,
        parts: [
          { id: 'peak', label: 'Peak send rate', unit: 'per second', answer: peakRate },
          { id: 'per-worker', label: 'Throughput of one worker', unit: 'per second', answer: perWorker },
          { id: 'workers', label: 'Workers needed at peak', unit: 'workers', answer: workers, tolerance: 0.34 },
        ],
        solution: [
          `Peak = ${compact(perDay)} ÷ 86,400 × ${peak} ≈ <strong>${approx(peakRate)} per second</strong>.`,
          `One connection completes 1,000 ÷ ${latencyMs} = ${approx(1000 / latencyMs)} calls a second; with ${concurrency} in flight a worker does <strong>${approx(perWorker)} per second</strong>.`,
          `Workers = ${approx(peakRate)} ÷ ${approx(perWorker)}, rounded up = <strong>${workers}</strong>. Fewer workers would still deliver everything, only later: the queue absorbs the peak, which is the trade the design is built on.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'why-queues',
      q: 'What is the main reason for placing a message queue per channel between notification servers and the providers?',
      options: [
        'To buffer bursts and keep one channel\'s slowness or outage from affecting the others',
        'To encrypt messages in transit',
        'To guarantee exactly-once delivery',
        'To remove the need for retries',
      ],
      answer: 0,
      why: 'Queues decouple producers from consumers. Separate queues additionally isolate failure: a provider outage fills only its own queue.',
    },
    {
      id: 'token',
      q: 'What does a server need in order to send a push notification to a specific phone?',
      options: [
        'The device token issued for that app on that device, plus the message payload',
        'The phone number',
        'The user\'s email address',
        'The phone\'s IP address',
      ],
      answer: 0,
      why: 'Push services address devices by a token the app obtains and reports to your backend. The provider routes the payload to the device.',
    },
    {
      id: 'no-loss',
      q: 'How does the system make sure a notification is not lost when a provider call fails?',
      options: [
        'It persists the notification and retries from the queue, moving it to a dead-letter queue after repeated failure',
        'It sends every notification on all channels at once',
        'It asks the calling service to resend',
        'It increases the provider timeout until the call succeeds',
      ],
      answer: 0,
      why: 'Durability plus retries gives at-least-once delivery. The dead-letter queue stops a poisoned message from retrying for ever.',
    },
    {
      id: 'dedupe',
      q: 'Retries can cause the same notification to be delivered twice. What is the usual mitigation?',
      options: [
        'Give each event an ID and have workers skip IDs they have already processed',
        'Never retry',
        'Send each notification through two providers and compare',
        'Ask users to ignore duplicates',
      ],
      answer: 0,
      why: 'Exactly-once is not achievable across independent systems. An idempotency check on an event ID makes duplicates rare.',
    },
    {
      id: 'opt-out',
      q: 'At which point should a user\'s notification settings be checked?',
      options: [
        'Before the event is placed on a channel queue',
        'After the provider confirms delivery',
        'Only when the user complains',
        'Once a day in a batch job',
      ],
      answer: 0,
      why: 'Checking before queueing avoids wasted work and, more importantly, avoids sending something the user has refused.',
    },
    {
      id: 'frequency',
      q: 'Why limit how many notifications a single user receives?',
      options: [
        'Too many leads people to turn notifications off entirely, which loses the channel',
        'Providers charge per recipient, not per message',
        'Device tokens expire after a fixed number of uses',
        'Queues cannot hold more than a few messages per user',
      ],
      answer: 0,
      why: 'The limit protects the user\'s attention and, through it, the long-term usefulness of notifications.',
    },
    {
      id: 'monitor',
      q: 'Which metric most directly tells you the workers cannot keep up?',
      options: ['The number of messages waiting in the queues', 'CPU usage of the database', 'The count of registered devices', 'Average message size'],
      answer: 0,
      why: 'A queue that keeps growing means arrivals exceed processing capacity. It is the signal to add workers or investigate a provider.',
    },
  ],
  short: [
    {
      id: 'flow',
      q: 'Trace a notification from the service that triggers it to the user\'s device.',
      model: 'A service calls the notification API. A notification server authenticates the caller, validates the request, loads the user\'s contact details, settings and the template (from cache or database), checks opt-in and rate limits, and writes an event to the queue for the chosen channel. A worker for that channel takes the event, renders the message and calls the third-party provider, which delivers to the device. On failure the worker requeues the event with backoff; outcomes are logged for tracking.',
      points: ['API call to stateless notification servers', 'Authenticate, validate, load user data and template', 'Check settings and rate limits', 'Enqueue on the channel\'s queue', 'Worker sends via the provider; retry on failure', 'Log and track outcomes'],
    },
    {
      id: 'reliability',
      q: 'How do you stop notifications being lost, and how do you limit duplicates?',
      model: 'Loss: persist every notification in a durable log before attempting delivery, deliver through a queue with acknowledgements, retry failed sends with exponential backoff, and dead-letter after a maximum number of attempts so failures are visible. Duplicates: at-least-once delivery means repeats are possible, so each event carries a unique ID and workers check it against recently processed IDs before sending.',
      points: ['Durable notification log', 'Queue with acknowledgement and retry', 'Exponential backoff, dead-letter queue', 'Event ID and dedupe check', 'Exactly-once is not guaranteed'],
    },
    {
      id: 'tracking',
      q: 'What would you measure about notifications after they are sent, and why?',
      model: 'Operationally: queue depth, send latency, provider error rates and dead-letter counts, to know the pipeline is healthy. Product-wise: the funnel from sent to delivered to opened to clicked, plus unsubscribes and opt-outs, to learn whether notifications are useful or are driving people away. Both feed decisions on capacity, provider choice, content and frequency caps.',
      points: ['Queue depth and latency', 'Provider errors and dead letters', 'Sent, delivered, opened, clicked', 'Unsubscribes and opt-outs', 'Feeds capacity and product decisions'],
    },
  ],
};

const prompts = [
  {
    id: 'multi-channel',
    title: 'A multi-channel notification service',
    brief: `<p>Design a notification service for a consumer app that sends 10 million push notifications, 1 million SMS messages and 5 million emails a day. Delivery should feel immediate but a short delay under load is acceptable. Users can opt out per channel. Notifications are triggered by other services and by scheduled jobs.</p>`,
    checklist: [
      'Estimates average and peak send rates per channel',
      'Explains how device tokens, phone numbers and emails are collected and stored (users and devices)',
      'Uses a stateless notification server tier in front of the queues',
      'Has a separate queue and worker pool for each channel',
      'Persists notifications and retries with backoff and a dead-letter queue',
      'Deduplicates by event ID',
      'Checks opt-in settings and applies per-user rate limits before queueing',
      'Uses templates and authenticates callers',
      'Monitors queue depth and tracks delivery and engagement events',
    ],
  },
  {
    id: 'breaking-news',
    title: 'Thirty million pushes in a minute',
    brief: `<p>A news app wants a breaking-news alert to reach all 30 million subscribed devices within 60 seconds of an editor pressing "send". Many recipients will open the app within seconds of receiving it.</p>
      <p>Design the fan-out, and deal with the second wave: the traffic the alert itself causes.</p>`,
    checklist: [
      'Computes the required send rate (about 500,000 a second) and compares it with provider limits',
      'Fans out in parallel: partitions the audience and runs many workers per partition',
      'Avoids one database query per recipient on the hot path (precomputed segments or token lists)',
      'Gives the alert priority over routine notifications already queued',
      'Uses provider features for broadcast (topics or batch endpoints) where they exist',
      'Makes the send idempotent so a retried batch does not double-notify',
      'Prepares the read side for the resulting surge: cached article, CDN, pre-scaled API',
      'Considers staggering by a few seconds or by region to smooth the surge',
      'Reports progress and failures to the editor in real time',
    ],
  },
];

export default {
  id: 'notification-system',
  number: 10,
  title: 'Design a notification system',
  short: 'Notification system',
  tagline: 'Getting millions of messages to providers you do not control, without losing or repeating them.',
  concepts,
  takeaways,
  simulators: [
    { id: 'pipeline', title: 'Queues and a provider outage', blurb: 'Four channels receive a steady stream of notifications. Take the SMS provider down and compare a queue per channel with one shared queue.', mount: mountPipeline },
    { id: 'retries', title: 'Retry and backoff calculator', blurb: 'How many retries are enough, what do they cost in extra traffic, and how long can a message wait?', mount: mountRetries },
  ],
  drills,
  quiz,
  prompts,
};
