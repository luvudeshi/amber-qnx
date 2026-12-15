#!/usr/bin/env node
/*
 * Amber - film dashboard scenes for the demo video (1920x1080, 30 fps).
 *
 * The companion of capture-hero.mjs (same tiny CDP client idea, no npm
 * packages): headless Chrome against a dashboard served on a private port,
 * the 3D hall's quality pinned (default 2) and its film grain off, every
 * compositor frame taken with Page.startScreencast and resampled to a constant
 * 30 fps. Each shot gives <out>/<id>.mp4 (H.264 CRF 16, yuv420p), <id>.json
 * (timestamped events in the output's own time) and <id>-sheet.jpg (12
 * frames tiled) for the editor.
 *
 * Licence 4.6(i): no timing number is filmed. In crash shots the slow-motion
 * clock and the scenario countdown are hidden and every frame taken while the
 * page waits for the sealed record is dropped (as in capture-hero); in the
 * investigation shot the stretch while the local model writes (its status
 * line counts seconds) is cut. The per-tick on time / late / missed row is
 * hidden: on an emulated VM its late count says nothing about the recorder.
 *
 * Usage:
 *   node tools/capture-scene.mjs <shot>[,<shot>...] [--url http://127.0.0.1:8650/] [--out DIR] [--work DIR]
 *        [--width 1440 --height 810 --scale 1.3333] [--quality 2]
 *   shots: look, intro-orbit, highway, hard-brake, frontal, rear-end, pothole, scorecard,
 *          tamper-wall, investigation, report
 *
 * SPDX-License-Identifier: Apache-2.0
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(`--${k}`);
const SHOTS = (args[0] || '').split(',').filter(Boolean);
const URL_ = new URL(opt('url', 'http://127.0.0.1:8650/'));
URL_.searchParams.set('debug', '1');
const OUT = path.resolve(opt('out', '.'));
const WORK = path.resolve(opt('work', fs.mkdtempSync(path.join(os.tmpdir(), 'amber-scene-'))));
const W = Number(opt('width', '1440')), H = Number(opt('height', '810')), DSF = Number(opt('scale', String(1920 / 1440)));
const QUALITY = Number(opt('quality', '2'));
const LOCK = opt('lock', '');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[scene ${new Date().toTimeString().slice(0, 8)}]`, ...a);
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

/* ---------------- Chrome + CDP ---------------- */
let chrome = null;
async function launch() {
  const profile = fs.mkdtempSync(path.join(WORK, 'profile-'));
  const p = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    `--window-size=${W},${H}`, `--force-device-scale-factor=${DSF}`, '--hide-scrollbars',
    '--no-first-run', '--no-default-browser-check', '--mute-audio', '--disable-extensions',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--force-color-profile=srgb', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  chrome = p;
  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('Chrome did not open its DevTools port')), 20000);
    p.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]); } });
    p.on('exit', (c) => rej(new Error(`Chrome exited (${c})`)));
  });
  const port = new URL(wsUrl).port;
  let page = null;
  for (let i = 0; i < 50 && !page; i++) {
    page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    if (!page) await sleep(100);
  }
  return { proc: p, profile, cdp: await connect(page.webSocketDebuggerUrl) };
}
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP connect failed')); });
  let id = 0;
  const pending = new Map(), waiters = [], handlers = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
    else if (m.method) {
      handlers.get(m.method)?.(m.params);
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].method === m.method) { waiters[i].res(m.params); waiters.splice(i, 1); }
    }
  };
  return {
    send: (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); }),
    once: (method) => new Promise((res) => waiters.push({ method, res })),
    on: (method, fn) => handlers.set(method, fn),
    close: () => ws.close(),
  };
}
let cdp;
async function ev(expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}
async function until(expr, what, ms = 30000, step = 200) {
  const t0 = Date.now();
  for (;;) { const v = await ev(expr); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`); await sleep(step); }
}
async function scenario(name) {
  const r = await fetch(new URL('/api/scenario', URL_), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  if (!r.ok) throw new Error(`POST /api/scenario ${name}: HTTP ${r.status}`);
}
const FILM_CSS = `.fps3d { display: none !important; } #c-ticks-wrap { display: none !important; }`;
// crash shots: no clocks, and the line under the hidden clock blanked while the page waits
const CRASH_CSS = `.slowmo-clock, #scn-clock { display: none !important; } .skip, .slowmo-sub.capture-wait { visibility: hidden !important; }`;
const WATCH = `(() => {
  const hall = document.querySelector('.hall'), slow = document.querySelector('#slowmo'), sub = document.querySelector('.slowmo-sub');
  const log = window.__capture = [];
  let last = null;
  const check = () => {
    const w = !slow.hidden && /waiting|completing/i.test(sub.textContent);
    sub.classList.toggle('capture-wait', w);
    const st = { w, resin: hall.classList.contains('resin'), camera: hall.classList.contains('camera'), note: !document.querySelector('#hall-note').hidden };
    const k = JSON.stringify(st);
    if (k !== last) { last = k; log.push({ t: Date.now(), ...st }); }
  };
  check();
  const mo = new MutationObserver(check);
  mo.observe(hall, { attributes: true, attributeFilter: ['class'] });
  mo.observe(slow, { subtree: true, attributes: true, attributeFilter: ['hidden'], childList: true, characterData: true });
  mo.observe(document.querySelector('#hall-note'), { attributes: true, attributeFilter: ['hidden'] });
  return true;
})()`;

async function openDashboard() {
  const b = await launch();
  cdp = b.cdp;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DSF, mobile: false });
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: URL_.href });
  await loaded;
  await until(`document.querySelector('#link')?.dataset.state === 'on'`, 'the vehicle link');
  await until(`!document.querySelector('.hall').classList.contains('nosignal')`, 'telemetry');
  await until(`document.querySelectorAll('#shelf .block').length > 0`, 'the records on the shelf');
  await ev('document.fonts.ready.then(() => true)');
  await addCss(FILM_CSS, 'film');
  await until(`(() => { const h = document.querySelector('.hall'); return h.classList.contains('three') && !h.classList.contains('loading3d') && !!window.__amber3d?.stage; })()`, 'the 3D hall', 60000, 250);
  const q = await ev(`(() => { const st = window.__amber3d.stage; const set = st.setQuality.bind(st); set(${QUALITY}); st.setQuality = () => false;
    st.lens.uniforms.uGrain.value = 0; return st.quality + ' on ' + st.gpu; })()`);
  log('3D hall, quality', q);
  await sleep(2000);
  return b;
}
const addCss = (css, id) => ev(`(() => { let s = document.getElementById('cap-${id}'); if (!s) { s = document.createElement('style'); s.id = 'cap-${id}'; document.head.append(s); } s.textContent = ${JSON.stringify(css)}; return true; })()`);
async function closeChrome(b) {
  try { await Promise.race([b.cdp.send('Browser.close'), sleep(3000)]); } catch {}
  b.cdp.close(); await sleep(500);
  try { b.proc.kill(); } catch {}
  fs.rmSync(b.profile, { recursive: true, force: true });
}

