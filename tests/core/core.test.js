import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import { fnv1a, hash32, hashHex } from '../../public/js/core/hash.js';
import { exact, approx, compact, bytes, bitrate, byteUnit, duration, pct, parseQuantity } from '../../public/js/core/format.js';
import { gradeAnswer, createInstance, gradeInstance, validateInstance } from '../../public/js/core/drill.js';
import { prepareQuestion, scoreMcq } from '../../public/js/core/quiz.js';
import { parseHash, topicHash } from '../../public/js/core/router.js';
import { validateTopic } from '../../public/js/core/schema.js';

describe('rng', () => {
  test('same seed gives the same sequence', () => {
    const a = createRng(42);
    const b = createRng(42);
    assert.deepEqual([a.next(), a.next(), a.next()], [b.next(), b.next(), b.next()]);
  });
  test('different seeds differ', () => {
    assert.notEqual(createRng(1).next(), createRng(2).next());
  });
  test('int stays inside its inclusive bounds and reaches both ends', () => {
    const rng = createRng(7);
    const seen = new Set();
    for (let i = 0; i < 500; i += 1) seen.add(rng.int(3, 6));
    assert.deepEqual([...seen].sort(), [3, 4, 5, 6]);
  });
  test('shuffle keeps the same elements and does not mutate its input', () => {
    const input = [1, 2, 3, 4, 5, 6];
    const out = createRng(9).shuffle(input);
    assert.deepEqual(input, [1, 2, 3, 4, 5, 6]);
    assert.deepEqual([...out].sort(), input);
  });
  test('pick returns a member; chance respects 0 and 1', () => {
    const rng = createRng(3);
    assert.ok(['a', 'b'].includes(rng.pick(['a', 'b'])));
    assert.equal(rng.chance(0), false);
    assert.equal(rng.chance(1), true);
  });
});

describe('hash', () => {
  test('fnv1a matches published test vectors', () => {
    assert.equal(fnv1a(''), 0x811c9dc5);
    assert.equal(fnv1a('a'), 0xe40c292c);
    assert.equal(fnv1a('foobar'), 0xbf9cf968);
  });
  test('hash32 is deterministic, unsigned and seed-dependent', () => {
    assert.equal(hash32('server-1'), hash32('server-1'));
    assert.ok(hash32('server-1') >= 0 && hash32('server-1') <= 0xffffffff);
    assert.notEqual(hash32('key', 0), hash32('key', 1));
  });
  test('hash32 spreads sequential keys evenly across buckets', () => {
    const buckets = new Array(10).fill(0);
    for (let i = 0; i < 10000; i += 1) buckets[hash32(`key-${i}`) % 10] += 1;
    for (const count of buckets) assert.ok(count > 850 && count < 1150, `bucket count ${count}`);
  });
  test('hashHex is eight hex characters', () => {
    assert.match(hashHex('x'), /^[0-9a-f]{8}$/);
  });
});

