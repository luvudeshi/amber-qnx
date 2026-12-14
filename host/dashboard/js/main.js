/* Amber dashboard: telemetry, recorder state and the wiring between the
 * test hall, the live traces, the shelf and the investigation.
 * SPDX-License-Identifier: Apache-2.0 */
import { $, h, signed, minus, reducedMotion } from './util.js';
import { Hall, PLAN, recordSpeed } from './hall.js';
import { LineChart, ChartGroup, runs, fillTable } from './chart.js';
import { Shelf, Investigation, keepThumb, crashFor, setStillRenderer } from './shelf.js';
import { pickRecord, recordKey, tickCounts } from './records.js';
import { Report } from './report.js';
import { Tamper } from './security.js';
import { Scorecard } from './scorecard.js';

const NAMES = {
  idle: 'Parked', highway: 'Highway drive', 'hard-brake': 'Emergency stop', pothole: 'Pothole',
  'rear-end': 'Rear-end crash', frontal: 'Frontal crash',
};
const CRASHES = new Set(['frontal', 'rear-end']);
const EVENT_AT = { 'hard-brake': [6.0, 'Emergency stop in'], pothole: [6.0, 'Pothole in'] };

/* Sealing verdicts for records sealed while this page watched (from the recorder's counters). */
const verdicts = new Map();
// stored as codes so the wording (and the deadline it names) can change without stale text
const VERDICT = { on: 'Sealed within the 100 ms deadline', late: 'Sealed, but after the 100 ms deadline' };
// keyed by seq and time zero: a fresh evidence disk starts again at record 1
const verdictKey = (r) => `${r.seq}:${r.time_zero_ms}`;
try { for (const [k, v] of JSON.parse(sessionStorage.getItem('amber-verdicts-v2') || '[]')) if (VERDICT[v]) verdicts.set(k, v); } catch {}
const verdictText = (r) => VERDICT[verdicts.get(verdictKey(r))] || null;
function keepVerdict(r, text) {
  verdicts.set(verdictKey(r), text);
  try { sessionStorage.setItem('amber-verdicts-v2', JSON.stringify([...verdicts])); } catch {}
}

/* The test hall: the 3D hall when WebGL2 works (and ?view=2d isn't asked for),
 * else the 2D one. The 3D hall draws the 2D picture until its assets are in. */
function want3d() {
  if (new URLSearchParams(location.search).get('view') === '2d') return false;
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
}
async function makeHall() {
  if (want3d()) {
    try {
      const { Hall3D } = await import('./hall3d/index.js');
      return new Hall3D($('hall'));
    } catch (e) { console.warn('3D hall unavailable, using the 2D hall.', e); }
  }
  return new Hall($('hall'));
}
const hall = await makeHall();
// records sealed before this page opened get a still from the same 3D hall (2D hall: its own drawing)
// (posed from the crash's newest file: both phases share one still)
if (hall.stillFor) setStillRenderer((rec, deliver) => hall.stillFor(crashFor(shelf.records || [], rec.seq) || rec, deliver));
const inv = new Investigation();
const report = new Report(inv);
const say = (t) => { $('sr-status').textContent = t; };
const shelf = new Shelf({
  verdict: verdictText,
  onSelect: (r, user) => {
    inv.show(r, verdictText(r));
    report.show(r);
    if (user) {
      say(`Record ${r.seq} opened. ${r.ok ? 'Signature and hash chain verified.' : `Failed verification: ${r.status}.`}`);
      $('inv').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    }
  },
});
new Tamper();
new Scorecard();
if (reducedMotion()) document.documentElement.classList.add('reduced');

/* ---------------- small helpers ---------------- */
const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
let noteTimer = null;
function note(title, text, cls = '', ms = 7000) {
  const n = $('hall-note');
  clearTimeout(noteTimer);
  n.className = `hall-note ${cls}`;
  n.replaceChildren(h('b', { text: title }), text);
  n.hidden = false;
  if (ms) noteTimer = setTimeout(() => { n.hidden = true; }, ms);
}
const clearNote = () => { clearTimeout(noteTimer); $('hall-note').hidden = true; };

