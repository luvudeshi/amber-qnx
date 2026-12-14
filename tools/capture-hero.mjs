#!/usr/bin/env node
/*
 * Amber - capture the README hero clip and the dashboard screenshots.
 *
 * Drives headless Chrome over the DevTools protocol (Node's built-in
 * WebSocket, no npm packages) against a running dashboard, which reads the
 * QNX target (or the host build). Two modes:
 *
 *   hero    POST /api/scenario highway, then frontal; capture the test hall
 *           and the shelf at 2x with Page.startScreencast (every compositor
 *           frame, timestamped), from a few seconds before impact until
 *           the sealed block has landed on the shelf; then ffmpeg resamples
 *           to a constant rate and makes hero-crash.mp4 (H.264, 1920 px,
 *           30 fps) and hero-crash.gif (palettegen/paletteuse, 960 px,
 *           12 fps, loops).
 *   stills  JPG screenshots at 2x of the newest crash: crash-sealed-shelf,
 *           investigation, ai-reconstruction (runs the local AI reader),
 *           tamper-wall and power-cut-scorecard, each at most 400 KB.
 *
 * No timing number is ever filmed (licence 4.6(i)): the slow-motion clock
 * and the scenario countdown are hidden for the hero, and every frame
 * captured while the dashboard waits for the sealed record ("Waiting for
 * the sealed record", "completing the record") is dropped, so the clip's
 * length says nothing about how long sealing or reading the record took.
 *
 * Usage:
 *   node tools/capture-hero.mjs hero   [--url http://127.0.0.1:8650/] [--out docs/img] [--work DIR] [--lead 3.2]
 *   node tools/capture-hero.mjs stills [--url ...] [--out docs/img] [--work DIR] [--only name,name]
 *   node tools/capture-hero.mjs encode --work DIR [--out docs/img]   (ffmpeg again on a hero capture)
 *
 * Environment: CHROME (default the macOS Google Chrome app), FFMPEG (default
 * ffmpeg on PATH, else /opt/homebrew/bin/ffmpeg). The DevTools port is picked
 * by Chrome (--remote-debugging-port=0), so it never collides with 2222,
 * 5555 or the dashboard's port.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const mode = args[0];
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > 0 ? args[i + 1] : d; };
if (!['hero', 'stills', 'encode'].includes(mode)) {
  console.error('usage: capture-hero.mjs hero|stills|encode [--url URL] [--out DIR] [--work DIR] [--lead S] [--only a,b]');
  process.exit(2);
}
const URL_ = new URL(opt('url', 'http://127.0.0.1:8650/'));
const OUT = path.resolve(opt('out', path.join(REPO, 'docs', 'img')));
const WORK = path.resolve(opt('work', '') || fs.mkdtempSync(path.join(os.tmpdir(), 'amber-capture-')));
fs.mkdirSync(WORK, { recursive: true });
const LEAD_S = Number(opt('lead', '3.2'));   // start filming this long before impact
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FFMPEG = process.env.FFMPEG || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const FFPROBE = process.env.FFPROBE || FFMPEG.replace(/ffmpeg$/, 'ffprobe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[capture]', ...a);

/* ---------------- Chrome and a tiny CDP client ---------------- */
const open = new Set();          // Chrome processes to kill if a capture fails
async function launch(width, height) {
  const profile = fs.mkdtempSync(path.join(WORK, 'profile-'));
  const p = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`, '--force-device-scale-factor=2', '--hide-scrollbars',
    '--no-first-run', '--no-default-browser-check', '--mute-audio', '--disable-extensions',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--force-color-profile=srgb', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('Chrome did not open its DevTools port')), 20000);
    p.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); res(m[1]); }
    });
    p.on('exit', (c) => rej(new Error(`Chrome exited (${c})`)));
  });
  const port = new URL(wsUrl).port;
  let page = null;
  for (let i = 0; i < 50 && !page; i++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    page = list.find((t) => t.type === 'page');
    if (!page) await sleep(100);
  }
  if (!page) throw new Error('no page target');
  const cdp = await connect(page.webSocketDebuggerUrl);
  open.add(p);
  return { proc: p, cdp, profile };
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP connect failed')); });
  let id = 0;
  const pending = new Map();
  const waiters = [];
  const handlers = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(`${m.error.message} ${m.error.data || ''}`)) : res(m.result);
    } else if (m.method) {
      handlers.get(m.method)?.(m.params);
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].method === m.method) { waiters[i].res(m.params); waiters.splice(i, 1); }
    }
  };
  return {
    send: (method, params = {}) => new Promise((res, rej) => {
      const n = ++id;
      pending.set(n, { res, rej });
      ws.send(JSON.stringify({ id: n, method, params }));
    }),
    once: (method) => new Promise((res) => waiters.push({ method, res })),
    on: (method, fn) => handlers.set(method, fn),
    close: () => ws.close(),
  };
}

async function evaluate(cdp, expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}
async function until(cdp, expr, what, ms = 30000, step = 200) {
  const t0 = Date.now();
  for (;;) {
    const v = await evaluate(cdp, expr);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(step);
  }
}

async function openDashboard(width, height) {
  const b = await launch(width, height);
  const { cdp } = b;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: URL_.href });
  await loaded;
  await until(cdp, `document.querySelector('#link')?.dataset.state === 'on'`, 'the vehicle link');
  await until(cdp, `!document.querySelector('.hall').classList.contains('nosignal')`, 'telemetry');
  await until(cdp, `document.querySelectorAll('#shelf .block').length > 0`, 'the records on the shelf');
  await evaluate(cdp, 'document.fonts.ready.then(() => true)');
  await sleep(800);
  return b;
}
async function close(b) {
  try { await b.cdp.send('Browser.close'); } catch {}
  b.cdp.close();
  await sleep(300);
  try { b.proc.kill(); } catch {}
  open.delete(b.proc);
  fs.rmSync(b.profile, { recursive: true, force: true });
}

async function scenario(name) {
  const r = await fetch(new URL('/api/scenario', URL_), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  });
  if (!r.ok) throw new Error(`POST /api/scenario ${name}: HTTP ${r.status}`);
}

/** Union rect (CSS px, document coordinates) of the elements matching the selectors. */
function rectOf(cdp, sels, pad = 0, padTop = pad) {
  return evaluate(cdp, `(() => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of ${JSON.stringify(sels)}) {
      const el = document.querySelector(s);
      if (!el || el.hidden) continue;
      const r = el.getBoundingClientRect();
      x0 = Math.min(x0, r.left + scrollX); y0 = Math.min(y0, r.top + scrollY);
      x1 = Math.max(x1, r.right + scrollX); y1 = Math.max(y1, r.bottom + scrollY);
    }
    const p = ${pad}, pt = ${padTop};
    return { x: Math.max(0, x0 - p), y: Math.max(0, y0 - pt), width: Math.min(innerWidth, x1 + p) - Math.max(0, x0 - p), height: y1 - y0 + p + pt };
  })()`);
}

/* ---------------- hero ---------------- */
// Hidden while filming: the slow-motion clock ("+N ms"), the scenario
// countdown ("Impact in N s") and the line under the clock while it says the
// page is waiting for the record. The rest of the page is untouched.
const HERO_CSS = `.slowmo-clock, #scn-clock, .skip, .slowmo-sub.capture-wait { visibility: hidden !important; }`;
// In the page: log each change of "waiting for the record" with Date.now(),
// so frames from those stretches can be dropped afterwards.
const WATCH = `(() => {
  const hall = document.querySelector('.hall'), slow = document.querySelector('#slowmo'), sub = document.querySelector('.slowmo-sub');
  const log = window.__capture = [];
  let last = null;
  const check = () => {
    const w = !slow.hidden && /waiting|completing/i.test(sub.textContent);
    sub.classList.toggle('capture-wait', w);
    const st = { w, resin: hall.classList.contains('resin'), camera: hall.classList.contains('camera') };
    const k = JSON.stringify(st);
    if (k !== last) { last = k; log.push({ t: Date.now(), ...st }); }
  };
  check();
  new MutationObserver(check).observe(document.querySelector('.hall'), { subtree: true, attributes: true, childList: true, characterData: true });
  return true;
})()`;

