// Topic 12: Design a chat system.

import { approx, bytes, compact, exact } from '../../core/format.js';
import { connectionCapacity } from './logic.js';
import { mountTransports, mountPresence } from './simulator.js';

const concepts = [
  {
    title: 'The hard part is the server talking first',
    html: `
      <p>Sending a message is easy: the client opens a connection and makes a request. Receiving is the problem, because HTTP was built for the client to ask and the server to answer, and a chat server needs to deliver a message the moment it arrives. Three techniques exist.</p>
      <table>
        <thead><tr><th>Technique</th><th>How it works</th><th>Cost</th></tr></thead>
        <tbody>
          <tr><td>Polling</td><td>The client asks at a fixed interval whether anything is new</td><td>Most answers are "no"; messages wait up to one interval</td></tr>
          <tr><td>Long polling</td><td>The server holds the request open until there is a message or a timeout; the client then asks again</td><td>A reconnect after every message; the sender and receiver may be on different servers; the server cannot easily tell a dead client from a quiet one</td></tr>
          <tr><td>WebSocket</td><td>One connection, upgraded from HTTP, stays open and carries messages both ways</td><td>Servers must hold a persistent connection per online user</td></tr>
        </tbody>
      </table>
      <p>WebSocket is the standard choice for chat, used for sending as well as receiving. Everything else in the product (login, profiles, group management) remains ordinary request-response HTTP.</p>`,
  },
  {
    title: 'Three kinds of service',
    html: `
      <ul>
        <li><strong>Stateless services</strong> behind a load balancer: sign-up, login, profiles, and <strong>service discovery</strong>, which picks a suitable chat server for a client by location and load.</li>
        <li><strong>Stateful chat servers.</strong> Each client keeps a WebSocket to one chat server and stays on it while the connection lasts. Presence servers belong here too.</li>
        <li><strong>Third-party integration</strong>, above all push notifications for users who are not connected.</li>
      </ul>
      <p>One modern server can hold a very large number of idle connections, since each costs only memory. You still spread users across many servers, because one machine is a single point of failure.</p>`,
  },
  {
    title: 'Storing messages',
    html: `
      <p>User profiles and friend lists are ordinary relational data. Chat history is different: the volume is enormous, almost all reads are for recent messages, yet old messages must remain reachable by search, mentions and jumps; and for one-to-one chat the read-to-write ratio is about one to one. That pattern suits a <strong>key-value store</strong>: it scales horizontally, reads are low-latency, and it copes with a huge long tail better than a relational index does.</p>
      <p><strong>Message IDs</strong> must be unique and must order messages by time. A global generator works. A cheaper alternative is a sequence that is local to each conversation: IDs only need to be ordered within a one-to-one channel or a group.</p>`,
  },
  {
    title: 'Message flows',
    html: `
      <p><strong>One to one.</strong> User A sends a message over the WebSocket to chat server 1. The server obtains a message ID, puts the message on a <strong>message sync queue</strong>, and stores it in the key-value store. If B is online, the message is forwarded to the chat server holding B's connection and pushed down it. If B is offline, a push notification is sent.</p>
      <p><strong>Several devices.</strong> Each device remembers the highest message ID it has seen. On reconnect it asks for everything in its conversations with a larger ID, so a phone and a laptop each catch up independently.</p>
      <p><strong>Small groups.</strong> A message is copied into the sync queue (an inbox) of each member. Each recipient only ever reads their own inbox, which keeps sync simple. The copying cost grows with group size, so very large groups need a different approach where members read from a shared channel log.</p>`,
  },
  {
    title: 'Presence',
    html: `
      <p>The online indicator is run by presence servers over the same WebSocket. Login sets the user online and logout sets them offline. Disconnections are the awkward case: mobile connections drop and return constantly, and flipping the status each time would be both wrong and noisy.</p>
      <p>The answer is a <strong>heartbeat</strong>. The client sends a small signal every few seconds. If none arrives for a set period, the user is marked offline. Status changes are published to friends through a channel per pair of friends. That fan-out is fine for small groups; for a group of a hundred thousand, presence is fetched on demand when someone opens the member list.</p>`,
  },
];

const takeaways = [
  'Polling wastes requests and delays messages; long polling reconnects constantly; WebSocket keeps one two-way connection.',
  'Chat servers are stateful: one persistent connection per online user, assigned by service discovery.',
  'Chat history goes in a key-value store; message IDs need only be ordered within a conversation.',
  'Online recipients get the message over their connection; offline ones get a push notification; each device syncs from its own highest message ID.',
  'Presence uses heartbeats with a timeout so that brief disconnections do not flip the status.',
];

