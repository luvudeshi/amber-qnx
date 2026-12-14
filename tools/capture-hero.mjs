#!/usr/bin/env node
/*
 * Amber - capture the README hero clip and the dashboard screenshots.
 *
 * Drives headless Chrome over the DevTools protocol (Node's built-in
 * WebSocket, no npm packages) against a running dashboard, which reads the
 * QNX target (or the host build). It films the 3D crash hall (WebGL2) and
 * refuses to film the 2D fallback unless --allow-2d is given; the 3D hall's
 * render quality is pinned for the take (--quality, default 2: on an M4 the
 * screencast then keeps about 30 frames a second) so the adaptive ladder
 * never switches level mid-shot, and its film grain is off (--grain). Modes:
 *
 *   hero    POST /api/scenario highway, then frontal; capture the test hall
 *           and the shelf at 2x with Page.startScreencast (every compositor
 *           frame, timestamped), from a few seconds before impact until
 *           the sealed block has landed on the shelf; then ffmpeg resamples
 *           to a constant rate and makes hero-crash.mp4 (H.264 CRF 22, 1920 px,
 *           30 fps) and hero-crash.gif (palettegen/paletteuse, 680 px,
 *           10 fps, 96 colours, loops). A stall longer than 0.15 s (--smooth)
 *           holds, then dissolves into the next frame. --still also makes
 *           crash-sealed-shelf.jpg from the take's last frame (one crash for
 *           both); --dry films the highway only (no crash, no record).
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
 *   node tools/capture-hero.mjs hero   [--url http://127.0.0.1:8650/] [--out docs/img] [--work DIR] [--lead 3.6] [--still]
 *   node tools/capture-hero.mjs stills [--url ...] [--out docs/img] [--work DIR] [--only name,name]
 *   node tools/capture-hero.mjs encode --work DIR [--out docs/img] [--tail S] [--hold S] [--crf N] [--gif-width PX]
 *           (the frame list and ffmpeg again on a hero capture)
 *   node tools/capture-hero.mjs look   [--scenario highway] [--secs 8]   (no crash: frame rate at the pinned
 *           quality, host load and a few screenshots in WORK, to check the set-up before a take)
 *
 * Environment: CHROME (default the macOS Google Chrome app), FFMPEG (default
 * ffmpeg on PATH, else /opt/homebrew/bin/ffmpeg), CJPEG (libjpeg-turbo's cjpeg,
 * used for the stills when present). The DevTools port is picked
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
const flag = (k) => args.includes(`--${k}`);
if (!['hero', 'stills', 'encode', 'look'].includes(mode)) {
  console.error('usage: capture-hero.mjs hero|stills|encode|look [--url URL] [--out DIR] [--work DIR] [--lead S] [--still] [--only a,b] [--quality 0-3] [--allow-2d]');
  process.exit(2);
}
const URL_ = new URL(opt('url', 'http://127.0.0.1:8650/'));
const OUT = path.resolve(opt('out', path.join(REPO, 'docs', 'img')));
const WORK = path.resolve(opt('work', '') || fs.mkdtempSync(path.join(os.tmpdir(), 'amber-capture-')));
fs.mkdirSync(WORK, { recursive: true });
// start filming this long before impact: about a second of the tracking shot at 90 km/h, then
// the approach shot (it cuts in about 2.6 s out) with the brake and the late evasive steer
const LEAD_S = Number(opt('lead', '3.6'));
const QUALITY = Number(opt('quality', '2'));
// screencast frame width: the MP4 is 1920 px wide, and smaller JPEGs keep the page's frame rate up
const CAST_W = Number(opt('cast-width', '1920'));
// the lens pass's film grain (0.03 in the page) is noise to H.264 and to the GIF's palette and
// frame differencing: off while filming unless asked for
const GRAIN = Number(opt('grain', '0'));
// ?debug=1 exposes the 3D hall (window.__amber3d) so the quality can be pinned; its
// frame-rate label is hidden by FILM_CSS
URL_.searchParams.set('debug', '1');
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
  await evaluate(cdp, `(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(FILM_CSS)}; document.head.append(s); return true; })()`);
  // the 3D hall: assets in, shaders compiled, then the quality pinned for the whole take
  const is3d = await until(cdp, `(() => { const h = document.querySelector('.hall');
    if (!h.classList.contains('three')) return window.__amber3d === undefined && performance.now() > 20000 ? '2d' : false;
    return !h.classList.contains('loading3d') && window.__amber3d?.stage ? '3d' : false; })()`, 'the 3D hall', 60000, 250);
  if (is3d !== '3d' && !flag('allow-2d')) throw new Error('the page shows the 2D hall (no WebGL2?): not filming it (--allow-2d to film it anyway)');
  if (is3d === '3d') {
    const q = await evaluate(cdp, `(() => { const st = window.__amber3d.stage;
      const set = st.setQuality.bind(st); set(${QUALITY}); st.setQuality = () => false;
      st.lens.uniforms.uGrain.value = ${GRAIN};
      return st.quality + ' on ' + st.gpu; })()`);
    log('3D hall, quality', q);
  }
  await sleep(1500);
  return b;
}
async function close(b) {
  // Chrome may drop the socket before it answers: never wait on the reply for long
  try { await Promise.race([b.cdp.send('Browser.close'), sleep(3000)]); } catch {}
  b.cdp.close();
  await sleep(500);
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

/* ---------------- 3D hall helpers ---------------- */
// the debug frame-rate label is never filmed
const FILM_CSS = `.fps3d { display: none !important; }`;
// rAF frame rate in the page over ms milliseconds (mean, and the share of frames over 40 ms)
const FPS = (ms) => `new Promise((res) => { const d = []; let p = performance.now(), t0 = p;
  const f = (t) => { d.push(t - p); p = t; if (t - t0 < ${ms}) requestAnimationFrame(f); else res({ fps: Math.round(1000 * d.length / (t - t0)), slow: Math.round(100 * d.filter((x) => x > 40).length / d.length) }); };
  requestAnimationFrame(f); })`;