async function hero() {
  const W = 1440, H = 900;
  const b = await openDashboard(W, H);
  const { cdp } = b;
  await evaluate(cdp, `(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(HERO_CSS)}; document.head.append(s); scrollTo(0, 0); return true; })()`);
  await evaluate(cdp, WATCH);

  log('highway, then frontal');
  await scenario('highway');
  await sleep(5000);
  await scenario('frontal');
  await until(cdp, `/Impact in/.test(document.querySelector('#scn-clock').textContent)`, 'the frontal countdown', 10000, 50);
  // the frame: masthead, the test hall and the shelf under it
  const clip = await rectOf(cdp, ['.masthead', '.hall', '.shelf-wrap'], 0);
  clip.height = Math.min(clip.height + 20, H - clip.y);
  log('clip (CSS px)', JSON.stringify(clip));
  await until(cdp, `(() => { const m = document.querySelector('#scn-clock').textContent.match(/Impact in ([0-9.]+)/); return m && Number(m[1]) <= ${LEAD_S}; })()`, 'the lead-in', 15000, 20);

  // Page.screencastFrame delivers every new compositor frame (about 60 a second
  // while the hall animates; Page.captureScreenshot in a loop managed about 14),
  // each with its own timestamp; ffmpeg then resamples to a constant rate.
  const dir = path.join(WORK, 'frames');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const frames = [];
  let n = 0;
  cdp.on('Page.screencastFrame', (p) => {
    cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
    const f = path.join(dir, `f${String(++n).padStart(5, '0')}.jpg`);
    fs.writeFileSync(f, Buffer.from(p.data, 'base64'));
    frames.push({ f, t: Math.round((p.metadata.timestamp || Date.now() / 1000) * 1000), scrollY: p.metadata.scrollOffsetY || 0 });
  });
  const t0 = Date.now();
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W * 2, maxHeight: H * 2, everyNthFrame: 1 });
  let landedAt = null;
  for (;;) {
    await sleep(100);
    const ev = await evaluate(cdp, 'window.__capture');
    const resinAt = ev.findIndex((e) => e.resin);
    if (landedAt == null && resinAt >= 0 && ev.slice(resinAt).some((e) => !e.resin && !e.camera)) landedAt = Date.now();
    if (landedAt != null && Date.now() - landedAt > 2000) break;
    if (Date.now() - t0 > 60000) throw new Error('no landing within 60 s');
  }
  await cdp.send('Page.stopScreencast');
  const tEnd = Date.now();
  const ev = await evaluate(cdp, 'window.__capture');
  // a still of the landed crash at full resolution
  const final = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 }, fromSurface: true });
  fs.writeFileSync(path.join(WORK, 'hero-final.png'), Buffer.from(final.data, 'base64'));
  await close(b);

  // waiting stretches [from, to), widened a little either side
  const waits = [];
  for (let i = 0; i < ev.length; i++) if (ev[i].w) waits.push([ev[i].t - 40, (ev[i + 1]?.t ?? tEnd) + 60]);
  const inWait = (t) => waits.some(([a, z]) => t >= a && t < z);
  const kept = frames.filter((f) => f.t >= t0 && !inWait(f.t) && f.scrollY === 0);
  log(`${frames.length} frames, ${kept.length} kept, ${frames.length - kept.length} dropped (waiting for the record, or scrolled)`);
  if (kept.length < 30) throw new Error('too few frames');
  // each frame lasts until the next one; across a dropped stretch, one frame period
  const list = [];
  for (let i = 0; i < kept.length; i++) {
    const nx = kept[i + 1];
    let d = nx ? (nx.t - kept[i].t) / 1000 : 1.5;
    if (nx && waits.some(([a, z]) => kept[i].t < z && nx.t >= a)) d = 1 / 30;
    list.push(`file '${kept[i].f}'`, `duration ${Math.max(0.001, d).toFixed(4)}`);
  }
  list.push(`file '${kept[kept.length - 1].f}'`);
  const listFile = path.join(WORK, 'frames.txt');
  fs.writeFileSync(listFile, list.join('\n') + '\n');
  // crop the screencast (whole viewport at 2x) to the clip
  const sx = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width', '-of', 'csv=p=0', kept[0].f]).toString().trim();
  const k = Number(sx) / W;
  const crop = `crop=${Math.round(clip.width * k / 2) * 2}:${Math.round(clip.height * k / 2) * 2}:${Math.round(clip.x * k)}:${Math.round(clip.y * k)}`;
  fs.writeFileSync(path.join(WORK, 'crop.txt'), crop + '\n');
  encode();
}