const drills = [
  {
    id: 'connections',
    title: 'Chat servers for the connections',
    generate(rng) {
      const dau = rng.pick([10e6, 50e6, 100e6, 500e6]);
      const concurrentShare = rng.pick([0.1, 0.2, 0.3]);
      const perServer = rng.pick([100e3, 250e3, 500e3]);
      const connBytes = rng.pick([10e3, 20e3, 50e3]);
      const concurrent = dau * concurrentShare;
      const capacity = connectionCapacity({ concurrentUsers: concurrent, connectionsPerServer: perServer, bytesPerConnection: connBytes });
      return {
        scenario: `A chat app has <strong>${compact(dau)}</strong> daily active users and at the busiest moment <strong>${Math.round(concurrentShare * 100)}%</strong> of them are connected at once. A chat server is configured to hold <strong>${compact(perServer)}</strong> connections, and each open connection uses about <strong>${bytes(connBytes)}</strong> of server memory.`,
        parts: [
          { id: 'concurrent', label: 'Concurrent connections at peak', unit: 'million', answer: concurrent / 1e6 },
          { id: 'servers', label: 'Chat servers needed', unit: 'servers', answer: capacity.servers },
          { id: 'memory', label: 'Connection memory on one full server', unit: 'GB', answer: capacity.memoryPerServer / 1e9 },
        ],
        solution: [
          `Concurrent = ${compact(dau)} × ${Math.round(concurrentShare * 100)}% = <strong>${compact(concurrent)}</strong>.`,
          `Servers = ${compact(concurrent)} ÷ ${compact(perServer)} = <strong>${exact(capacity.servers)}</strong>, plus spares so that the loss of a server does not strand its users.`,
          `Memory per server = ${compact(perServer)} × ${bytes(connBytes)} = <strong>${bytes(capacity.memoryPerServer)}</strong>. Idle connections cost memory, not CPU, which is why the per-server count can be so high.`,
        ],
      };
    },
  },
  {
    id: 'storage',
    title: 'Message volume and storage',
    generate(rng) {
      const dau = rng.pick([10e6, 50e6, 200e6]);
      const perUser = rng.pick([20, 40, 80]);
      const msgBytes = rng.pick([100, 200, 400]);
      const perDay = dau * perUser;
      const bytesPerDay = perDay * msgBytes;
      return {
        scenario: `<strong>${compact(dau)}</strong> daily users each send about <strong>${perUser}</strong> text messages a day. A stored message with its metadata averages <strong>${msgBytes} bytes</strong>, and history is kept for ever.`,
        parts: [
          { id: 'rate', label: 'Messages sent', unit: 'per second', answer: perDay / 86_400 },
          { id: 'day', label: 'Storage added per day', unit: 'GB', answer: bytesPerDay / 1e9 },
          { id: 'year', label: 'Storage added per year', unit: 'TB', answer: (bytesPerDay * 365) / 1e12 },
        ],
        solution: [
          `Messages per day = ${compact(dau)} × ${perUser} = ${compact(perDay)}; ÷ 86,400 ≈ <strong>${approx(perDay / 86_400)} per second</strong>.`,
          `Per day = ${compact(perDay)} × ${msgBytes} bytes = <strong>${bytes(bytesPerDay)}</strong>.`,
          `Per year = ${bytes(bytesPerDay)} × 365 = <strong>${bytes(bytesPerDay * 365)}</strong>, before replication. Text alone is modest; attachments are what dominate real chat storage.`,
        ],
      };
    },
  },
  {
    id: 'presence-fanout',
    title: 'The cost of the green dot',
    generate(rng) {
      const dau = rng.pick([10e6, 50e6, 200e6]);
      const changes = rng.pick([10, 20, 50]);
      const friends = rng.pick([50, 100, 300]);
      const onlineShare = rng.pick([0.1, 0.2]);
      const events = dau * changes;
      const deliveries = events * friends * onlineShare;
      return {
        scenario: `Each of <strong>${compact(dau)}</strong> daily users changes presence status (online or offline) about <strong>${changes}</strong> times a day. Every change is published to the user's friends: <strong>${friends}</strong> on average, of whom <strong>${Math.round(onlineShare * 100)}%</strong> are online to receive it.`,
        parts: [
          { id: 'events', label: 'Status changes', unit: 'per second', answer: events / 86_400 },
          { id: 'deliveries', label: 'Presence messages delivered', unit: 'per second', answer: deliveries / 86_400 },
        ],
        solution: [
          `Changes = ${compact(dau)} × ${changes} = ${compact(events)} a day ≈ <strong>${approx(events / 86_400)} per second</strong>.`,
          `Each reaches ${friends} × ${Math.round(onlineShare * 100)}% = ${approx(friends * onlineShare)} online friends: ${approx(events / 86_400)} × ${approx(friends * onlineShare)} ≈ <strong>${approx(deliveries / 86_400)} per second</strong>.`,
          'Presence traffic can exceed chat traffic. This is why status flapping must be damped with heartbeats, and why large groups fetch presence on demand instead of receiving every change.',
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'why-websocket',
      q: 'Why is WebSocket preferred to HTTP polling for delivering chat messages?',
      options: [
        'The connection stays open in both directions, so the server can push a message the moment it arrives',
        'It encrypts messages end to end',
        'It does not need a server',
        'It stores message history automatically',
      ],
      answer: 0,
      why: 'The essential property is server-initiated delivery over a persistent, bidirectional connection, without repeated requests.',
    },
    {
      id: 'polling-waste',
      q: 'What is the main inefficiency of short polling?',
      options: [
        'Most requests return nothing, while messages still wait until the next poll',
        'Each poll downloads the entire chat history',
        'It cannot work through firewalls',
        'It requires a persistent connection',
      ],
      answer: 0,
      why: 'Frequent polls waste server work; infrequent polls delay messages. There is no interval that avoids both.',
    },
    {
      id: 'long-poll',
      q: 'Which is a real drawback of long polling in a chat system with many servers?',
      options: [
        'The server holding the receiver\'s open request may not be the one that received the sender\'s message',
        'It cannot deliver messages faster than once a minute',
        'It needs a special browser',
        'It prevents the use of load balancers',
      ],
      answer: 0,
      why: 'With stateless routing, the sender and the receiver\'s waiting request can land on different servers. Long polling also reconnects after every message and makes dead clients hard to detect.',
    },
    {
      id: 'stateful',
      q: 'Which component of a chat system is stateful?',
      options: [
        'Chat servers, because each holds persistent connections to particular clients',
        'The login service',
        'The profile service',
        'The load balancer in front of the API',
      ],
      answer: 0,
      why: 'A client stays attached to one chat server while connected. Service discovery chooses that server; ordinary API services stay stateless.',
    },
    {
      id: 'kv',
      q: 'Why is a key-value store a common choice for chat history?',
      options: [
        'It scales horizontally and gives low-latency access to huge volumes where recent data is read most',
        'It enforces foreign keys between users and messages',
        'It makes complex joins fast',
        'It is the only kind of database that can store text',
      ],
      answer: 0,
      why: 'The workload is very large, simple in shape and skewed towards recent messages: the case key-value stores handle well and large relational indexes handle badly.',
    },
    {
      id: 'ids',
      q: 'What is the minimum requirement on message IDs for a conversation to display correctly?',
      options: [
        'Unique and increasing with time within that conversation',
        'Globally sequential with no gaps across all conversations',
        'Random, to prevent guessing',
        'Equal to the sender\'s user ID',
      ],
      answer: 0,
      why: 'Ordering only matters inside a channel, so a per-channel sequence is enough and is easier to provide than a global one.',
    },
    {
      id: 'multi-device',
      q: 'A user reads chat on a phone, then opens a laptop that has been asleep for a week. How does the laptop catch up?',
      options: [
        'It asks for all messages with an ID greater than the highest one it already has',
        'The phone transfers its history over Bluetooth',
        'The server resends every message from the beginning',
        'It cannot; history is tied to the first device',
      ],
      answer: 0,
      why: 'Each device keeps its own cursor (its highest seen message ID) and syncs from there, independently of other devices.',
    },
    {
      id: 'heartbeat',
      q: 'Why does presence use a heartbeat with a timeout instead of marking users offline the instant a connection drops?',
      options: [
        'Mobile connections drop briefly and often; reacting to each drop would make the indicator flicker and flood friends with updates',
        'Heartbeats are required by the WebSocket standard for every message',
        'It saves storage space',
        'Because users cannot be offline for less than a minute',
      ],
      answer: 0,
      why: 'The timeout smooths over short interruptions. Its length trades flicker against the delay in noticing a real disconnect.',
    },
  ],
  short: [
    {
      id: 'transports',
      q: 'Compare polling, long polling and WebSocket for receiving messages.',
      model: 'Polling asks the server at a fixed interval; it is simple, but most requests are empty and messages wait up to an interval. Long polling keeps a request open until a message or timeout and then reconnects; latency is low but there is a reconnect per message, the waiting request may be on a different server from the sender, and disconnected clients are hard to notice. WebSocket upgrades one HTTP connection to a persistent two-way channel, so the server pushes immediately with no repeated requests; the cost is holding a connection per online user on stateful servers.',
      points: ['Polling: wasted requests and delay', 'Long polling: low delay, constant reconnects, cross-server issue', 'WebSocket: persistent, bidirectional, server push', 'WebSocket implies stateful connection servers'],
    },
    {
      id: 'one-to-one',
      q: 'Trace a one-to-one message from sender to recipient, covering the case where the recipient is offline.',
      model: 'The sender\'s client sends the message over its WebSocket to its chat server. The server gets a message ID, places the message on the recipient\'s sync queue and persists it in the key-value store. If the recipient is connected, the message is routed to the chat server holding that connection and pushed to the device. If not, a push notification is sent through the provider, and the message waits in storage; when the device reconnects it requests everything after its last seen message ID.',
      points: ['WebSocket to the sender\'s chat server', 'Message ID assigned', 'Sync queue and key-value store', 'Online: forwarded to the recipient\'s chat server and pushed', 'Offline: push notification, then sync on reconnect'],
    },
    {
      id: 'presence',
      q: 'How does online presence work, and how does it scale to large groups?',
      model: 'Clients send a heartbeat to presence servers every few seconds over the WebSocket. A user is online while heartbeats keep arriving and is marked offline after none for a timeout, which absorbs brief disconnections. Status changes are published to friends through per-pair channels that their connections subscribe to. That fan-out is acceptable for friend lists and small groups; for very large groups it is too expensive, so presence is fetched when a user opens the group or refreshed on demand.',
      points: ['Heartbeat with timeout', 'Avoids flapping on unstable networks', 'Publish-subscribe fan-out to friends', 'Large groups: fetch on demand, not push'],
    },
  ],
};

const prompts = [
  {
    id: 'classic',
    title: 'A chat app for fifty million daily users',
    brief: `<p>Design a chat service with one-to-one and group chat (up to 100 members), an online indicator, support for several devices per account, push notifications, and text messages up to 100,000 characters kept for ever. It must serve 50 million daily active users.</p>`,
    checklist: [
      'Chooses WebSocket for messaging and explains why not polling or long polling',
      'Separates stateless API services, stateful chat servers and third-party push',
      'Uses service discovery to assign clients to chat servers',
      'Estimates concurrent connections and the number of chat servers',
      'Stores chat history in a key-value store and justifies it',
      'Defines message IDs that order messages within a conversation',
      'Describes the one-to-one flow, including the offline recipient',
      'Explains multi-device sync using a per-device cursor',
      'Describes group delivery through per-recipient inboxes and its limit',
      'Designs presence with heartbeats and fan-out to friends',
    ],
  },
  {
    id: 'large-channels',
    title: 'Channels with 100,000 members',
    brief: `<p>Your chat product is adding community channels with up to 100,000 members, of whom a few thousand are active at any time. The small-group design copies each message into every member's inbox.</p>
      <p>Explain why that design breaks, and design one that works.</p>`,
    checklist: [
      'Quantifies the fan-out: writes per message under the inbox model',
      'Switches to a single log per channel that members read with their own cursor',
      'Pushes new messages only to members currently connected and viewing; others pull on open',
      'Tracks unread state per member without a write per message per member',
      'Drops per-change presence fan-out in favour of on-demand or sampled presence',
      'Limits notifications (mentions only, or muted by default)',
      'Handles a very hot channel: partitioning, ordering, rate limits on posting',
      'Keeps the small-group path as it is and says where the switch-over happens',
    ],
  },
  {
    id: 'flaky-networks',
    title: 'Exactly one copy, in order, over a bad connection',
    brief: `<p>Users on unreliable mobile networks report three problems: messages that appear twice, messages that appear out of order, and messages that show as sent but never arrive.</p>
      <p>Design the client-server protocol that fixes all three.</p>`,
    checklist: [
      'Has the client attach its own unique ID to each message so retries can be recognised',
      'Makes the server idempotent on that ID: a retry returns the original result',
      'Acknowledges each message and has the client retry with backoff until acknowledged',
      'Shows honest states in the interface: sending, sent, delivered',
      'Orders messages by server-assigned IDs within the conversation, not by client clocks',
      'Queues outgoing messages locally while offline and preserves their order',
      'Resynchronises after reconnecting using the last seen message ID',
      'Deduplicates on the receiving client as a last line of defence',
    ],
  },
];

export default {
  id: 'chat-system',
  number: 12,
  title: 'Design a chat system',
  short: 'Chat system',
  tagline: 'Persistent connections, ordered messages and an honest online indicator.',
  concepts,
  takeaways,
  simulators: [
    { id: 'transports', title: 'Three ways to receive a message', blurb: 'The same minute of incoming messages delivered by polling, long polling and a WebSocket. Count the requests and look at how long messages wait.', mount: mountTransports },
    { id: 'presence', title: 'Presence on a flaky network', blurb: 'A phone loses some heartbeats and goes through a tunnel. Choose how long the server waits before declaring the user offline.', mount: mountPresence },
  ],
  drills,
  quiz,
  prompts,
};
