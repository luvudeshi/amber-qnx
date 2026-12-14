/* Amber dashboard: telemetry, recorder state and the wiring between the
 * test hall, the live traces, the shelf and the investigation.
 * SPDX-License-Identifier: Apache-2.0 */
import { $, h, signed, minus, reducedMotion } from './util.js';
import { Hall, PLAN } from './hall.js';
import { LineChart, ChartGroup, runs, fillTable } from './chart.js';
import { Shelf, Investigation, keepThumb } from './shelf.js';
import { pickRecord, recordKey, phaseLabel } from './records.js';
import { Report } from './report.js';
import { Tamper } from './security.js';

const NAMES = {
  idle: 'Parked', highway: 'Highway drive', 'hard-brake': 'Emergency stop', pothole: 'Pothole',
  'rear-end': 'Rear-end crash', frontal: 'Frontal crash',
};
const CRASHES = new Set(['frontal', 'rear-end']);

const hall = new Hall($('hall'));
const inv = new Investigation();
const report = new Report(inv);
const shelf = new Shelf({ onSelect: (r, user) => { inv.show(r); report.show(r); if (user) $('inv').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' }); } });
new Tamper();
if (reducedMotion()) document.documentElement.classList.add('reduced');

/* ---------------- notes in the hall ---------------- */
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
  title: 'Speed, km/h', name: 'Speed', color: '#2F5BD3', fmt: (v) => `${v.toFixed(0)} km/h`, showX: false,
  y: (ys) => [0, Math.max(120, Math.ceil(Math.max(...ys, 0) / 20) * 20)],
});
const liveAx = new LineChart(document.querySelector('[data-chart="live-ax"]'), {
  title: 'Acceleration along the car, g', name: 'Acceleration', color: '#A23B72', fmt: (v) => `${signed(v, 2)} g`,
  y: (ys) => { const lo = Math.min(...ys, 0); return lo < -1.6 ? [Math.floor(lo / 5) * 5, 2] : [-1.2, 0.4]; },
  xTicks: [[-10, '−10 s'], [-8, '−8'], [-6, '−6'], [-4, '−4'], [-2, '−2'], [0, 'now']],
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
setInterval(() => { if (liveDirty) { liveDirty = false; drawLive(); } }, 100);
setInterval(() => {
  const d = $('live-table');
  if (!d.open || !H.v.length) return;
  const n = H.v.length, rows = [];
  for (let s = 0; s < 10; s++) {
    const i = n - 1 - s * 20;
    if (i < 0) break;
    rows.push([s ? `−${s}` : 'Now', H.v[i].toFixed(1), signed(H.ax[i], 2), H.brake[i] ? 'On' : 'Off']);
  }
  fillTable(d, ['Seconds ago', 'Speed, km/h', 'Acceleration, g', 'Brake'], rows);
}, 500);
window.addEventListener('resize', () => drawLive());

/* ---------------- telemetry ---------------- */
let scn = null, startT = null, restart = null;
let st = {};                          // per-scenario run state
let lastSeq = null, lastHb = null, hbAt = 0, linkUp = false, target = '';
let shownState = 1, stateHoldUntil = 0;
const buttons = [...document.querySelectorAll('.tests button')];

function onTel(m) {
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
    st.onTime = r.on_time; st.late = r.late; st.failed = r.failed;
    clearNote();
    hall.crash();
  }
  if (m.crashed && !st.crashed) {               // page opened after the crash: show its aftermath
    st.crashed = true;
    hall.contact = true;
    hall.crumple = m.scn === 'frontal' ? 0.85 : 0.45;
    hall.lurch = 1;
  }
  // not a crash: the point of the test
  if (tau != null && !st.noted && r.events === st.events) {
    if (m.scn === 'hard-brake' && tau >= 7.8) {
      st.noted = true;
      note('Not a crash: no record', `Emergency stop from ${Math.round(st.maxV)} km/h. The recorder saw hard braking, not an impact, so it kept nothing.`, '', 8000);
    } else if (m.scn === 'pothole' && tau >= 6.5) {
      st.noted = true;
      note('Not a crash: no record', `A pothole jolt at ${Math.round(st.maxV)} km/h. A short sharp jolt isn't a crash, so the recorder kept nothing.`, '', 8000);
    }
  }

  // records
  if (lastSeq === null) lastSeq = r.last_seq;
  else if (r.last_seq !== lastSeq) {
    lastSeq = r.last_seq;
    loadRecords({ fresh: r.last_seq, tel: r });
  }

  readout(m);
  recorder(r, m);
  H.v.push(m.v); H.ax.push(m.ax); H.brake.push(m.brake);
  if (H.v.length > HIST) { H.v.shift(); H.ax.shift(); H.brake.shift(); }
  liveDirty = true;
}

function newRun(m, fresh) {
  st = { fresh, events: m.rec.events, maxV: m.v, crashed: false, noted: false };
  hall.scenario(m.scn, fresh);
  clearNote();
  buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.s === m.scn)));
  $('scn-name').textContent = NAMES[m.scn] || m.scn;
}

