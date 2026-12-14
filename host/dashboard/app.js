/* Amber dashboard.  SPDX-License-Identifier: Apache-2.0 */
'use strict';

const $ = (id) => document.getElementById(id);
const STATE_NAMES = ['STARTING', 'ARMED', 'CAPTURING', 'COMMITTING'];
const HIST = 200;                       // 10 s at 20 Hz
const hist = { speed: [], ax: [], brake: [] };
let lastSeq = -1;
let lastHb = null, hbAt = 0;
let records = [];
let selected = null;

/* ---------------- tiny canvas plotter ---------------- */
function plot(canvas, series, opts) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (canvas.width !== W * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const L = 40, R = 8, T = 18, B = 20;
  const pw = W - L - R, ph = H - T - B;
  const [y0, y1] = opts.y;
  const xs = opts.x || [0, 1];
  const X = (x) => L + ((x - xs[0]) / (xs[1] - xs[0])) * pw;
  const Y = (y) => T + (1 - (y - y0) / (y1 - y0)) * ph;

  g.font = '11px ui-sans-serif, -apple-system, sans-serif';
  g.fillStyle = '#8b919c';
  g.fillText(opts.title, L, 12);
  g.strokeStyle = '#262a32';
  g.lineWidth = 1;
  for (const t of opts.yticks) {
    g.beginPath(); g.moveTo(L, Y(t)); g.lineTo(W - R, Y(t)); g.stroke();
    g.fillText(String(t), 4, Y(t) + 4);
  }
  if (opts.xlabels) {
    for (const [x, s] of opts.xlabels) g.fillText(s, X(x) - 8, H - 5);
  }
  for (const band of opts.bands || []) {          // shaded intervals (e.g. braking)
    g.fillStyle = band.color;
    g.fillRect(X(band.x0), T, Math.max(1, X(band.x1) - X(band.x0)), ph);
  }
  for (const line of opts.hlines || []) {
    g.strokeStyle = line.color; g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(L, Y(line.y)); g.lineTo(W - R, Y(line.y)); g.stroke();
    g.setLineDash([]);
    g.fillStyle = line.color; g.fillText(line.label, W - R - g.measureText(line.label).width, Y(line.y) - 4);
  }
  for (const s of series) {
    g.strokeStyle = s.color; g.lineWidth = 2;
    g.beginPath();
    s.pts.forEach(([x, y], i) => {
      const yy = Y(Math.max(y0, Math.min(y1, y)));
      i ? g.lineTo(X(x), yy) : g.moveTo(X(x), yy);
    });
    g.stroke();
  }
}

/* ---------------- live telemetry ---------------- */
function onTel(m) {
  $('speed').textContent = m.v.toFixed(0);
  $('ax').textContent = `${m.ax >= 0 ? '+' : ''}${m.ax.toFixed(2)} g`;
  $('ay').textContent = `${m.ay >= 0 ? '+' : ''}${m.ay.toFixed(2)} g`;
  $('thr').textContent = `${m.thr.toFixed(0)} %`;
  $('steer').textContent = `${m.steer.toFixed(0)}°`;
  $('l-brake').className = 'lamp' + (m.brake ? ' on' : '');
  $('l-abs').className = 'lamp' + (m.abs ? ' on' : '');
  $('l-belt').className = 'lamp' + (m.belt ? '' : ' warn');
  $('scn').textContent = m.scn + (m.crashed ? ' · crashed' : '');
  $('plat').textContent = `running on ${m.plat}`;
  document.querySelectorAll('.scenarios button').forEach((b) => b.classList.toggle('active', b.dataset.s === m.scn));

  const r = m.rec;
  const alive = r.hb !== lastHb;
  if (alive) { lastHb = r.hb; hbAt = performance.now(); }
  const recAlive = performance.now() - hbAt < 1000;
  const st = recAlive ? r.state : 0;
  $('rstate').textContent = recAlive ? STATE_NAMES[st] || '—' : 'RECORDER DOWN';
  $('rstate').className = 'pill big ' + (recAlive ? `st${st}` : 'off');
  document.querySelectorAll('.states li').forEach((li) => li.classList.toggle('cur', Number(li.dataset.st) === st));
  $('events').textContent = r.events;
  $('lastseq').textContent = r.last_seq ? `#${r.last_seq}` : '—';
  $('ontime').textContent = r.on_time;
  $('late').textContent = `${r.late} / ${r.failed}`;
  $('seen').textContent = r.seen.toLocaleString();
  $('hb').textContent = recAlive ? 'alive' : 'no signal';
  $('hb').style.color = recAlive ? 'var(--green)' : 'var(--red)';

  if (r.last_seq !== lastSeq) {                   // a new record was committed
    if (lastSeq !== -1) loadRecords(r.last_seq);
    lastSeq = r.last_seq;
  }

  hist.speed.push(m.v); hist.ax.push(m.ax); hist.brake.push(m.brake);
  for (const k in hist) if (hist[k].length > HIST) hist[k].shift();
  drawLive();
}

function drawLive() {
  const n = hist.speed.length;
  const off = HIST - n;
  const pts = (arr) => arr.map((v, i) => [(off + i) / 20, v]);
  const bands = [];
  hist.brake.forEach((b, i) => { if (b) bands.push({ x0: (off + i) / 20, x1: (off + i + 1) / 20, color: 'rgba(255,176,32,.10)' }); });
  plot($('c-speed'), [{ pts: pts(hist.speed), color: '#5aa9ff' }],
    { title: 'Speed (km/h) — shaded: brake on', x: [0, 10], y: [0, 120], yticks: [0, 40, 80, 120], bands });
  plot($('c-accel'), [{ pts: pts(hist.ax), color: '#ffb020' }],
    { title: 'Longitudinal acceleration (g)', x: [0, 10], y: [-20, 4], yticks: [-20, -10, 0], bands,
      hlines: [{ y: -0.9, color: '#3ccf7a', label: 'max braking' }] });
}

