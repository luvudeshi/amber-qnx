/* The physics instrument beside the 3D hall: live (grip circle, energy,
 * stopping distance, the 150 ms speed-change estimate) and, once the sealed
 * record is in, the crash itself (delta-V trace on the slow-motion cursor,
 * deceleration, energy absorbed, travel, occupant). Quiet type, no timings
 * other than crash-relative physics time from the record.
 * SPDX-License-Identifier: Apache-2.0 */
import { h, minus } from '../util.js';
import { MASS_KG, TRIGGER_KMH, LOCK_KMH, energyPerKg, stopping, at } from './physics.js';

const INK = '#24272C', INK2 = '#5B6068', RULE = '#B9BBB5', SPEED = '#2F5BD3', ACCEL = '#A23B72', DV = '#B8650F', TARGET = '#F2C200';
const FONT_NUM = '"Barlow Condensed", "Avenir Next Condensed", "DIN Condensed", "Arial Narrow", sans-serif';
const FONT_UI = '"Barlow", "Avenir Next", "Segoe UI", system-ui, sans-serif';
const num = (x, d = 0) => minus(Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const set = (el, t) => { if (el.textContent !== t) el.textContent = t; };

function sizeCanvas(c) {
  if (c.clientWidth < 24 || c.clientHeight < 12) return null;     // hidden or too small to draw
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(c.clientWidth)), hh = Math.max(1, Math.round(c.clientHeight));
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hh * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr); }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h: hh };
}

export class Hud {
  constructor(hallEl) {
    const row = (label, id, unit, subId) => h('div', { class: 'ph-row' },
      h('dt', { text: label }),
      h('dd', {}, h('b', { id, text: '–' }), unit ? h('span', { class: 'ph-unit', text: unit }) : null),
      subId ? h('dd', { class: 'ph-sub', id: subId }) : null);
    this.gg = h('canvas', { class: 'ph-gg', 'aria-hidden': 'true' });
    this.gauge = h('canvas', { class: 'ph-gauge', 'aria-hidden': 'true' });
    this.dv = h('canvas', { class: 'ph-dv', 'aria-hidden': 'true' });
    this.live = h('section', { class: 'ph-live' },
      h('div', { class: 'ph-ggwrap' }, this.gg, h('p', { class: 'ph-cap', text: 'Acceleration, 1 g circle' })),
      h('dl', { class: 'ph-list' },
        row('Kinetic energy', 'ph-ke', 'J/kg', 'ph-ke2'),
        row('Distance to stop', 'ph-stop', 'm', 'ph-stop2'),
        h('div', { class: 'ph-row ph-trig' }, h('dt', { text: 'Speed change in 150 ms' }), h('dd', {}, this.gauge), h('dd', { class: 'ph-sub', text: 'Estimate from 20 Hz telemetry; the recorder triggers at 8' }))));
    this.crash = h('section', { class: 'ph-crash', hidden: true },
      h('div', { class: 'ph-dvwrap' }, h('p', { class: 'ph-cap', text: 'Delta-V from the sealed record, km/h' }), this.dv),
      h('dl', { class: 'ph-list two' },
        row('Deceleration, 10 ms', 'ph-g', 'g', 'ph-g2'),
        row('Energy absorbed', 'ph-e', 'J/kg', 'ph-e2'),
        row('Car travel', 'ph-s', 'm', 'ph-s2'),
        row('Occupant', 'ph-o', '', 'ph-o2')));
    this.legend = h('p', { class: 'ph-legend' },
      h('span', { class: 'ph-key', style: `--c:${SPEED}` }, 'Velocity'),
      h('span', { class: 'ph-key', style: `--c:${ACCEL}` }, 'Acceleration'),
      h('span', { class: 'ph-key', style: `--c:${DV}`, id: 'ph-key-dv', hidden: true }, 'Delta-V'));
    this.note = h('p', { class: 'ph-note', id: 'ph-note' });
    this.el = h('aside', { class: 'phys', 'aria-label': 'Physics of the test' }, this.live, this.crash, this.legend, this.note);
    hallEl.querySelector('.hall-ui').append(this.el);
    this.credit = h('p', { class: 'credit', text: 'Car: “Car Concept” by Eric Chadwick / Darmstadt Graphics Group, CC-BY 4.0. Cone: hinndia, CC-BY 4.0. Both via Khronos glTF Sample Assets, modified. HDRI and concrete: Poly Haven, CC0.' });
    (document.querySelector('.foot') || hallEl).append(this.credit);
    this.trail = [];
    this.mode = 'live';
    this.setNote('live');
  }

  setNote(kind) {
    const t = kind === 'crash'
      ? `Crush, dummy, airbag and debris are illustrations driven by the sealed delta-V. The airbag is a simulated threshold; none is fitted.`
      : `Arrows: 1 m per 20 km/h, 2 m per g. Body pitch and roll are illustrations.`;
    set(this.note, t);
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.live.hidden = mode !== 'live';
    this.crash.hidden = mode !== 'crash';
    this.el.querySelector('#ph-key-dv').hidden = mode !== 'crash';
    this.el.classList.toggle('waiting', mode === 'wait');
    this.setNote(mode === 'live' ? 'live' : 'crash');
  }