function readout(m) {
  const s = hall.seq;
  if (s) {
    $('speed').textContent = String(s.impactV);
    $('ax-lbl').textContent = 'impact';
  } else {
    $('speed').textContent = Math.round(m.v).toString();
    $('ax').textContent = `${signed(m.ax, 2)} g`;
    $('ax-lbl').textContent = m.ax < -0.05 ? 'braking' : 'along the car';
  }
  $('ay').textContent = `${signed(m.ay, 2)} g`;
  $('steer').textContent = `${minus(m.steer.toFixed(0))}°`;
  lamp('l-brake', m.brake ? 'Brake on' : 'Brake off', m.brake ? 'on' : '');
  lamp('l-abs', m.abs ? 'ABS active' : 'ABS idle', m.abs ? 'on abs' : 'abs');
  lamp('l-belt', m.belt ? 'Belt buckled' : 'Belt unbuckled', m.belt ? '' : 'warn');
  const tau = startT != null ? (m.t - startT) / 1000 : null;
  $('scn-clock').textContent = m.crashed && !s ? 'Crashed. The car has stopped.' : tau != null && m.scn !== 'idle' ? `${tau.toFixed(2)} s into the test` : '';
}
function lamp(id, text, cls) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
  el.className = cls;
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
  $('c-events').textContent = String(r.events);
  $('c-ontime').textContent = String(r.on_time);
  const lf = r.late + r.failed;
  $('c-late').textContent = String(lf);
  $('c-late').className = lf ? 'bad' : '';
  $('c-seen').textContent = r.seen.toLocaleString('en-US');
  const hEl = $('rec-health');
  if (!alive) {
    hEl.className = 'rec-health bad';
    hEl.textContent = m.plat === 'QNX' ? 'The recorder isn’t responding. Start edr-recorder on the QNX target.' : 'The recorder isn’t responding. Start build/host/edr-recorder.';
  } else {
    hEl.className = 'rec-health';
    hEl.textContent = r.overrun ? `Recording, ${r.overrun} samples arrived too fast to keep.` : 'Recording continuously. Nothing is kept unless there is a crash.';
  }
}

