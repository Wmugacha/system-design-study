// Topic 3: A framework for system design interviews.

import { approx, bytes, compact, pct } from '../../core/format.js';
import { doublingMonths, grow } from './logic.js';
import { mountInterviewTimer } from './simulator.js';

const concepts = [
  {
    title: 'What the interview is testing',
    html: `
      <p>A system design interview imitates two engineers working through an open problem. Nobody expects a finished system in under an hour. The interviewer is watching how you handle ambiguity, whether you can reason about trade-offs, how you respond to hints and pushback, and whether they would want to design something with you.</p>
      <p>The outcomes that sink candidates are mostly behavioural: designing before understanding the problem, over-engineering to show off, clinging to a first idea, and going silent. A structure protects you from all four.</p>`,
  },
  {
    title: 'Step 1: understand the problem and agree the scope',
    html: `
      <p>Do not start drawing. Spend the first several minutes asking questions until you can write down what is being built and for whom. Useful questions fall into a few groups:</p>
      <ul>
        <li><strong>Features:</strong> which use cases matter most, and what is explicitly out?</li>
        <li><strong>Users and scale:</strong> how many users, how active, how fast is it growing?</li>
        <li><strong>Shape of traffic:</strong> read-heavy or write-heavy, steady or spiky, how large is each item?</li>
        <li><strong>Quality targets:</strong> acceptable latency, availability, how fresh and how consistent must data be?</li>
        <li><strong>Constraints:</strong> existing technology, clients (web, mobile), regions, budget.</li>
      </ul>
      <p>If the interviewer tells you to decide, make an assumption, say it out loud and write it down. Finish the step by reading the requirements back.</p>`,
  },
  {
    title: 'Step 2: propose a high-level design and get agreement',
    html: `
      <p>Now produce a first version of the whole system and treat the interviewer as a teammate reviewing it. Run only the estimates that change decisions. Sketch the API and the core data model, because they force you to be concrete. Draw the main components and trace one or two requests through them. Then ask whether this is a reasonable base before going deeper.</p>
      <p>Stay shallow on purpose. The aim of this step is agreement on the outline, so that the time you spend on detail later is spent in the right place.</p>`,
  },
  {
    title: 'Step 3: go deep on the parts that matter',
    html: `
      <p>Pick, with the interviewer, the two or three components that make this particular system hard: the hot path, the table that grows fastest, the place where consistency is difficult. For each, explain the approach, the alternative you rejected and why, and what happens when it fails or is overloaded.</p>
      <p>This is where most of the time should go, and where time is most easily wasted. Detail on something easy or irrelevant shows nothing; keep checking that you are still on the part worth discussing.</p>`,
  },
  {
    title: 'Step 4: wrap up',
    html: `
      <p>Use the last few minutes to summarise the design, point out its bottlenecks yourself, and say what you would do next: monitoring and alerting, rollout, failure scenarios you did not cover, and how the design would change at the next order of magnitude.</p>
      <table>
        <thead><tr><th>Do</th><th>Avoid</th></tr></thead>
        <tbody>
          <tr><td>Ask before assuming, and state assumptions</td><td>Solving a problem nobody asked about</td></tr>
          <tr><td>Think out loud</td><td>Long silences</td></tr>
          <tr><td>Offer more than one approach where a choice is real</td><td>Presenting the first idea as the only one</td></tr>
          <tr><td>Start broad, then narrow</td><td>Early detail on a single component</td></tr>
          <tr><td>Name weaknesses in your own design</td><td>Saying it is finished or perfect</td></tr>
        </tbody>
      </table>
      <p>For a 45-minute session a workable split is roughly 7 minutes of scoping, 13 on the high-level design, 18 on depth and 7 to wrap up. The timer in the simulator uses the same proportions.</p>`,
  },
];

const takeaways = [
  'Four steps: scope, high-level design with agreement, deep dive, wrap-up.',
  'Never design before you have asked what is being built, for whom, and at what scale.',
  'Agree the outline before investing in detail; spend the largest block of time on what makes the system hard.',
  'State assumptions and trade-offs out loud; the reasoning is what is being assessed.',
  'Finish by criticising your own design before the interviewer does.',
];