/* ---------------- live traces ---------------- */
const HIST = 200;
const H = { v: [], ax: [], brake: [] };
const liveSpeed = new LineChart(document.querySelector('[data-chart="live-speed"]'), {
  title: 'Speed, km/h', name: 'Speed', color: '#2F5BD3', fmt: (v) => `${v.toFixed(0)} km/h`, showX: false, surface: '#DCDDD8',
  y: (ys) => [0, Math.max(120, Math.ceil(Math.max(...ys, 0) / 20) * 20)],
});
const liveAx = new LineChart(document.querySelector('[data-chart="live-ax"]'), {
  title: 'Acceleration along the car, g', name: 'Acceleration', color: '#A23B72', fmt: (v) => `${signed(v, 2)} g`, surface: '#DCDDD8',
  y: (ys) => { const lo = Math.min(...ys, 0); return lo < -1.6 ? [Math.floor(lo / 5) * 5, 2] : [-1.2, 0.4]; },
  xTicks: [[-10, '−10 s'], [-8, '−8'], [-6, '−6'], [-4, '−4'], [-2, '−2'], [0, 'now']],
  xTicksNarrow: [[-10, '−10 s'], [-5, '−5'], [0, 'now']],
});
const liveGroup = new ChartGroup([liveSpeed, liveAx], { fmtX: (x) => (x === 0 ? 'Now' : `${minus(x.toFixed(2))} s`) });
liveGroup.extras = (x) => { const i = liveSpeed.nearest(x); return [H.brake[i] ? 'Brake on' : 'Brake off']; };
let liveDirty = false;
function drawLive() {
  const n = H.v.length;
  const xs = H.v.map((_, i) => -(n - 1 - i) / 20);
  const bands = runs(xs, H.brake, 0.05);
  liveSpeed.set({ xs, ys: H.v, bands, x: [-10, 0] });
  liveAx.set({ xs, ys: H.ax, bands, x: [-10, 0] });
  if (liveGroup.hover != null) liveGroup.redraw();
}
setInterval(() => { if (liveDirty && !document.hidden) { liveDirty = false; drawLive(); } }, 100);
setInterval(() => {
  const d = $('live-table');
  // never rebuild the table under a reader who is inside it
  if (!d.open || !H.v.length || d.contains(document.activeElement) && document.activeElement !== d.querySelector('summary')) return;
  const n = H.v.length, rows = [];
  for (let s = 0; s < 10; s++) {
    const i = n - 1 - s * 20;
    if (i < 0) break;
    rows.push([s ? `−${s}` : 'Now', H.v[i].toFixed(1), signed(H.ax[i], 2), H.brake[i] ? 'On' : 'Off']);
  }
  fillTable(d, ['Seconds ago', 'Speed, km/h', 'Acceleration, g', 'Brake'], rows);
}, 1000);
window.addEventListener('resize', () => drawLive());

/* ---------------- telemetry ---------------- */
let scn = null, startT = null, restart = null;
let st = {};                          // per-scenario run state
let lastSeq = null, lastHb = null, hbAt = 0, linkUp = false, target = '';
let shownState = 1, stateHoldUntil = 0;
let telAt = 0, signal = false;
const buttons = [...document.querySelectorAll('.tests button')];

