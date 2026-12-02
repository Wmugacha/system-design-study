#!/usr/bin/env node
// Progress API server, run as the "api" container by docker-compose.yml.
// Configuration comes from the environment:
//   SDS_PASSWORD  switches sync on and protects the site (no password = sync off)
//   SDS_USER      user name for the password prompt (default "study")
//   DATA_DIR      where progress.json is kept (default ./data)
//   API_PORT      port to listen on (default 3000)

import { createServer } from 'node:http';
import { join, resolve } from 'node:path';

import { createApi, DEFAULT_USER } from './api.mjs';

const dataDir = resolve(process.env.DATA_DIR || 'data');
const port = Number(process.env.API_PORT) || 3000;
const api = createApi({
  dataFile: join(dataDir, 'progress.json'),
  user: process.env.SDS_USER || DEFAULT_USER,
  password: process.env.SDS_PASSWORD || '',
  log: (line) => console.error(line),
});

const server = createServer(async (req, res) => {
  if (!(await api.handle(req, res))) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not found.' }));
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(api.syncEnabled
    ? `Progress API on port ${port}. Sync is ON; progress is saved in ${join(dataDir, 'progress.json')}.`
    : `Progress API on port ${port}. Sync is OFF (no SDS_PASSWORD set); progress stays in each browser.`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
