import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import { fixedChunks, contentChunks, CHUNKERS, fingerprint, BlockStore, SyncServer, deltaSync } from '../../public/js/topics/15-cloud-storage/logic.js';

function randomText(rng, length) {
  const words = ['sync', 'block', 'file', 'hash', 'delta', 'upload', 'version', 'server', 'client', 'store', 'chunk', 'cloud', 'drive', 'share'];
  let text = '';
  while (text.length < length) text += `${rng.pick(words)} `;
  return text.slice(0, length);
}

describe('fixedChunks', () => {
  test('cuts at fixed positions and loses nothing', () => {
    assert.deepEqual(fixedChunks('abcdefgh', 3), ['abc', 'def', 'gh']);
    assert.deepEqual(fixedChunks('', 4), []);
    assert.throws(() => fixedChunks('abc', 0));
  });
});

describe('contentChunks', () => {
  const text = randomText(createRng(3), 3000);
  test('reassembles to the original text', () => {
    for (const average of [8, 16, 32, 64]) assert.equal(contentChunks(text, { average }).join(''), text);
    assert.deepEqual(contentChunks('', { average: 16 }), []);
  });
  test('block sizes stay within a quarter and four times the target, and average near it', () => {
    for (const average of [16, 32, 64]) {
      const chunks = contentChunks(text, { average });
      const sizes = chunks.slice(0, -1).map((chunk) => chunk.length);
      assert.ok(Math.max(...sizes) <= average * 4);
      assert.ok(Math.min(...sizes) >= Math.max(6, Math.floor(average / 4)));
      const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
      assert.ok(mean > average * 0.5 && mean < average * 2.5, `average ${average}: mean ${mean}`);
    }
  });
  test('is deterministic', () => {
    assert.deepEqual(contentChunks(text, { average: 32 }), contentChunks(text, { average: 32 }));
  });
});

describe('fingerprint', () => {
  test('same content, same fingerprint; different content differs', () => {
    assert.equal(fingerprint('hello world'), fingerprint('hello world'));
    assert.notEqual(fingerprint('hello world'), fingerprint('hello worlds'));
    assert.notEqual(fingerprint('ab'), fingerprint('ba'));
  });
  test('no collisions across many distinct blocks', () => {
    const prints = new Set(Array.from({ length: 20_000 }, (_, i) => fingerprint(`block number ${i}`)));
    assert.equal(prints.size, 20_000);
  });
});