function onTel(m) {
  telAt = performance.now();
  setSignal(true);
  // which scenario run is this, and how far into it are we?
  // a restart shows up as the first frame of the new run (a crashed car is reset)
  if (restart && m.scn === restart && !m.crashed) { scn = m.scn; startT = m.t - 25; restart = null; newRun(m, true); }
  else if (m.scn !== scn) { const fresh = scn !== null; scn = m.scn; startT = fresh ? m.t - 25 : null; newRun(m, fresh); }
  const tau = startT != null ? (m.t - startT) / 1000 : null;
  hall.update(m, tau);
  st.maxV = Math.max(st.maxV || 0, m.v);

  // crash: the recorder starts capturing (or the car reports the impact)
  const r = m.rec;
  if ((r.state === 2 || (m.crashed && st.fresh && tau > 2)) && !st.crashed) {
    st.crashed = true;
    clearNote();
    hall.crash();
  }
  if (m.crashed && !st.crashed) {               // page opened after the crash: show its aftermath
    st.crashed = true;
    hall.contact = true;
    hall.crumple = m.scn === 'frontal' ? 0.9 : 0.5;
    hall.lurch = 1;
    hall.aftermath?.(m.scn, latestCrash);       // the 3D hall: the wreck at rest, from the newest sealed record
  }
  // the speed when the scripted event happens (the pothole is met at a lower speed than the run starts at)
  const ev = EVENT_AT[m.scn];
  if (ev && tau != null && tau >= ev[0] && st.vEvent == null) st.vEvent = m.v;
  // the emergency stop is "from" the speed on the last frame before the brake came on
  if (m.scn === 'hard-brake' && tau != null && st.vBrake == null) { if (m.brake) st.vBrake = st.vPrev ?? m.v; else st.vPrev = m.v; }
  // not a crash: the point of the test
  if (tau != null && !st.noted && r.events === st.events) {
    if (m.scn === 'hard-brake' && tau >= 7.8) {
      st.noted = true;
      note('Not a crash: no record', `Emergency stop from ${Math.round(st.vBrake ?? st.vEvent ?? m.v)} km/h. The recorder saw hard braking, not an impact, so it kept nothing.`, '', 9000);
    } else if (m.scn === 'pothole' && tau >= 6.5) {
      st.noted = true;
      note('Not a crash: no record', `A pothole jolt at ${Math.round(st.vEvent ?? m.v)} km/h. A short, sharp jolt isn’t a crash, so the recorder kept nothing.`, '', 9000);
    }
  }

  // records
  if (lastSeq === null) lastSeq = r.last_seq;
  else if (r.last_seq !== lastSeq) {
    lastSeq = r.last_seq;
    loadRecords({ fresh: r.last_seq });
  }

  readout(m, tau);
  recorder(r, m);
  setText($('plat'), m.plat === 'QNX' ? 'Running on QNX 8.0' : 'Running on this computer');
  $('plat').hidden = false;
  H.v.push(m.v); H.ax.push(m.ax); H.brake.push(m.brake);
  if (H.v.length > HIST) { H.v.shift(); H.ax.shift(); H.brake.shift(); }
  liveDirty = true;
}

/** The newest sealed crash on the shelf (both phases merged), or null while the records load. */
function latestCrash() {
  const rs = shelf.records || [];
  if (!rs.length) return null;
  return crashFor(rs, Math.max(...rs.map((r) => r.seq)));
}

function newRun(m, fresh) {
  // the recorder's counters at the start of the run: the crash's seal shows up as their change
  // (the trigger seal can land before the first "capturing" frame arrives)
  st = { fresh, events: m.rec.events, maxV: m.v, crashed: false, noted: false, onTime: m.rec.on_time, late: m.rec.late, failed: m.rec.failed };
  hall.scenario(m.scn, fresh);
  clearNote();
  buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === m.scn)));
  setText($('scn-name'), NAMES[m.scn] || m.scn);
}

function clock(m, tau) {
  if (m.crashed) return 'Crashed. The car has stopped.';
  if (tau == null || m.scn === 'idle') return '';
  const plan = PLAN[m.scn];
  if (CRASHES.has(m.scn) && tau < plan.impact) return `Impact in ${(plan.impact - tau).toFixed(1)} s`;
  const ev = EVENT_AT[m.scn];
  if (ev && tau < ev[0]) return `${ev[1]} ${(ev[0] - tau).toFixed(1)} s`;
  return `${tau.toFixed(1)} s into the test`;
}