describe('format', () => {
  test('exact and approx', () => {
    assert.equal(exact(86400), '86,400');
    assert.equal(approx(1234567), '1,230,000');
    assert.equal(approx(0.012345), '0.0123');
    assert.equal(approx(0), '0');
    assert.equal(approx(NaN), '—');
  });
  test('compact', () => {
    assert.equal(compact(1_500_000), '1.5 million');
    assert.equal(compact(2_000_000_000, { short: true }), '2B');
    assert.equal(compact(950), '950');
    assert.equal(compact(12_300), '12.3 thousand');
  });
  test('bytes uses decimal units', () => {
    assert.equal(bytes(500), '500 B');
    assert.equal(bytes(1_500_000_000_000), '1.5 TB');
    assert.equal(bytes(2e15), '2 PB');
  });
  test('bitrate formats bits per second', () => {
    assert.equal(bitrate(1.2e9), '1.2 Gbps');
    assert.equal(bitrate(500), '500 bps');
    assert.equal(bitrate(8e6), '8 Mbps');
  });
  test('byteUnit picks the unit that keeps the value under 1000', () => {
    assert.deepEqual(byteUnit(2.5e13), { unit: 'TB', factor: 1e12, value: 25 });
    assert.equal(byteUnit(999).unit, 'B');
    assert.equal(byteUnit(1000).unit, 'KB');
    assert.equal(byteUnit(5e20).unit, 'EB');
  });
  test('duration picks a readable unit', () => {
    assert.equal(duration(0), '0 s');
    assert.equal(duration(0.0000005), '500 ns');
    assert.equal(duration(0.25), '250 ms');
    assert.equal(duration(90), '90 s');
    assert.equal(duration(3600), '60 min');
    assert.equal(duration(86400 * 3), '3 days');
    assert.equal(duration(86400 * 365 * 5), '5 years');
  });
  test('pct', () => {
    assert.equal(pct(0.256), '25.6%');
    assert.equal(pct(0.5), '50%');
    assert.equal(pct(0.999, 0), '100%');
  });
  test('parseQuantity reads the forms people type', () => {
    assert.equal(parseQuantity('1200'), 1200);
    assert.equal(parseQuantity('1,200'), 1200);
    assert.equal(parseQuantity(' 1.2k '), 1200);
    assert.equal(parseQuantity('3.5 million'), 3_500_000);
    assert.equal(parseQuantity('2e6'), 2_000_000);
    assert.equal(parseQuantity('10^6'), 1_000_000);
    assert.equal(parseQuantity('4B'), 4e9);
    assert.equal(parseQuantity(42), 42);
  });
  test('parseQuantity rejects junk', () => {
    for (const bad of ['', 'abc', '12 apples', '1.2.3', null, undefined]) {
      assert.ok(Number.isNaN(parseQuantity(bad)), `expected NaN for ${bad}`);
    }
  });
});

describe('drill grading', () => {
  test('within tolerance is correct', () => {
    assert.equal(gradeAnswer('1000', 1157).status, 'correct'); // 10^5 s/day shortcut
    assert.equal(gradeAnswer('1157', 1157).status, 'correct');
    assert.equal(gradeAnswer('1.2k', 1157).status, 'correct');
  });
  test('within a factor of two is close; beyond is off', () => {
    assert.equal(gradeAnswer('700', 1157).status, 'close');
    assert.equal(gradeAnswer('2300', 1157).status, 'close');
    assert.equal(gradeAnswer('100', 1157).status, 'off');
    assert.equal(gradeAnswer('11570', 1157).status, 'off');
  });
  test('non-numbers are invalid', () => {
    assert.equal(gradeAnswer('lots', 10).status, 'invalid');
    assert.equal(gradeAnswer('', 10).status, 'invalid');
  });
  test('tolerance is configurable', () => {
    assert.equal(gradeAnswer('4', 3, 0.34).status, 'correct');
    assert.equal(gradeAnswer('4', 3, 0.2).status, 'close');
  });

  const drill = {
    id: 'demo',
    generate(rng) {
      const n = rng.int(10, 20);
      return {
        scenario: `n is <strong>${n}</strong>`,
        parts: [{ id: 'double', label: 'Double it', unit: 'things', answer: n * 2 }],
        solution: [`${n} × 2 = ${n * 2}`],
      };
    },
  };
  test('instances are reproducible from a seed and vary across seeds', () => {
    assert.deepEqual(createInstance(drill, 5), createInstance(drill, 5));
    const answers = new Set(Array.from({ length: 30 }, (_, seed) => createInstance(drill, seed).parts[0].answer));
    assert.ok(answers.size > 1);
  });
  test('gradeInstance grades every part', () => {
    const instance = createInstance(drill, 5);
    const good = gradeInstance(instance, { double: String(instance.parts[0].answer) });
    assert.equal(good.allCorrect, true);
    const bad = gradeInstance(instance, {});
    assert.equal(bad.allCorrect, false);
    assert.equal(bad.parts[0].status, 'invalid');
  });
  test('validateInstance flags broken instances', () => {
    assert.deepEqual(validateInstance(createInstance(drill, 1)), []);
    const broken = { scenario: 'x', parts: [{ id: 'a', label: 'A', unit: 'u', answer: NaN }], solution: ['NaN things'] };
    assert.equal(validateInstance(broken).length, 2);
  });
});

