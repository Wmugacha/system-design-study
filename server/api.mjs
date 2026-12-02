// Progress API. Stores one person's progress as a JSON file and merges
// every save into it. No dependencies: Node's own http, fs and crypto.
//
//   GET  /api/health    { ok, sync }             no password needed
//   GET  /api/auth      204 or 401               used by nginx to protect the whole site
//   GET  /api/progress  the stored progress
//   PUT  /api/progress  merge the body in, store, return the merged result
//
// Sync is switched on only when a password is configured. Without one the
// site works exactly as before (progress stays in each browser) and the
// progress endpoints answer 404, which tells the page to stop asking.

import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { emptyState, isValidState } from '../public/js/core/progress.js';
import { mergeStates } from '../public/js/core/sync.js';

export const REALM = 'System design study';
export const DEFAULT_USER = 'study';
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

const digest = (text) => createHash('sha256').update(text, 'utf8').digest();

/** Read the user name and password from an HTTP Basic Authorization header, or null. */
export function parseBasicAuth(header) {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? '');
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return null;
  return { user: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
    ...headers,
  });
  res.end(payload);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > maxBytes) { reject(new HttpError(413, `Progress is larger than ${maxBytes} bytes.`)); req.resume(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) { reject(new HttpError(413, `Progress is larger than ${maxBytes} bytes.`)); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Build the API. `password` empty or missing = sync switched off.
 * Returns { handle(req, res) -> Promise<boolean>, checkAuth(req) -> boolean, syncEnabled }.
 * `handle` returns false for paths outside /api/ so a caller can serve other things.
 */
export function createApi({ dataFile, user = DEFAULT_USER, password = '', maxBytes = DEFAULT_MAX_BYTES, log = () => {} }) {
  const syncEnabled = typeof password === 'string' && password.length > 0;
  const expected = syncEnabled ? digest(`${user}:${password}`) : null;
  let queue = Promise.resolve(); // saves run one at a time so none is lost

  function checkAuth(req) {
    if (!syncEnabled) return true;
    const given = parseBasicAuth(req.headers.authorization);
    if (!given) return false;
    return timingSafeEqual(digest(`${given.user}:${given.password}`), expected);
  }

  const challenge = { 'WWW-Authenticate': `Basic realm="${REALM}", charset="UTF-8"` };

  async function load() {
    try {
      const parsed = JSON.parse(await readFile(dataFile, 'utf8'));
      return isValidState(parsed) ? parsed : emptyState();
    } catch (error) {
      if (error.code === 'ENOENT') return emptyState();
      throw error;
    }
  }

  async function store(state) {
    await mkdir(dirname(dataFile), { recursive: true });
    const temporary = `${dataFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state));
    await rename(temporary, dataFile); // atomic: a crash never leaves half a file
  }

  async function handle(req, res) {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (!path.startsWith('/api/')) return false;
    try {
      if (path === '/api/health') {
        send(res, 200, { ok: true, sync: syncEnabled });
      } else if (path === '/api/auth') {
        if (checkAuth(req)) send(res, 204);
        else send(res, 401, { error: 'Password required.' }, challenge);
      } else if (path === '/api/progress') {
        if (!syncEnabled) throw new HttpError(404, 'Sync is not switched on for this server. Set SDS_PASSWORD to enable it.');
        if (!checkAuth(req)) { send(res, 401, { error: 'Password required.' }, challenge); return true; }
        if (req.method === 'GET') {
          send(res, 200, await load());
        } else if (req.method === 'PUT') {
          if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send progress as application/json.');
          const text = await readBody(req, maxBytes);
          let incoming;
          try { incoming = JSON.parse(text); } catch { throw new HttpError(400, 'The request body is not valid JSON.'); }
          if (!isValidState(incoming)) throw new HttpError(400, 'The request body is not progress from this site.');
          const saved = queue.then(async () => {
            const merged = mergeStates(await load(), incoming);
            await store(merged);
            return merged;
          });
          queue = saved.catch(() => {});
          send(res, 200, await saved);
        } else {
          throw new HttpError(405, 'Use GET or PUT.');
        }
      } else {
        throw new HttpError(404, 'No such API endpoint.');
      }
    } catch (error) {
      if (error instanceof HttpError) {
        send(res, error.status, { error: error.message }, error.status === 405 ? { Allow: 'GET, PUT' } : {});
      } else {
        log(`progress API error: ${error.stack ?? error}`);
        send(res, 500, { error: 'The server could not read or save progress.' });
      }
    }
    return true;
  }

  return { handle, checkAuth, syncEnabled, challenge };
}