/* ---------------- link ---------------- */
function setLink(state, text) {
  const el = $('link');
  el.dataset.state = state;
  el.querySelector('span').textContent = text;
}
function connect() {
  const es = new EventSource('/events');
  es.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'tel') {
      onTel(m);
      const p = $('plat');
      p.hidden = false;
      p.textContent = m.plat === 'QNX' ? 'Running on QNX 8.0' : 'Running on this computer';
    } else if (m.type === 'link') {
      linkUp = m.connected; target = m.target;
      const qnx = /:5555$/.test(target);
      if (m.connected) {
        setLink('on', `Connected to ${qnx ? 'the QNX target' : 'the vehicle'} at ${target}`);
        if ($('hall-note').classList.contains('bad')) clearNote();
      } else {
        const fix = qnx ? 'Start it with host/qemu/run.sh.' : 'Start the vehicle simulator (host/dev.sh).';
        setLink('off', `Can't reach ${qnx ? 'the QNX target' : 'the vehicle'} at ${target}`);
        note(`Can't reach ${qnx ? 'the QNX target' : 'the vehicle'} at ${target}`, fix, 'bad', 0);
      }
    }
  };
  es.onopen = () => { if (!linkUp) setLink('wait', 'Connected to the dashboard server, waiting for the vehicle'); };
  es.onerror = () => {
    setLink('off', 'Can’t reach the dashboard server');
    note('Can’t reach the dashboard server', 'Start it with node host/server.mjs. This page reconnects by itself.', 'bad', 0);
  };
}

/* ---------------- scenarios ---------------- */
for (const b of buttons) {
  b.addEventListener('click', async () => {
    const name = b.dataset.s;
    const msg = $('prog-msg');
    msg.className = 'prog-msg';
    let ok = false;
    try {
      const res = await fetch('/api/scenario', { method: 'POST', body: JSON.stringify({ name }) });
      ok = res.ok;
    } catch {}
    if (!ok) {
      msg.className = 'prog-msg bad';
      msg.textContent = `Couldn't start "${b.querySelector('b').textContent}": the vehicle isn't connected. ${/:5555$/.test(target) ? 'Start the QNX target with host/qemu/run.sh.' : ''}`;
      return;
    }
    msg.textContent = CRASHES.has(name) ? `Crash in about ${PLAN[name].impact.toFixed(1)} seconds.` : '';
    restart = name;
  });
}

/* ---------------- records ---------------- */
let loading = null;
async function loadRecords({ fresh, tel } = {}) {
  if (loading) await loading;
  loading = (async () => {
    let d;
    try { d = await (await fetch('/api/records')).json(); } catch (e) { d = { ok: false, error: e.message }; }
    const rec = fresh != null ? pickRecord(d.records, fresh) : null;
    if (rec && CRASHES.has(scn) && !hall.seq && st.crashed === false) { st.crashed = true; hall.crash(); }
    if (rec && hall.busy() && hall.sealed(rec)) {
      shelf.landing = recordKey(rec);
      shelf.set(d);
    } else {
      shelf.set(d);
      if (rec) {
        shelf.select(recordKey(rec));
        sealedNote(rec, tel);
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

function sealedNote(rec) {
  const t = hall.tel?.rec;
  let verdict = 'sealed';
  if (t && st.onTime != null) {
    if (t.failed > st.failed) { note(`Record ${rec.seq} could not be sealed`, 'The recorder reported a failed write.', 'bad'); return; }
    verdict = t.on_time > st.onTime ? 'sealed within the 100 ms deadline' : t.late > st.late ? 'sealed, but after the 100 ms deadline' : 'sealed';
  }
  const phase = phaseLabel(rec);
  note(`Record ${rec.seq}${phase ? ' ' + phase : ''} ${verdict}`, rec.locked ? 'Airbag fired, so the record is locked and can’t be overwritten.' : 'Below the airbag threshold, so it isn’t locked.', 'sealed', 9000);
}

hall.onFreeze = (rec, thumb) => { keepThumb(rec, thumb); shelf.render(); };
hall.onDropTarget = (rec) => shelf.slot(rec.seq);
hall.onLanded = (rec) => { shelf.land(rec.seq); shelf.select(rec.seq); sealedNote(rec); $('prog-msg').textContent = ''; };
hall.onNoRecord = () => note('No record came back', 'The crash was seen but no sealed record arrived. Check the recorder and the records again.', 'bad', 0);

$('recheck').addEventListener('click', () => loadRecords());
connect();
loadRecords();
drawLive();