function readout(m, tau) {
  const s = hall.seq;
  if (s) {
    // during the camera the speed is the record's own speed at time zero, once it has arrived
    const v = recordSpeed(s.rec);
    if (v != null) { setText($('speed'), v.toFixed(1)); setText($('speed-unit'), 'km/h at impact'); }
  } else {
    setText($('speed'), Math.round(m.v).toString());
    setText($('speed-unit'), 'km/h');
    setText($('ax'), `${signed(m.ax, 2)} g`);
    setText($('ax-lbl'), m.ax < -0.05 ? 'braking' : 'along the car');
  }
  setText($('ay'), `${signed(m.ay, 2)} g`);
  setText($('steer'), `${minus(String(Math.round(m.steer) || 0))}°`);
  lamp('l-brake', m.brake ? 'Brake on' : 'Brake off', m.brake ? 'on' : '');
  lamp('l-abs', m.abs ? 'ABS active' : 'ABS idle', m.abs ? 'on abs' : 'abs');
  lamp('l-belt', m.belt ? 'Belt buckled' : 'Belt unbuckled', m.belt ? '' : 'warn');
  setText($('scn-clock'), clock(m, tau));
}
function lamp(id, text, cls) {
  const el = $(id);
  setText(el, text);
  if (el.className !== cls) el.className = cls;
}

function recorder(r, m) {
  const now = performance.now();
  if (r.hb !== lastHb) { lastHb = r.hb; hbAt = now; }
  const alive = now - hbAt < 1200;
  let state = alive ? r.state : 0;
  // during the slowed replay the instrument follows the camera clock
  if (hall.seq && (hall.seq.phase === 'impact' || hall.seq.phase === 'wait')) state = (hall.seq.ms || 0) >= 250 ? 3 : 2;
  if (state >= 2) { shownState = Math.max(state, now < stateHoldUntil ? shownState : 0); stateHoldUntil = now + 700; }
  else if (now >= stateHoldUntil) shownState = state;
  const track = $('rec-track');
  track.classList.toggle('down', !alive);
  for (const li of track.children) {
    const k = Number(li.dataset.st);
    li.classList.toggle('cur', alive && k === shownState);
    li.classList.toggle('done', alive && k < shownState);
  }
  setText($('c-events'), String(r.events));
  setText($('c-ontime'), String(r.on_time));
  const lf = r.late + r.failed;
  setText($('c-late'), String(lf));
  $('c-late').className = lf ? 'bad' : '';
  setText($('c-seen'), r.seen.toLocaleString('en-US'));
  // per-tick deadline accounting (counts only), late and missed apart as in
  // the README: late = ready but not on the CPU within one period; missed =
  // still busy with its own work (normally a commit) when the tick came
  const tk = tickCounts(r);
  $('c-ticks-wrap').hidden = !tk;
  if (tk) {
    const n = (v) => (Number.isFinite(v) ? v : 0);
    const late = n(r.ticks_late), missed = n(r.ticks_missed);
    const fmtN = (v) => v.toLocaleString('en-US');
    setText($('c-ticks'), `${fmtN(Math.max(0, tk.total - late - missed))} / ${fmtN(late)} / ${fmtN(missed)}`);
    $('c-ticks').className = late ? 'bad' : '';
  }
  const hEl = $('rec-health');
  if (!alive) {
    hEl.className = 'rec-health bad';
    setText(hEl, m.plat === 'QNX' ? 'The recorder isn’t responding. Start edr-recorder on the QNX target.' : 'The recorder isn’t responding. Start build/host/edr-recorder.');
  } else {
    hEl.className = 'rec-health';
    setText(hEl, r.overrun ? `Recording, ${r.overrun} samples arrived too fast to keep.` : 'Recording continuously. Nothing is kept unless there is a crash.');
  }
}

/* ---------------- no signal: nothing pretends to be live ---------------- */
const fixFor = () => (/:5555$/.test(target)
  ? 'Start the QNX target with host/qemu/run.sh (or the host simulation with host/dev.sh), then try again.'
  : 'Start the vehicle simulator with host/dev.sh, then try again.');
