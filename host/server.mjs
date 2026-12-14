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
 *   - writes a cited AI reconstruction of one record with
 *     host/edr-reader (local Ollama)                     (GET /api/report?seq=N)
 *   - reads decoy tamper attempts from the target log  (GET /api/security)
 *   - serves the dashboard                               (GET /)
 *     and @font-face rules for the fonts present in
 *     dashboard/fonts                                    (GET /fonts.css)
 *
 * Environment:
 *   AMBER_TEL=host:port      telemetry source        (default 127.0.0.1:5555)
 *   AMBER_HTTP=port          dashboard port          (default 8563)
 *   AMBER_VERIFY="cmd ..."   command printing edr-verify JSON
 *                            (default: edr-verify on the QEMU target via host/qemu/target.sh)
 *   AMBER_SECURITY_CMD="cmd"  shell command printing decoy log lines
 *                            (default: slog2info on the QEMU target, only when
 *                            AMBER_VERIFY is not set)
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
const HTTP_PORT = Number(process.env.AMBER_HTTP || 8563);
const TARGET_SH = path.join(HERE, 'qemu', 'target.sh');
const VERIFY = process.env.AMBER_VERIFY || `${TARGET_SH} ssh /data/bin/edr-verify -d /data/edr -j`;
const READER = path.join(HERE, 'edr-reader', 'reader.mjs');
const SECURITY_CMD = process.env.AMBER_SECURITY_CMD || null;
const SECURITY_ON_TARGET = !process.env.AMBER_VERIFY;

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

/* ---------------- AI reconstruction ---------------- */
// One reader run per record at a time; a second request for the same record
// waits for the first. The reader verifies the record itself and refuses
// (exit 2, JSON with refused: true) when integrity fails.
const reports = new Map();
function runReader(seq) {
  if (reports.has(seq)) return reports.get(seq);
  const p = new Promise((resolve) => {
    execFile(process.execPath, [READER, '--json', '--seq', String(seq), '--verify-cmd', VERIFY],
      { cwd: process.cwd(), timeout: 240000, maxBuffer: 64 << 20 }, (err, stdout, stderr) => {
        const text = stdout.toString().trim();
        try {
          resolve({ ok: true, ...JSON.parse(text) });
        } catch {
          const why = (stderr.toString().trim() || err?.message || 'no output').replace(/^edr-reader:\s*/, '');
          resolve({ ok: false, error: why.slice(0, 400), timedOut: !!err?.killed });
        }
      });
  }).finally(() => reports.delete(seq));
  reports.set(seq, p);
  return p;
}

/* ---------------- tamper attempts (decoy app on the target) ---------------- */
// Lines look like either "... decoy: unlink /data/edr/event_000001.edr -> EPERM (blocked)" or the real
// slog2info form "Dec 14 04:25:24.200  decoy.249877  decoy  0  open /data/edr/x.edr O_RDWR -> EACCES (blocked)"
const BLOCKED = /\b(EPERM|EACCES|EROFS|ENOTSUP|EBUSY|denied|blocked|refused)\b/i;
function parseDecoy(text) {
  const attempts = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const m = line.match(/(?:decoy:|\sdecoy\s+\d+)\s+(.+?)\s*->\s*(.+)$/i);
    if (!m) continue;
    const [action, ...rest] = m[1].split(/\s+/);
    const time = (line.match(/\b(\d{1,2}:\d{2}:\d{2})(?:\.\d+)?\b/) || [])[1] || null;
    attempts.push({ action, target: rest.join(' '), result: m[2], blocked: BLOCKED.test(m[2]), time, line: line.slice(0, 300) });
  }
  return attempts.reverse();                       // newest first
}
function readSecurity() {
  return new Promise((resolve) => {
    let cmd, args, source;
    if (SECURITY_CMD) { cmd = '/bin/sh'; args = ['-c', SECURITY_CMD]; source = 'command'; }
    else if (SECURITY_ON_TARGET) {
      cmd = TARGET_SH; args = ['ssh', 'slog2info 2>/dev/null | grep -i decoy | grep -e "->" | tail -40']; source = 'target';
    } else {
      resolve({ ok: true, available: false, source: 'none', attempts: [] });
      return;
    }
    execFile(cmd, args, { timeout: 15000, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      const text = stdout.toString();
      // grep exits 1 when nothing matched: that is "no attempts", not an error
      if (err && !text.trim() && (err.killed || err.code !== 1 || stderr.toString().trim())) {
        resolve({ ok: false, available: true, source, error: (stderr.toString().trim() || err.message).slice(0, 300) });
        return;
      }
      resolve({ ok: true, available: true, source, attempts: parseDecoy(text) });
    });
  });
}

/* ---------------- fonts ---------------- */
// Barlow / Barlow Condensed are self-hosted (no network at runtime). Only the
// files actually in dashboard/fonts get a rule, so a checkout without them
// falls back to the system faces quietly instead of logging 404s.
const FACES = [
  ['Barlow', 400, 'Barlow-Regular'], ['Barlow', 500, 'Barlow-Medium'], ['Barlow', 600, 'Barlow-SemiBold'],
  ['Barlow Condensed', 600, 'BarlowCondensed-SemiBold'], ['Barlow Condensed', 700, 'BarlowCondensed-Bold'],
  ['Barlow Condensed', 800, 'BarlowCondensed-ExtraBold'],
];
function fontsCss() {
  const rules = [];
  for (const [family, weight, name] of FACES) {
    for (const [ext, fmt] of [['woff2', 'woff2'], ['ttf', 'truetype']]) {
      if (!fs.existsSync(path.join(STATIC, 'fonts', `${name}.${ext}`))) continue;
      rules.push(`@font-face { font-family: "${family}"; font-weight: ${weight}; font-style: normal; font-display: swap; src: url("fonts/${name}.${ext}") format("${fmt}"); }`);
      break;
    }
  }
  return `/* generated by server.mjs: ${rules.length} of ${FACES.length} faces present in dashboard/fonts */\n${rules.join('\n')}\n`;
}

/* ---------------- http ---------------- */
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain', '.md': 'text/plain',
};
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

  if (url.pathname === '/api/report') {
    const seq = Number(url.searchParams.get('seq'));
    if (!Number.isInteger(seq) || seq < 1) { res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'seq must be a positive integer' })); return; }
    const r = await runReader(seq);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(r));
    return;
  }

  if (url.pathname === '/api/security') {
    const r = await readSecurity();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(r));
    return;
  }

  if (url.pathname === '/fonts.css') {
    res.writeHead(200, { 'Content-Type': 'text/css', 'Cache-Control': 'no-cache' }).end(fontsCss());
    return;
  }

  // static files
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.normalize(path.join(STATIC, p));
  if (!file.startsWith(STATIC + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(data);
  });
});

setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 15000);

connect();
server.listen(HTTP_PORT, '127.0.0.1', () => {
  console.log(`Amber dashboard: http://127.0.0.1:${HTTP_PORT}/`);
  console.log(`records via: ${VERIFY}`);
  console.log(`tamper log via: ${SECURITY_CMD || (SECURITY_ON_TARGET ? 'slog2info on the target' : 'none (local records)')}`);
});
