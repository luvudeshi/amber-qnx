/* The physics instrument beside the 3D hall: live (grip circle, energy,
 * stopping distance, the 150 ms speed-change estimate) and, once the sealed
 * record is in, the crash itself (delta-V trace on the slow-motion cursor,
 * deceleration, energy absorbed, travel, occupant). Quiet type, no timings
 * other than crash-relative physics time from the record.
 * SPDX-License-Identifier: Apache-2.0 */
import { h, minus, signed as signedCard } from '../util.js';
import {
  MASS_KG, TRIGGER_KMH, LOCK_KMH, energyPerKg, stopping, at,
  yawRateDps, slipAngle, bodyAttitude, roadWheelDeg, STEER_RATIO, WHEELBASE_M, LF_M, LR_M, C_REAR_NPR, ROLL_DEG_PER_G, PITCH_DEG_PER_G,
} from './physics.js';

/* Two palettes: dark glass over the picture (desktop), plaster below it (phones). Same hues;
 * the dark one lifted for contrast on near-black. */
const LIGHT = { INK: '#24272C', INK2: '#5B6068', RULE: '#B9BBB5', SPEED: '#2F5BD3', ACCEL: '#A23B72', DV: '#B8650F', WIN: 'rgba(242,194,0,.22)', DOT: '#fff', CHIP: 'rgba(236,237,233,.92)' };
const DARK = { INK: '#EEEFEB', INK2: '#A3A8AF', RULE: 'rgba(255,255,255,.2)', SPEED: '#7FA3FF', ACCEL: '#EE7DB8', DV: '#F2A33A', WIN: 'rgba(242,194,0,.16)', DOT: '#0E0F12', CHIP: 'rgba(14,15,18,.85)' };
export const dark = () => matchMedia('(min-width: 761px)').matches;
const pal = () => (dark() ? DARK : LIGHT);
const TARGET = '#F2C200';
const TRAIL_MS = 5000;     // the g-g trail: the last five seconds of the swerve or the stop
const FONT_NUM = '"Barlow Condensed", "Avenir Next Condensed", "DIN Condensed", "Arial Narrow", sans-serif';
const FONT_UI = '"Barlow", "Avenir Next", "Segoe UI", system-ui, sans-serif';
const num = (x, d = 0) => minus(Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const set = (el, t) => { if (el.textContent !== t) el.textContent = t; };
/* a row's explanatory line: shown under the number, and kept as the row's tooltip for the compact card */
const setS = (el, t) => { set(el, t); const r = el.parentElement; if (r && r.title !== t) r.title = t; };
const signed = (x, d = 0) => { const e = 0.5 * 10 ** -d; x = Math.abs(x) < e ? 0 : x; return (x > 0 ? '+' : '') + num(x, d); };

/* The card's own layout rules, kept with the card: roomy at 1280-1920 px, a compact card
 * (explanations in tooltips) when the window is narrow or short, so no text is crushed. */
const CSS = `
@media (min-width: 761px) {
  /* denser glass, no backdrop blur: blurring the moving picture behind a card this size cost
     10 to 15 fps at 1440 x 900 (the compositor re-blurs it every frame) */
  .hall.three .phys.ph3 { width: clamp(300px, 23vw, 360px); pointer-events: auto; border-radius: 3px;
    background: rgba(11, 12, 15, .82); box-shadow: 0 10px 30px rgba(0,0,0,.28); }
  .ph3 .ph-live { grid-template-columns: 104px minmax(0, 1fr); }
  .ph3 .ph-row, .ph3 .ph-row dt, .ph3 .ph-sub { min-width: 0; overflow-wrap: anywhere; }
  .ph3 .ph-dyn { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px 10px;
    margin: 2px 0 0; padding-top: 8px; border-top: 1px solid var(--g-rule, rgba(255,255,255,.16)); }
  .ph3 .ph-dyn h4 { grid-column: 1 / -1; margin: 0; font: 600 12.5px/1.2 var(--f-ui, inherit); color: var(--g-ink); }
  .ph3 .dy { min-width: 0; cursor: help; }
  .ph3 .dy dt { font-size: 11.5px; color: var(--g-ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ph3 .dy dd { margin: 0; display: flex; align-items: baseline; gap: 3px; white-space: nowrap; }
  .ph3 .dy b { font: 700 19px/1.05 var(--f-num); font-variant-numeric: tabular-nums; color: var(--g-ink); }
  .ph3 .dy span { font: 600 13px var(--f-num); color: var(--g-ink-2); }
  .ph3 .dy .wheel { width: 15px; height: 15px; align-self: center; margin-right: 2px; transition: transform .08s linear; }
  .ph3 .dy.hot b { color: #F2A33A; }
  .ph3 .ph-crash .ph-list.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (min-width: 761px) and (max-width: 1180px), (min-width: 761px) and (max-height: 760px) {
  .hall.three .phys.ph3 { width: 262px; padding: 8px 10px 7px; }
  .ph3 .ph-live { grid-template-columns: 78px minmax(0, 1fr); gap: 10px; }
  .hall .phys.ph3 canvas.ph-gg { width: 78px; height: 78px; }
  .hall .phys.ph3 canvas.ph-dv { height: 86px; }
  .ph3 .ph-sub, .ph3 .ph-live .ph-cap { display: none; }
  .ph3 .ph-row b { font-size: 18px; }
  .ph3 .ph-unit { font-size: 13px; }
  .ph3 .ph-list { gap: 5px; }
  .ph3 .ph-list.two { gap: 6px 10px; margin-top: 4px; }
  .ph3 .ph-row { cursor: help; }
  .ph3 .dy b { font-size: 17px; }
  .ph3 .ph-dyn { gap: 5px 8px; padding-top: 6px; }
  .ph3 .ph-legend { margin-top: 6px; padding-top: 5px; gap: 2px 10px; font-size: 11px; }
  .ph3 .ph-note { font-size: 11px; line-height: 1.25; }
  .ph3 .ph-dvwrap .ph-cap { font-size: 11px; }
}`;
function injectCss() {
  if (document.getElementById('ph3-css')) return;
  document.head.append(h('style', { id: 'ph3-css', text: CSS }));
}
const WHEEL_SVG = '<svg viewBox="-10 -10 20 20" aria-hidden="true"><circle r="8.2" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M-8 0h16M0 0v8" stroke="currentColor" stroke-width="2.2" fill="none"/><circle r="2.2" fill="currentColor"/></svg>';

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
    const dyn = (label, id, unit, wheel = false) => {
      const dd = h('dd', {});
      if (wheel) { const w = h('span', { class: 'wheel' }); w.innerHTML = WHEEL_SVG; dd.append(w); }
      dd.append(h('b', { id, text: '–' }), h('span', { text: unit }));
      return h('div', { class: 'dy', id: id + '-row' }, h('dt', { text: label }), dd);
    };
    injectCss();
    this.gg = h('canvas', { class: 'ph-gg', 'aria-hidden': 'true' });
    this.gauge = h('canvas', { class: 'ph-gauge', 'aria-hidden': 'true' });
    this.dv = h('canvas', { class: 'ph-dv', 'aria-hidden': 'true' });
    this.live = h('section', { class: 'ph-live' },
      h('div', { class: 'ph-ggwrap' }, this.gg, h('p', { class: 'ph-cap', text: 'g-g path, last 5 s; amber while braking' })),
      h('dl', { class: 'ph-list' },
        row('Kinetic energy', 'ph-ke', 'J/kg', 'ph-ke2'),
        row('Distance to stop', 'ph-stop', 'm', 'ph-stop2'),
        h('div', { class: 'ph-row ph-trig', title: 'Estimate from 20 Hz telemetry; the recorder triggers at 8 km/h' }, h('dt', { text: 'Speed change in 150 ms' }), h('dd', {}, this.gauge), h('dd', { class: 'ph-sub', text: 'Estimate from 20 Hz telemetry; the recorder triggers at 8 km/h' }))),
      this.dynEl = h('dl', { class: 'ph-dyn' }, h('h4', { title: 'Top row: measured by the car (yaw rate is worked out from lateral g and speed when the car does not send it). Bottom row: a single-track model with assumed car geometry.' }, 'Vehicle dynamics'),
        dyn('Steering', 'dy-steer', '°', true),
        dyn('Sideways', 'dy-lat', 'g'),
        dyn('Yaw rate', 'dy-yaw', '°/s'),
        dyn('Body slip', 'dy-slip', '°'),
        dyn('Roll', 'dy-roll', '°'),
        dyn('Pitch', 'dy-pitch', '°')));
    this.crash = h('section', { class: 'ph-crash', hidden: true },
      h('div', { class: 'ph-dvwrap' }, h('p', { class: 'ph-cap', id: 'ph-dvcap', text: 'Delta-V from the sealed record, km/h' }), this.dv),
      h('dl', { class: 'ph-list two' },
        row('Deceleration, 10 ms', 'ph-g', 'g', 'ph-g2'),
        row('Kinetic energy lost by the car', 'ph-e', 'J/kg', 'ph-e2'),
        row('Car travel', 'ph-s', 'm', 'ph-s2'),
        row('Occupant', 'ph-o', '', 'ph-o2')));
    this.legend = h('p', { class: 'ph-legend' },
      h('span', { class: 'ph-key k-speed' }, 'Velocity'),
      h('span', { class: 'ph-key k-accel' }, 'Acceleration'),
      h('span', { class: 'ph-key k-dv', id: 'ph-key-dv', hidden: true }, 'Delta-V'));
    this.note = h('p', { class: 'ph-note', id: 'ph-note' });
    this.el = h('aside', { class: 'phys ph3', 'aria-label': 'Physics of the test' }, this.live, this.crash, this.legend, this.note);
    hallEl.querySelector('.hall-ui').append(this.el);
    this.trail = [];
    this.dynIn = null;
    this.mode = 'live';
    this.setNote('live');
  }

  setNote(kind) {
    const t = kind === 'crash'
      ? `Crush, dummy, airbag and debris are illustrations driven by the sealed delta-V. The airbag is a simulated threshold; none is fitted.`
      : `Arrows: 1 m per 20 km/h, 2 m per g. Body slip, roll and pitch come from a model with assumed car geometry; the body motion is an illustration.${this.yawCalc ? ' Yaw rate is worked out from sideways g and speed.' : ''}`;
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
    setS($('ph-ke2'), `½v², a ${num(e / 9.80665, 1)} m drop; ${num((e * MASS_KG) / 1000, 0)} kJ at ${num(MASS_KG)} kg (assumed)`);
    const st = stopping(m.v, m.ax, !!m.brake);
    set($('ph-stop'), m.v < 0.5 ? '0' : num(st.d, st.d < 10 ? 1 : 0));
    setS($('ph-stop2'), st.measured ? `v²/2a at the measured ${num(st.aG, 2)} g` : `v²/2a if it braked now at ${num(st.aG, 1)} g (assumed)`);
    this.trail.push({ t: now, ax: m.ax, ay: m.ay, brake: !!m.brake });
    while (this.trail.length && now - this.trail[0].t > TRAIL_MS) this.trail.shift();
    this.drawGG(m, now);
    this.updateDynamics(m, now);
    this.drawGauge(dvEst);
  }

  /**
   * Vehicle dynamics from the hub (index.js), all fields optional: {steerDeg, latG, yawRateDps,
   * slipDeg, rollDeg, pitchDeg, yawMeasured}. Without a recent call the card derives them itself
   * from the live sample.
   */
  setDynamics(d) {
    if (!d || typeof d !== 'object') return;
    this.dynIn = { ...d, t: performance.now() };
  }

  updateDynamics(m, now) {
    if (!this.dynEl) return;
    const $ = (id) => this.el.querySelector('#' + id);
    const fin = (x) => typeof x === 'number' && Number.isFinite(x);
    const d = this.dynIn && now - this.dynIn.t < 600 ? this.dynIn : {};
    const v = Number(m.v) || 0;
    // steering and sideways g: the very sample the live card shows, unsmoothed, so the two agree
    const steer = Number(m.steer) || 0;
    const lat = Number(m.ay) || 0;
    const yawTel = fin(m.yaw_rate_dps) ? m.yaw_rate_dps : fin(m.yaw) ? m.yaw : null;
    const yawMeasured = d.yawMeasured === true || (!fin(d.yawRateDps) && yawTel != null);
    const yaw = fin(d.yawRateDps) ? d.yawRateDps : yawTel != null ? yawTel : yawRateDps(lat, v);
    const slip = fin(d.slipDeg) ? d.slipDeg : slipAngle(lat, v, steer);
    const att = bodyAttitude(Number(m.ax) || 0, lat);
    const roll = fin(d.rollDeg) ? d.rollDeg : att.rollDeg;
    const pitch = fin(d.pitchDeg) ? d.pitchDeg : att.pitchDeg;
    const put = (id, val, dp, tip, hot = false, text = null) => {
      set($(id), text ?? signed(val, dp));
      const r = $(id + '-row'); if (r.title !== tip) r.title = tip;
      r.classList.toggle('hot', hot);
    };
    const rw = roadWheelDeg(steer);
    const wheel = this.dynEl.querySelector('.wheel');
    if (wheel) wheel.style.transform = `rotate(${(-steer).toFixed(1)}deg)`;
    put('dy-steer', steer, 0, `Steering-wheel angle from telemetry, positive is left. Road wheels about ${num(rw, 1)}° (÷ ${STEER_RATIO}, assumed ratio).`, false, minus(String(Math.round(steer) || 0)));
    put('dy-lat', lat, 2, 'Sideways (lateral) acceleration from telemetry, g.', Math.abs(lat) > 0.6, signedCard(lat, 2));
    if (this.yawCalc !== !yawMeasured) { this.yawCalc = !yawMeasured; if (this.mode === 'live') this.setNote('live'); }
    put('dy-yaw', yaw, 1, yawMeasured ? 'Yaw rate from telemetry, degrees per second.'
      : `Yaw rate ψ′ = a_y·g / v (steady cornering), from the measured lateral g and speed.`);
    put('dy-slip', slip, 1, `Body slip β, the angle between where the car points and where it travels. Single-track model: β = a_y·(l_r / v² − m·l_f / (C_r·L)), with assumed L ${WHEELBASE_M} m, l_f ${LF_M} m, l_r ${num(LR_M, 1)} m, m ${num(MASS_KG)} kg, C_r ${num(C_REAR_NPR / 1000)} kN/rad.`, Math.abs(slip) > 3);
    put('dy-roll', roll, 1, `Body roll, leaning away from the turn. Model: ${ROLL_DEG_PER_G}°/g × lateral g (assumed gradient); the 3D body roll is an illustration.`);
    put('dy-pitch', pitch, 1, `Body pitch, + is nose down. Model: ${PITCH_DEG_PER_G}°/g × deceleration (assumed gradient); the 3D body pitch is an illustration.`);
  }

  drawGG(m, now = performance.now()) {
    const sz = sizeCanvas(this.gg); if (!sz) return;
    const { g, w, h: H } = sz;
    const { INK, INK2, RULE, ACCEL, DV, DOT } = pal();
    const small = w < 90;
    const cx = w / 2, cy = H / 2, R = Math.min(w, H) / 2 - (small ? 4 : 6);
    g.clearRect(0, 0, w, H);
    // the friction circle: 1 g (solid) and 0.5 g (dashed), forward up, left to the left
    const grad = g.createRadialGradient(cx, cy, R * 0.2, cx, cy, R);
    grad.addColorStop(0, 'rgba(255,255,255,0)'); grad.addColorStop(1, dark() ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.04)');
    g.fillStyle = grad; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
    g.lineWidth = 1; g.strokeStyle = RULE;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
    g.setLineDash([2, 3]); g.beginPath(); g.arc(cx, cy, R / 2, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
    const P = (ax, ay) => [cx - Math.max(-1.2, Math.min(1.2, ay)) * R, cy - Math.max(-1.2, Math.min(1.2, ax)) * R];
    // the trail: the last seconds of the path through the circle; braking samples in amber
    g.lineCap = 'round'; g.lineJoin = 'round';
    const n = this.trail.length;
    let peak = null;
    for (let i = 1; i < n; i++) {
      const a = this.trail[i - 1], b = this.trail[i];
      const age = (now - b.t) / TRAIL_MS;
      g.globalAlpha = Math.max(0.06, 0.85 * (1 - age) ** 1.4);
      g.strokeStyle = b.brake ? DV : ACCEL;
      g.lineWidth = small ? 1.6 : 2.2;
      g.beginPath(); g.moveTo(...P(a.ax, a.ay)); g.lineTo(...P(b.ax, b.ay)); g.stroke();
    }
    for (const s of this.trail) { const k = Math.hypot(s.ax, s.ay); if (!peak || k > peak.k) peak = { k, s }; }
    g.globalAlpha = 1;
    // the largest combined g on the trail: a hollow ring
    if (peak && peak.k > 0.15) {
      const [px, py] = P(peak.s.ax, peak.s.ay);
      g.strokeStyle = INK; g.lineWidth = 1.2; g.beginPath(); g.arc(px, py, small ? 4 : 5.5, 0, 7); g.stroke();
    }
    const [x, y] = P(m.ax, m.ay);
    g.fillStyle = DOT; g.beginPath(); g.arc(x, y, small ? 4.5 : 5.5, 0, 7); g.fill();
    g.fillStyle = m.brake ? DV : ACCEL; g.beginPath(); g.arc(x, y, small ? 3.2 : 4, 0, 7); g.fill();
    g.font = `600 ${small ? 9 : 10}px ${FONT_UI}`; g.fillStyle = INK2; g.textBaseline = 'middle';
    g.textAlign = 'center';
    g.fillText('brake', cx, Math.min(H - 5, cy + R - (small ? 6 : 8)));
    if (!small) {
      g.fillText('accel', cx, cy - R + 8);
      g.textAlign = 'left'; g.fillText('L', cx - R + 3, cy - 7);
      g.textAlign = 'right'; g.fillText('R', cx + R - 3, cy - 7);
      g.textAlign = 'left'; g.fillText('1 g', cx + R * 0.72, cy + R * 0.78);
    }
    const mag = Math.hypot(m.ax, m.ay);
    g.font = `700 ${small ? 12 : 15}px ${FONT_NUM}`; g.fillStyle = INK; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
    g.fillText(`${num(mag, 2)} g`, w - 1, small ? 10 : 13);
  }

  drawGauge(dv) {
    const sz = sizeCanvas(this.gauge); if (!sz) return;
    const { g, w, h: H } = sz;
    const { INK, ACCEL, DV, RULE } = pal();
    g.clearRect(0, 0, w, H);
    const MAX = 10, X = (k) => 1 + (Math.min(MAX, Math.max(0, k)) / MAX) * (w - 44);
    const y = 6, bh = 8;
    g.fillStyle = RULE; g.fillRect(1, y, w - 44, bh);
    const v = Math.abs(dv);
    g.fillStyle = v >= TRIGGER_KMH ? DV : ACCEL;
    g.fillRect(1, y, X(v) - 1, bh);
    g.strokeStyle = INK; g.lineWidth = 2;
    g.beginPath(); g.moveTo(X(TRIGGER_KMH), y - 4); g.lineTo(X(TRIGGER_KMH), y + bh + 4); g.stroke();
    g.font = `700 15px ${FONT_NUM}`; g.fillStyle = INK; g.textAlign = 'right'; g.textBaseline = 'middle';
    g.fillText(`${num(v, 1)} km/h`, w, y + bh / 2 + 1);
  }

  /* ---------------- the crash, from the sealed record ---------------- */
  /**
   * The crash instruments at record time ms. Once the replay has reached the end of the
   * record (or the record is sealed and shown at rest: final), the headline numbers are the
   * peaks, not the values at the last sample.
   */
  updateCrash(P, ms, final = false) {
    const $ = (id) => this.el.querySelector('#' + id);
    if (!P || !P.v) return;
    ms = Math.min(ms, P.end);
    const done = final || ms >= P.end;
    const k = Math.min(P.n - 1, Math.max(1, Math.ceil(ms / 10)));
    let pk = 0; for (let i = 1; i <= k; i++) pk = Math.max(pk, Math.abs(P.g[i]));
    const gi = ms > 0 ? Math.abs(P.g[Math.min(P.n - 1, Math.max(1, Math.ceil(ms / 10)))]) : 0;
    set($('ph-g').parentElement.previousElementSibling, done ? 'Peak deceleration, 10 ms' : 'Deceleration, 10 ms');
    set($('ph-g'), num(done ? P.peakG : gi, 1));
    setS($('ph-g2'), done
      ? `At ${P.peakAt[0]}–${P.peakAt[1]} ms, from the delta-V slope`
      : ms >= P.peakAt[1] ? `Peak ${num(P.peakG, 1)} g at ${P.peakAt[0]}–${P.peakAt[1]} ms, from the delta-V slope`
        : `Peak so far ${num(pk, 1)} g, from the delta-V slope`);
    const v = P.v0 + at(P.dv, ms);
    const dE = 0.5 * ((P.v0 / 3.6) ** 2 - (v / 3.6) ** 2);
    set($('ph-e'), num(Math.max(0, dE), 1));
    setS($('ph-e2'), `½(v₀² − v²), a ${num(Math.max(0, dE) / 9.80665, 1)} m drop; ${num((Math.max(0, dE) * MASS_KG) / 1000, 0)} kJ at ${num(MASS_KG)} kg (assumed); some of it moves what was hit`);
    set($('ph-s'), num(at(P.s, ms), 2));
    setS($('ph-s2'), `∫v dt from ${num(P.v0, 1)} km/h`);
    set($('ph-dvcap'), P.trigger != null && ms >= P.trigger
      ? `Delta-V from the sealed record, km/h. Part 563 trigger at ${P.trigger} ms (shaded: its 150 ms window)`
      : 'Delta-V from the sealed record, km/h');
    const i1 = Math.min(250, Math.round(ms));
    const occ = P.occ[i1];
    let occMax = 0; for (let i = 0; i <= i1; i++) occMax = Math.max(occMax, P.occ[i]);
    const oiv = P.oiv && ms >= P.oiv.ms ? `. If unbelted (flail-space model): hits the interior at ${num(P.oiv.ms_s, 1)} m/s` : '';
    if (done) {
      // after the replay: the largest forward excursion is the headline
      set($('ph-o').parentElement.previousElementSibling, P.belted ? 'Occupant, belted' : 'Occupant, unbelted');
      set($('ph-o'), `${num(occMax * 100, 0)} cm`);
      setS($('ph-o2'), `Furthest forward in the car (model)${oiv}`);
    } else {
      set($('ph-o').parentElement.previousElementSibling, 'Occupant');
      set($('ph-o'), P.belted ? 'Belted' : 'Unbelted');
      setS($('ph-o2'), `${P.belted ? 'Moves' : 'Flies'} ${num(Math.max(0, occ) * 100, 0)} cm forward in the car (model), most so far ${num(occMax * 100, 0)} cm${oiv}`);
    }
    this.drawDv(P, ms);
  }

  drawDv(P, ms) {
    const sz = sizeCanvas(this.dv); if (!sz) return;
    const { g, w, h: H } = sz;
    const { INK, INK2, RULE, DV, WIN, DOT, CHIP } = pal();
    g.clearRect(0, 0, w, H);
    const L = 30, R = w - 8, T = 6, B = H - 18;
    const lo = -Math.max(30, Math.ceil((Math.abs(P.maxDv) + 4) / 10) * 10);
    const X = (t) => L + (t / 250) * (R - L), Y = (v) => T + (v / lo) * (B - T);
    g.font = `600 12px ${FONT_NUM}`; g.fillStyle = INK2; g.textBaseline = 'middle'; g.textAlign = 'right';
    g.fillText('0', L - 6, Y(0)); g.fillText(minus(String(lo)), L - 6, Y(lo));
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    // the time ticks: '250 ms' ends at the right edge; a tick label that would touch it is left out (narrow cards)
    const endW = g.measureText('250 ms').width, endX0 = Math.min(w - 1, R + 6) - endW;
    for (const t of [0, 50, 100, 150, 200]) { const tw = g.measureText(String(t)).width; if (X(t) + tw / 2 + 6 < endX0) g.fillText(String(t), X(t), H - 3); }
    g.textAlign = 'right'; g.fillText('250 ms', Math.min(w - 1, R + 6), H - 3); g.textAlign = 'center';
    g.strokeStyle = RULE; g.lineWidth = 1;
    g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(R, Y(0)); g.moveTo(L, T); g.lineTo(L, B); g.stroke();
    // labels are placed in order and never overlap: each claims a box, the next one moves off it
    const boxes = [];
    const hits = (b) => boxes.some((o) => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0);
    const place = (text, font, color, cands, chip = false) => {
      g.font = font;
      const tw = g.measureText(text).width;
      for (const [x, y, al] of cands) {
        const x0 = al === 'left' ? x : al === 'right' ? x - tw : x - tw / 2;
        const b = { x0: x0 - 3, x1: x0 + tw + 3, y0: y - 11, y1: y + 3 };
        if (b.x0 < L - 2 || b.x1 > w || b.y0 < 0 || b.y1 > B + 1 || hits(b)) continue;
        boxes.push(b);
        if (chip) { g.fillStyle = CHIP; g.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); }
        g.fillStyle = color; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
        g.fillText(text, x0, y);
        return true;
      }
      return false;
    };
    // the curve claims its own space first (sampled every 10 ms)
    for (let t = 0; t <= ms; t += 10) { const x = X(t), y = Y(at(P.dv, t)); boxes.push({ x0: x - 2, x1: x + 2, y0: y - 3, y1: y + 3 }); }
    // thresholds
    g.setLineDash([4, 4]); g.strokeStyle = INK2; g.lineWidth = 1;
    const th = [];
    for (const [v, lab] of [[-TRIGGER_KMH, 'trigger 8'], [-LOCK_KMH, 'lock 25']]) {
      if (v < lo) continue;
      g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke();
      th.push([v, lab]);
    }
    g.setLineDash([]);
    // the 150 ms window that fired the trigger
    let trig = null;
    if (P.trigger != null && ms >= P.trigger) {
      g.fillStyle = WIN;
      g.fillRect(X(Math.max(0, P.trigger - 150)), T, X(P.trigger) - X(Math.max(0, P.trigger - 150)), B - T);
      g.strokeStyle = INK; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(X(P.trigger), T); g.lineTo(X(P.trigger), B); g.stroke();
      boxes.push({ x0: X(P.trigger) - 1, x1: X(P.trigger) + 1, y0: T, y1: B });
      trig = P.trigger;
    }
    // the trace up to the cursor
    g.strokeStyle = DV; g.lineWidth = 2.5; g.lineJoin = 'round'; g.lineCap = 'round';
    g.beginPath();
    for (let t = 0; t <= ms; t += 2) { const x = X(t), y = Y(at(P.dv, t)); t ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
    const v = at(P.dv, ms);
    g.fillStyle = DOT; g.beginPath(); g.arc(X(ms), Y(v), 5, 0, 7); g.fill();
    g.fillStyle = DV; g.beginPath(); g.arc(X(ms), Y(v), 3.5, 0, 7); g.fill();
    boxes.push({ x0: X(ms) - 6, x1: X(ms) + 6, y0: Y(v) - 6, y1: Y(v) + 6 });
    if (P.deploy != null && ms >= P.deploy) {
      g.fillStyle = TARGET; g.strokeStyle = '#24272C'; g.lineWidth = 1.2;
      g.beginPath(); g.arc(X(P.deploy), Y(at(P.dv, P.deploy)), 4, 0, 7); g.fill(); g.stroke();
    }
    // labels, most important first: the maximum, then the trigger time, then the threshold names
    if (P.maxDvMs != null && ms >= P.maxDvMs) {
      const xm = X(P.maxDvMs), ym = Y(P.maxDv), f = `700 14px ${FONT_NUM}`, t = `max ${num(P.maxDv, 1)} km/h at ${P.maxDvMs} ms`;
      place(t, f, INK, [[R, ym + 16, 'right'], [xm + 6, ym + 16, 'left'], [xm - 6, ym + 16, 'right'], [R, ym - 8, 'right'], [xm + 6, ym - 8, 'left'], [xm - 6, ym - 8, 'right']], true);
    }
    if (trig != null) place(`${trig} ms`, `600 11px ${FONT_UI}`, INK, [[X(trig) + 4, B - 4, 'left'], [X(trig) - 4, B - 4, 'right'], [X(trig) + 4, T + 11, 'left']], true);
    for (const [vv, lab] of th) place(lab, `500 11px ${FONT_UI}`, INK2, [[R, Y(vv) - 3, 'right'], [R, Y(vv) + 12, 'right'], [L + 4, Y(vv) + 12, 'left']]);
  }
}