/* ---------------- recorder ---------------- */
class Take {
  constructor(id) {
    this.id = id; this.dir = path.join(WORK, id, 'frames');
    fs.rmSync(path.join(WORK, id), { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    this.frames = []; this.marks = []; this.cuts = []; this.n = 0; this.cutFrom = null;
  }
  async start() {
    cdp.on('Page.screencastFrame', (p) => {
      cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      this.push(p.data, Math.round((p.metadata.timestamp || Date.now() / 1000) * 1000));
    });
    this.t0 = Date.now();
    await this.still();   // a frame at t0 even if the page is static
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
    log(this.id, 'rolling');
  }
  push(b64, t) {
    const f = path.join(this.dir, `f${String(++this.n).padStart(5, '0')}.jpg`);
    fs.writeFileSync(f, Buffer.from(b64, 'base64'));
    this.frames.push({ f, t });
  }
  async still() { const s = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92 }); this.push(s.data, Date.now()); }
  mark(what) { this.marks.push({ t: Date.now(), what }); log(this.id, '+', ((Date.now() - this.t0) / 1000).toFixed(1), what); }
  cutStart() { this.cutFrom = Date.now(); }
  async cutEnd() { this.cuts.push([this.cutFrom, Date.now()]); this.cutFrom = null; await this.still(); }
  async stop() {
    await this.still();
    await cdp.send('Page.stopScreencast');
    cdp.on('Page.screencastFrame', () => {});
    this.tEnd = Date.now();
  }
  /** queued: the encodes run after Chrome has closed, niced, so they never load the host during a take */
  encode(waits = []) { pending.push(() => this.encodeNow(waits)); }
  /** waits: [from, to) intervals of real time to cut, besides the explicit cuts */
  encodeNow(waits = []) {
    fs.writeFileSync(path.join(WORK, this.id, 'take.json'), JSON.stringify({ id: this.id, t0: this.t0, tEnd: this.tEnd, frames: this.frames, marks: this.marks, cuts: this.cuts, info: this.info, waits }));
    const cuts = [...this.cuts, ...waits].sort((a, b) => a[0] - b[0]);
    const inCut = (t) => cuts.some(([a, z]) => t >= a && t < z);
    // output time of real time t: t - t0 minus the cut time before t
    const outT = (t) => (t - this.t0 - cuts.reduce((s, [a, z]) => s + Math.max(0, Math.min(t, z) - a) * (t > a), 0)) / 1000;
    const kept = this.frames.filter((f) => f.t >= this.t0 - 50 && f.t <= this.tEnd && !inCut(f.t)).sort((a, b) => a.t - b.t);
    const total = outT(this.tEnd);
    const seq = path.join(WORK, this.id, 'seq');
    fs.rmSync(seq, { recursive: true, force: true }); fs.mkdirSync(seq);
    let j = 0;
    const N = Math.round(total * 30);
    for (let k = 0; k < N; k++) {
      const t = k / 30 + 1e-6;
      while (j < kept.length - 1 && outT(kept[j + 1].t) <= t) j++;
      fs.symlinkSync(kept[j].f, path.join(seq, `s${String(k).padStart(5, '0')}.jpg`));
    }
    const mp4 = path.join(OUT, `${this.id}.mp4`);
    execFileSync('nice', ['-n', '15', FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-framerate', '30', '-i', path.join(seq, 's%05d.jpg'),
      '-vf', 'scale=1920:1080:flags=lanczos:in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', '-r', '30',
      '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-movflags', '+faststart', '-an', mp4], { stdio: ['ignore', 'inherit', 'inherit'] });
    const events = this.marks.filter((m) => !inCut(m.t)).map((m) => ({ t: +outT(m.t).toFixed(2), what: m.what }));
    for (const [a, z] of cuts) events.push({ t: +outT(a).toFixed(2), what: 'cut here (frames removed)' });
    events.sort((a, b) => a.t - b.t);
    const meta = { file: mp4, duration_s: +(N / 30).toFixed(2), fps: 30, size: '1920x1080', frames_captured: this.frames.length, frames_kept: kept.length, events, ...this.info };
    fs.writeFileSync(path.join(OUT, `${this.id}.json`), JSON.stringify(meta, null, 1));
    const sheet = path.join(OUT, `${this.id}-sheet.jpg`);
    execFileSync('nice', ['-n', '15', FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', mp4,
      '-vf', `fps=${(12 / total).toFixed(5)},scale=480:-2,tile=4x3:padding=4`,
      '-frames:v', '1', '-q:v', '3', sheet], { stdio: ['ignore', 'inherit', 'inherit'] });
    log(this.id, `${mp4} ${meta.duration_s} s, ${kept.length}/${this.frames.length} frames kept, ${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB`);
    return meta;
  }
}

