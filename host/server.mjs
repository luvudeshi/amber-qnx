#!/usr/bin/env node
/*
 * Amber - host bridge and dashboard server (Node, no dependencies).
 *
 *   - connects to vehicle-sim's telemetry port (TCP, JSON lines) on the QNX
 *     target (QEMU port-forward) or on the dev host, reconnecting as needed
 *   - relays telemetry to browsers as Server-Sent Events  (GET /events)
 *   - forwards scenario commands                         (POST /api/scenario)
 *   - lists and verifies stored records with the native edr-verify -j,
 *     run on the target over ssh or locally            (GET /api/records)
 *   - serves the dashboard                               (GET /)
 *
 * Environment:
 *   AMBER_TEL=host:port      telemetry source        (default 127.0.0.1:5555)
 *   AMBER_HTTP=port          dashboard port          (default 8080)
 *   AMBER_VERIFY="cmd ..."   command printing edr-verify JSON
 *                            (default: ssh to the QEMU target on port 2222)
 *
 * SPDX-License-Identifier: Apache-2.0
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.join(HERE, 'dashboard');
const [TEL_HOST, TEL_PORT] = (process.env.AMBER_TEL || '127.0.0.1:5555').split(':');
const HTTP_PORT = Number(process.env.AMBER_HTTP || 8080);
const VERIFY = process.env.AMBER_VERIFY ||
  'ssh -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=3 root@127.0.0.1 /usr/bin/edr-verify -j';

/* ---------------- telemetry link ---------------- */
const clients = new Set();
let sock = null;
let connected = false;
let last = null;

function broadcast(line) {
  for (const res of clients) res.write(`data: ${line}\n\n`);
}

function status() {
  broadcast(JSON.stringify({ type: 'link', connected, target: `${TEL_HOST}:${TEL_PORT}` }));
}

function connect() {
  let buf = '';
  sock = net.connect({ host: TEL_HOST, port: Number(TEL_PORT) });
  sock.setNoDelay(true);
  sock.on('connect', () => { connected = true; status(); console.log(`telemetry: connected to ${TEL_HOST}:${TEL_PORT}`); });
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      last = line;
      broadcast(line);
    }
    if (buf.length > 65536) buf = '';
  });
  const retry = () => {
    if (connected) { connected = false; status(); console.log('telemetry: disconnected'); }
    sock?.destroy();
    sock = null;
    setTimeout(connect, 1000);
  };
  sock.on('error', () => {});
  sock.on('close', retry);
}

function sendCommand(cmd) {
  if (!sock || !connected) return false;
  sock.write(cmd + '\n');
  return true;
}

/* ---------------- records ---------------- */
function runVerify() {
  return new Promise((resolve) => {
    const [cmd, ...args] = VERIFY.split(/\s+/);
    execFile(cmd, args, { timeout: 15000, maxBuffer: 64 << 20 }, (err, stdout, stderr) => {
      // edr-verify exits 1 when a record fails: still valid JSON we want
      const text = stdout.toString().trim();
      try {
        resolve({ ok: true, ...JSON.parse(text) });
      } catch {
        resolve({ ok: false, error: (stderr || err?.message || 'no output').toString().trim().slice(0, 400) });
      }
    });
  });
}

/* ---------------- http ---------------- */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const SCENARIOS = new Set(['idle', 'highway', 'hard-brake', 'rear-end', 'frontal', 'pothole']);

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 4096) req.destroy(); });
    req.on('end', () => resolve(b));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': amber\n\n');
    clients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'link', connected, target: `${TEL_HOST}:${TEL_PORT}` })}\n\n`);
    if (last) res.write(`data: ${last}\n\n`);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (url.pathname === '/api/scenario' && req.method === 'POST') {
    let name = '';
    try { name = JSON.parse(await readBody(req)).name; } catch {}
    if (!SCENARIOS.has(name)) { res.writeHead(400).end('unknown scenario'); return; }
    const ok = sendCommand(`scenario ${name}`);
    res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok }));
    return;
  }

  if (url.pathname === '/api/records') {
    const r = await runVerify();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(r));
    return;
  }

  // static files
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.normalize(path.join(STATIC, p));
  if (!file.startsWith(STATIC + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
  });
});

setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 15000);

connect();
server.listen(HTTP_PORT, '127.0.0.1', () => {
  console.log(`Amber dashboard: http://127.0.0.1:${HTTP_PORT}/`);
  console.log(`records via: ${VERIFY}`);
});
