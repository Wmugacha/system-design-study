// Topic 7: Design a unique ID generator for distributed systems.

import { approx, bytes, compact, exact } from '../../core/format.js';
import { mountSnowflake } from './simulator.js';

const concepts = [
  {
    title: 'Why not just auto-increment?',
    html: `
      <p>A single database with an auto-incrementing primary key gives unique, ordered, compact IDs for free. It stops working once there is more than one database: the counter is a single point of failure, a bottleneck, and impossible to share across data centers without coordination on every insert.</p>
      <p>Typical requirements for the replacement: IDs are unique, numeric, fit in 64 bits, increase roughly with time so that sorting by ID sorts by creation, and can be generated at tens of thousands per second without a central coordinator.</p>`,
  },
  {
    title: 'Four approaches',
    html: `
      <table>
        <thead><tr><th>Approach</th><th>How it works</th><th>Good</th><th>Bad</th></tr></thead>
        <tbody>
          <tr><td>Multi-master auto-increment</td><td>k databases each step by k from a different start</td><td>Numeric, simple, uses existing databases</td><td>IDs from different servers do not follow time; adding or removing a server is painful</td></tr>
          <tr><td>UUID</td><td>128 random or semi-random bits made locally</td><td>No coordination at all; trivially scalable</td><td>128 bits, not 64; random versions do not sort by time; awkward as an index key</td></tr>
          <tr><td>Ticket server</td><td>One central database hands out numbers</td><td>Numeric, ordered, easy to build</td><td>Single point of failure; several ticket servers bring back the synchronisation problem</td></tr>
          <tr><td>Snowflake-style</td><td>Pack time, machine identity and a counter into 64 bits</td><td>Meets every requirement with no coordination per ID</td><td>Depends on clocks and on unique machine IDs</td></tr>
        </tbody>
      </table>`,
  },
  {
    title: 'Anatomy of a Snowflake-style ID',
    html: `
      <p>The 64 bits are divided into fields, most significant first:</p>
      <ul>
        <li><strong>1 bit, unused.</strong> Kept at zero so the ID is positive in signed 64-bit types.</li>
        <li><strong>41 bits of timestamp:</strong> milliseconds since a custom epoch chosen by you. Because it occupies the top bits, later IDs are larger. 41 bits last about 69 years, which is why the epoch is set close to launch, not to 1970.</li>
        <li><strong>5 bits of datacenter ID and 5 bits of machine ID:</strong> fixed when the process starts. Together they make two machines' IDs differ even in the same millisecond. 1,024 generators in total.</li>
        <li><strong>12 bits of sequence:</strong> a counter that starts at zero each millisecond and increases for every ID made within it. 4,096 IDs per millisecond per machine.</li>
      </ul>
      <p>Uniqueness comes from the combination: time separates IDs across milliseconds, machine identity separates generators, and the sequence separates IDs from one generator inside one millisecond.</p>`,
  },
  {
    title: 'What can go wrong',
    html: `
      <ul>
        <li><strong>Clocks.</strong> The scheme assumes each machine's clock moves forward. If time synchronisation sets a clock back, a generator could reissue timestamps it has already used. Generators must detect this and refuse or wait until the clock passes the last timestamp issued.</li>
        <li><strong>Machine IDs.</strong> Two generators with the same datacenter and machine IDs will produce duplicates. Assigning IDs needs care: configuration management or a coordination service at start-up.</li>
        <li><strong>Sequence exhaustion.</strong> More than 4,096 requests in a millisecond on one machine must wait for the next millisecond.</li>
        <li><strong>Field widths are a budget.</strong> A low-volume, long-lived system might trade sequence bits for timestamp bits. The simulator lets you try layouts.</li>
        <li><strong>Only roughly ordered.</strong> IDs from different machines in the same millisecond have no meaningful order, and clocks differ slightly, so ordering across machines is approximate.</li>
        <li><strong>Clients.</strong> JavaScript numbers are exact only up to 2<sup>53</sup>. Send 64-bit IDs to browsers as strings.</li>
      </ul>`,
  },
];

const takeaways = [
  'Requirements: unique, numeric, 64-bit, time-ordered, generated without per-ID coordination.',
  'Snowflake layout: 1 unused bit, 41 timestamp, 5 datacenter, 5 machine, 12 sequence.',
  '41 bits of milliseconds is about 69 years from your chosen epoch; 12 sequence bits is 4,096 IDs per millisecond per machine.',
  'The weak points are clock regression and duplicate machine IDs.',
  'UUIDs need no coordination but are 128 bits and do not sort by time.',
];