/** ffmpeg: frames.txt and crop.txt in WORK -> hero-crash.mp4 and hero-crash.gif in OUT. */
function encode() {
  const listFile = path.join(WORK, 'frames.txt');
  const crop = fs.readFileSync(path.join(WORK, 'crop.txt'), 'utf8').trim();
  fs.mkdirSync(OUT, { recursive: true });
  const mp4 = path.join(OUT, 'hero-crash.mp4');
  const gif = path.join(OUT, 'hero-crash.gif');
  const ff = (a) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...a], { stdio: 'inherit' });
  // the screencast JPEGs are full-range BT.601: convert to limited-range BT.709 and tag it
  ff(['-f', 'concat', '-safe', '0', '-i', listFile,
    '-vf', `${crop},fps=30,scale=1920:-2:flags=lanczos:in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-profile:v', 'high',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-movflags', '+faststart', '-an', mp4]);
  ff(['-f', 'concat', '-safe', '0', '-i', listFile,
    '-vf', `${crop},fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=192:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
    '-loop', '0', gif]);
  for (const f of [mp4, gif]) log(path.relative(REPO, f), `${(fs.statSync(f).size / 1048576).toFixed(2)} MB`);
}

/* ---------------- stills ---------------- */
const MAX_JPG = 400 * 1000;
function toJpg(png, out, width) {
  // the lowest -q:v (best quality) that fits in 400 KB
  for (const q of [2, 3, 4, 5, 6, 8, 10, 12]) {
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', png,
      '-vf', `scale=${width}:-2:flags=lanczos`, '-q:v', String(q), out]);
    if (fs.statSync(out).size <= MAX_JPG) return q;
  }
  throw new Error(`${out}: over 400 KB even at -q:v 12`);
}

