import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApi, parseBasicAuth } from '../../server/api.mjs';

const basic = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const progress = (topics, extra = {}) => ({ version: 1, epoch: 0, topics, lastRoute: null, updatedAt: 10, ...extra });

async function startApi(options) {
  const api = createApi(options);
  const server = createServer(async (req, res) => {
    if (!(await api.handle(req, res))) { res.writeHead(418); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { api, base, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe('parseBasicAuth', () => {
  test('reads user and password, including colons in the password', () => {
    assert.deepEqual(parseBasicAuth(basic('study', 'a:b:c')), { user: 'study', password: 'a:b:c' });
    assert.deepEqual(parseBasicAuth(basic('wilfred', 'pässwörd')), { user: 'wilfred', password: 'pässwörd' });
  });
  test('rejects anything else', () => {
    for (const header of [undefined, '', 'Bearer abc', 'Basic', 'Basic !!!', `Basic ${Buffer.from('nocolon').toString('base64')}`]) {
      assert.equal(parseBasicAuth(header), null, String(header));
    }
  });
});

describe('progress API with sync on', () => {
  let dir;
  let server;
  const auth = { Authorization: basic('study', 'correct horse') };
  const put = (body, headers = {}) => fetch(`${server.base}/api/progress`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...auth, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sds-api-'));
    server = await startApi({ dataFile: join(dir, 'nested', 'progress.json'), password: 'correct horse', maxBytes: 10_000 });
  });
  after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }); });

  test('health needs no password and reports that sync is on', async () => {
    const res = await fetch(`${server.base}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, sync: true });
  });

  test('auth endpoint: 401 with a Basic challenge, 204 with the right password', async () => {
    const none = await fetch(`${server.base}/api/auth`);
    assert.equal(none.status, 401);
    assert.match(none.headers.get('www-authenticate'), /^Basic realm="System design study"/);
    assert.equal((await fetch(`${server.base}/api/auth`, { headers: { Authorization: basic('study', 'wrong') } })).status, 401);
    assert.equal((await fetch(`${server.base}/api/auth`, { headers: { Authorization: basic('someone', 'correct horse') } })).status, 401);
    assert.equal((await fetch(`${server.base}/api/auth`, { headers: auth })).status, 204);
  });

  test('progress requires the password', async () => {
    assert.equal((await fetch(`${server.base}/api/progress`)).status, 401);
    assert.equal((await put(progress({}), { Authorization: basic('study', 'nope') })).status, 401);
  });

  test('empty at first, then saves, merges and persists to disk', async () => {
    const first = await fetch(`${server.base}/api/progress`, { headers: auth });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await first.json()).topics, {});

    const laptop = await put(progress({ scaling: { quiz: { best: 4, bestTotal: 6, last: 4, attempts: 1, at: 5 }, short: {}, drills: {}, prompts: {} } }, { updatedAt: 5 }));
    assert.equal(laptop.status, 200);
    const phone = await put(progress({ estimation: { drills: { qps: { attempts: 2, correct: 1, at: 9 } }, short: {}, prompts: {} } }, { updatedAt: 9 }));
    const merged = await phone.json();
    assert.deepEqual(Object.keys(merged.topics).sort(), ['estimation', 'scaling']);

    const onDisk = JSON.parse(readFileSync(join(dir, 'nested', 'progress.json'), 'utf8'));
    assert.deepEqual(onDisk, merged);
    assert.deepEqual(readdirSync(join(dir, 'nested')), ['progress.json'], 'no temporary files left behind');
  });

  test('many saves at once are all kept', async () => {
    const saves = Array.from({ length: 25 }, (_, i) => put(progress({ [`topic-${i}`]: { short: { s: 'got' }, drills: {}, prompts: {} } }, { updatedAt: 100 + i })));
    const results = await Promise.all(saves);
    assert.ok(results.every((r) => r.status === 200));
    const stored = await (await fetch(`${server.base}/api/progress`, { headers: auth })).json();
    for (let i = 0; i < 25; i += 1) assert.ok(stored.topics[`topic-${i}`], `topic-${i}`);
    assert.ok(stored.topics.scaling, 'earlier data survives');
  });

  test('a reset (newer epoch) replaces everything stored', async () => {
    const res = await put(progress({}, { epoch: 999_999, updatedAt: 999_999 }));
    assert.deepEqual((await res.json()).topics, {});
    const stored = await (await fetch(`${server.base}/api/progress`, { headers: auth })).json();
    assert.equal(stored.epoch, 999_999);
  });

  test('bad requests are refused with a clear status', async () => {
    assert.equal((await put('{not json')).status, 400);
    assert.equal((await put({ hello: 'world' })).status, 400);
    assert.equal((await put(progress({}), { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await put(progress({ big: { notes: 'x'.repeat(20_000) } }))).status, 413);
    const del = await fetch(`${server.base}/api/progress`, { method: 'DELETE', headers: auth });
    assert.equal(del.status, 405);
    assert.equal(del.headers.get('allow'), 'GET, PUT');
    assert.equal((await fetch(`${server.base}/api/nothing`, { headers: auth })).status, 404);
  });

  test('paths outside /api/ are left to the caller', async () => {
    assert.equal((await fetch(`${server.base}/index.html`)).status, 418);
  });

  test('checkAuth', () => {
    assert.equal(server.api.checkAuth({ headers: { authorization: auth.Authorization } }), true);
    assert.equal(server.api.checkAuth({ headers: {} }), false);
  });
});

describe('progress API with sync off', () => {
  test('progress endpoints answer 404 and the site is open', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sds-api-off-'));
    const server = await startApi({ dataFile: join(dir, 'progress.json') });
    try {
      assert.deepEqual(await (await fetch(`${server.base}/api/health`)).json(), { ok: true, sync: false });
      assert.equal((await fetch(`${server.base}/api/auth`)).status, 204);
      assert.equal((await fetch(`${server.base}/api/progress`)).status, 404);
      assert.equal((await fetch(`${server.base}/api/progress`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(progress({})) })).status, 404);
      assert.equal(existsSync(join(dir, 'progress.json')), false);
      assert.equal(server.api.checkAuth({ headers: {} }), true);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('stored file problems', () => {
  test('a foreign file reads as empty; an unreadable file is reported, never silently overwritten', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sds-api-bad-'));
    const file = join(dir, 'progress.json');
    writeFileSync(file, '{"version": 7}');
    const server = await startApi({ dataFile: file, password: 'pw' });
    const auth = { Authorization: basic('study', 'pw') };
    try {
      assert.deepEqual((await (await fetch(`${server.base}/api/progress`, { headers: auth })).json()).topics, {});
      writeFileSync(file, 'garbage');
      assert.equal((await fetch(`${server.base}/api/progress`, { headers: auth })).status, 500);
      const save = await fetch(`${server.base}/api/progress`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(progress({})) });
      assert.equal(save.status, 500);
      assert.equal(readFileSync(file, 'utf8'), 'garbage');
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
