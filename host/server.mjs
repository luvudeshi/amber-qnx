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
 *   - says what the printable EDR report needs from the
 *     store at download: ignition cycle, tool version   (GET /api/edr-info)
 *   - totals the newest plug-pull campaign             (GET /api/scorecard)
 *   - serves the dashboard                               (GET /)
 *     and @font-face rules for the fonts present in
 *     dashboard/fonts                                    (GET /fonts.css)
 *
 * Environment:
 *   AMBER_TEL=host:port      telemetry source        (default 127.0.0.1:5555)
 *   AMBER_HTTP=port          dashboard port          (default 8563)
 *   AMBER_VERIFY="cmd ..."   command printing edr-verify JSON
 *                            (default: edr-verify on the QEMU target via host/qemu/target.sh;
 *                            on the hardened image, where /system/etc/amber/pubkey
 *                            exists, /system/bin/edr-verify -K -k against that
 *                            pinned key, so a replaced /data/edr/pubkey fails)
 *   AMBER_SECURITY_CMD="cmd"  shell command printing decoy log lines
 *                            (default: slog2info on the QEMU target, only when
 *                            AMBER_VERIFY is not set)
 *   AMBER_SCORECARD=dir      plug-pull campaign to show (default: the
 *                            build/plug-pull/<name>/ whose verdicts.txt changed last, else
 *                            the docs/evidence/plug-pull-<name>/ with the highest
 *                            published_order in meta.json)
 *   AMBER_IGNITION_CMD="cmd" shell command printing the ignition cycle at download
 *                            (default: cat /data/edr/ignition on the QEMU target, or
 *                            <dir>/ignition for an AMBER_VERIFY with -d <dir>)
 *
 * POST /api/scenario takes Content-Type: application/json only, and refuses
 * (403) a request whose Origin header is not this dashboard's own
 * (http://127.0.0.1:<port> or http://localhost:<port>). Scripts send no
 * Origin and are accepted.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildScorecard } from './dashboard/js/plugpull.js';
import { parseDecoy } from './dashboard/js/tamper.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.join(HERE, 'dashboard');
const [TEL_HOST, TEL_PORT] = (process.env.AMBER_TEL || '127.0.0.1:5555').split(':');
const HTTP_PORT = Number(process.env.AMBER_HTTP || 8563);
const TARGET_SH = path.join(HERE, 'qemu', 'target.sh');
// On the target: the hardened image pins the recorder key in its signed
// /system, so check against that copy (and the verifier there), not the
// store's own /data/edr/pubkey. The open image has no such file.
const REMOTE_VERIFY = 'k=/system/etc/amber/pubkey; if [ -r $k ]; then exec /system/bin/edr-verify -d /data/edr -K -k $k -j; ' +
  'else exec /data/bin/edr-verify -d /data/edr -j; fi';
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// VERIFY is a shell command line (the AI reader runs it with a shell);
// VERIFY_ARGV is the same command for execFile.
const VERIFY = process.env.AMBER_VERIFY || `${shq(TARGET_SH)} ssh ${shq(REMOTE_VERIFY)}`;
const VERIFY_ARGV = process.env.AMBER_VERIFY ? process.env.AMBER_VERIFY.split(/\s+/) : [TARGET_SH, 'ssh', REMOTE_VERIFY];
const READER = path.join(HERE, 'edr-reader', 'reader.mjs');
const SECURITY_CMD = process.env.AMBER_SECURITY_CMD || null;
const SECURITY_ON_TARGET = !process.env.AMBER_VERIFY;
const REPO = path.resolve(HERE, '..');
const SCORECARD_DIR = process.env.AMBER_SCORECARD || null;
const CAMPAIGN_PY = path.join(HERE, 'plug-pull', 'campaign.py');
const IGNITION_CMD = process.env.AMBER_IGNITION_CMD || null;
const ORIGINS = new Set([`http://127.0.0.1:${HTTP_PORT}`, `http://localhost:${HTTP_PORT}`]);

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
    const [cmd, ...args] = VERIFY_ARGV;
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
// Parsing (and the mechanism tag WS5's decoy adds) lives in dashboard/js/tamper.js.
// The newest 400 lines are read: enough for many rounds of every attack.
function readSecurity() {
  return new Promise((resolve) => {
    let cmd, args, source;
    if (SECURITY_CMD) { cmd = '/bin/sh'; args = ['-c', SECURITY_CMD]; source = 'command'; }
    else if (SECURITY_ON_TARGET) {
      cmd = TARGET_SH; args = ['ssh', 'slog2info 2>/dev/null | grep -i decoy | grep -e "->" | tail -400']; source = 'target';
    } else {
      resolve({ ok: true, available: false, source: 'none', attempts: [] });
      return;
    }
    execFile(cmd, args, { timeout: 15000, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      const text = stdout.toString().split('\n').slice(-401).join('\n');
      // grep exits 1 when nothing matched: that is "no attempts", not an error
      if (err && !text.trim() && (err.killed || err.code !== 1 || stderr.toString().trim())) {
        resolve({ ok: false, available: true, source, error: (stderr.toString().trim() || err.message).slice(0, 300) });
        return;
      }
      resolve({ ok: true, available: true, source, attempts: parseDecoy(text) });
    });
  });
}

