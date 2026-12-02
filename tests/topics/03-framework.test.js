import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import { PHASES, allocatePhases, phaseAt, formatClock, doublingMonths, grow, PRACTICE_QUESTIONS, pickQuestion } from '../../public/js/topics/03-framework/logic.js';

describe('phases', () => {
  test('shares add up to one and every phase has guidance', () => {
    assert.ok(Math.abs(PHASES.reduce((sum, p) => sum + p.share, 0) - 1) < 1e-9);
    for (const phase of PHASES) {
      assert.ok(phase.title && phase.aim);
      assert.ok(phase.doThis.length >= 3 && phase.avoid.length >= 2);
    }
  });
});

describe('allocatePhases', () => {
  test('45 minutes splits 7 / 13 / 18 / 7', () => {
    assert.deepEqual(allocatePhases(45).map((p) => p.minutes), [7, 13, 18, 7]);
  });
  test('minutes always add up to the total, with at least one minute per phase', () => {
    for (let total = 4; total <= 120; total += 1) {
      const schedule = allocatePhases(total);
      assert.equal(schedule.reduce((sum, p) => sum + p.minutes, 0), total, `total ${total}`);
      assert.ok(schedule.every((p) => p.minutes >= 1), `total ${total}`);
    }
  });
  test('phases are contiguous', () => {
    const schedule = allocatePhases(60);
    assert.equal(schedule[0].startMinute, 0);
    for (let i = 1; i < schedule.length; i += 1) assert.equal(schedule[i].startMinute, schedule[i - 1].endMinute);
    assert.equal(schedule.at(-1).endMinute, 60);
  });
  test('the deep dive is the longest phase for normal lengths', () => {
    for (const total of [30, 45, 60]) {
      const minutes = allocatePhases(total).map((p) => p.minutes);
      assert.equal(Math.max(...minutes), minutes[2]);
    }
  });
  test('rejects impossible lengths', () => {
    assert.throws(() => allocatePhases(3));
    assert.throws(() => allocatePhases(45.5));
  });
});

describe('phaseAt', () => {
  const schedule = allocatePhases(45); // 7 / 13 / 18 / 7
  test('start of the interview', () => {
    const where = phaseAt(0, schedule);
    assert.equal(where.index, 0);
    assert.equal(where.secondsLeftInPhase, 7 * 60);
    assert.equal(where.secondsLeftTotal, 45 * 60);
    assert.equal(where.finished, false);
  });
  test('a boundary belongs to the next phase', () => {
    assert.equal(phaseAt(7 * 60 - 1, schedule).index, 0);
    assert.equal(phaseAt(7 * 60, schedule).index, 1);
    assert.equal(phaseAt(20 * 60, schedule).index, 2);
  });
  test('mid-phase arithmetic', () => {
    const where = phaseAt(25 * 60, schedule);
    assert.equal(where.index, 2);
    assert.equal(where.secondsLeftInPhase, 13 * 60);
    assert.ok(Math.abs(where.overallFraction - 25 / 45) < 1e-9);
  });
  test('the end, and beyond', () => {
    assert.equal(phaseAt(45 * 60, schedule).finished, true);
    assert.equal(phaseAt(9999, schedule).secondsLeftTotal, 0);
  });
  test('negative time is treated as zero', () => {
    assert.equal(phaseAt(-5, schedule).index, 0);
  });
});

describe('formatClock', () => {
  test('formats minutes and zero-padded seconds, rounding up', () => {
    assert.equal(formatClock(0), '0:00');
    assert.equal(formatClock(59.2), '1:00');
    assert.equal(formatClock(61), '1:01');
    assert.equal(formatClock(600), '10:00');
    assert.equal(formatClock(-3), '0:00');
  });
});

describe('growth', () => {
  test('doubling time is close to the rule of 72', () => {
    assert.ok(Math.abs(doublingMonths(0.1) - 7.27) < 0.01);
    assert.ok(Math.abs(doublingMonths(0.06) - 72 / 6) < 0.2);
    assert.throws(() => doublingMonths(0));
  });
  test('compound growth', () => {
    assert.ok(Math.abs(grow(100, 0.1, 12) - 313.84) < 0.01);
    assert.equal(grow(100, 0.5, 0), 100);
    assert.ok(Math.abs(grow(1, 0.1, doublingMonths(0.1)) - 2) < 1e-9);
  });
});

describe('practice questions', () => {
  test('pickQuestion returns a known question and avoids repeating the previous one', () => {
    const rng = createRng(4);
    let previous = null;
    for (let i = 0; i < 100; i += 1) {
      const question = pickQuestion(rng, previous);
      assert.ok(PRACTICE_QUESTIONS.includes(question));
      assert.notEqual(question, previous);
      previous = question;
    }
  });
});