describe('quiz', () => {
  const question = { id: 'q1', q: 'Pick b', options: ['a', 'b', 'c', 'd'], answer: 1, why: 'because' };
  test('prepareQuestion keeps track of the correct option after shuffling', () => {
    for (let seed = 0; seed < 25; seed += 1) {
      const prepared = prepareQuestion(question, createRng(seed));
      assert.equal(prepared.options[prepared.correctIndex], 'b');
      assert.deepEqual([...prepared.options].sort(), ['a', 'b', 'c', 'd']);
    }
  });
  test('scoreMcq counts correct, wrong and unanswered', () => {
    const prepared = [
      { id: 'a', correctIndex: 0, options: ['x', 'y'] },
      { id: 'b', correctIndex: 1, options: ['x', 'y'] },
      { id: 'c', correctIndex: 1, options: ['x', 'y'] },
    ];
    const score = scoreMcq(prepared, { a: 0, b: 0 });
    assert.equal(score.correct, 1);
    assert.equal(score.answered, 2);
    assert.equal(score.total, 3);
    assert.equal(score.results.b.isCorrect, false);
    assert.equal(score.results.c.selected, null);
  });
});

describe('router', () => {
  test('home', () => {
    assert.deepEqual(parseHash(''), { name: 'home' });
    assert.deepEqual(parseHash('#/'), { name: 'home' });
  });
  test('topic routes, with a default tab', () => {
    assert.deepEqual(parseHash('#/topic/rate-limiter/quiz'), { name: 'topic', id: 'rate-limiter', tab: 'quiz' });
    assert.deepEqual(parseHash('#/topic/rate-limiter'), { name: 'topic', id: 'rate-limiter', tab: 'concepts' });
    assert.deepEqual(parseHash('#/topic/rate-limiter/nonsense'), { name: 'topic', id: 'rate-limiter', tab: 'concepts' });
  });
  test('unknown and malformed paths', () => {
    assert.equal(parseHash('#/elsewhere').name, 'notfound');
    assert.equal(parseHash('#/topic/%E0%A4%A').name, 'notfound');
  });
  test('topicHash round-trips through parseHash', () => {
    assert.deepEqual(parseHash(topicHash('url-shortener', 'drills')), { name: 'topic', id: 'url-shortener', tab: 'drills' });
  });
});

describe('topic schema', () => {
  const valid = () => ({
    id: 'demo', number: 1, title: 'Demo', tagline: 'A demo topic',
    concepts: [{ title: 'One', html: '<p>Text</p>' }],
    takeaways: ['Remember this'],
    simulators: [],
    drills: [{ id: 'd', title: 'Drill', generate: () => ({}) }],
    quiz: {
      mcq: [{ id: 'm', q: 'Q?', options: ['a', 'b', 'c'], answer: 2, why: 'w' }],
      short: [{ id: 's', q: 'Q?', model: 'M', points: ['p'] }],
    },
    prompts: [
      { id: 'p1', title: 'P1', brief: '<p>b</p>', checklist: ['1', '2', '3', '4'] },
      { id: 'p2', title: 'P2', brief: '<p>b</p>', checklist: ['1', '2', '3', '4'] },
    ],
  });
  test('accepts a well-formed topic', () => {
    assert.deepEqual(validateTopic(valid()), []);
  });
  test('reports specific problems', () => {
    const topic = valid();
    topic.id = 'Bad Id';
    topic.quiz.mcq[0].answer = 5;
    topic.prompts.pop();
    const problems = validateTopic(topic);
    assert.equal(problems.length, 3);
    assert.ok(problems.some((p) => p.includes('slug')));
    assert.ok(problems.some((p) => p.includes('answer must be the index')));
    assert.ok(problems.some((p) => p.includes('at least two design prompts')));
  });
  test('rejects duplicate ids and duplicate options', () => {
    const topic = valid();
    topic.prompts[1].id = 'p1';
    topic.quiz.mcq[0].options = ['a', 'a', 'b'];
    const problems = validateTopic(topic);
    assert.ok(problems.some((p) => p.includes('duplicate id')));
    assert.ok(problems.some((p) => p.includes('distinct')));
  });
});