/* ---------------- report: ignition cycle at download, tool version ---------------- */
// Part 563's "ignition cycle, download" is read when the report is made, not
// stored in the record. Counts only; no timing is read.
function verifyDir() {
  const m = VERIFY.match(/(?:^|\s)-d\s+(\S+)/);
  return m ? m[1] : null;
}
function readIgnition() {
  return new Promise((resolve) => {
    const done = (text, source, error) => {
      const m = String(text || '').trim().match(/^(\d{1,9})\b/);
      if (m) resolve({ available: true, value: Number(m[1]), source });
      else resolve({ available: false, source, error: (error || 'no ignition count').slice(0, 200) });
    };
    if (IGNITION_CMD) {
      execFile('/bin/sh', ['-c', IGNITION_CMD], { timeout: 10000, maxBuffer: 1 << 16 }, (err, out, errText) => done(out, 'command', errText?.toString().trim() || err?.message));
    } else if (!process.env.AMBER_VERIFY) {
      execFile(TARGET_SH, ['ssh', 'cat /data/edr/ignition'], { timeout: 15000, maxBuffer: 1 << 16 }, (err, out, errText) => done(out, 'target', errText?.toString().trim() || err?.message));
    } else {
      const dir = verifyDir();
      if (!dir) { done('', 'none', 'AMBER_VERIFY names no -d directory; set AMBER_IGNITION_CMD'); return; }
      fs.readFile(path.resolve(dir, 'ignition'), 'utf8', (err, text) => done(text, 'local', err ? `${path.join(dir, 'ignition')} is not readable` : ''));
    }
  });
}
let toolVersion = null;
function readToolVersion() {
  if (toolVersion) return Promise.resolve(toolVersion);
  return new Promise((resolve) => {
    execFile('git', ['-C', REPO, 'describe', '--always', '--dirty', '--abbrev=7'], { timeout: 5000 }, (err, out) => {
      const v = err ? '' : out.toString().trim();
      toolVersion = `Amber dashboard ${v || '(no git checkout)'}`;
      resolve(toolVersion);
    });
  });
}