describe('BlockStore', () => {
  test('the first save uploads everything; saving the same content again uploads nothing', () => {
    const store = new BlockStore();
    const chunks = fixedChunks('the quick brown fox jumps over the lazy dog', 8);
    const first = store.saveVersion('f', chunks);
    assert.equal(first.uploadedBytes, 43);
    assert.equal(first.reusedBlocks, 0);
    const second = store.saveVersion('f', chunks);
    assert.equal(second.uploadedBytes, 0);
    assert.equal(second.reusedBlocks, chunks.length);
    assert.equal(second.version, 2);
    assert.equal(store.physicalBytes, 43);
    assert.equal(store.logicalBytes, 86);
  });

  test('identical blocks in different files are stored once', () => {
    const store = new BlockStore();
    store.saveVersion('a', ['shared block', 'only in a']);
    const result = store.saveVersion('b', ['shared block', 'only in b']);
    assert.deepEqual(result.blocks.map((b) => b.uploaded), [false, true]);
    assert.equal(store.physicalBytes, 'shared block'.length + 'only in a'.length + 'only in b'.length);
  });

  test('a same-length change with fixed blocks uploads exactly one block', () => {
    const store = new BlockStore();
    const text = randomText(createRng(8), 800);
    store.saveVersion('f', fixedChunks(text, 32));
    const edited = `${text.slice(0, 400)}XXXX${text.slice(404)}`;
    const result = store.saveVersion('f', fixedChunks(edited, 32));
    assert.equal(result.blocks.filter((b) => b.uploaded).length, 1);
    assert.equal(result.uploadedBytes, 32);
  });

  test('an insertion at the start defeats fixed blocks but not content-defined blocks', () => {
    let fixedShare = 0;
    let contentShare = 0;
    const rounds = 20;
    for (let seed = 1; seed <= rounds; seed += 1) {
      const text = randomText(createRng(seed), 2000);
      const edited = `Note: ${text}`;
      for (const [mode, add] of [['fixed', (v) => { fixedShare += v; }], ['content', (v) => { contentShare += v; }]]) {
        const store = new BlockStore();
        store.saveVersion('f', CHUNKERS[mode].split(text, 32));
        const result = store.saveVersion('f', CHUNKERS[mode].split(edited, 32));
        add(result.uploadedBytes / result.totalBytes);
      }
    }
    assert.ok(fixedShare / rounds > 0.6, `fixed blocks re-uploaded ${fixedShare / rounds}`);
    assert.ok(contentShare / rounds < 0.15, `content-defined blocks re-uploaded ${contentShare / rounds}`);
  });

  test('pruning old versions frees only blocks nothing else uses', () => {
    const store = new BlockStore();
    store.saveVersion('f', ['aaaa', 'bbbb']);
    store.saveVersion('f', ['aaaa', 'cccc']);
    store.saveVersion('f', ['aaaa', 'dddd']);
    assert.equal(store.physicalBytes, 16);
    assert.equal(store.pruneVersions('f', 1), 8); // bbbb and cccc
    assert.equal(store.versionCount('f'), 1);
    assert.equal(store.physicalBytes, 8);
    assert.equal(store.logicalBytes, 8);
    assert.equal(store.pruneVersions('f', 5), 0);
    assert.equal(store.pruneVersions('missing', 1), 0);
  });

  test('a block repeated inside one version is counted correctly through pruning', () => {
    const store = new BlockStore();
    store.saveVersion('f', ['zz', 'zz', 'zz']);
    store.saveVersion('f', ['zz']);
    assert.equal(store.physicalBytes, 2);
    assert.equal(store.pruneVersions('f', 1), 0);
    assert.equal(store.physicalBytes, 2);
    assert.equal(store.pruneVersions('f', 0), 2);
    assert.equal(store.physicalBytes, 0);
  });
});

describe('SyncServer', () => {
  test('a change based on the current version is accepted', () => {
    const server = new SyncServer('v1');
    assert.deepEqual(server.commit('laptop', 1, 'v2'), { ok: true, version: 2 });
    assert.equal(server.content, 'v2');
  });
  test('first writer wins; the second gets a conflicted copy and nothing is lost', () => {
    const server = new SyncServer('base');
    assert.equal(server.commit('laptop', 1, 'laptop edit').ok, true);
    const second = server.commit('phone', 1, 'phone edit');
    assert.equal(second.ok, false);
    assert.equal(second.conflict, true);
    assert.equal(second.serverVersion, 2);
    assert.equal(server.content, 'laptop edit');
    assert.deepEqual(server.conflictCopies.map((copy) => copy.content), ['phone edit']);
    assert.match(second.conflictCopy, /phone/);
  });
  test('after catching up, the second client can commit', () => {
    const server = new SyncServer('base');
    server.commit('laptop', 1, 'a');
    server.commit('phone', 1, 'b');
    assert.deepEqual(server.commit('phone', 2, 'a + b'), { ok: true, version: 3 });
  });
});

describe('deltaSync', () => {
  test('only changed blocks are sent', () => {
    const result = deltaSync({ fileBytes: 100e6, blockBytes: 4e6, changedBlocks: 2, compressionRatio: 2 });
    assert.equal(result.blocks, 25);
    assert.equal(result.deltaBytes, 4e6);
    assert.equal(result.fullBytes, 50e6);
    assert.ok(Math.abs(result.saving - 0.92) < 1e-12);
  });
  test('never sends more than the whole file', () => {
    const result = deltaSync({ fileBytes: 10e6, blockBytes: 4e6, changedBlocks: 9 });
    assert.equal(result.blocks, 3);
    assert.equal(result.deltaBytes, 10e6);
    assert.equal(result.saving, 0);
  });
});
