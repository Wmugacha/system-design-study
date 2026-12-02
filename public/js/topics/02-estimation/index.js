// Topic 2: Back-of-the-envelope estimation.

import { approx, bitrate, bytes, byteUnit, compact, duration, exact, pct } from '../../core/format.js';
import { estimateQps, bitsToCount, downtime, seriesAvailability, parallelAvailability } from './logic.js';
import { mountScratchpad, mountAvailability, mountLatency } from './simulator.js';

const concepts = [
  {
    title: 'What an estimate is for',
    html: `
      <p>A back-of-the-envelope estimate is a few lines of arithmetic that tell you which design you are allowed to consider. Ten writes a second and ten thousand writes a second lead to different databases; 50 GB and 50 PB lead to different storage systems. The estimate does not need to be right to two digits. It needs to be right to the nearest power of ten, and you need to be able to show how you got there.</p>
      <p>In an interview the working matters more than the answer: state each assumption, carry the units, round aggressively, and say what the number means for the design.</p>`,
  },
  {
    title: 'The handful of numbers to memorise',
    html: `
      <p><strong>Powers of two.</strong> Each ten powers of two is roughly a thousand: 2<sup>10</sup> ≈ a thousand (KB), 2<sup>20</sup> ≈ a million (MB), 2<sup>30</sup> ≈ a billion (GB), 2<sup>40</sup> ≈ a trillion (TB), 2<sup>50</sup> ≈ a quadrillion (PB). A character is about a byte; a 64-bit number is 8 bytes.</p>
      <p><strong>Time.</strong> A day has 86,400 seconds, which rounds to 10<sup>5</sup>. So one million events a day is about 12 a second, and one event per second is about 100,000 a day or 30 million a year.</p>
      <p><strong>Latency.</strong> The exact figures change with hardware; the ratios are what to remember.</p>
      <table>
        <thead><tr><th>Operation</th><th>Order of magnitude</th></tr></thead>
        <tbody>
          <tr><td>Memory reference</td><td>100 ns</td></tr>
          <tr><td>Read 1 MB from memory</td><td>a quarter of a millisecond</td></tr>
          <tr><td>Round trip inside a data center</td><td>half a millisecond</td></tr>
          <tr><td>Disk seek</td><td>10 ms</td></tr>
          <tr><td>Read 1 MB from disk</td><td>tens of milliseconds</td></tr>
          <tr><td>Round trip between continents</td><td>150 ms</td></tr>
        </tbody>
      </table>
      <p>What follows from them: memory is thousands of times faster than disk, so keep hot data in memory; seeks are expensive, so prefer sequential access; a cross-continent hop costs more than hundreds of calls inside a data center, so keep chatty conversations local; compressing data before sending it is almost always worth the CPU.</p>`,
  },
  {
    title: 'Availability in nines',
    html: `
      <p>Availability is the fraction of time a system works. Each extra nine cuts the allowed downtime by ten: 99% is about three and a half days a year, 99.9% is under nine hours, 99.99% is under an hour, 99.999% is about five minutes.</p>
      <p>Two rules cover most composition questions. Components a request <em>must all</em> pass through multiply their availabilities, so a chain is always worse than its weakest link. Redundant components where <em>any one</em> will do multiply their failure probabilities, which is why two mediocre replicas can beat one excellent machine, as long as they do not fail together.</p>`,
  },
  {
    title: 'A repeatable method',
    html: `
      <ol>
        <li><strong>Users to actions.</strong> Monthly users × share active daily × actions each = actions per day.</li>
        <li><strong>Actions to rate.</strong> Divide by 10<sup>5</sup> for the average per second. Multiply by a peak factor (2 to 10, depending on how spiky the product is).</li>
        <li><strong>Split reads from writes.</strong> Most products read 10 to 1,000 times more than they write, and the two have different bottlenecks.</li>
        <li><strong>Actions to bytes.</strong> Writes per day × size per item × copies kept = storage growth per day. Multiply out to the retention period.</li>
        <li><strong>Rate to bandwidth.</strong> Requests per second × payload size. Remember that network links are quoted in bits, storage in bytes.</li>
        <li><strong>Sanity check.</strong> Does one machine hold it? Does the number look like anything you know about real systems?</li>
      </ol>
      <p>Common slips: mixing bits with bytes, mixing per-day with per-second, forgetting replication, sizing for the average instead of the peak, and reporting six significant figures from inputs you guessed.</p>`,
  },
];