const load1 = () => os.loadavg()[0].toFixed(2);

/* ---------------- look (no crash) ---------------- */
async function look() {
  const W = Number(opt('width', '1440')), H = Number(opt('height', '900'));
  const b = await openDashboard(W, H);
  const { cdp } = b;
  const scn = opt('scenario', 'highway'), secs = Number(opt('secs', '8'));
  if (['frontal', 'rear-end'].includes(scn)) throw new Error('look never runs a crash');
  await scenario(scn);
  if (opt('eval', '')) log('eval:', JSON.stringify(await evaluate(cdp, opt('eval'))));
  for (let i = 0; i < secs; i += 2) {
    const r = await evaluate(cdp, FPS(2000));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
    fs.writeFileSync(path.join(WORK, `look-${scn}-${String(i).padStart(2, '0')}.jpg`), Buffer.from(shot.data, 'base64'));
    log(`t+${i + 2} s: ${r.fps} fps in the page, ${r.slow} % of frames over 40 ms, shot ${await evaluate(cdp, 'window.__amber3d?.shot')}, load ${load1()}`);
  }
  if (flag('screencast')) {
    let n = 0;
    cdp.on('Page.screencastFrame', (p) => { n++; cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}); });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: CAST_W, maxHeight: Math.round(CAST_W * H / W), everyNthFrame: 1 });
    const r = await evaluate(cdp, FPS(4000));
    await cdp.send('Page.stopScreencast');
    log(`while screencasting: ${r.fps} fps in the page, ${r.slow} % over 40 ms, ${Math.round(n / 4)} screencast frames a second, load ${load1()}`);
  }
  await scenario('idle');
  await close(b);
}