const drills = [
  {
    id: 'read-write',
    title: 'Scoping numbers: the read and write paths',
    generate(rng) {
      const dau = rng.pick([1e6, 5e6, 20e6, 50e6, 100e6]);
      const writes = rng.pick([0.5, 1, 2, 4]);
      const ratio = rng.pick([20, 50, 100, 200]);
      const writeQps = (dau * writes) / 86_400;
      const readQps = writeQps * ratio;
      return {
        scenario: `In answer to your scoping questions, the interviewer says the product has <strong>${compact(dau)}</strong> daily active users, each creating about <strong>${writes}</strong> item${writes === 1 ? '' : 's'} a day, and that items are read about <strong>${ratio}</strong> times for every one written.`,
        parts: [
          { id: 'write', label: 'Average writes', unit: 'per second', answer: writeQps },
          { id: 'read', label: 'Average reads', unit: 'per second', answer: readQps },
        ],
        solution: [
          `Writes per day = ${compact(dau)} × ${writes} = ${compact(dau * writes)}; ÷ 86,400 ≈ <strong>${approx(writeQps)} per second</strong>.`,
          `Reads = ${approx(writeQps)} × ${ratio} ≈ <strong>${approx(readQps)} per second</strong>.`,
          `What to say next: the system is read-dominated, so the design should centre on a fast read path (caching, replicas, precomputed views) and can afford a slower, simpler write path.`,
        ],
      };
    },
  },
  {
    id: 'memory-fit',
    title: 'Scoping numbers: does it fit in memory?',
    generate(rng) {
      const users = rng.pick([10e6, 50e6, 200e6, 500e6, 1e9]);
      const recordBytes = rng.pick([100, 200, 500, 1000]);
      const nodeGb = rng.pick([32, 64, 128]);
      const total = users * recordBytes;
      const nodes = Math.max(1, Math.ceil(total / (nodeGb * 1e9)));
      return {
        scenario: `You are considering keeping one small record per user entirely in memory. There are <strong>${compact(users)}</strong> users and a record is about <strong>${bytes(recordBytes)}</strong>. A cache node has <strong>${nodeGb} GB</strong> of usable memory.`,
        parts: [
          { id: 'total', label: 'Memory for all records', unit: 'GB', answer: total / 1e9 },
          { id: 'nodes', label: 'Nodes needed (one copy)', unit: 'nodes', answer: nodes, tolerance: 0.34 },
        ],
        solution: [
          `Total = ${compact(users)} × ${bytes(recordBytes)} = <strong>${bytes(total)}</strong>.`,
          `${bytes(total)} ÷ ${nodeGb} GB, rounded up = <strong>${nodes} node${nodes === 1 ? '' : 's'}</strong> for a single copy.`,
          nodes <= 4
            ? 'What to say next: this comfortably fits in memory on a handful of machines, so an in-memory store is a realistic option. Add replicas for availability.'
            : 'What to say next: this needs a cluster with partitioning across nodes, so keeping only the active subset in memory is worth considering.',
        ],
      };
    },
  },
  {
    id: 'growth',
    title: 'Scoping numbers: how far ahead to design',
    generate(rng) {
      const users = rng.pick([20e3, 100e3, 500e3, 2e6]);
      const growth = rng.pick([0.05, 0.1, 0.15, 0.2]);
      const doubling = doublingMonths(growth);
      const afterYear = grow(users, growth, 12);
      return {
        scenario: `The product has <strong>${compact(users)}</strong> users today and has been growing steadily at <strong>${pct(growth, 0)}</strong> a month. You want to know how much headroom the design needs.`,
        parts: [
          { id: 'double', label: 'Time for users to double', unit: 'months', answer: doubling },
          { id: 'year', label: 'Users in 12 months', unit: 'users', answer: afterYear },
        ],
        solution: [
          `Rule of 72: doubling time ≈ 72 ÷ growth percentage = 72 ÷ ${Math.round(growth * 100)} ≈ ${approx(72 / (growth * 100), 2)} months. The exact figure is <strong>${approx(doubling, 2)} months</strong>.`,
          `Twelve months is ${approx(12 / doubling, 2)} doublings: ${compact(users)} × (1 + ${pct(growth, 0)})<sup>12</sup> = ${compact(users)} × ${approx(grow(1, growth, 12), 3)} ≈ <strong>${compact(afterYear)}</strong>.`,
          `What to say next: design for roughly ten times today's load and know what you would change at a hundred times. Building for a thousand times now is over-engineering.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'first-move',
      q: 'The interviewer says "Design a news feed" and stops talking. What should you do first?',
      options: [
        'Ask questions to pin down features, users and scale',
        'Draw a load balancer and web servers',
        'Start with the database schema',
        'Explain how a well-known company built theirs',
      ],
      answer: 0,
      why: 'The prompt is deliberately vague. Designing before you know what is wanted is the most common way to fail, however good the design.',
    },
    {
      id: 'time',
      q: 'In a 45-minute interview, which activity should receive the largest share of time?',
      options: [
        'Going deep on the few components that make the system hard',
        'Clarifying requirements',
        'Back-of-the-envelope estimation',
        'Summarising at the end',
      ],
      answer: 0,
      why: 'Scoping and the outline come first, but depth on the hard parts is where you show the most and where the largest block of time belongs.',
    },
    {
      id: 'buy-in',
      q: 'Why ask for the interviewer\'s agreement on the high-level design before going into detail?',
      options: [
        'So that the time you spend on detail goes to a design and a component they care about',
        'Because interviewers must approve each step formally',
        'To show that you cannot decide alone',
        'To use up time',
      ],
      answer: 0,
      why: 'Agreement on the outline is cheap insurance. Without it you can spend fifteen minutes on something the interviewer considers the wrong problem.',
    },
    {
      id: 'nonfunctional',
      q: 'Which of these is a non-functional requirement?',
      options: [
        '99% of feed requests complete within 200 ms',
        'Users can follow other users',
        'Users can attach photos to posts',
        'Posts appear in reverse chronological order',
      ],
      answer: 0,
      why: 'Functional requirements describe what the system does. Non-functional requirements describe how well: latency, availability, consistency, durability, cost.',
    },
    {
      id: 'no-guidance',
      q: 'You ask whether the system must support multiple regions and the interviewer replies "you decide". What is the best response?',
      options: [
        'Choose, say the assumption out loud, write it down and move on',
        'Keep asking until they give an answer',
        'Design for both cases in full',
        'Ignore the question and hope it does not matter',
      ],
      answer: 0,
      why: 'Making a reasonable assumption explicit shows judgment and keeps the session moving. It can be revisited later because it was stated.',
    },
    {
      id: 'wrap',
      q: 'Near the end the interviewer asks what you would improve. Which answer is strongest?',
      options: [
        'Name the main bottleneck, say how you would relieve it, and mention monitoring and failure cases you skipped',
        'Say the design already handles everything',
        'Propose rewriting it with a different database',
        'Repeat the summary of the design',
      ],
      answer: 0,
      why: 'Every design has limits. Identifying them yourself, with a next step, is a sign of experience.',
    },
  ],
  short: [
    {
      id: 'four-steps',
      q: 'Name the four steps of the framework and say what each one is for.',
      model: 'First, understand the problem and agree the scope, so that you design the right thing. Second, propose a high-level design and get agreement, so that detail work is aimed correctly. Third, go deep on the components that matter, to show depth and trade-off reasoning. Fourth, wrap up: summarise, name bottlenecks and describe next steps.',
      points: ['Scope and requirements', 'High-level design with agreement', 'Deep dive on prioritised components', 'Wrap-up: recap, bottlenecks, next steps'],
    },
    {
      id: 'questions',
      q: 'Give at least five clarifying questions you would ask for almost any design prompt.',
      model: 'Which features are most important and which are out of scope? How many users, and how many are active daily? How fast is it growing? Is the workload read-heavy or write-heavy, and how large is a typical item? What latency and availability are expected? How consistent and fresh must the data be? What clients and regions must be supported? Is there existing infrastructure to build on?',
      points: ['Features in and out of scope', 'User numbers and growth', 'Read and write patterns, item sizes', 'Latency, availability, consistency targets', 'Clients, regions, existing systems'],
    },
    {
      id: 'red-flags',
      q: 'Describe three behaviours that count against a candidate even when the technical design is sound.',
      model: 'Jumping into a solution without clarifying the problem; over-engineering, such as adding components the stated scale does not need; refusing to consider alternatives or ignoring hints; working in silence so the interviewer cannot follow the reasoning; and claiming the design is complete with no weaknesses.',
      points: ['Designing before clarifying', 'Over-engineering', 'Stubbornness or ignoring hints', 'Silence', 'No acknowledgement of trade-offs or weaknesses'],
    },
  ],
};

const prompts = [
  {
    id: 'scope-vague',
    title: 'Scope a deliberately vague prompt',
    brief: `<p>The entire prompt is: "Design a system for booking meeting rooms."</p>
      <p>Do not design it. Write the first ten minutes of the interview instead: the questions you would ask, the assumptions you would fall back on if told to decide, the requirements you would read back, and the two or three components you expect to spend the deep dive on.</p>`,
    checklist: [
      'Asks who uses it and at what scale (one office, or thousands of companies)',
      'Separates must-have features from nice-to-have and out-of-scope ones',
      'Asks about the hard requirement: no double-booking, and how strict it must be',
      'Asks about read and write patterns (searching for rooms against creating bookings)',
      'Asks about latency, availability and time-zone or calendar-integration constraints',
      'Writes explicit fallback assumptions with numbers',
      'Reads back a short list of functional and non-functional requirements',
      'Names likely deep-dive areas (conflict-free booking, availability search) and why',
    ],
  },
  {
    id: 'full-mock',
    title: 'Run a full timed mock',
    brief: `<p>Open the simulator tab, take whatever question it gives you, set 45 minutes and start the clock. Work on paper or a whiteboard and talk out loud. Use the notes box below afterwards to record what you produced in each phase.</p>
      <p>Then mark your process, not your design, against the checklist.</p>`,
    checklist: [
      'Spent the first minutes on questions and wrote requirements down before drawing',
      'Did at least one estimate and used it to make a decision',
      'Defined the main API calls and the core data model',
      'Drew a complete high-level diagram and traced a request through it',
      'Chose deep-dive topics deliberately instead of drifting into them',
      'Stated at least two trade-offs with the alternative you rejected',
      'Covered a failure case for a critical component',
      'Moved on when the clock said to, even with loose ends',
      'Finished with a recap, the main bottleneck and next steps',
    ],
  },
  {
    id: 'critique',
    title: 'Diagnose an interview that went wrong',
    brief: `<p>A candidate is asked to design a ticket-selling site for concerts. They immediately say "I'd use Kafka, Cassandra and Kubernetes" and spend twelve minutes drawing a microservice diagram. Asked how many tickets are sold per second at peak, they say they would "scale horizontally". When the interviewer hints that two people might buy the same seat, the candidate says the database handles it and returns to describing the recommendation service. With five minutes left they have not discussed payments or what happens when a popular show goes on sale, and they close by saying the design is highly scalable.</p>
      <p>List what went wrong, in order of importance, and say what the candidate should have done at each point.</p>`,
    checklist: [
      'No clarifying questions: scope, scale and the key requirement were never established',
      'Technologies named before the problem was understood, with no justification',
      'No estimation, so nothing anchored the design to a real load',
      'Missed the core difficulty: preventing two buyers from getting the same seat',
      'Ignored a direct hint from the interviewer',
      'Spent deep-dive time on a peripheral feature (recommendations)',
      'Did not address the on-sale spike, the defining load pattern of this system',
      'Poor time management: critical parts untouched near the end',
      'Wrap-up claimed strength instead of naming bottlenecks and next steps',
    ],
  },
];

export default {
  id: 'framework',
  number: 3,
  title: 'A framework for system design interviews',
  short: 'Interview framework',
  tagline: 'Four steps that keep an open-ended design conversation on track.',
  concepts,
  takeaways,
  simulators: [
    { id: 'timer', title: 'Mock interview timer', blurb: 'Pick a length, take a question and start the clock. The timer tells you which phase you should be in, what to do in it and when to move on.', mount: mountInterviewTimer },
  ],
  drills,
  quiz,
  prompts,
};