  /* ---------------- live ---------------- */
  updateLive(m, dvEst, now) {
    if (!m) return;
    const $ = (id) => this.el.querySelector('#' + id);
    const e = energyPerKg(m.v);
    set($('ph-ke'), num(e, 0));
    set($('ph-ke2'), `½v², a ${num(e / 9.80665, 1)} m drop; ${num((e * MASS_KG) / 1000, 0)} kJ at ${num(MASS_KG)} kg (assumed)`);
    const st = stopping(m.v, m.ax);
    set($('ph-stop'), m.v < 0.5 ? '0' : num(st.d, st.d < 10 ? 1 : 0));
    set($('ph-stop2'), st.measured ? `v²/2a at the measured ${num(st.aG, 2)} g` : `v²/2a if it braked now at ${num(st.aG, 1)} g (assumed)`);
    this.trail.push({ t: now, ax: m.ax, ay: m.ay });
    while (this.trail.length && now - this.trail[0].t > 2000) this.trail.shift();
    this.drawGG(m);
    this.drawGauge(dvEst);
  }

  drawGG(m) {
    const sz = sizeCanvas(this.gg); if (!sz) return;
    const { g, w, h: H } = sz;
    const cx = w / 2, cy = H / 2, R = Math.min(w, H) / 2 - 6;
    g.clearRect(0, 0, w, H);
    g.lineWidth = 1; g.strokeStyle = RULE;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
    g.setLineDash([2, 3]); g.beginPath(); g.arc(cx, cy, R / 2, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
    // screen: forward is up, left is left
    const P = (ax, ay) => [cx - Math.max(-1.2, Math.min(1.2, ay)) * R, cy - Math.max(-1.2, Math.min(1.2, ax)) * R];
    g.strokeStyle = ACCEL; g.lineCap = 'round';
    for (let i = 1; i < this.trail.length; i++) {
      const a = this.trail[i - 1], b = this.trail[i];
      g.globalAlpha = i / this.trail.length * 0.6;
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(...P(a.ax, a.ay)); g.lineTo(...P(b.ax, b.ay)); g.stroke();
    }
    g.globalAlpha = 1;
    const [x, y] = P(m.ax, m.ay);
    g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 5.5, 0, 7); g.fill();
    g.fillStyle = ACCEL; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill();
    g.font = `600 12px ${FONT_UI}`; g.fillStyle = INK2; g.textAlign = 'center';
    g.fillText('brake', cx, cy + R - 4 > H - 2 ? H - 2 : cy + R + 0);
    const mag = Math.hypot(m.ax, m.ay);
    g.font = `700 15px ${FONT_NUM}`; g.fillStyle = INK; g.textAlign = 'right';
    g.fillText(`${num(mag, 2)} g`, w - 2, 13);
  }

  drawGauge(dv) {
    const sz = sizeCanvas(this.gauge); if (!sz) return;
    const { g, w, h: H } = sz;
    g.clearRect(0, 0, w, H);
    const MAX = 10, X = (k) => 1 + (Math.min(MAX, Math.max(0, k)) / MAX) * (w - 44);
    const y = 6, bh = 8;
    g.fillStyle = 'rgba(36,39,44,.1)'; g.fillRect(1, y, w - 44, bh);
    const v = Math.abs(dv);
    g.fillStyle = v >= TRIGGER_KMH ? DV : ACCEL;
    g.fillRect(1, y, X(v) - 1, bh);
    g.strokeStyle = INK; g.lineWidth = 2;
    g.beginPath(); g.moveTo(X(TRIGGER_KMH), y - 4); g.lineTo(X(TRIGGER_KMH), y + bh + 4); g.stroke();
    g.font = `700 15px ${FONT_NUM}`; g.fillStyle = INK; g.textAlign = 'right'; g.textBaseline = 'middle';
    g.fillText(`${num(v, 1)} km/h`, w, y + bh / 2 + 1);
  }