/* ---------------- hero ---------------- */
// Hidden while filming: the slow-motion clock ("+N ms"), the scenario
// countdown ("Impact in N s") and the line under the clock while it says the
// page is waiting for the record. The rest of the page is untouched.
// In the 3D hall the clock and the countdown sit in the title card: taken out of the layout
// (not just made invisible), so the card closes up round the test's name.
const HERO_CSS = `.slowmo-clock, #scn-clock { display: none !important; } .skip, .slowmo-sub.capture-wait { visibility: hidden !important; }`;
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
  // only the hall's classes and the slow-motion block: the instrument card changes every frame
  const mo = new MutationObserver(check);
  mo.observe(hall, { attributes: true, attributeFilter: ['class'] });
  mo.observe(slow, { subtree: true, attributes: true, attributeFilter: ['hidden'], childList: true, characterData: true });
  return true;
})()`;

async function hero() {
  const W = 1440, H = 900;
  const b = await openDashboard(W, H);
  const { cdp } = b;
  await evaluate(cdp, `(() => { const s = document.createElement('style'); s.id = 'capture-hero-css'; s.textContent = ${JSON.stringify(HERO_CSS)}; document.head.append(s); return true; })()`);
  // The page scrolls the hall to the top of the window when a crash starts, if the shelf
  // would not fit under it otherwise (Hall.reveal): scroll there before filming, so the
  // whole take has one frame (hall and shelf) and reveal() has nothing to do.
  const scrollY = await evaluate(cdp, `(() => { const r = document.querySelector('.hall').getBoundingClientRect(), sh = document.querySelector('.shelf-scroll').getBoundingClientRect();
    const fits = sh.bottom - r.top + (r.top + scrollY) <= innerHeight; const top = fits ? 0 : Math.round(scrollY + r.top); scrollTo({ top, behavior: 'instant' }); return top; })()`);
  await sleep(1000);
  await evaluate(cdp, WATCH);

  const L = os.loadavg()[0];
  log(`host load ${L.toFixed(2)} (1 min)`);
  if (L >= 8 && !flag('ignore-load')) throw new Error('host load average is 8 or more: the VM would seal late; not crashing');
  // --dry: the highway only (no crash, no record), six seconds, to check the frame and the encode
  const DRY = flag('dry');
  log(DRY ? 'highway only (dry run)' : 'highway, then frontal');
  await scenario('highway');
  await sleep(5000);
  if (!DRY) {
    await scenario('frontal');
    await until(cdp, `/Impact in/.test(document.querySelector('#scn-clock').textContent)`, 'the frontal countdown', 10000, 50);
  }
  // the frame (window coordinates): the test hall and the shelf under it, as far as the window shows
  if (await evaluate(cdp, 'scrollY') !== scrollY) throw new Error('the page scrolled before filming');
  const clip = await rectOf(cdp, scrollY ? ['.hall', '.shelf-wrap'] : ['.masthead', '.hall', '.shelf-wrap'], 0);
  clip.y -= scrollY;
  clip.height = Math.min(clip.height + 20, H - clip.y);
  log('clip (CSS px)', JSON.stringify(clip));
  if (!DRY) await until(cdp, `(() => { const m = document.querySelector('#scn-clock').textContent.match(/Impact in ([0-9.]+)/); return m && Number(m[1]) <= ${LEAD_S}; })()`, 'the lead-in', 15000, 20);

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
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: CAST_W, maxHeight: Math.round(CAST_W * H / W), everyNthFrame: 1 });
  let landedAt = null, noteAt = null;
  for (;;) {
    await sleep(100);
    if (DRY) { const r = await evaluate(cdp, FPS(6000)); log(`dry run: ${r.fps} fps in the page, ${r.slow} % over 40 ms, ${n} frames in 6 s, load ${load1()}`); break; }
    const ev = await evaluate(cdp, 'window.__capture');
    const resinAt = ev.findIndex((e) => e.resin);
    if (landedAt == null && resinAt >= 0) landedAt = ev.slice(resinAt).find((e) => !e.resin && !e.camera)?.t ?? null;
    // the block drops after the resin is gone; the take ends once the note under the title
    // ("Record N sealed within the 100 ms deadline") has been up for a moment
    if (landedAt != null && !noteAt && await evaluate(cdp, `!document.querySelector('#hall-note').hidden`)) noteAt = Date.now();
    if (noteAt && Date.now() - noteAt > 700) break;
    if (landedAt != null && Date.now() - landedAt > 5000) break;
    if (Date.now() - t0 > 60000) throw new Error('no landing within 60 s');
  }
  await cdp.send('Page.stopScreencast');
  const tEnd = Date.now();
  const ev = await evaluate(cdp, 'window.__capture');
  // a still of the landed crash at full resolution
  const final = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, y: clip.y + scrollY, scale: 1 }, fromSurface: true });
  fs.writeFileSync(path.join(WORK, 'hero-final.png'), Buffer.from(final.data, 'base64'));
  fs.writeFileSync(path.join(WORK, 'events.json'), JSON.stringify({ t0, tEnd, ev }, null, 1));
  if (DRY) await scenario('idle');
  await close(b);
  if (flag('still') && !DRY) {
    // the README's crash-sealed-shelf is the take's last frame: the crushed car, the note
    // "Record N sealed within the 100 ms deadline" and both new blocks at the end of the
    // shelf, at 2x (a narrower window would push the newest block off the shelf's right edge)
    fs.mkdirSync(OUT, { recursive: true });
    const out = path.join(OUT, 'crash-sealed-shelf.jpg');
    const q = toJpg(path.join(WORK, 'hero-final.png'), out, clip.width * 2);
    log(`${path.relative(REPO, out)} ${q} ${(fs.statSync(out).size / 1000).toFixed(0)} KB`);
  }

  // waiting stretches [from, to), widened a little either side
  const waits = [];
  for (let i = 0; i < ev.length; i++) if (ev[i].w) waits.push([ev[i].t - 40, (ev[i + 1]?.t ?? tEnd) + 60]);
  fs.writeFileSync(path.join(WORK, 'frames.json'), JSON.stringify({ scrollY, t0, tEnd, landedAt, waits, frames }, null, 0));
  const kept = frameList();
  // crop the screencast (whole viewport at 2x) to the clip
  const sx = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width', '-of', 'csv=p=0', kept[0].f]).toString().trim();
  const k = Number(sx) / W;
  const crop = `crop=${Math.round(clip.width * k / 2) * 2}:${Math.round(clip.height * k / 2) * 2}:${Math.round(clip.x * k)}:${Math.round(clip.y * k)}`;
  fs.writeFileSync(path.join(WORK, 'crop.txt'), crop + '\n');
  encode();
}

/**
 * frames.json in WORK -> frames.txt (ffmpeg concat list): the frames from t0 to the end of the
 * take (or --tail seconds after the block started to drop), without the waiting stretches or a
 * scrolled frame. Each frame lasts until the next one; across a dropped stretch, one frame
 * period; the last one --hold seconds (default 1.3).
 */
function frameList() {
  const { scrollY, t0, tEnd, landedAt, waits, frames } = JSON.parse(fs.readFileSync(path.join(WORK, 'frames.json'), 'utf8'));
  const tStop = landedAt && opt('tail', '') ? landedAt + Number(opt('tail')) * 1000 : tEnd;
  const inWait = (t) => waits.some(([a, z]) => t >= a && t < z);
  const kept = frames.filter((f) => f.t >= t0 && f.t <= tStop && !inWait(f.t) && Math.abs(f.scrollY - scrollY) < 1);
  log(`${frames.length} frames, ${kept.length} kept, ${frames.length - kept.length} dropped (waiting for the record, scrolled, or past the tail)`);
  if (kept.length < 30) throw new Error('too few frames');
  // A stall in the page or the screencast (a missed second while the shelf's still renders, say)
  // would show as a freeze and then a jump: the frame holds, then dissolves into the next one
  // over a few frames (--smooth S: gaps longer than S seconds, default 0.15; 0 turns it off).
  const SMOOTH = Number(opt('smooth', '0.15'));
  const blendDir = path.join(WORK, 'blend');
  fs.rmSync(blendDir, { recursive: true, force: true });
  const list = [];   // [file, seconds]
  for (let i = 0; i < kept.length; i++) {
    const nx = kept[i + 1];
    let d = nx ? (nx.t - kept[i].t) / 1000 : Number(opt('hold', '1.3'));
    const acrossWait = nx && waits.some(([a, z]) => kept[i].t < z && nx.t >= a);
    if (acrossWait) d = 1 / 30;
    if (nx && !acrossWait && SMOOTH > 0 && d > SMOOTH) {
      const n = Math.max(2, Math.round(Math.min(0.4, d / 2) * 30));   // dissolve frames at 30 fps
      list.push([kept[i].f, d - n / 30]);
      fs.mkdirSync(blendDir, { recursive: true });
      for (let j = 1; j <= n; j++) {
        const f = path.join(blendDir, `b${String(i).padStart(5, '0')}-${j}.jpg`);
        execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', kept[i].f, '-i', nx.f, '-filter_complex',
          `[1][0]blend=all_mode=normal:all_opacity=${(j / (n + 1)).toFixed(3)}`, '-q:v', '2', f]);
        list.push([f, 1 / 30]);
      }
      log(`a ${d.toFixed(2)} s gap at frame ${i}: held, then a ${n}-frame dissolve`);
      continue;
    }
    list.push([kept[i].f, Math.max(0, d)]);
  }
  // A constant 30 fps image sequence (links into frames/ and blend/): output frame k shows the
  // newest frame at k/30 s. (ffmpeg's concat demuxer would round every frame time to 1/25 s.)
  const seq = path.join(WORK, 'seq');
  fs.rmSync(seq, { recursive: true, force: true });
  fs.mkdirSync(seq);
  const total = list.reduce((a, [, d]) => a + d, 0);
  let j = 0, at = 0;
  for (let k = 0; k < Math.round(total * 30); k++) {
    const t = k / 30 + 1e-6;
    while (j < list.length - 1 && at + list[j][1] <= t) { at += list[j][1]; j++; }
    fs.symlinkSync(list[j][0], path.join(seq, `s${String(k).padStart(5, '0')}.jpg`));
  }
  log(`${Math.round(total * 30)} frames at 30 fps, ${total.toFixed(2)} s`);
  return kept;
}

/** ffmpeg: seq/ and crop.txt in WORK -> hero-crash.mp4 and hero-crash.gif in OUT. */
function encode() {
  const input = ['-framerate', '30', '-i', path.join(WORK, 'seq', 's%05d.jpg')];
  const crop = fs.readFileSync(path.join(WORK, 'crop.txt'), 'utf8').trim();
  fs.mkdirSync(OUT, { recursive: true });
  const mp4 = path.join(OUT, 'hero-crash.mp4');
  const gif = path.join(OUT, 'hero-crash.gif');
  const ff = (a) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...a], { stdio: 'inherit' });
  // the screencast JPEGs are full-range BT.601: convert to limited-range BT.709 and tag it
  ff([...input,
    '-vf', `${crop},scale=1920:-2:flags=lanczos:in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', opt('crf', '22'), '-profile:v', 'high',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-movflags', '+faststart', '-an', mp4]);
  // the 3D hall moves the whole frame, so the GIF is smaller than the MP4 in every way: 680 px,
  // 10 fps, 96 colours keep a 15-20 s take under 8 MB
  ff([...input,
    '-vf', `${crop},fps=${opt('gif-fps', '10')},scale=${opt('gif-width', '680')}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${opt('gif-colors', '96')}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
    '-loop', '0', gif]);
  for (const f of [mp4, gif]) log(path.relative(REPO, f), `${(fs.statSync(f).size / 1e6).toFixed(2)} MB`);
}

/* ---------------- stills ---------------- */
const MAX_JPG = 400 * 1000;
const CJPEG = process.env.CJPEG || ['/opt/homebrew/bin/cjpeg', '/usr/local/bin/cjpeg'].find((f) => fs.existsSync(f));
function toJpg(png, out, width) {
  // libjpeg-turbo's cjpeg when there is one (it keeps a 2880 px frame under 400 KB at a far
  // better quality than ffmpeg's encoder): the highest -quality that fits
  if (CJPEG) {
    const ppm = out.replace(/\.jpg$/, '.tmp.ppm');
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', png, '-vf', `scale=${width}:-2:flags=lanczos`, '-c:v', 'ppm', '-f', 'image2', ppm]);
    try {
      for (const q of [90, 85, 80, 75, 70, 65, 60, 55]) {
        fs.writeFileSync(out, execFileSync(CJPEG, ['-quality', String(q), '-optimize', '-progressive', '-sample', '2x2', ppm], { maxBuffer: 64 << 20 }));
        if (fs.statSync(out).size <= MAX_JPG) return `cjpeg -quality ${q}`;
      }
    } finally { fs.rmSync(ppm, { force: true }); }
  }
  // else ffmpeg: the lowest -q:v (best quality) that fits in 400 KB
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
  log(`${path.relative(REPO, out)} ${Math.round(clip.width * 2)}x${Math.round(clip.height * 2)} ${q} ${(fs.statSync(out).size / 1000).toFixed(0)} KB`);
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
    // (hero --still takes this frame from the hero's own crash, with no second crash)
    if (os.loadavg()[0] >= 8 && !flag('ignore-load')) throw new Error('host load average is 8 or more: the VM would seal late; not crashing');
    await evaluate(cdp, 'scrollTo(0, 0); true');
    await scenario('highway');
    await sleep(4000);
    await scenario('frontal');
    await until(cdp, `document.querySelector('.hall').classList.contains('resin')`, 'the amber flood', 40000);
    await until(cdp, `!document.querySelector('.hall').classList.contains('resin') && !document.querySelector('.hall').classList.contains('camera')`, 'the landing', 40000);
    await sleep(4000);
    // the newest blocks are at the shelf's right end
    await evaluate(cdp, `(() => { const sc = document.querySelector('.shelf-scroll'); sc.scrollLeft = sc.scrollWidth; return true; })()`);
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
  if (mode === 'hero') await hero(); else if (mode === 'encode') { if (fs.existsSync(path.join(WORK, 'frames.json'))) frameList(); encode(); } else if (mode === 'look') await look(); else await stills();
  log('work files in', WORK);
} catch (e) {
  console.error('[capture] failed:', e.message);
  for (const p of open) try { p.kill(); } catch {}
  process.exit(1);
}