/* ---------------- plug-pull scorecard ---------------- */
// Counts and outcomes only. runs.csv (kill delays) and the clock times in
// meta.json are never read into the answer.
function campaignDirs(parent, test) {
  let names;
  try { names = fs.readdirSync(parent, { withFileTypes: true }); } catch { return []; }
  return names.filter((e) => e.isDirectory() && test(e.name)).map((e) => {
    const dir = path.join(parent, e.name);
    let mtime = 0;
    try { mtime = fs.statSync(path.join(dir, 'verdicts.txt')).mtimeMs; } catch { return null; }
    return { dir, name: e.name, mtime };
  }).filter(Boolean);
}
function findCampaign() {
  if (SCORECARD_DIR) return { dir: path.resolve(SCORECARD_DIR), source: 'AMBER_SCORECARD' };
  // the campaign whose verdicts.txt changed last wins (a running one included);
  // folder names are not reliable (campaign.sh --out can name them anything)
  const built = campaignDirs(path.join(REPO, 'build', 'plug-pull'), () => true)
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
  if (built.length) return { dir: built[0].dir, source: 'build' };
  // published campaigns: file times follow git's checkout order in a fresh clone, so the
  // order comes from meta.json's published_order (higher is newer), then the name
  const order = (dir) => {
    try { const n = Number(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).published_order); return Number.isFinite(n) ? n : -1; } catch { return -1; }
  };
  const kept = campaignDirs(path.join(REPO, 'docs', 'evidence'), (n) => /^plug-pull-/.test(n))
    .map((c) => ({ ...c, order: order(c.dir) }))
    .sort((a, b) => b.order - a.order || b.name.localeCompare(a.name, 'en', { numeric: true }));
  if (kept.length) return { dir: kept[0].dir, source: 'evidence' };
  return null;
}
const readMaybe = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
function campaignPy(file) {
  return new Promise((resolve) => {
    if (!fs.existsSync(CAMPAIGN_PY)) { resolve(null); return; }
    // exits 1 when a run is corrupt: the line is still the answer
    execFile('python3', [CAMPAIGN_PY, file], { timeout: 10000, maxBuffer: 1 << 20 }, (err, stdout) => {
      const line = stdout.toString().trim();
      resolve(/^runs=\d+/.test(line) ? line : null);
    });
  });
}
async function readScorecard() {
  const found = findCampaign();
  if (!found) return { ok: true, available: false };
  let real = found.dir;
  try { real = fs.realpathSync(found.dir); } catch {}
  const campaign = path.basename(real);
  const rel = path.relative(REPO, real);
  const where = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : real;
  const verdictsFile = path.join(found.dir, 'verdicts.txt');
  const verdictsText = readMaybe(verdictsFile);
  if (verdictsText == null) {
    return { ok: false, available: true, campaign, error: `${where} has no readable verdicts.txt` };
  }
  const summaryLine = await campaignPy(verdictsFile);
  return buildScorecard({ campaign, source: found.source, where, verdictsText, metaText: readMaybe(path.join(found.dir, 'meta.json')), summaryLine });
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
  // 3D view: vendored three.js decoders and assets
  '.wasm': 'application/wasm', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.glb': 'model/gltf-binary', '.hdr': 'application/octet-stream', '.json': 'application/json',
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
    // a web page elsewhere must not start crashes: browsers send Origin on a cross-site POST,
    // and only a same-origin page can send application/json without a preflight we never answer
    const origin = req.headers.origin;
    if (origin != null && !ORIGINS.has(origin)) { res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'foreign origin' })); return; }
    const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ctype !== 'application/json') { res.writeHead(415, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'send Content-Type: application/json' })); return; }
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

  if (url.pathname === '/api/edr-info') {
    const [ignition, tool] = await Promise.all([readIgnition(), readToolVersion()]);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ ok: true, tool, ignition, retrieved: new Date().toISOString() }));
    return;
  }

  if (url.pathname === '/api/security') {
    const r = await readSecurity();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(r));
    return;
  }

  if (url.pathname === '/api/scorecard') {
    let r;
    try { r = await readScorecard(); } catch (e) { r = { ok: false, available: true, error: String(e.message || e).slice(0, 300) }; }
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
  console.log(`power-cut scorecard: ${SCORECARD_DIR || 'newest build/plug-pull/<name>/ or docs/evidence/plug-pull-*/'}`);
});
