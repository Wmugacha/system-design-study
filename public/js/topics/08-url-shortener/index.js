// Topic 8: Design a URL shortener.

import { approx, bytes, compact } from '../../core/format.js';
import { codeSpace, minLength, expectedCollisions } from './logic.js';
import { mountShortener, mountLength } from './simulator.js';

const concepts = [
  {
    title: 'Two operations and one decision about redirects',
    html: `
      <p>A shortener does two things. <strong>Shorten:</strong> accept a long URL and return a short one (<code>POST /shorten</code>). <strong>Redirect:</strong> given a short URL, send the browser to the long one (<code>GET /{code}</code>). Reads outnumber writes heavily, so the redirect path is the one to make fast.</p>
      <p>The redirect can use either of two HTTP statuses, and the choice matters:</p>
      <table>
        <thead><tr><th>Status</th><th>Browser behaviour</th><th>Choose it when</th></tr></thead>
        <tbody>
          <tr><td>301, permanent</td><td>Caches the mapping; later clicks go straight to the destination</td><td>Reducing server load matters most</td></tr>
          <tr><td>302, temporary</td><td>Asks the shortener every time</td><td>You need to count clicks or might change the destination</td></tr>
        </tbody>
      </table>`,
  },
  {
    title: 'How long does the code need to be?',
    html: `
      <p>With digits and both cases of letters there are 62 characters, so a code of length n can name 62<sup>n</sup> URLs: about 57 billion at six characters, 3.5 trillion at seven, 218 trillion at eight. Estimate the number of URLs over the system's lifetime (writes per day × 365 × years) and pick the smallest n that covers it. At 100 million new URLs a day for ten years, that is 365 billion, and seven characters is enough.</p>`,
  },
  {
    title: 'Two ways to produce the code',
    html: `
      <p><strong>Hash and resolve collisions.</strong> Hash the long URL with a standard function and keep the first seven characters. Different URLs can share a prefix, so before saving you check whether the code is taken; if it is, append a fixed string to the input and hash again until you find a free one. Checking against the database on every write is costly; a Bloom filter in front of it removes most lookups.</p>
      <p><strong>Convert a unique ID to base 62.</strong> Obtain a new numeric ID (from the generator in topic 7), write it in base 62, and that is the code. There are no collisions, because the IDs are unique.</p>
      <table>
        <thead><tr><th></th><th>Hash + collision resolution</th><th>Base 62 of an ID</th></tr></thead>
        <tbody>
          <tr><td>Code length</td><td>Fixed</td><td>Grows as IDs grow</td></tr>
          <tr><td>Needs an ID generator</td><td>No</td><td>Yes</td></tr>
          <tr><td>Collisions</td><td>Possible; must be detected and resolved</td><td>None</td></tr>
          <tr><td>Predictability</td><td>Next code cannot be guessed</td><td>Sequential IDs make the next code guessable, a concern for private links</td></tr>
        </tbody>
      </table>`,
  },
  {
    title: 'Data model and request flows',
    html: `
      <p>The mapping lives in a table with three columns: an ID, the short code and the long URL, indexed on the short code and, if you want to return the same code for a repeated URL, on the long URL too. A hash table in memory is fine for a sketch but cannot hold billions of rows.</p>
      <p><strong>Shorten:</strong> if the long URL is already stored, return its code. Otherwise get a new ID, convert it, store the row, return the short URL.</p>
      <p><strong>Redirect:</strong> the request reaches a web server through the load balancer. The server looks for the code in a cache; on a miss it reads the database, fills the cache and replies with the redirect. An unknown code gets a 404. Because a small share of links receives most clicks, the cache absorbs the bulk of read traffic.</p>`,
  },
  {
    title: 'Around the core',
    html: `
      <ul>
        <li><strong>Abuse:</strong> rate-limit shortening by IP or account (topic 4), and screen destinations for malicious content.</li>
        <li><strong>Scaling:</strong> the web tier is stateless, so add servers freely; replicate and shard the database by code.</li>
        <li><strong>Analytics:</strong> click counts, referrers and locations are valuable; collect them asynchronously so they never slow the redirect.</li>
        <li><strong>Lifecycle:</strong> custom aliases, expiry dates and deletion each add a rule to code generation and to caching.</li>
      </ul>`,
  },
];