async function shoot(cdp, name, sels, pad = 16, padTop = 4) {
  const r = await rectOf(cdp, sels, pad, padTop);
  await evaluate(cdp, `scrollTo(0, ${Math.max(0, r.y - 40)}); true`);
  await evaluate(cdp, `window.dispatchEvent(new Event('resize')); true`);
  await sleep(700);
  const clip = await rectOf(cdp, sels, pad, padTop);
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 }, captureBeyondViewport: true, fromSurface: true });
  const png = path.join(WORK, `${name}.png`);
  fs.writeFileSync(png, Buffer.from(shot.data, 'base64'));
  const out = path.join(OUT, `${name}.jpg`);
  const q = toJpg(png, out, Math.round(clip.width * 2));
  log(`${path.relative(REPO, out)} ${Math.round(clip.width * 2)}x${Math.round(clip.height * 2)} q${q} ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}

async function stills() {
  const W = 1200, H = 900;
  const only = opt('only', '') ? new Set(opt('only').split(',')) : null;
  const want = (n) => !only || only.has(n);
  fs.mkdirSync(OUT, { recursive: true });
  const b = await openDashboard(W, H);
  const { cdp } = b;
  if (want('crash-sealed-shelf')) {
    // the newest crash, sealed and on the shelf: run one so the hall shows it
    await evaluate(cdp, 'scrollTo(0, 0); true');
    await scenario('highway');
    await sleep(4000);
    await scenario('frontal');
    await until(cdp, `document.querySelector('.hall').classList.contains('resin')`, 'the amber flood', 40000);
    await until(cdp, `!document.querySelector('.hall').classList.contains('resin') && !document.querySelector('.hall').classList.contains('camera')`, 'the landing', 40000);
    await sleep(1500);
    await shoot(cdp, 'crash-sealed-shelf', ['.hall', '.shelf-wrap'], 0, 0);
  }
  if (want('investigation')) await shoot(cdp, 'investigation', ['#inv .inv-head', '#inv .facts > :last-child', '#inv .inv-charts']);
  if (want('ai-reconstruction')) {
    await evaluate(cdp, `document.querySelector('#ai-run').scrollIntoView({ block: 'center' }); document.querySelector('#ai-run').click(); true`);
    await sleep(1000);
    await until(cdp, `(() => { const o = document.querySelector('#ai-out'); const b = document.querySelector('#ai-run');
      return o.textContent.trim().length > 40 && !b.disabled && !o.querySelector('.ai-status:not(.bad)'); })()`, 'the AI reconstruction', 240000, 1000);
    await sleep(800);
    await shoot(cdp, 'ai-reconstruction', ['#inv .ai']);
  }
  if (want('tamper-wall')) await shoot(cdp, 'tamper-wall', ['#tamper-h', '#tamper-tiles', '#tamper-raw'], 16, 14);
  if (want('power-cut-scorecard')) await shoot(cdp, 'power-cut-scorecard', ['#powercut .pc-head', '#pc-body'], 16, 14);
  await close(b);
}

try {
  if (mode === 'hero') await hero(); else if (mode === 'encode') encode(); else await stills();
  log('work files in', WORK);
} catch (e) {
  console.error('[capture] failed:', e.message);
  for (const p of open) try { p.kill(); } catch {}
  process.exit(1);
}
