// Checks that apply to every registered topic. A new topic is covered
// automatically as soon as it is added to public/js/topics/index.js.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { topics } from '../../public/js/topics/index.js';
import { validateTopic } from '../../public/js/core/schema.js';
import { createInstance, gradeInstance, validateInstance } from '../../public/js/core/drill.js';

describe('topic registry', () => {
  test('ids are unique and numbers run 1..n in order', () => {
    assert.equal(new Set(topics.map((t) => t.id)).size, topics.length);
    assert.deepEqual(topics.map((t) => t.number), topics.map((_, i) => i + 1));
  });
});

for (const topic of topics) {
  describe(`topic ${topic.number}: ${topic.id}`, () => {
    test('matches the topic schema', () => {
      assert.deepEqual(validateTopic(topic), []);
    });

    for (const drill of topic.drills) {
      test(`drill "${drill.id}" generates valid, solvable instances for 150 seeds`, () => {
        const scenarios = new Set();
        for (let seed = 1; seed <= 150; seed += 1) {
          const instance = createInstance(drill, seed);
          assert.deepEqual(validateInstance(instance), [], `seed ${seed}`);
          const exactInputs = Object.fromEntries(instance.parts.map((p) => [p.id, String(p.answer)]));
          assert.equal(gradeInstance(instance, exactInputs).allCorrect, true, `seed ${seed}`);
          scenarios.add(instance.scenario);
        }
        assert.ok(scenarios.size >= 5, 'inputs should be randomised');
      });
    }
  });
}