/* ---------------- helpers ---------------- */
const scrollTo = (y) => ev(`(scrollTo({ top: ${y}, behavior: 'instant' }), true)`);
const topOf = (sel, off = 0) => ev(`Math.max(0, Math.round(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().top + scrollY - ${off}))`);
/** smooth scroll from the current position to y over ms (eased) */
const glide = (y, ms) => ev(`new Promise((res) => { const y0 = scrollY, t0 = performance.now();
  const f = (t) => { const u = Math.min(1, (t - t0) / ${ms}); const e = u < .5 ? 2*u*u : 1 - (-2*u + 2) ** 2 / 2; scrollTo(0, y0 + (${y} - y0) * e); u < 1 ? requestAnimationFrame(f) : res(true); };
  requestAnimationFrame(f); })`);
// the page reveals the hall (scrolls it to the top) at a crash if the shelf would not fit under it
const hallTop = () => ev(`(() => { const r = document.querySelector('.hall').getBoundingClientRect(), sh = document.querySelector('.shelf-scroll').getBoundingClientRect();
  return sh.bottom - r.top <= innerHeight ? 0 : Math.round(scrollY + r.top); })()`);
async function telem() {
  const r = await fetch(new URL('/events', URL_));
  const rd = r.body.getReader(); let buf = '';
  for (;;) {
    const { value, done } = await rd.read(); if (done) break;
    buf += new TextDecoder().decode(value);
    const m = buf.match(/data: (\{"type":"tel".*\})\n/);
    if (m) { rd.cancel(); return JSON.parse(m[1]); }
  }
}
async function preCrash(what) {
  if (LOCK) fs.writeFileSync(LOCK, `capture-scene ${what} ${new Date().toISOString()}\n`);
  for (let i = 0; ; i++) {
    const l = os.loadavg()[0];
    if (l < 6) break;
    if (i > 30) throw new Error(`host load ${l.toFixed(2)} stays at 6 or more`);
    log(`load ${l.toFixed(2)}: waiting`); await sleep(20000);
  }
  const a = (await telem()).rec; await sleep(3000); const b = (await telem()).rec;
  const late = b.ticks_late - a.ticks_late, tot = b.ticks_total - a.ticks_total;
  log(`pre-crash: load ${os.loadavg()[0].toFixed(2)}, ticks late ${late}/${tot} in 3 s; recorder on_time ${b.on_time} late ${b.late} failed ${b.failed} last_seq ${b.last_seq}`);
  if (late > tot * 0.2) throw new Error('the recorder is running late right now: not crashing');
  return b;
}
async function postCrash(before) {
  await sleep(1500);
  const r = (await telem()).rec;
  const res = { events: r.events - before.events, on_time: r.on_time - before.on_time, late: r.late - before.late, failed: r.failed - before.failed, last_seq: r.last_seq };
  log('post-crash verdict counters:', JSON.stringify(res));
  return res;
}
const waits = (evs, tEnd) => { const w = []; for (let i = 0; i < evs.length; i++) if (evs[i].w) w.push([evs[i].t - 60, (evs[i + 1]?.t ?? tEnd) + 80]); return w; };
const hallState = async (take) => {
  const e = await ev('window.__capture'); const tEnd = take.tEnd;
  // marks from the hall's state changes
  for (let i = 0; i < e.length; i++) {
    const p = e[i - 1] || {}, c = e[i];
    if (c.camera && !p.camera) take.marks.push({ t: c.t, what: 'cut to the high-speed camera (slow-motion replay starts)' });
    if (c.w && !p.w) take.marks.push({ t: c.t, what: 'waiting for the record (cut)' });
    if (!c.w && p.w) take.marks.push({ t: c.t, what: 'record arrived, replay continues' });
    if (c.resin && !p.resin) take.marks.push({ t: c.t, what: 'amber flood starts' });
    if (!c.resin && p.resin) take.marks.push({ t: c.t, what: 'amber ends, block drops to the shelf' });
    if (c.note && !p.note) take.marks.push({ t: c.t, what: 'hall note appears (sealed within the deadline)' });
  }
  return waits(e, tEnd);
};