function setSignal(on) {
  if (signal === on) return;
  signal = on;
  hall.setSignal(on);
  document.querySelector('.hall').classList.toggle('nosignal', !on);
  document.querySelector('.counters').classList.toggle('nosignal', !on);
  if (on) {
    if ($('hall-note').classList.contains('bad')) clearNote();
    return;
  }
  for (const id of ['speed', 'ax', 'ay', 'steer', 'c-events', 'c-ontime', 'c-late', 'c-seen', 'c-ticks']) setText($(id), '–');
  setText($('scn-name'), 'No signal from the vehicle');
  setText($('scn-clock'), '');
  setText($('rec-health'), '');
  for (const li of $('rec-track').children) li.classList.remove('cur', 'done');
  H.v.length = 0; H.ax.length = 0; H.brake.length = 0; drawLive();
  scn = null;
}
let quietNoted = false;
setInterval(() => {
  if (performance.now() - telAt < 1500) { quietNoted = false; return; }
  setSignal(false);
  if (linkUp && !quietNoted) {
    quietNoted = true;
    note('No signal from the vehicle', `The link to ${target} is open but no data is arriving. ${fixFor()}`, 'bad', 0);
  }
}, 500);

/* ---------------- link ---------------- */
function setLink(state, text) {
  const el = $('link');
  if (el.dataset.state !== state) el.dataset.state = state;
  setText(el.querySelector('span'), text);
}
function connect() {
  const es = new EventSource('/events');
  es.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'tel') onTel(m);
    else if (m.type === 'link') {
      linkUp = m.connected; target = m.target;
      const qnx = /:5555$/.test(target);
      const who = qnx ? 'the QNX target' : 'the vehicle';
      if (m.connected) {
        setLink('on', `Connected to ${who} at ${target}`);
        if ($('hall-note').classList.contains('bad')) clearNote();
      } else {
        setSignal(false);
        setLink('off', `Can’t reach ${who} at ${target}`);
        note(`Can’t reach ${who} at ${target}`, fixFor(), 'bad', 0);
      }
    }
  };
  es.onopen = () => { if (!linkUp) setLink('wait', 'Connected to the dashboard server, waiting for the vehicle'); };
  es.onerror = () => {
    setSignal(false);
    setLink('off', 'Can’t reach the dashboard server');
    note('Can’t reach the dashboard server', 'Start it with node host/server.mjs. This page reconnects by itself.', 'bad', 0);
  };
}