function connectEvents() {
  const es = new EventSource('/events');
  es.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'tel') onTel(m);
    else if (m.type === 'link') {
      $('link').textContent = m.connected ? `target ${m.target}` : `target offline (${m.target})`;
      $('link').className = 'pill ' + (m.connected ? 'on' : 'off');
    }
  };
  es.onerror = () => { $('link').textContent = 'dashboard server offline'; $('link').className = 'pill off'; };
}

document.querySelectorAll('.scenarios button').forEach((b) => {
  b.onclick = () => fetch('/api/scenario', { method: 'POST', body: JSON.stringify({ name: b.dataset.s }) });
});

/* ---------------- stored records ---------------- */
async function loadRecords(selectSeq) {
  $('rmeta').textContent = 'verifying…';
  let d;
  try { d = await (await fetch('/api/records')).json(); } catch (e) { d = { ok: false, error: String(e) }; }
  if (!d.ok) { $('rmeta').textContent = `cannot read records: ${d.error}`; return; }
  records = d.records;
  const failed = records.filter((r) => !r.ok).length;
  $('rmeta').innerHTML = `${records.length} record(s) · ${failed ? `<span class="fail">${failed} FAILED</span>` : '<span class="pass">chain intact</span>'}` +
    `${d.key_pinned ? ' · key pinned' : ''}${d.tmp_removed ? ` · ${d.tmp_removed} interrupted commit(s) cleaned` : ''}`;
  const tb = $('rtable').querySelector('tbody');
  tb.innerHTML = '';
  for (const r of [...records].reverse()) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${r.seq}</td><td class="${r.ok ? 'pass' : 'fail'}">${r.ok ? 'PASS' : 'FAIL · ' + r.status}</td>` +
      `<td>${r.max_dv_kmh !== undefined ? Math.abs(r.max_dv_kmh).toFixed(1) + ' km/h' : '—'}</td>` +
      `<td>${r.locked ? '<span class="tag">LOCKED · airbag</span>' : ''}</td>`;
    tr.onclick = () => select(r.seq);
    tr.dataset.seq = r.seq;
    tb.appendChild(tr);
  }
  const want = selectSeq ?? selected ?? (records.length ? records[records.length - 1].seq : null);
  if (want != null) select(want);
}

function select(seq) {
  const r = records.find((x) => x.seq === seq);
  if (!r) return;
  selected = seq;
  document.querySelectorAll('#rtable tbody tr').forEach((tr) => tr.classList.toggle('sel', Number(tr.dataset.seq) === seq));
  if (!r.pre) { $('rinfo').textContent = `Record ${seq}: ${r.status}`; return; }
  const p = r.pre;
  const n = p.n;
  const t0 = r.time_zero_ms;                      // Part 563 time zero: start of the crash pulse
  let z = n - 1;
  while (z > 0 && p.t_ms[z] > t0) z--;          // last sample at or before time zero
  const tx = (i) => (p.t_ms[i] - t0) / 1000;
  const bands = [];
  for (let i = 0; i < n; i++) if (p.brake_on[i]) bands.push({ x0: tx(i), x1: tx(i) + 0.01, color: 'rgba(255,176,32,.12)' });
  plot($('c-pre'), [
    { pts: p.speed_kmh.map((v, i) => [tx(i), v]), color: '#5aa9ff' },
    { pts: p.steering_deg.map((v, i) => [tx(i), v * 4]), color: '#c58bff' },
  ], { title: 'Pre-crash 5 s: speed km/h (blue), steering ×4 (purple), brake (shaded)', x: [-5, 0.2], y: [0, 120],
       yticks: [0, 40, 80, 120], bands, xlabels: [[-5, '−5 s'], [-2.5, '−2.5'], [0, 'T0']] });
  plot($('c-dv'), [{ pts: r.dv_kmh.map((v, i) => [i * 10, v]), color: '#ffb020' }],
    { title: 'Delta-V after time zero (km/h)', x: [0, 250], y: [-50, 5], yticks: [-50, -25, -8, 0],
      xlabels: [[0, '0'], [125, '125 ms'], [240, '250']],
      hlines: [{ y: -25, color: '#ff4d4d', label: 'airbag/lock' }, { y: -8, color: '#3ccf7a', label: 'trigger' }] });
  const beltOff = p.belt_driver[z] === 0;
  $('rinfo').innerHTML = `Record <b>${r.seq}</b> · ${r.ok ? '<span class="pass">signature + chain verified</span>' : `<span class="fail">${r.status}</span>`}` +
    ` · ignition cycle ${r.ignition_cycle} · speed at time zero: <b>${p.speed_kmh[z].toFixed(0)} km/h</b>` +
    ` · brake ${p.brake_on[z] ? 'ON' : 'off'} · belt ${beltOff ? '<span class="fail">UNBUCKLED</span>' : 'buckled'}` +
    `<br>hash <code>${r.hash.slice(0, 16)}…</code> prev <code>${r.prev_hash.slice(0, 16)}…</code>`;
}

$('refresh').onclick = () => loadRecords();
window.addEventListener('resize', () => { drawLive(); if (selected != null) select(selected); });
connectEvents();
loadRecords();
drawLive();