const drills = [
  {
    id: 'timestamp-life',
    title: 'How long do the timestamp bits last?',
    generate(rng) {
      const [bits, tickMs] = rng.pick([[38, 1], [39, 1], [40, 1], [41, 1], [42, 1], [43, 1], [38, 10], [39, 10]]);
      const years = (2 ** bits * tickMs) / (365.25 * 86_400_000);
      const launched = rng.pick([2, 3, 5, 8].filter((y) => y < years * 0.8));
      return {
        scenario: `An ID layout reserves <strong>${bits} bits</strong> for a timestamp that counts in units of <strong>${tickMs} ms</strong> from a custom epoch. The system launched at the epoch, <strong>${launched} years</strong> ago.`,
        parts: [
          { id: 'years', label: 'Total lifetime of the timestamp field', unit: 'years', answer: years },
          { id: 'left', label: 'Years remaining from today', unit: 'years', answer: years - launched, tolerance: 0.25 },
        ],
        solution: [
          `2<sup>${bits}</sup> ≈ ${compact(2 ** bits)} ticks. Use the anchor 2<sup>40</sup> ≈ 1.1 trillion and double or halve from there.`,
          `A year is about 31.6 billion milliseconds (3.16 × 10<sup>10</sup>). Lifetime = ${compact(2 ** bits)} × ${tickMs} ms ÷ 3.16 × 10<sup>10</sup> ≈ <strong>${approx(years, 3)} years</strong>.`,
          `Remaining = ${approx(years, 3)} − ${launched} ≈ <strong>${approx(years - launched, 3)} years</strong>. Each extra timestamp bit doubles the lifetime, and costs a bit somewhere else.`,
        ],
      };
    },
  },
  {
    id: 'throughput',
    title: 'Capacity of a layout',
    generate(rng) {
      const sequenceBits = rng.pick([8, 10, 12, 14]);
      const machineBits = rng.pick([6, 8, 10, 12]);
      const perMs = 2 ** sequenceBits;
      const perSecond = perMs * 1000;
      const machines = 2 ** machineBits;
      return {
        scenario: `An ID layout has <strong>${sequenceBits}</strong> sequence bits and <strong>${machineBits}</strong> bits in total to identify the generating machine (datacenter and machine fields combined). Timestamps are in milliseconds.`,
        parts: [
          { id: 'per-ms', label: 'IDs one machine can issue per millisecond', unit: 'IDs', answer: perMs },
          { id: 'per-s', label: 'IDs one machine can issue per second', unit: 'IDs', answer: perSecond },
          { id: 'machines', label: 'Distinct generators the layout allows', unit: 'machines', answer: machines },
        ],
        solution: [
          `Sequence: 2<sup>${sequenceBits}</sup> = <strong>${exact(perMs)} IDs per millisecond</strong>.`,
          `× 1,000 milliseconds = <strong>${compact(perSecond)} per second</strong> per machine.`,
          `Machine identity: 2<sup>${machineBits}</sup> = <strong>${exact(machines)} generators</strong>. Fleet-wide ceiling: ${compact(perSecond * machines)} IDs per second.`,
        ],
      };
    },
  },
  {
    id: 'storage',
    title: '64-bit IDs against UUIDs on disk',
    generate(rng) {
      const perDay = rng.pick([10e6, 50e6, 200e6, 1e9]);
      const years = rng.pick([1, 3, 5]);
      const rows = perDay * 365 * years;
      const copies = rng.pick([2, 3, 4]); // primary key plus secondary indexes that carry it
      const compactBytes = rows * 8 * copies;
      const uuidBytes = rows * 36 * copies;
      return {
        scenario: `A table gains <strong>${compact(perDay)}</strong> rows a day for <strong>${years} year${years === 1 ? '' : 's'}</strong>. Each row's ID is stored <strong>${copies}</strong> times (once in the primary key and again in each secondary index). Compare an 8-byte integer ID with a UUID stored as 36 characters of text.`,
        parts: [
          { id: 'int', label: 'Space used by 64-bit IDs', unit: 'GB', answer: compactBytes / 1e9 },
          { id: 'uuid', label: 'Space used by text UUIDs', unit: 'GB', answer: uuidBytes / 1e9 },
        ],
        solution: [
          `Rows = ${compact(perDay)} × 365 × ${years} ≈ <strong>${compact(rows)}</strong>.`,
          `64-bit IDs: ${compact(rows)} × 8 bytes × ${copies} = <strong>${bytes(compactBytes)}</strong>.`,
          `Text UUIDs: ${compact(rows)} × 36 bytes × ${copies} = <strong>${bytes(uuidBytes)}</strong>, 4.5 times as much. Stored as 16 raw bytes a UUID is only twice the size, but random UUIDs also scatter inserts across the index, which costs more than the space.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'multi-master',
      q: 'Three databases generate IDs by auto-incrementing in steps of 3 from different starting values. What is the main drawback?',
      options: [
        'IDs from different servers do not increase with time, and changing the number of servers is hard',
        'IDs are not unique',
        'IDs need 128 bits',
        'Each ID requires a network call to all three servers',
      ],
      answer: 0,
      why: 'Each server\'s IDs are unique and increasing, but a busy server races ahead of a quiet one, so ID order does not match time order. The step size also bakes the server count into the scheme.',
    },
    {
      id: 'uuid',
      q: 'Why might a random UUID be rejected when the requirement is "64-bit numeric IDs sortable by time"?',
      options: [
        'It is 128 bits and its value has no relation to creation time',
        'It requires a central server',
        'It can only be generated a few times per second',
        'It is likely to collide after a few thousand IDs',
      ],
      answer: 0,
      why: 'UUIDs need no coordination and practically never collide, but they are twice the allowed size and random versions do not sort chronologically.',
    },
    {
      id: 'ticket',
      q: 'What is the main weakness of a single ticket server that hands out IDs from one database?',
      options: [
        'It is a single point of failure for everything that needs an ID',
        'Its IDs are not numeric',
        'Its IDs are too long',
        'It cannot guarantee uniqueness',
      ],
      answer: 0,
      why: 'If the ticket server is down, nothing can create records. Running several brings back the problem of keeping them in step.',
    },
    {
      id: 'which-field',
      q: 'Two machines generate a Snowflake-style ID in the same millisecond. Which part of the ID keeps the two from colliding?',
      options: ['The datacenter and machine ID fields', 'The sequence number', 'The sign bit', 'Nothing; collisions are resolved by retrying'],
      answer: 0,
      why: 'The sequence only separates IDs made by one generator within one millisecond. Different generators are separated by their identity bits, which is why those must be unique.',
    },
    {
      id: 'sequence',
      q: 'With 12 sequence bits and millisecond timestamps, how many IDs can one machine issue per millisecond?',
      options: ['4,096', '12', '1,024', '65,536'],
      answer: 0,
      why: '2 to the power 12 is 4,096. The 4,097th request in the same millisecond has to wait for the next one.',
    },
    {
      id: 'clock-back',
      q: 'A generator notices that the system clock is now earlier than the timestamp of the last ID it issued. What should it do?',
      options: [
        'Refuse to issue IDs (or wait) until the clock passes the last timestamp used',
        'Carry on; the sequence number prevents duplicates',
        'Reset the sequence to zero and continue',
        'Switch to random UUIDs permanently',
      ],
      answer: 0,
      why: 'Reusing an earlier timestamp with the same machine ID and a restarted sequence can reproduce an ID already issued. Waiting out the difference is the safe response.',
    },
    {
      id: 'epoch',
      q: 'Why do Snowflake-style schemes count time from a custom epoch instead of 1970?',
      options: [
        'So that the limited timestamp bits are not spent on decades before the system existed',
        'Because 1970 timestamps are not unique',
        'To make IDs harder to guess',
        'Because milliseconds were not measurable before the custom epoch',
      ],
      answer: 0,
      why: '41 bits of milliseconds cover about 69 years. Starting the count at launch gives the system all 69.',
    },
  ],
  short: [
    {
      id: 'layout',
      q: 'Describe the layout of a Snowflake-style ID and explain why such IDs sort by creation time.',
      model: 'One unused sign bit, then about 41 bits of milliseconds since a custom epoch, then datacenter and machine ID bits (5 and 5 in the classic layout), then a 12-bit sequence that restarts each millisecond. Because the timestamp occupies the most significant bits, an ID created later is numerically larger than one created earlier, whatever the lower fields contain. Ordering between machines within the same millisecond is arbitrary, so the order is approximate at that scale.',
      points: ['Sign bit, timestamp, datacenter, machine, sequence', 'Timestamp in the high bits makes later IDs larger', 'Sequence resets every millisecond', 'Ordering is approximate across machines'],
    },
    {
      id: 'clock-problems',
      q: 'What assumptions does the scheme make about clocks, and how do you protect against them failing?',
      model: 'It assumes each machine\'s clock never goes backwards and that clocks across machines are close. Time-synchronisation corrections can violate the first. Each generator should remember the last timestamp it used and refuse or wait when the clock is behind it; operationally, keep clocks synchronised, monitor drift, and avoid large step corrections. Skew between machines only affects how accurately IDs order across machines, not uniqueness.',
      points: ['Monotonic local clock assumed', 'Detect regression: compare with last timestamp', 'Wait or refuse until caught up', 'Synchronise and monitor clocks', 'Skew affects ordering, not uniqueness'],
    },
    {
      id: 'tuning',
      q: 'Give an example of when you would change the default field widths, and what you would give up.',
      model: 'A system with few writers and low concurrency that must run for a century could move bits from the sequence to the timestamp: 43 timestamp bits last about 279 years, leaving 10 sequence bits for 1,024 IDs per millisecond. A system with tens of thousands of generators could take bits from the sequence for machine identity. Every bit added to one field halves the capacity of another, so the choice follows from expected lifetime, fleet size and peak rate per machine.',
      points: ['Widths are a fixed 63-bit budget', 'More timestamp bits: longer life, less of something else', 'More machine bits: larger fleet, lower per-machine rate', 'Decide from lifetime, fleet size and peak rate'],
    },
  ],
};

const prompts = [
  {
    id: 'generator',
    title: 'A unique ID service for many data centers',
    brief: `<p>Several services in three data centers need IDs for new records: unique, numeric, at most 64 bits, sortable by creation time, at a combined peak of 50,000 a second. No single machine may be required for generating an ID.</p>
      <p>Design the scheme and how it is operated.</p>`,
    checklist: [
      'Considers and rejects at least two alternatives with reasons (auto-increment variants, UUID, ticket server)',
      'Specifies a bit layout and justifies each field width with numbers',
      'Chooses a custom epoch and states the resulting lifetime',
      'Explains how datacenter and machine IDs are assigned and kept unique',
      'Handles sequence overflow within a millisecond',
      'Handles the clock moving backwards',
      'Decides between a library embedded in each service and a small ID service, with the trade-off',
      'Notes that ordering is approximate across machines',
      'Mentions client-side issues with 64-bit integers',
    ],
  },
  {
    id: 'order-numbers',
    title: 'Order numbers people read out on the phone',
    brief: `<p>A shop needs order numbers that customers quote to support staff. They should be short, hard to mistype, and must not reveal how many orders the shop takes or let someone guess another customer's order number. Orders are created in several regions.</p>
      <p>Design the format and how numbers are generated.</p>`,
    checklist: [
      'Separates the internal primary key from the customer-facing number',
      'Explains why sequential numbers leak volume and invite guessing',
      'Chooses an alphabet that avoids look-alike characters and gives its size',
      'Works out the length needed for the expected number of orders and an acceptable collision or guess rate',
      'Generates without cross-region coordination (random with a uniqueness check, or region prefix)',
      'Handles collisions on insert',
      'Adds a check character or grouping to catch typing errors',
      'Does not rely on the order number alone for authorisation',
    ],
  },
  {
    id: 'migration',
    title: 'Move from auto-increment to distributed IDs',
    brief: `<p>A product with a single database and 32-bit auto-increment keys is being split into several databases. New rows need IDs that are unique across all of them. Existing rows, foreign keys, URLs and mobile apps all use the old IDs.</p>
      <p>Plan the change with no downtime.</p>`,
    checklist: [
      'Widens ID columns and foreign keys to 64 bits before issuing new-style IDs',
      'Keeps old IDs valid: new IDs must not collide with the existing range',
      'Finds code that assumes IDs are small, dense or strictly sequential',
      'Checks every client: JSON number precision, mobile app field types',
      'Rolls out the generator with unique machine IDs and clock-regression handling',
      'Stages the rollout: dual support, a switch for new writes, monitoring',
      'Has a rollback plan for rows already created with new IDs',
      'Considers ordering assumptions (pagination, "latest" queries) that relied on auto-increment',
    ],
  },
];

export default {
  id: 'unique-id',
  number: 7,
  title: 'Design a unique ID generator',
  short: 'Unique ID generator',
  tagline: 'Sixty-four bits that are unique everywhere, sortable by time, and need no coordinator.',
  concepts,
  takeaways,
  simulators: [
    { id: 'snowflake', title: 'Snowflake ID workbench', blurb: 'Generate IDs and read their bits. Then push the scheme: ask for more IDs than fit in a millisecond, set the clock back, or redesign the bit layout and see what you gain and lose.', mount: mountSnowflake },
  ],
  drills,
  quiz,
  prompts,
};