/* ---------------- scenarios ---------------- */
async function startScenario(name) {
  const b = buttons.find((x) => x.dataset.s === name);
  const msg = $('prog-msg');
  msg.className = 'prog-msg';
  let ok = false;
  try {
    const res = await fetch('/api/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    ok = res.ok;
  } catch {}
  if (!ok) {
    msg.className = 'prog-msg bad';
    msg.textContent = `Couldn’t start “${b ? b.querySelector('b').textContent : name}”: the vehicle isn’t connected. ${fixFor()}`;
    return false;
  }
  msg.textContent = CRASHES.has(name) ? `Crash in about ${PLAN[name].impact.toFixed(1)} seconds. Watch the test hall.` : '';
  restart = name;
  if (CRASHES.has(name)) hall.reveal();
  return true;
}
for (const b of buttons) b.addEventListener('click', () => startScenario(b.dataset.s));

/* ?autoplay=<scenario>: once the vehicle is sending, drive on the highway for a
 * few seconds, then run the scenario (make demo uses this). Runs once per load. */
const AUTOPLAY = new URLSearchParams(location.search).get('autoplay');
const CRUISE_S = 6;
let autoplayed = false;
async function autoplay() {
  if (autoplayed || !AUTOPLAY || !signal) return;
  if (!buttons.some((b) => b.dataset.s === AUTOPLAY)) {
    autoplayed = true;
    $('prog-msg').className = 'prog-msg bad';
    $('prog-msg').textContent = `Can’t autoplay “${AUTOPLAY}”: it isn’t one of the tests below.`;
    return;
  }
  autoplayed = true;
  if (!(await startScenario('highway'))) { autoplayed = false; return; }
  if (AUTOPLAY === 'highway') return;
  say(`Autoplay: highway drive, then ${NAMES[AUTOPLAY] || AUTOPLAY} in ${CRUISE_S} seconds.`);
  setTimeout(() => startScenario(AUTOPLAY), CRUISE_S * 1000);
}
if (AUTOPLAY) setInterval(autoplay, 500);

/* ---------------- records ---------------- */
let loading = null;
let follow = null;
async function loadRecords({ fresh, tries = 0 } = {}) {
  if (loading) await loading;
  loading = (async () => {
    let d;
    try { d = await (await fetch('/api/records')).json(); } catch (e) { d = { ok: false, error: e.message }; }
    const rec = fresh ? crashFor(d.records, fresh) : null;
    // sealed at the trigger; the full record follows about 250 ms later: keep reading until it does
    clearTimeout(follow);
    if (fresh && (!rec || rec.preOnly) && tries < 20) follow = setTimeout(() => loadRecords({ fresh, tries: tries + 1 }), 400);
    if (rec && CRASHES.has(scn) && !hall.seq && st.crashed === false) { st.crashed = true; hall.crash(); }
    if (rec && hall.busy() && hall.sealed(rec)) {
      shelf.landing = recordKey(rec);
      shelf.set(d);
      if (shelf.selected != null && !shelf.records.some((r) => recordKey(r) === shelf.selected)) shelf.selected = null;
    } else {
      shelf.set(d);
      if (rec) {
        sealed(rec);
        if (!report.busy()) shelf.select(rec.seq);
      } else if (shelf.selected == null && d.records?.length) {
        shelf.select(recordKey(d.records[d.records.length - 1]));
      } else if (shelf.selected != null) {
        shelf.select(shelf.selected);
      }
    }
  })();
  await loading;
  loading = null;
}

/** The record is sealed: keep the verdict with it and say so where the eye is. */
function sealed(rec) {
  const t = hall.tel?.rec;
  let verdict = null;
  if (t && st.onTime != null) {
    if (t.failed > st.failed) { note(`Record ${rec.seq} could not be sealed`, 'The recorder reported a failed write.', 'bad', 0); return; }
    const code = t.on_time > st.onTime ? 'on' : t.late > st.late ? 'late' : null;
    if (code) keepVerdict(rec, code);
    verdict = VERDICT[code] || null;
  }
  shelf.render();
  const open = pickRecord(shelf.records, shelf.selected);
  if (open && open.seq === rec.seq) inv.show(open, verdictText(open));
  const lock = rec.locked ? 'Over the airbag threshold, so the record is locked and can’t be overwritten.' : 'Below the airbag threshold, so it isn’t locked.';
  note(`Record ${rec.seq} ${verdict ? verdict.toLowerCase() : 'sealed'}`, lock, 'sealed', 0);
  say(`Record ${rec.seq} ${verdict ? verdict.toLowerCase() : 'sealed'}. ${lock}`);
}

hall.onFreeze = (rec, thumb) => { keepThumb(rec, thumb); shelf.render(); };
hall.onDropTarget = (rec) => shelf.slot(rec.seq);
hall.onLanded = (rec) => {
  shelf.land(rec.seq);
  sealed(rec);
  if (!report.busy()) shelf.select(rec.seq);
  $('prog-msg').textContent = '';
};
hall.onNoRecord = () => note('No record came back', 'The crash was seen but no sealed record arrived. Check the recorder, then check the records again.', 'bad', 0);

$('recheck').addEventListener('click', () => loadRecords());
connect();
loadRecords();
drawLive();

// Canvases are painted only on change, so repaint them once the web fonts arrive
// (the first paint may have used the fallback face for the speed and chart labels).
if (document.fonts) {
  const repaint = () => { hall.dirty = true; window.dispatchEvent(new Event('resize')); };
  document.fonts.ready.then(repaint);
  document.fonts.addEventListener('loadingdone', repaint);
}