/* ---------------- shots ---------------- */
const shots = {
  async look() {
    await scrollTo(0); await sleep(800);
    const ys = [0, await hallTop(), await topOf('.bench', 10), await topOf('#powercut', 10), await topOf('.tamper', 10)];
    for (const y of ys) {
      await scrollTo(y); await sleep(900);
      const s = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
      fs.writeFileSync(path.join(OUT, `look-${y}.jpg`), Buffer.from(s.data, 'base64'));
      log('look', y);
    }
    log('page height', await ev('document.documentElement.scrollHeight'));
  },

  async 'intro-orbit'() {
    await scenario('idle'); await scrollTo(0); await sleep(4000);
    const t = new Take('intro-orbit');
    await t.start(); t.mark('parked car, orbit camera, dashboard header with the connection light');
    await sleep(16000);
    t.mark('glide down to the shelf'); await glide(await hallTop(), 2500); await sleep(3000);
    t.mark('glide back to the top'); await glide(0, 2500); await sleep(4000);
    await t.stop();
    t.info = { link: await ev(`document.querySelector('#link').textContent`), plat: await ev(`document.querySelector('#plat').textContent`) };
    t.encode();
  },

  async highway() {
    await scrollTo(await hallTop()); await sleep(500);
    const t = new Take('highway');
    await t.start(); t.mark('highway sent'); await scenario('highway');
    await sleep(26000);
    t.mark('glide down to the live traces and recorder counters');
    await glide(await topOf('.bench', 10), 2500); await sleep(9000);
    t.info = { counters: await ev(`[...document.querySelectorAll('.counters dt')].map((d) => d.textContent + ': ' + d.nextElementSibling.textContent)`),
      rec_health: await ev(`document.querySelector('#rec-health').textContent`) };
    t.mark('glide back to the hall'); await glide(await hallTop(), 2500); await sleep(3000);
    await t.stop(); t.encode();
  },

  async 'hard-brake'() {
    const blocks = await ev(`document.querySelectorAll('#shelf .block').length`);
    await scrollTo(await hallTop()); await sleep(500);
    const t = new Take('hard-brake');
    await t.start(); t.mark('hard-brake sent'); await scenario('hard-brake');
    await sleep(17000);
    t.mark('car stopped; shelf unchanged');
    await ev(`(() => { const sc = document.querySelector('.shelf-scroll'); sc.scrollTo({ left: sc.scrollWidth, behavior: 'smooth' }); return true; })()`);
    await sleep(4000);
    await t.stop();
    const after = await ev(`document.querySelectorAll('#shelf .block').length`);
    t.info = { shelf_blocks_before: blocks, shelf_blocks_after: after, shelf_sum: await ev(`document.querySelector('#shelf-sum').textContent`) };
    t.encode();
  },

  async pothole() {
    await scrollTo(await hallTop()); await sleep(500);
    const t = new Take('hall-dynamics-extra');
    await t.start(); t.mark('pothole sent'); await scenario('pothole');
    await sleep(22000);
    await t.stop(); t.encode();
  },

  async frontal() { await crash('frontal', 'frontal'); },
  async 'rear-end'() { await crash('rear-end', 'rear-end'); },

  async scorecard() {
    const t = new Take('scorecard');
    await scrollTo(await topOf('#powercut', 20)); await sleep(1500);
    await t.start(); t.mark('power-cut panel');
    await sleep(6000);
    const bottom = await ev(`Math.round(document.querySelector('#powercut').getBoundingClientRect().bottom + scrollY - innerHeight + 20)`);
    const top = await topOf('#powercut', 20);
    if (bottom > top) { t.mark('glide down the panel'); await glide(bottom, 4000); await sleep(5000); }
    await t.stop();
    t.info = { panel_text: await ev(`document.querySelector('#powercut').innerText`) };
    t.encode();
  },

  async 'tamper-wall'() {
    const t = new Take('tamper-wall');
    await scrollTo(await topOf('.tamper', 20)); await sleep(1500);
    await t.start(); t.mark('tamper wall: every tile Denied');
    await sleep(7000);
    const bottom = await ev(`Math.round(document.querySelector('#tamper-tiles').getBoundingClientRect().bottom + scrollY - innerHeight + 30)`);
    const top = await topOf('.tamper', 20);
    if (bottom > top) { t.mark('glide down the tiles'); await glide(bottom, 4000); await sleep(6000); }
    t.mark('live counter keeps going'); await sleep(4000);
    await t.stop();
    t.info = { sum: await ev(`document.querySelector('#tamper-sum').innerText`), tiles: await ev(`[...document.querySelectorAll('#tamper-tiles > li')].map((l) => l.innerText.replace(/\\n+/g, ' | '))`) };
    t.encode();
  },

  async investigation() {
    // the newest full (locked) record
    await scrollTo(await hallTop()); await sleep(600);
    const SEQ = opt('seq', '');
    await ev(`(() => { const bs = [...document.querySelectorAll('#shelf .block')];
      const full = bs.filter((b) => b.dataset.phase === 'full' && (!${JSON.stringify(SEQ)} || b.dataset.seq === ${JSON.stringify(SEQ)}));
      const b = (full.length ? full : bs).at(-1); b.id = 'cap-pick';
      const sc = document.querySelector('.shelf-scroll'), r = b.getBoundingClientRect(), rs = sc.getBoundingClientRect();
      sc.scrollLeft += r.left + r.width / 2 - (rs.left + rs.width * 0.62); return true; })()`);
    await sleep(800);
    const pick = await ev(`(() => { const b = document.getElementById('cap-pick'); const r = b.getBoundingClientRect();
      return { id: b.id, label: b.getAttribute('aria-label') || b.textContent, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    log('picking', JSON.stringify(pick));
    const t = new Take(opt('inv-id', 'investigation'));
    await t.start(); t.mark('shelf with the newest locked record');
    await sleep(2000);
    await mouse(pick.x, pick.y); await sleep(1200);
    t.mark('click the record'); await click(pick.x, pick.y);
    await until(`!document.querySelector('#inv').hidden`, 'the investigation sheet', 10000);
    await sleep(600);
    t.mark('glide to the investigation sheet (verified signature and chain)');
    await glide(await topOf('#inv', 16), 2200); await sleep(5000);
    t.mark('glide to the reconstruction panel');
    await glide(await topOf('#inv .ai', 16), 2200); await sleep(2500);
    const btn = await ev(`(() => { const r = document.querySelector('#ai-run').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouse(btn.x, btn.y); await sleep(900);
    t.mark('click Reconstruct with AI');
    t.cutStart();   // from the click: the status line that follows counts seconds
    await click(btn.x, btn.y);
    await until(`(() => { const o = document.querySelector('#ai-out'); const b = document.querySelector('#ai-run');
      return o.textContent.trim().length > 40 && !b.disabled && !o.querySelector('.ai-status:not(.bad)'); })()`, 'the AI reconstruction', 300000, 500);
    await sleep(400);
    await t.cutEnd();
    t.mark('reconstruction shown (the model wait is cut)');
    const info = await ev(`(() => { const o = document.querySelector('#ai-out');
      return { meta: o.querySelector('.narr-meta')?.innerText, rejected: [...o.querySelectorAll('.rejected s')].map((s) => s.textContent),
        rejected_head: o.querySelector('.rejected h4')?.textContent, sentences: o.querySelector('.narr')?.innerText }; })()`);
    log('reconstruction:', JSON.stringify(info));
    await sleep(3500);
    // hover a citation tag
    const chip = await ev(`(() => { const c = [...document.querySelectorAll('#ai-out .cite')][1] || document.querySelector('#ai-out .cite'); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: c.textContent }; })()`);
    if (chip) {
      t.mark(`hover citation tag ${chip.id}`); await mouse(chip.x, chip.y, 12); await sleep(4500);
      const chip2 = await ev(`(() => { const c = [...document.querySelectorAll('#ai-out .cite')][3]; if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: c.textContent }; })()`);
      if (chip2) { t.mark(`hover citation tag ${chip2.id}`); await mouse(chip2.x, chip2.y, 12); await sleep(3500); }
      await mouse(W - 30, chip.y + 200, 10);
    }
    const rej = await ev(`(() => { const e = document.querySelector('#ai-out .rejected'); if (!e) return null; const r = e.getBoundingClientRect(); return { top: r.top + scrollY, bottom: r.bottom + scrollY }; })()`);
    if (rej && rej.bottom > (await ev('scrollY')) + H - 10) { t.mark('glide to the checker list'); await glide(Math.round(rej.bottom - H + 40), 2000); }
    t.mark(info.rejected.length ? 'struck sentence visible (Removed by the checker)' : 'checker removed nothing');
    await sleep(5000);
    await t.stop();
    t.info = { picked: pick.label, reconstruction: info };
    t.encode();
    fs.writeFileSync(path.join(WORK, 'inv-pick.json'), JSON.stringify(pick));
  },

  async report() {
    const href = await ev(`document.querySelector('#inv-report')?.href`);
    if (!href || !(await ev(`!document.querySelector('#inv').hidden`))) throw new Error('open a record first (run investigation before report)');
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: href });
    await loaded; await sleep(4000);
    await addCss(FILM_CSS, 'film');
    const t = new Take('report');
    await t.start(); t.mark('printable EDR report');
    await sleep(4000);
    const max = await ev(`document.documentElement.scrollHeight - innerHeight`);
    if (max > 0) { t.mark('glide down the report'); await glide(Math.min(max, 1400), 6000); await sleep(2500); }
    await t.stop();
    t.info = { url: href };
    t.encode();
  },
};

async function mouse(x, y, steps = 18) {
  const from = shots._m || { x: W - 40, y: H - 40 };
  for (let i = 1; i <= steps; i++) {
    const u = i / steps, e = u < .5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e });
    await sleep(25);
  }
  shots._m = { x, y };
}
async function click(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await sleep(60);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function crash(name, id) {
  const lead = name === 'frontal' ? 'highway' : 'idle';
  await addCss(CRASH_CSS, 'crash');
  const before = await preCrash(id);
  const blocks0 = await ev(`document.querySelectorAll('#shelf .block').length`);
  await scrollTo(await hallTop()); await sleep(600);
  if (lead === 'highway') { await scenario('highway'); await sleep(6000); }
  await ev(WATCH);
  const t = new Take(id);
  await t.start(); t.mark(`${name} sent`); await scenario(name);
  // until the note under the title is up, then the shelf
  let landed = null, noteAt = null;
  const t0 = Date.now();
  for (;;) {
    await sleep(150);
    const e = await ev('window.__capture');
    const ri = e.findIndex((x) => x.resin);
    if (landed == null && ri >= 0) landed = e.slice(ri).find((x) => !x.resin && !x.camera)?.t ?? null;
    if (landed != null && !noteAt && e.some((x) => x.note)) noteAt = Date.now();
    if (noteAt && Date.now() - noteAt > 4500) break;
    if (landed != null && Date.now() - landed > 9000) break;
    if (Date.now() - t0 > 90000) throw new Error('no landing within 90 s');
  }
  t.mark('shelf: scroll to the newest blocks');
  await ev(`(() => { const sc = document.querySelector('.shelf-scroll'); sc.scrollTo({ left: sc.scrollWidth, behavior: 'smooth' }); return true; })()`);
  await sleep(2500);
  // a closer look at the shelf: glide down so the shelf sits mid-frame
  const shelfY = await ev(`Math.max(0, Math.round(document.querySelector('.shelf-wrap').getBoundingClientRect().top + scrollY - innerHeight * 0.45))`);
  t.mark('glide down to the shelf (new locked record block)');
  await glide(shelfY, 2000); await sleep(4500);
  await t.stop();
  const w = await hallState(t);
  const note = await ev(`document.querySelector('#hall-note').innerText`);
  const verdict = await postCrash(before);
  const blocks = await ev(`[...document.querySelectorAll('#shelf .block')].slice(-2).map((b) => b.getAttribute('aria-label') || b.textContent)`);
  t.info = { hall_note: note, verdict_counters: verdict, shelf_blocks_before: blocks0, shelf_blocks_after: await ev(`document.querySelectorAll('#shelf .block').length`), newest_blocks: blocks,
    dv_card: await ev(`(document.querySelector('.hall .phys, .hall .crash-card, .hall [class*=card]')?.innerText || '').slice(0, 400)`) };
  t.encode(w);
  await scrollTo(await hallTop());
  if (!(verdict.on_time >= 1 && verdict.late === 0 && verdict.failed === 0)) throw new Error(`seal not on time: ${JSON.stringify(verdict)}`);
}

const pending = [];
let b = null;
if (SHOTS[0] === 'reencode') {
  // node tools/capture-scene.mjs reencode --take ID [--cut-from-mark TEXT]: encode a take again from WORK/ID/take.json
  const st = JSON.parse(fs.readFileSync(path.join(WORK, opt('take'), 'take.json'), 'utf8'));
  const t = Object.assign(Object.create(Take.prototype), st);
  const m = opt('cut-from-mark', '');
  if (m) { const mk = t.marks.find((x) => x.what.includes(m)); if (!mk) throw new Error('no such mark'); t.cuts = t.cuts.map(([a, z]) => (a >= mk.t - 2000 && a <= z ? [mk.t, z] : [a, z])); }
  t.encodeNow(st.waits || []);
  process.exit(0);
}
try {
  b = await openDashboard();
  for (const s of SHOTS) {
    if (!shots[s]) throw new Error(`unknown shot ${s}`);
    log('shot', s, 'load', os.loadavg()[0].toFixed(2));
    await shots[s]();
  }
} catch (e) {
  console.error('[scene] failed:', e.stack || e.message);
  process.exitCode = 1;
} finally {
  if (b) await closeChrome(b);
  else if (chrome) try { chrome.kill(); } catch {}
  b = null;
  for (const job of pending) { try { job(); } catch (e) { console.error('[scene] encode failed:', e.message); process.exitCode = 1; } }
  if (LOCK) fs.rmSync(LOCK, { force: true });
}
