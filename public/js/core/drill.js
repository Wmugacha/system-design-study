// Estimation drill engine (pure logic, no DOM).
//
// A drill is { id, title, generate(rng) } where generate returns an instance:
//   { scenario: html, parts: [{ id, label, unit, answer, tolerance? }], solution: [html, ...] }
// Answers are graded with a tolerance because back-of-envelope work is about
// landing in the right neighbourhood, not matching digits.

import { createRng } from './rng.js';
import { parseQuantity } from './format.js';

export const DEFAULT_TOLERANCE = 0.2; // within ±20% counts as correct

/**
 * Grade one typed answer against the expected value.
 * 'correct' = within tolerance, 'close' = within a factor of two,
 * 'off' = further out, 'invalid' = not a number.
 */
export function gradeAnswer(input, expected, tolerance = DEFAULT_TOLERANCE) {
  const given = parseQuantity(input);
  if (!Number.isFinite(given)) return { status: 'invalid', given: NaN, ratio: NaN };
  if (expected === 0) return { status: given === 0 ? 'correct' : 'off', given, ratio: NaN };
  const ratio = given / expected;
  if (Math.abs(ratio - 1) <= tolerance + 1e-9) return { status: 'correct', given, ratio };
  if (ratio >= 0.5 && ratio <= 2) return { status: 'close', given, ratio };
  return { status: 'off', given, ratio };
}

/** Build a concrete drill instance from a seed (same seed, same numbers). */
export function createInstance(drill, seed) {
  const instance = drill.generate(createRng(seed));
  return { ...instance, drillId: drill.id, seed };
}

/** Grade every part of an instance. `inputs` maps part id -> typed text. */
export function gradeInstance(instance, inputs) {
  const parts = instance.parts.map((part) => ({
    id: part.id,
    expected: part.answer,
    ...gradeAnswer(inputs[part.id], part.answer, part.tolerance ?? DEFAULT_TOLERANCE),
  }));
  return { parts, allCorrect: parts.every((p) => p.status === 'correct') };
}

/** Sanity-check a generated instance. Returns a list of problems (empty = fine). */
export function validateInstance(instance) {
  const problems = [];
  if (typeof instance.scenario !== 'string' || !instance.scenario.trim()) problems.push('scenario is empty');
  if (!Array.isArray(instance.parts) || instance.parts.length === 0) problems.push('no parts');
  const seen = new Set();
  for (const part of instance.parts || []) {
    if (!part.id || seen.has(part.id)) problems.push(`part id missing or repeated: ${part.id}`);
    seen.add(part.id);
    if (!part.label) problems.push(`part ${part.id} has no label`);
    if (typeof part.unit !== 'string') problems.push(`part ${part.id} has no unit`);
    if (!Number.isFinite(part.answer) || part.answer <= 0) problems.push(`part ${part.id} answer is not a positive number: ${part.answer}`);
  }
  if (!Array.isArray(instance.solution) || instance.solution.length === 0) problems.push('no worked solution');
  for (const step of instance.solution || []) {
    if (typeof step !== 'string' || /NaN|undefined|Infinity/.test(step)) problems.push(`bad solution step: ${step}`);
  }
  return problems;
}