const takeaways = [
  'Aim for the right power of ten, and show the chain of assumptions that produced it.',
  'A day is about 10<sup>5</sup> seconds; a million a day is about 12 a second.',
  '2<sup>10</sup>, 2<sup>20</sup>, 2<sup>30</sup>, 2<sup>40</sup> are a thousand, a million, a billion, a trillion.',
  'Each nine of availability divides downtime by ten; chains multiply availability, redundancy multiplies failure.',
  'Always finish by saying what the number means for the design.',
];

function timeUnit(seconds) {
  if (seconds >= 7200) return { unit: 'hours', value: seconds / 3600 };
  if (seconds >= 120) return { unit: 'minutes', value: seconds / 60 };
  return { unit: 'seconds', value: seconds };
}

const drills = [
  {
    id: 'qps',
    title: 'From monthly users to requests per second',
    generate(rng) {
      const mau = rng.pick([50e6, 100e6, 200e6, 300e6, 500e6, 1e9]);
      const share = rng.pick([0.2, 0.25, 0.4, 0.5]);
      const actions = rng.pick([2, 5, 10, 20]);
      const peakFactor = rng.pick([2, 3, 5]);
      const dau = mau * share;
      const { daily, avgQps, peakQps } = estimateQps({ dau, actionsPerUser: actions, peakFactor });
      return {
        scenario: `A social product has <strong>${compact(mau)}</strong> monthly active users, of whom <strong>${pct(share, 0)}</strong> use it on any given day. An active user makes about <strong>${actions}</strong> requests a day, and the busiest period runs at <strong>${peakFactor}×</strong> the average.`,
        parts: [
          { id: 'dau', label: 'Daily active users', unit: 'million', answer: dau / 1e6 },
          { id: 'avg', label: 'Average request rate', unit: 'QPS', answer: avgQps },
          { id: 'peak', label: 'Peak request rate', unit: 'QPS', answer: peakQps },
        ],
        solution: [
          `Daily active users = ${compact(mau)} × ${pct(share, 0)} = <strong>${compact(dau)}</strong>.`,
          `Requests per day = ${compact(dau)} × ${actions} = <strong>${compact(daily)}</strong>.`,
          `Average = ${compact(daily)} ÷ 86,400 ≈ <strong>${approx(avgQps)} QPS</strong>. Dividing by 10<sup>5</sup> instead gives ${approx(daily / 1e5)}, close enough.`,
          `Peak = ${approx(avgQps)} × ${peakFactor} ≈ <strong>${approx(peakQps)} QPS</strong>.`,
        ],
      };
    },
  },
  {
    id: 'storage',
    title: 'Media storage over several years',
    generate(rng) {
      const dau = rng.pick([10e6, 50e6, 100e6, 200e6]);
      const posts = rng.pick([1, 2, 5]);
      const mediaShare = rng.pick([0.05, 0.1, 0.2]);
      const mediaBytes = rng.pick([500e3, 1e6, 2e6, 5e6]);
      const years = rng.pick([3, 5, 10]);
      const mediaPerDay = dau * posts * mediaShare;
      const perDay = mediaPerDay * mediaBytes;
      const total = perDay * 365 * years;
      const dayUnit = byteUnit(perDay);
      const totalUnit = byteUnit(total);
      return {
        scenario: `<strong>${compact(dau)}</strong> daily active users each publish <strong>${posts}</strong> post${posts === 1 ? '' : 's'} a day. <strong>${pct(mediaShare, 0)}</strong> of posts include a photo averaging <strong>${bytes(mediaBytes)}</strong>. Text is small enough to ignore. Photos are kept for <strong>${years} years</strong>.`,
        parts: [
          { id: 'day', label: 'New photo storage per day', unit: dayUnit.unit, answer: dayUnit.value },
          { id: 'total', label: `Photo storage after ${years} years`, unit: totalUnit.unit, answer: totalUnit.value },
        ],
        solution: [
          `Posts per day = ${compact(dau)} × ${posts} = ${compact(dau * posts)}; with photos = × ${pct(mediaShare, 0)} = <strong>${compact(mediaPerDay)}</strong>.`,
          `Per day = ${compact(mediaPerDay)} × ${bytes(mediaBytes)} = <strong>${bytes(perDay)}</strong>.`,
          `Over ${years} years = ${bytes(perDay)} × 365 × ${years} ≈ <strong>${bytes(total)}</strong>.`,
          `This is one copy. With three replicas it is ${bytes(total * 3)}: always say whether replication is included.`,
        ],
      };
    },
  },
  {
    id: 'bandwidth',
    title: 'Bytes per second and bits per second',
    generate(rng) {
      const qps = rng.pick([500, 1000, 2000, 5000, 10000]);
      const size = rng.pick([50e3, 100e3, 200e3, 500e3, 2e6]);
      const bytesPerSecond = qps * size;
      const perDay = bytesPerSecond * 86_400;
      const rateUnit = byteUnit(bytesPerSecond);
      const dayUnit = byteUnit(perDay);
      return {
        scenario: `An image service answers <strong>${exact(qps)}</strong> requests per second and the average response is <strong>${bytes(size)}</strong>.`,
        parts: [
          { id: 'bytes', label: 'Outbound data rate', unit: `${rateUnit.unit}/s`, answer: rateUnit.value },
          { id: 'bits', label: 'The same rate as a network link speed', unit: 'Gbps', answer: (bytesPerSecond * 8) / 1e9 },
          { id: 'day', label: 'Data sent per day', unit: dayUnit.unit, answer: dayUnit.value },
        ],
        solution: [
          `Rate = ${exact(qps)} × ${bytes(size)} = <strong>${bytes(bytesPerSecond)}/s</strong>.`,
          `Links are quoted in bits: × 8 = <strong>${bitrate(bytesPerSecond * 8)}</strong>.`,
          `Per day = ${bytes(bytesPerSecond)}/s × 86,400 s ≈ <strong>${bytes(perDay)}</strong>. Egress is billed per byte, so this figure is the cost driver.`,
        ],
      };
    },
  },
  {
    id: 'availability',
    title: 'Downtime budgets',
    generate(rng) {
      const level = rng.pick([0.99, 0.995, 0.999, 0.9995, 0.9999]);
      const n = rng.pick([2, 3, 4, 5]);
      const single = downtime(level).perYear;
      const chain = downtime(seriesAvailability(new Array(n).fill(level))).perYear;
      const pair = downtime(parallelAvailability([level, level])).perYear;
      const singleUnit = timeUnit(single);
      const chainUnit = timeUnit(chain);
      const pairUnit = timeUnit(pair);
      const levelText = `${parseFloat((level * 100).toFixed(2))}%`;
      return {
        scenario: `Every service in a platform is available <strong>${levelText}</strong> of the time, and failures are independent. Consider one service on its own, then a request that must pass through <strong>${n}</strong> such services in a row, then one service deployed as two redundant copies.`,
        parts: [
          { id: 'single', label: 'Downtime per year, one service', unit: singleUnit.unit, answer: singleUnit.value },
          { id: 'chain', label: `Downtime per year, chain of ${n}`, unit: chainUnit.unit, answer: chainUnit.value },
          { id: 'pair', label: 'Downtime per year, two redundant copies', unit: pairUnit.unit, answer: pairUnit.value },
        ],
        solution: [
          `One service is down ${pct(1 - level, 2)} of a year: ${pct(1 - level, 2)} × 8,760 hours = <strong>${duration(single)}</strong>.`,
          `A chain needs all ${n} up: ${levelText}<sup>${n}</sup> ≈ ${parseFloat((seriesAvailability(new Array(n).fill(level)) * 100).toFixed(3))}%. Shortcut: small failure rates add, so downtime ≈ ${n} × ${duration(single)} ≈ <strong>${duration(chain)}</strong>.`,
          `Two copies are down only when both are: ${pct(1 - level, 2)} × ${pct(1 - level, 2)} of the year = <strong>${duration(pair)}</strong>. Redundancy squares the failure rate, provided the copies really fail independently.`,
        ],
      };
    },
  },
  {
    id: 'bits',
    title: 'Bits, bitmaps and IDs',
    generate(rng) {
      const n = rng.pick([1e6, 50e6, 500e6, 4e9, 10e9, 1e12]);
      const bits = bitsToCount(n);
      const bitmap = byteUnit(n / 8);
      const ids = byteUnit(n * 8);
      return {
        scenario: `A system tracks <strong>${compact(n)}</strong> distinct items. You need a unique numeric ID for each, a bitmap with one flag per item, and an in-memory list of all the IDs stored as 64-bit integers.`,
        parts: [
          { id: 'bits', label: 'Fewest bits an ID needs', unit: 'bits', answer: bits, tolerance: 0.05 },
          { id: 'bitmap', label: 'Size of the bitmap', unit: bitmap.unit, answer: bitmap.value },
          { id: 'list', label: 'Size of the list of 64-bit IDs', unit: ids.unit, answer: ids.value },
        ],
        solution: [
          `2<sup>10</sup> ≈ 10<sup>3</sup>, so count the thousands: ${compact(n)} needs about log<sub>2</sub>(${compact(n)}) ≈ ${Math.log2(n).toFixed(1)}, rounded up to <strong>${bits} bits</strong>.`,
          `A bitmap uses one bit per item: ${compact(n)} ÷ 8 = <strong>${bytes(n / 8)}</strong>.`,
          `A 64-bit integer is 8 bytes: ${compact(n)} × 8 = <strong>${bytes(n * 8)}</strong>, which is 64 times the bitmap.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'gb',
      q: 'Roughly how many bytes is 2 to the power 30?',
      options: ['A billion (1 GB)', 'A million (1 MB)', 'A trillion (1 TB)', 'A thousand (1 KB)'],
      answer: 0,
      why: 'Every ten powers of two is about a factor of a thousand: 2^10 thousand, 2^20 million, 2^30 billion.',
    },
    {
      id: 'day',
      q: 'A service handles 10 million requests a day, spread evenly. About how many is that per second?',
      options: ['About 100', 'About 10', 'About 1,000', 'About 10,000'],
      answer: 0,
      why: 'A day is roughly 10^5 seconds, so 10^7 ÷ 10^5 = 10^2. The exact figure is 116.',
    },
    {
      id: 'ratio',
      q: 'Using the classic reference latencies, about how many main-memory references take as long as one round trip inside a data center?',
      options: ['About 5,000', 'About 5', 'About 50', 'About 5 million'],
      answer: 0,
      why: 'A memory reference is about 100 ns and a data-center round trip about 500,000 ns. The gap is why a network call is never "free", even on a local network.',
    },
    {
      id: 'three-nines',
      q: 'A service promises 99.9% availability. About how much downtime per year does that allow?',
      options: ['Just under 9 hours', 'About 5 minutes', 'About 53 minutes', 'About 3.5 days'],
      answer: 0,
      why: '0.1% of 8,760 hours is 8.76 hours. 99% is about 3.65 days, 99.99% about 53 minutes, 99.999% about 5 minutes.',
    },
    {
      id: 'chain',
      q: 'A request passes through three services in series, each 99.9% available with independent failures. What is the availability of the whole path?',
      options: ['About 99.7%', 'About 99.9%', 'About 99.97%', 'About 97%'],
      answer: 0,
      why: 'Availabilities in series multiply: 0.999 cubed is about 0.997. For small failure rates you can simply add them: 0.1% × 3 = 0.3%.',
    },
    {
      id: 'rounding',
      q: 'Mid-estimate you need 99,987 divided by 9.1. What is the best move in an interview?',
      options: [
        'Round to 100,000 ÷ 10 = 10,000 and say that you rounded',
        'Work the long division to three decimal places',
        'Ask the interviewer for a calculator',
        'Skip the step and guess the final answer',
      ],
      answer: 0,
      why: 'Precision beyond the quality of your inputs is wasted time. Round to friendly numbers, say so, and keep moving.',
    },
    {
      id: 'bits-bytes',
      q: 'A service sends 250 MB of data per second. What link speed does that need?',
      options: ['2 Gbps', '250 Mbps', '31 Mbps', '25 Gbps'],
      answer: 0,
      why: 'Network speeds are quoted in bits. 250 MB/s × 8 = 2,000 Mbps = 2 Gbps.',
    },
  ],
  short: [
    {
      id: 'purpose',
      q: 'What is an interviewer actually assessing when they ask for a back-of-the-envelope estimate?',
      model: 'Not whether the final number is exact, but whether you can reason from stated assumptions to a defensible order of magnitude and then use it. They look for explicit assumptions, units carried through, sensible rounding, a sanity check, and a conclusion about the design, such as whether one database is enough or whether the data fits in memory.',
      points: ['Process over precision', 'Assumptions stated out loud', 'Units and rounding handled cleanly', 'The number is used to make a design decision'],
    },
    {
      id: 'latency-lessons',
      q: 'Name three design rules that follow from the reference latency numbers.',
      model: 'Keep frequently read data in memory because memory is orders of magnitude faster than disk. Avoid disk seeks and favour sequential reads and writes. Minimise round trips between regions, because one of them costs as much as hundreds of calls inside a data center; batch or cache instead. Compress data before sending it over the network, since CPU is cheap compared with transfer time.',
      points: ['Memory far faster than disk', 'Seeks are expensive; go sequential', 'Cross-region round trips dominate; keep chatty calls local', 'Compression before network transfer usually pays'],
    },
    {
      id: 'dependencies',
      q: 'Your service has a 99.99% target but calls five other services synchronously, each at 99.99%. What is the problem and what can you do about it?',
      model: 'Even if your own code never fails, the chain of five dependencies is only about 99.95% available, so the target is out of reach. Options: remove dependencies from the critical path or call them asynchronously, add redundancy behind each one, and degrade gracefully with cached or default responses so that a failed dependency does not fail the request.',
      points: ['Series availabilities multiply to about 99.95%', 'Fewer hard dependencies on the request path', 'Redundancy for the ones that remain', 'Graceful degradation: fallbacks, caches, timeouts'],
    },
  ],
};

const prompts = [
  {
    id: 'photo-service',
    title: 'Size a photo-sharing service',
    brief: `<p>You are asked to estimate capacity for a new photo-sharing app that hopes to reach 50 million monthly users in two years. Nothing else is given.</p>
      <p>Produce the estimate you would present in the first ten minutes of a design interview: your assumptions, the arithmetic, and what each number implies for the design.</p>`,
    checklist: [
      'States assumptions explicitly: daily active share, uploads and views per user, photo size',
      'Derives write and read rates per second, average and peak',
      'Notes the read-to-write ratio and that the two paths scale differently',
      'Computes storage per day and over a multi-year horizon',
      'Says whether replication and multiple image sizes are included',
      'Converts read traffic to bandwidth in bits per second',
      'Estimates cache memory for hot metadata or popular photos',
      'Rounds sensibly and sanity-checks at least one number',
      'Draws a design conclusion from each figure (object storage, CDN, sharded metadata, and so on)',
    ],
  },
  {
    id: 'location-pings',
    title: 'Estimate a driver-location pipeline',
    brief: `<p>A ride-hailing company has 2 million drivers, of whom about a quarter are online at a typical moment. Each online driver's phone reports its position every 4 seconds. Riders opening the app query for nearby drivers.</p>
      <p>Estimate the load this places on the system and decide what must be kept, for how long, and where.</p>`,
    checklist: [
      'Computes location writes per second from online drivers and the reporting interval',
      'Estimates the size of one location record and the daily data volume',
      'Separates the latest position (small, hot, in memory) from history (large, cold)',
      'Checks that the latest positions of all drivers fit in memory on one or a few machines',
      'Estimates rider query rate and applies a peak factor for rush hour',
      'States a retention period for history and computes total storage with replication',
      'Considers bandwidth and what happens if the reporting interval is halved',
      'Uses the numbers to justify a design choice (in-memory store, write batching, sampling)',
    ],
  },
  {
    id: 'one-machine',
    title: 'Does it fit on one database server?',
    brief: `<p>A startup records every click on its website: about 5 million events a day now, expected to triple each year. They want to keep three years of data in a single PostgreSQL server "to keep things simple", and run dashboard queries over the last 30 days.</p>
      <p>Use estimates to decide whether this is reasonable, when it stops being reasonable, and what you would do at that point.</p>`,
    checklist: [
      'Estimates the size of one event row including index overhead',
      'Projects event volume year by year with the stated growth',
      'Totals storage across the three years and compares it with a realistic single-server disk',
      'Computes the write rate and compares it with what one server can ingest',
      'Considers the 30-day query: how many rows it scans and whether that is interactive',
      'Names the point in time or the metric at which one server is no longer enough',
      'Proposes the next step: partitioning by time, pre-aggregation, or a columnar store',
      'Acknowledges uncertainty in the inputs and which assumption matters most',
    ],
  },
];

export default {
  id: 'estimation',
  number: 2,
  title: 'Back-of-the-envelope estimation',
  short: 'Back-of-envelope estimation',
  tagline: 'Quick arithmetic that tells you which designs are worth considering.',
  concepts,
  takeaways,
  simulators: [
    { id: 'scratchpad', title: 'Estimation scratchpad', blurb: 'Move the inputs and watch request rates, storage and bandwidth follow. Use it to build a feel for which input moves which output.', mount: mountScratchpad },
    { id: 'availability', title: 'Availability calculator', blurb: 'See how much downtime each level of availability allows, and what happens when components are chained together or duplicated.', mount: mountAvailability },
    { id: 'latency', title: 'Latency budget', blurb: 'Build a request out of basic operations and see how quickly the slow ones consume a 200 ms budget.', mount: mountLatency },
  ],
  drills,
  quiz,
  prompts,
};
