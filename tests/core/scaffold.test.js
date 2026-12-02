import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import template from '../../public/js/topics/_template/index.js';
import { validateTopic } from '../../public/js/core/schema.js';
import { createInstance, validateInstance } from '../../public/js/core/drill.js';
import { scaffoldTopic } from '../../scripts/new-topic.mjs';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('topic template', () => {
  test('is itself a valid topic, so a fresh copy passes the schema check', () => {
    assert.deepEqual(validateTopic(template), []);
    assert.deepEqual(validateInstance(createInstance(template.drills[0], 1)), []);
  });
});

describe('new-topic scaffold', () => {
  function sandbox() {
    const root = mkdtempSync(join(tmpdir(), 'sds-scaffold-'));
    mkdirSync(join(root, 'public/js/topics/01-first'), { recursive: true });
    mkdirSync(join(root, 'tests/topics'), { recursive: true });
    cpSync(join(projectRoot, 'public/js/topics/_template'), join(root, 'public/js/topics/_template'), { recursive: true });
    writeFileSync(join(root, 'public/js/topics/index.js'),
      "// To add a topic, import it here.\n\nimport first from './01-first/index.js';\n\nexport const topics = [\n  first,\n];\n");
    return root;
  }

  test('creates the folder, fills in id, number and title, writes a test and registers the topic', () => {
    const root = sandbox();
    try {
      const result = scaffoldTopic({ root, slug: 'payment-system', title: 'Design a payment system' });
      assert.equal(result.folder, '02-payment-system');
      assert.equal(result.number, 2);

      const index = readFileSync(join(root, 'public/js/topics/02-payment-system/index.js'), 'utf8');
      assert.match(index, /id: 'payment-system'/);
      assert.match(index, /number: 2,/);
      assert.match(index, /title: "Design a payment system"/);
      assert.ok(!index.includes('template-topic'));
      assert.ok(index.startsWith('// Topic 2: Design a payment system.'));

      for (const file of ['logic.js', 'simulator.js']) assert.ok(existsSync(join(root, 'public/js/topics/02-payment-system', file)));
      assert.ok(!existsSync(join(root, 'public/js/topics/02-payment-system/topic.test.js.txt')));

      const testFile = readFileSync(join(root, 'tests/topics/02-payment-system.test.js'), 'utf8');
      assert.match(testFile, /topics\/02-payment-system\/logic\.js/);
      assert.ok(!testFile.includes('__'));

      const registry = readFileSync(join(root, 'public/js/topics/index.js'), 'utf8');
      assert.match(registry, /import first from '\.\/01-first\/index\.js';\nimport paymentSystem from '\.\/02-payment-system\/index\.js';\n/);
      assert.match(registry, /export const topics = \[\n {2}first,\n {2}paymentSystem,\n\];/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('refuses bad slugs, missing titles and duplicates, and leaves nothing behind', () => {
    const root = sandbox();
    try {
      assert.throws(() => scaffoldTopic({ root, slug: 'Bad Slug', title: 'X' }), /lower-case/);
      assert.throws(() => scaffoldTopic({ root, slug: 'ok-slug', title: '  ' }), /title is required/);
      assert.throws(() => scaffoldTopic({ root, slug: 'first', title: 'Again' }), /already exists/);
      assert.ok(!existsSync(join(root, 'public/js/topics/02-ok-slug')));
      assert.equal(readFileSync(join(root, 'public/js/topics/index.js'), 'utf8').match(/import /g).length, 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