  /* ---------------- the crash, from the sealed record ---------------- */
  updateCrash(P, ms) {
    const $ = (id) => this.el.querySelector('#' + id);
    if (!P || !P.v) return;
    ms = Math.min(ms, P.end);
    const k = Math.min(P.n - 1, Math.max(1, Math.ceil(ms / 10)));
    let pk = 0; for (let i = 1; i <= k; i++) pk = Math.max(pk, Math.abs(P.g[i]));
    const gi = ms > 0 ? Math.abs(P.g[Math.min(P.n - 1, Math.max(1, Math.ceil(ms / 10)))]) : 0;
    set($('ph-g'), num(gi, 1));
    set($('ph-g2'), ms >= P.peakAt[1]
      ? `Peak ${num(P.peakG, 1)} g at ${P.peakAt[0]}–${P.peakAt[1]} ms, from the delta-V slope`
      : `Peak so far ${num(pk, 1)} g, from the delta-V slope`);
    const v = P.v0 + at(P.dv, ms);
    const dE = 0.5 * ((P.v0 / 3.6) ** 2 - (v / 3.6) ** 2);
    set($('ph-e'), num(Math.max(0, dE), 1));
    set($('ph-e2'), `½(v₀² − v²), a ${num(Math.max(0, dE) / 9.80665, 1)} m drop; ${num((Math.max(0, dE) * MASS_KG) / 1000, 0)} kJ at ${num(MASS_KG)} kg (assumed)`);
    set($('ph-s'), num(at(P.s, ms), 2));
    set($('ph-s2'), `∫v dt from ${num(P.v0, 1)} km/h`);
    const occ = P.occ[Math.min(250, Math.round(ms))];
    set($('ph-o'), P.belted ? 'Belted' : 'Unbelted');
    const oiv = P.oiv && ms >= P.oiv.ms ? `; free, it would hit the interior at ${num(P.oiv.ms_s, 1)} m/s` : '';
    set($('ph-o2'), `${num(occ * 100, 0)} cm forward (model)${oiv}`);
    this.drawDv(P, ms);
  }

  drawDv(P, ms) {
    const sz = sizeCanvas(this.dv); if (!sz) return;
    const { g, w, h: H } = sz;
    g.clearRect(0, 0, w, H);
    const L = 30, R = w - 8, T = 6, B = H - 18;
    const lo = -Math.max(30, Math.ceil((Math.abs(P.maxDv) + 4) / 10) * 10);
    const X = (t) => L + (t / 250) * (R - L), Y = (v) => T + (v / lo) * (B - T);
    g.font = `600 12px ${FONT_NUM}`; g.fillStyle = INK2; g.textBaseline = 'middle'; g.textAlign = 'right';
    g.fillText('0', L - 6, Y(0)); g.fillText(minus(String(lo)), L - 6, Y(lo));
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    for (const t of [0, 50, 100, 150, 200, 250]) g.fillText(t === 250 ? '250 ms' : String(t), Math.min(X(t), R - 16), H - 3);
    g.strokeStyle = RULE; g.lineWidth = 1;
    g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(R, Y(0)); g.moveTo(L, T); g.lineTo(L, B); g.stroke();
    // thresholds
    g.setLineDash([4, 4]); g.strokeStyle = INK2;
    for (const [v, lab] of [[-TRIGGER_KMH, 'trigger 8'], [-LOCK_KMH, 'lock 25']]) {
      if (v < lo) continue;
      g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke();
      g.textAlign = 'right'; g.fillStyle = INK2; g.font = `500 11px ${FONT_UI}`;
      g.fillText(lab, R, Y(v) - 3);
    }
    g.setLineDash([]);
    // the 150 ms window that fired the trigger, and end of event
    if (P.trigger != null && ms >= P.trigger) {
      g.fillStyle = 'rgba(242,194,0,.22)';
      g.fillRect(X(Math.max(0, P.trigger - 150)), T, X(P.trigger) - X(Math.max(0, P.trigger - 150)), B - T);
      g.strokeStyle = INK; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(X(P.trigger), T); g.lineTo(X(P.trigger), B); g.stroke();
      g.fillStyle = INK; g.font = `600 11px ${FONT_UI}`; g.textAlign = 'left';
      g.fillText(`Part 563 trigger, ${P.trigger} ms`, X(P.trigger) + 4, B - 4);
    }
    // the trace up to the cursor
    g.strokeStyle = DV; g.lineWidth = 2.5; g.lineJoin = 'round'; g.lineCap = 'round';
    g.beginPath();
    for (let t = 0; t <= ms; t += 2) { const x = X(t), y = Y(at(P.dv, t)); t ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
    const v = at(P.dv, ms);
    g.fillStyle = '#fff'; g.beginPath(); g.arc(X(ms), Y(v), 5, 0, 7); g.fill();
    g.fillStyle = DV; g.beginPath(); g.arc(X(ms), Y(v), 3.5, 0, 7); g.fill();
    if (P.maxDvMs != null && ms >= P.maxDvMs) {
      g.fillStyle = INK; g.font = `700 14px ${FONT_NUM}`; g.textAlign = 'left';
      g.fillText(`max ${num(P.maxDv, 1)} km/h at ${P.maxDvMs} ms`, X(P.maxDvMs) + 6, Y(P.maxDv) + 14);
    }
    if (P.deploy != null && ms >= P.deploy) {
      g.fillStyle = TARGET; g.strokeStyle = INK; g.lineWidth = 1.2;
      g.beginPath(); g.arc(X(P.deploy), Y(at(P.dv, P.deploy)), 4, 0, 7); g.fill(); g.stroke();
    }
  }
}