const takeaways = [
  'Two endpoints: shorten (write) and redirect (read); reads dominate, so cache the code-to-URL mapping.',
  '301 lets browsers cache and saves load; 302 keeps every click visible for analytics.',
  'Seven base-62 characters cover about 3.5 trillion URLs.',
  'Hashing gives fixed-length, unguessable codes but needs collision checks; base 62 of a unique ID never collides but is guessable.',
  'Rate limiting, abuse screening and asynchronous analytics sit around the core.',
];

const drills = [
  {
    id: 'traffic',
    title: 'Traffic and storage',
    generate(rng) {
      const writesPerDay = rng.pick([1e6, 10e6, 50e6, 100e6, 500e6]);
      const ratio = rng.pick([5, 10, 20, 50]);
      const years = rng.pick([5, 10]);
      const urlBytes = rng.pick([100, 200, 500]);
      const writeQps = writesPerDay / 86_400;
      const readQps = writeQps * ratio;
      const records = writesPerDay * 365 * years;
      const storage = records * urlBytes;
      return {
        scenario: `A shortener creates <strong>${compact(writesPerDay)}</strong> short URLs a day. Each is clicked on average <strong>${ratio}</strong> times for every URL created (a ${ratio}:1 read-to-write ratio). Records are kept for <strong>${years} years</strong> and a record averages <strong>${urlBytes} bytes</strong>.`,
        parts: [
          { id: 'write', label: 'Writes', unit: 'per second', answer: writeQps },
          { id: 'read', label: 'Redirects', unit: 'per second', answer: readQps },
          { id: 'records', label: `Records after ${years} years`, unit: 'billion', answer: records / 1e9 },
          { id: 'storage', label: 'Storage for those records', unit: 'TB', answer: storage / 1e12 },
        ],
        solution: [
          `Writes = ${compact(writesPerDay)} ÷ 86,400 ≈ <strong>${approx(writeQps)} per second</strong>.`,
          `Redirects = ${approx(writeQps)} × ${ratio} ≈ <strong>${approx(readQps)} per second</strong>.`,
          `Records = ${compact(writesPerDay)} × 365 × ${years} = <strong>${compact(records)}</strong>.`,
          `Storage = ${compact(records)} × ${urlBytes} bytes = <strong>${bytes(storage)}</strong>, before replication.`,
        ],
      };
    },
  },
  {
    id: 'code-length',
    title: 'Choose the code length',
    generate(rng) {
      const perDay = rng.pick([100e3, 1e6, 10e6, 100e6, 1e9]);
      const years = rng.pick([5, 10, 20]);
      const total = perDay * 365 * years;
      const length = minLength(total);
      const digitsOnly = minLength(total, 10);
      return {
        scenario: `A service will create <strong>${compact(perDay)}</strong> short URLs a day for <strong>${years} years</strong>. Codes use the 62 characters 0-9, a-z and A-Z.`,
        parts: [
          { id: 'total', label: 'URLs to support in total', unit: 'billion', answer: total / 1e9 },
          { id: 'length', label: 'Shortest code length that covers them', unit: 'characters', answer: length, tolerance: 0.01 },
          { id: 'digits', label: 'Length needed if only digits were allowed', unit: 'characters', answer: digitsOnly, tolerance: 0.01 },
        ],
        solution: [
          `Total = ${compact(perDay)} × 365 × ${years} = <strong>${compact(total)}</strong>.`,
          `Powers of 62: 62<sup>5</sup> ≈ 916 million, 62<sup>6</sup> ≈ 57 billion, 62<sup>7</sup> ≈ 3.5 trillion, 62<sup>8</sup> ≈ 218 trillion. The first that reaches ${compact(total)} is 62<sup>${length}</sup> ≈ ${compact(codeSpace(length))}: <strong>${length} characters</strong>.`,
          `With digits alone you need 10<sup>n</sup> ≥ ${compact(total)}, so <strong>${digitsOnly} characters</strong>. A larger alphabet buys shorter codes: each base-62 character carries almost six bits, a digit just over three.`,
        ],
      };
    },
  },
  {
    id: 'collisions',
    title: 'How often do hashed codes collide?',
    generate(rng) {
      const [length, stored] = rng.pick([[6, 10e6], [6, 100e6], [6, 1e9], [7, 1e9], [7, 10e9], [8, 10e9], [8, 100e9]]);
      const space = codeSpace(length);
      const pairs = expectedCollisions(stored, space);
      const nextChance = stored / space;
      return {
        scenario: `A shortener makes <strong>${length}-character</strong> base-62 codes by hashing, so codes are effectively random. It already holds <strong>${compact(stored)}</strong> URLs.`,
        parts: [
          { id: 'space', label: 'Number of possible codes', unit: 'billion', answer: space / 1e9 },
          { id: 'next', label: 'Chance the next new URL collides with an existing code', unit: '%', answer: nextChance * 100, tolerance: 0.25 },
          { id: 'pairs', label: 'Collisions expected while storing all of those URLs', unit: 'collisions', answer: pairs, tolerance: 0.3 },
        ],
        solution: [
          `Codes = 62<sup>${length}</sup> ≈ <strong>${compact(space)}</strong>.`,
          `The next code is random, so it hits an occupied one with probability stored ÷ space = ${compact(stored)} ÷ ${compact(space)} ≈ <strong>${approx(nextChance * 100, 2)}%</strong>.`,
          `Over the whole history, expected collisions ≈ n² ÷ (2 × space) = (${compact(stored)})² ÷ (2 × ${compact(space)}) ≈ <strong>${approx(pairs, 3)}</strong>. Collisions grow with the square of the number stored, so they appear far sooner than "space ÷ 2" intuition suggests.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'redirect-load',
      q: 'Which redirect status reduces load on the shortener the most, and why?',
      options: [
        '301, because browsers cache it and skip the shortener on later clicks',
        '302, because it is processed faster by servers',
        '301, because it does not require a database lookup',
        '302, because browsers cache it permanently',
      ],
      answer: 0,
      why: 'A permanent redirect is cached by the browser. A temporary one sends every click back through the shortener.',
    },
    {
      id: 'redirect-analytics',
      q: 'The business wants accurate click counts per link. Which redirect status should the service return?',
      options: ['302', '301', '200', '404'],
      answer: 0,
      why: 'With 302 each click reaches the service and can be recorded. With 301, repeat clicks from the same browser never arrive.',
    },
    {
      id: 'space',
      q: 'Roughly how many distinct seven-character base-62 codes exist?',
      options: ['3.5 trillion', '62 million', '57 billion', '7 billion'],
      answer: 0,
      why: '62 to the seventh power is about 3.5 × 10^12. Six characters give about 57 billion.',
    },
    {
      id: 'predictable',
      q: 'What is a weakness of deriving the code from a sequential ID written in base 62?',
      options: [
        'Codes are predictable, so someone can walk through other people\'s links',
        'Two IDs can map to the same code',
        'The code is always longer than a hash-based one',
        'It cannot be decoded back to the ID',
      ],
      answer: 0,
      why: 'Base-62 conversion is a one-to-one mapping, so there are no collisions; but consecutive IDs give consecutive codes, which is a privacy concern for unlisted links.',
    },
    {
      id: 'hash-cost',
      q: 'In the hash-then-resolve approach, what makes writes expensive, and what reduces the cost?',
      options: [
        'Each new code must be checked against existing ones; a Bloom filter avoids most database lookups',
        'Hash functions are slow; a faster CPU fixes it',
        'Codes must be sorted on insert; an index removes the need',
        'Each write locks the whole table; sharding fixes it',
      ],
      answer: 0,
      why: 'Uniqueness has to be verified because different URLs can share a hash prefix. A Bloom filter answers "definitely not present" from memory.',
    },
    {
      id: 'cache',
      q: 'Why is a cache so effective on the redirect path?',
      options: [
        'A small fraction of links receives most of the clicks, and mappings rarely change',
        'Because long URLs are too large to store in a database',
        'Because each link is clicked exactly once',
        'Because writes are more frequent than reads',
      ],
      answer: 0,
      why: 'Skewed popularity plus near-immutable data is the ideal case for caching: high hit ratio and almost no invalidation.',
    },
    {
      id: 'same-url',
      q: 'The same long URL is submitted twice. What does the design described here do?',
      options: [
        'Finds the existing row and returns the same short code',
        'Always creates a second code',
        'Rejects the second request with an error',
        'Overwrites the first code with a new one',
      ],
      answer: 0,
      why: 'The write flow first checks whether the long URL is already stored. Per-user links or analytics per campaign would change this rule.',
    },
  ],
  short: [
    {
      id: 'two-approaches',
      q: 'Compare the two ways of generating short codes.',
      model: 'Hashing the long URL and taking a prefix gives fixed-length codes that cannot be guessed and needs no ID generator, but different URLs can collide, so each write must check for an existing code and re-hash with a suffix when there is one. Converting a unique numeric ID to base 62 can never collide and is simple, but depends on a distributed ID generator, produces codes that lengthen over time, and yields guessable codes when IDs are sequential.',
      points: ['Hash: fixed length, no generator, unguessable', 'Hash: collisions need detection and resolution', 'Base 62: no collisions, needs unique IDs', 'Base 62: predictable next code, length grows'],
    },
    {
      id: 'redirect-flow',
      q: 'Walk through what happens when someone clicks a short link.',
      model: 'The browser requests the short URL. The load balancer forwards it to any web server. The server looks the code up in the cache; on a miss it queries the database and stores the result in the cache. If the code exists the server replies with a 301 or 302 and the long URL in the Location header, and the browser follows it; if not, it replies 404. A click event is emitted asynchronously for analytics.',
      points: ['Load balancer to a stateless web server', 'Cache lookup, then database on a miss', 'Cache filled after a miss', '301 or 302 with a Location header; 404 if unknown', 'Analytics recorded off the request path'],
    },
    {
      id: 'production',
      q: 'Name four concerns beyond the core design that a production shortener must handle.',
      model: 'Abuse: rate limiting on creation and screening of malicious destinations. Scale: a stateless web tier, database replication and sharding. Analytics: collecting click data without slowing redirects. Lifecycle: custom aliases, expiry, deletion and their effect on caches. Availability: redirects should keep working when the write path or analytics are down.',
      points: ['Rate limiting and malicious-link screening', 'Stateless web tier; replicated, sharded storage', 'Asynchronous analytics', 'Aliases, expiry, deletion', 'Read path stays available independently'],
    },
  ],
};

const prompts = [
  {
    id: 'classic',
    title: 'A URL shortener at scale',
    brief: `<p>Design a URL shortener that creates 100 million short URLs a day, keeps them for ten years, makes codes as short as possible from letters and digits, and never updates or deletes a link.</p>`,
    checklist: [
      'Estimates write rate, read rate, total records and storage',
      'Derives the code length from the total number of URLs',
      'Defines the two endpoints and chooses 301 or 302 with a reason',
      'Chooses a code-generation approach and explains its weaknesses',
      'Specifies the table and its indexes',
      'Describes the write flow, including the repeated-URL case',
      'Describes the read flow with a cache in front of the database',
      'Scales storage: replication and sharding by short code',
      'Mentions rate limiting and abuse prevention',
    ],
  },
  {
    id: 'campaigns',
    title: 'Custom aliases, expiry and click analytics',
    brief: `<p>A marketing platform wants branded links: customers choose their own alias (for example <code>/summer-sale</code>), links can expire, and each link has a dashboard showing clicks over time by country and referrer. A popular campaign can bring 50,000 clicks a second to one link.</p>
      <p>Design the additions to a basic shortener.</p>`,
    checklist: [
      'Keeps custom aliases and generated codes from clashing (reserved namespace, length rule or uniqueness check)',
      'Validates aliases: allowed characters, reserved words, impersonation',
      'Stores expiry and enforces it on the redirect path and in the cache',
      'Uses 302 so that every click is seen',
      'Records clicks asynchronously through a queue or log, not in the redirect request',
      'Aggregates click events for dashboards instead of querying raw events',
      'Handles one very hot link: cached mapping, no per-click database write',
      'States how fresh the dashboard needs to be and designs to that',
    ],
  },
  {
    id: 'abuse',
    title: 'Keep a public shortener from being used for harm',
    brief: `<p>Your free shortener is being used to disguise phishing pages and malware downloads. Email providers have started blocking your whole domain.</p>
      <p>Design the controls that let legitimate users keep working while abuse is cut off quickly.</p>`,
    checklist: [
      'Rate-limits link creation by account and IP, stricter for anonymous users',
      'Checks destinations against blocklists at creation',
      'Re-checks destinations later, since a page can turn malicious after creation',
      'Can disable a link quickly, including purging it from caches',
      'Offers a preview or warning page for suspicious links',
      'Provides reporting and takedown handling',
      'Uses unguessable codes for private links',
      'Monitors creation and click patterns for abuse signals',
    ],
  },
];

export default {
  id: 'url-shortener',
  number: 8,
  title: 'Design a URL shortener',
  short: 'URL shortener',
  tagline: 'A tiny product whose design turns on code length, collisions and a redirect status.',
  concepts,
  takeaways,
  simulators: [
    { id: 'shortener', title: 'A shortener you can fill up', blurb: 'Shorten URLs with either method. In hash mode, keep the code length small and add batches of URLs until collisions appear.', mount: mountShortener },
    { id: 'length', title: 'Code length calculator', blurb: 'Set the creation rate and lifetime and read off how many characters the code needs.', mount: mountLength },
  ],
  drills,
  quiz,
  prompts,
};
