// Topic 3 logic: time planning for a mock system design interview.

export const PHASES = [
  {
    id: 'scope',
    title: 'Understand the problem and agree the scope',
    share: 0.15,
    aim: 'Turn a vague prompt into a short list of requirements and numbers you both agree on.',
    doThis: [
      'Ask who the users are and how many',
      'Ask which features are in and which are out',
      'Ask about scale, growth, latency and consistency expectations',
      'Write the requirements down and read them back',
    ],
    avoid: ['Starting to draw before you know what is being built', 'Assuming silently instead of stating assumptions'],
  },
  {
    id: 'high-level',
    title: 'Propose a high-level design and get agreement',
    share: 0.3,
    aim: 'A whole-system sketch the interviewer accepts as a reasonable starting point.',
    doThis: [
      'Run the quick estimates that affect the design',
      'Sketch the API and the main data model',
      'Draw the boxes: clients, services, stores, queues, caches',
      'Walk one request through the diagram end to end',
      'Ask whether to adjust anything before going deeper',
    ],
    avoid: ['Deep detail on one component this early', 'Naming technologies without saying why'],
  },
  {
    id: 'deep-dive',
    title: 'Go deep on the parts that matter',
    share: 0.4,
    aim: 'Show depth on the two or three components that make this system hard.',
    doThis: [
      'Agree with the interviewer which components to examine',
      'Work through the bottleneck: the hot path, the largest table, the hardest consistency problem',
      'State each trade-off and why you chose your side of it',
      'Cover failure: what happens when this component is slow or down',
    ],
    avoid: ['Polishing parts that are easy or irrelevant', 'Defending a choice instead of weighing the alternative'],
  },
  {
    id: 'wrap-up',
    title: 'Wrap up',
    share: 0.15,
    aim: 'Leave the interviewer with a clear picture of the design and its limits.',
    doThis: [
      'Recap the design in a few sentences',
      'Name the remaining bottlenecks and what you would improve next',
      'Mention operations: monitoring, alerts, rollout',
      'Say how the design changes at ten times the scale',
    ],
    avoid: ['Claiming the design has no weaknesses', 'Introducing a brand-new component with two minutes left'],
  },
];

/**
 * Split an interview of `totalMinutes` into the four phases, in whole minutes
 * that add up exactly (largest-remainder rounding, minimum one minute each).
 */
export function allocatePhases(totalMinutes) {
  if (!Number.isInteger(totalMinutes) || totalMinutes < PHASES.length) {
    throw new Error(`An interview needs at least ${PHASES.length} whole minutes`);
  }
  const raw = PHASES.map((phase) => phase.share * totalMinutes);
  const minutes = raw.map((value) => Math.max(1, Math.floor(value)));
  let remaining = totalMinutes - minutes.reduce((a, b) => a + b, 0);
  const byRemainder = raw.map((value, index) => ({ index, remainder: value - Math.floor(value) })).sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; remaining > 0; i += 1, remaining -= 1) minutes[byRemainder[i % byRemainder.length].index] += 1;
  for (let i = minutes.length - 1; remaining < 0; i = (i - 1 + minutes.length) % minutes.length) {
    if (minutes[i] > 1) { minutes[i] -= 1; remaining += 1; }
  }
  let start = 0;
  return PHASES.map((phase, index) => {
    const entry = { ...phase, minutes: minutes[index], startMinute: start, endMinute: start + minutes[index] };
    start = entry.endMinute;
    return entry;
  });
}

/** Where an interview stands after `elapsedSeconds`, given a schedule from allocatePhases. */
export function phaseAt(elapsedSeconds, schedule) {
  const total = schedule.at(-1).endMinute * 60;
  const elapsed = Math.max(0, elapsedSeconds);
  if (elapsed >= total) {
    return { index: schedule.length - 1, finished: true, secondsLeftInPhase: 0, secondsLeftTotal: 0, overallFraction: 1 };
  }
  const index = schedule.findIndex((phase) => elapsed < phase.endMinute * 60);
  return {
    index,
    finished: false,
    secondsLeftInPhase: schedule[index].endMinute * 60 - elapsed,
    secondsLeftTotal: total - elapsed,
    overallFraction: elapsed / total,
  };
}

/** Seconds as m:ss, rounding up so a running clock never shows 0:00 early. */
export function formatClock(seconds) {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Months for a quantity to double at a steady monthly growth rate (0.1 = 10% a month). */
export function doublingMonths(monthlyGrowth) {
  if (!(monthlyGrowth > 0)) throw new Error('Growth must be positive');
  return Math.log(2) / Math.log(1 + monthlyGrowth);
}

/** Compound growth: value after `months` at a steady monthly rate. */
export function grow(value, monthlyGrowth, months) {
  return value * Math.pow(1 + monthlyGrowth, months);
}

export const PRACTICE_QUESTIONS = [
  'Design a URL shortener',
  'Design a rate limiter for a public API',
  'Design a news feed',
  'Design a chat application',
  'Design search autocomplete',
  'Design a video streaming service',
  'Design a file sync service',
  'Design a web crawler',
  'Design a notification service',
  'Design a distributed unique ID generator',
  'Design a key-value store',
  'Design a paste-bin for sharing text snippets',
  'Design a ride-hailing dispatch system',
  'Design a hotel booking system',
  'Design a leaderboard for an online game',
  'Design a metrics and alerting platform',
  'Design a food-delivery order tracker',
  'Design an online code judge',
];

/** A random practice question, different from `previous` when possible. */
export function pickQuestion(rng, previous = null) {
  const pool = PRACTICE_QUESTIONS.filter((question) => question !== previous);
  return rng.pick(pool);
}
