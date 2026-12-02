#!/usr/bin/env node
// Development server: `npm start`. Serves public/ and, like the Docker setup,
// the progress API under /api/. No dependencies.
//
// Sync is off unless SDS_PASSWORD is set:
//   SDS_PASSWORD=secret npm start      (user name "study", or set SDS_USER)
// Progress is then kept in ./data/progress.json.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApi, DEFAULT_USER } from '../server/api.mjs';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const root = join(projectRoot, 'public');
const port = Number(process.env.PORT) || 8080;
const host = process.env.HOST || '127.0.0.1';

const api = createApi({
  dataFile: join(resolve(projectRoot, process.env.DATA_DIR || 'data'), 'progress.json'),
  user: process.env.SDS_USER || DEFAULT_USER,
  password: process.env.SDS_PASSWORD || '',
  log: (line) => console.error(line),
});

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const server = createServer(async (request, response) => {
  try {
    if (await api.handle(request, response)) return;
    if (!api.checkAuth(request)) {
      response.writeHead(401, { ...api.challenge, 'Content-Type': 'text/plain; charset=utf-8' }).end('Password required.');
      return;
    }
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    let file = normalize(join(root, pathname));
    if (file !== root && !file.startsWith(root + sep)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    response.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(body);
  } catch {
    if (!response.headersSent) response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  }
});

server.listen(port, host, () => {
  console.log(`System design study is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(api.syncEnabled
    ? `Progress sync is ON (user "${process.env.SDS_USER || DEFAULT_USER}"), saved in data/progress.json.`
    : 'Progress sync is OFF: progress stays in the browser. Set SDS_PASSWORD to switch it on.');
});
