/* The test hall: live view and the one loud moment (approach, impact,
 * high-speed camera, amber flood, the block dropping onto the shelf).
 * SPDX-License-Identifier: Apache-2.0 */
import { $, clamp, ease, easeOut, easeIn, fitCanvas, reducedMotion, FONT_NUM, FONT_UI, hashFrag, minus, rng } from './util.js';
import { layout, drawScene, thumbRect, renderThumb, placeObstacle, makeDebris, zeroIndex, CAR_M, WHEEL_R_M } from './scene.js';
import { drawResin, makeBubbles, makeCaustics } from './resin.js';

const G0 = 9.81;
/* Scenario timing from src/common/scenario.c (seconds after the scenario starts). */
export const PLAN = {
  frontal: { impact: 7.5, brake: 6.45, a: 0.9 * G0, kind: 'barrier', label: 'Barrier ahead' },
  'rear-end': { impact: 6.7, brake: 6.0, a: 0.8 * G0, kind: 'car', label: 'Stopped car ahead' },
  pothole: { impact: 6.0, kind: 'pothole' },
};
const SLOW = 10;               // time dilation of the high-speed camera
const FLOOD_S = 1.9, CRYSTAL_S = 1.0, ETCH_S = 0.7, HOLD_S = 1.4, DROP_S = 1.35;
const APPROACH_S = 2.4;        // the camera pulls back this long before impact
const ZOOM_OUT = { barrier: 0.42, car: 0.62 };

/** Speed at time zero, from the sealed record itself. */
export function recordSpeed(rec) {
  return rec?.pre ? rec.pre.speed_kmh[zeroIndex(rec)] : null;
}

export class Hall {
  constructor(canvas) {
    this.c = canvas;
    this.el = canvas.closest('.hall');
    this.v = 0; this.vTel = 0;
    this.dist = 0; this.wheelAng = 0; this.wheelDelta = 0;
    this.tel = null;
    this.signal = false;
    this.scn = null; this.tau = null; this.tauAt = 0;
    this.contact = false; this.crumple = 0; this.lurch = 0; this.airbag = 0;
    this.bounceT = null; this.potholeSeen = 0;
    this.zoom = 1;
    this.debris = null;
    this.seq = null;            // the crash sequence in progress
    this.absPhase = 0;
    this.last = performance.now();
    this.dirty = true;
    this.visible = true;
    new ResizeObserver(() => { this.dirty = true; this.avoid = null; }).observe(canvas);
    new IntersectionObserver((es) => { this.visible = es.some((e) => e.isIntersecting); this.dirty = true; }).observe(this.el);
    document.addEventListener('visibilitychange', () => { this.dirty = true; });
    requestAnimationFrame((t) => this.frame(t));
  }

  /* ---------------- inputs ---------------- */
  update(m, tau) {
    const p = this.tel;
    this.tel = m;
    this.vTel = m.v;
    if (tau != null) { this.tau = tau; this.tauAt = performance.now(); }
    if (!p || p.v !== m.v || p.brake !== m.brake || p.abs !== m.abs || p.belt !== m.belt || p.crashed !== m.crashed || p.scn !== m.scn) this.dirty = true;
  }
  setSignal(on) {
    if (this.signal === on) return;
    this.signal = on;
    if (!on) this.vTel = 0;
    this.dirty = true;
  }
  scenario(name, known) {
    this.scn = name;
    this.tau = known ? 0 : null;
    this.tauAt = performance.now();
    this.contact = false; this.crumple = 0; this.lurch = 0; this.airbag = 0;
    this.bounceT = null; this.potholeSeen = 0; this.debris = null;
    if (this.seq && (this.seq.phase === 'impact' || this.seq.phase === 'wait')) this.abort();
    this.dirty = true;
  }
  tauNow() {
    if (this.tau == null) return null;
    return this.tau + Math.min(0.15, (performance.now() - this.tauAt) / 1000);
  }

  /** Bring the hall and the shelf under it into view (before a crash, so the drop can be seen). */
  reveal() {
    const r = this.el.getBoundingClientRect();
    const sh = document.querySelector('.shelf-scroll').getBoundingClientRect();
    if (r.top >= -2 && sh.bottom <= innerHeight + 2) return;
    const fitsFromTop = sh.bottom - r.top + (r.top + scrollY) <= innerHeight;
    window.scrollTo({ top: fitsFromTop ? 0 : scrollY + r.top, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  /** The recorder says it's capturing: cut to the high-speed camera. */
  crash() {
    if (this.seq) return;
    const plan = PLAN[this.scn];
    this.contact = true;
    this.zoom = 1;
    const reduced = reducedMotion();
    this.seq = { phase: 'impact', t0: performance.now(), rec: null, kind: plan?.kind || 'barrier', reduced };
    this.debris = reduced ? null : { list: makeDebris(Math.round(performance.now())), t: 0 };
    $('slowmo').hidden = false;
    this.el.classList.add('camera');
    if (reduced) this.seq.phase = 'wait';
    this.reveal();
    this.dirty = true;
  }
  /** The record it sealed. */
  sealed(rec) {
    if (!this.seq) return false;
    this.seq.rec = rec;
    return true;
  }
  abort() {
    $('slowmo').hidden = true;
    this.el.classList.remove('camera', 'resin');
    this.seq = null;
    this.dirty = true;
  }
  busy() { return !!this.seq; }

  /* ---------------- the frame loop: draws only when something changed ---------------- */
  frame(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    requestAnimationFrame((t) => this.frame(t));
    if (document.hidden || (!this.visible && !this.seq)) return;
    this.live(dt);
    const bouncing = this.bounceT != null && now - this.bounceT < 650;
    const zooming = Math.abs(this.zoom - this.zoomTarget()) > 0.002;
    if (!(this.dirty || this.seq || this.v > 0.01 || bouncing || zooming)) return;
    this.dirty = false;
    try { this.render(now, dt); } catch (e) { console.error(e); }
  }

  live(dt) {
    const rm = reducedMotion();
    const frozen = this.seq || (this.contact && this.scn === 'frontal');
    this.v += (this.vTel - this.v) * Math.min(1, dt * 10);
    if (Math.abs(this.v - this.vTel) < 0.05) this.v = this.vTel;
    const ms = frozen || rm ? 0 : this.v / 3.6;
    this.dist += ms * dt;
    this.wheelDelta = rm ? 0 : (ms / WHEEL_R_M) * (1 / 60);
    this.wheelAng += (ms / WHEEL_R_M) * dt;
    this.absPhase += dt;
    // the approach: pull the camera back so the obstacle can be seen coming; cut back in at impact
    const zt = this.zoomTarget();
    if (this.contact || this.seq || rm) this.zoom = zt;
    else this.zoom += (zt - this.zoom) * Math.min(1, dt * 2.6);
  }
  zoomTarget() {
    const plan = PLAN[this.scn];
    const tau = this.tauNow();
    if (!plan || !ZOOM_OUT[plan.kind] || this.contact || this.seq || tau == null || reducedMotion()) return 1;
    return tau > plan.impact - APPROACH_S && tau < plan.impact + 1 ? ZOOM_OUT[plan.kind] : 1;
  }

  /** Where is the obstacle? Distance (m) from the car's front to it, predicted from the scenario plan. */
  gapM() {
    const plan = PLAN[this.scn];
    const tau = this.tauNow();
    if (!plan || tau == null) return null;
    const v = this.v / 3.6;
    if (plan.kind === 'pothole') return v * (plan.impact - tau);
    if (this.contact) return 0;
    if (tau >= plan.impact) return 0;
    if (tau < plan.brake) {
      const tb = plan.impact - plan.brake;
      return v * (plan.brake - tau) + Math.max(0, v * tb - 0.5 * plan.a * tb * tb);
    }
    const T = plan.impact - tau;
    return Math.max(0, v * T - 0.5 * plan.a * T * T);
  }

  scene(Lay, now) {
    const t = this.tel;
    const plan = PLAN[this.scn];
    const rm = reducedMotion();
    let carX = Lay.rear, obstacle = null, pothole = null, board = null;
    const gap = this.gapM();
    if (plan && plan.kind !== 'pothole') {
      if (gap != null && gap <= 0 && !this.contact) this.contact = true;
      const front = Lay.rear + Lay.L;
      const onScreen = gap != null && front + gap * Lay.pxm < Lay.W + 40;
      if (this.contact || (onScreen && !rm)) {
        const pl = placeObstacle(Lay, plan.kind, this.contact ? 0 : gap * Lay.pxm, this.contact, this.crumple);
        carX = pl.carX; obstacle = pl.obstacle;
      }
      if (!this.contact && !this.seq && gap != null && (rm || !onScreen)) board = { label: plan.label, m: gap };
    }
    if (plan && plan.kind === 'pothole' && gap != null) {
      const frontWheel = carX + Lay.L * 0.79;
      const px = frontWheel + gap * Lay.pxm;
      if (px > -50 && px < Lay.W + 50) pothole = px;
      // jolt when each wheel drops in
      const wb = 0.6 * CAR_M;
      if (gap <= 0 && this.potholeSeen === 0) { this.potholeSeen = 1; this.bounceT = now; this.bounceA = 1; }
      if (gap <= -wb && this.potholeSeen === 1) { this.potholeSeen = 2; this.bounceT = now; this.bounceA = 0.7; }
    }
    let bounce = 0;
    if (this.bounceT != null && !rm) {
      const s = (now - this.bounceT) / 1000;
      bounce = s < 0.6 ? this.bounceA * Lay.pxm * 0.09 * Math.exp(-s * 7) * Math.cos(s * 32) : 0;
    }
    const still = this.seq || (this.contact && this.scn === 'frontal') || rm;
    const pxPerFrame = still ? 0 : (this.v / 3.6) * Lay.pxm / 60;
    const brake = !!t?.brake;
    const abs = !!t?.abs;
    // ABS: a gentle 2.5 Hz pulse of the brake glow (below the 3-flashes-a-second limit)
    const glow = brake ? (abs && !rm ? 0.55 + 0.45 * Math.sin(this.absPhase * 2 * Math.PI * 2.5) : 0.8) : 0;
    return {
      floorOff: this.dist * Lay.pxm, dist: this.dist, pxPerFrame, blur: rm || this.seq ? 0 : clamp((this.v - 25) / 90, 0, 1),
      carX, crumple: this.crumple, brake, belt: t ? t.belt !== 0 : true, brakeGlow: glow,
      airbag: this.airbag, lurch: this.lurch, wheelAng: this.wheelAng, wheelDelta: this.wheelDelta,
      bounce, obstacle, pothole, board, camera: !!this.seq, avoid: this.avoidRect(),
      debris: this.debris ? { list: this.debris.list, x: Lay.rear + Lay.L, t: this.debris.t } : null,
    };
  }

  /** The HTML readout's horizontal extent over the canvas: no ruler labels under it. */
  avoidRect() {
    if (this.avoid !== null && this.avoid !== undefined) return this.avoid || null;
    const ro = this.el.querySelector('.hall-readout');
    const cr = this.c.getBoundingClientRect(), r = ro.getBoundingClientRect();
    const inside = r.bottom <= cr.bottom + 1 && r.top >= cr.top - 1;
    this.avoid = inside ? { x0: r.left - cr.left, x1: r.right - cr.left } : false;
    return this.avoid || null;
  }

  render(now, dt) {
    const { g, w: W, h: H, dpr } = fitCanvas(this.c, 1.5);
    const Lay = layout(W, H, this.zoom, dpr);
    // Mid-width windows: keep the car clear of the HTML readout that overlays the hall.
    const av = Lay.mobile ? null : this.avoidRect();
    if (av) Lay.rear = Math.max(Lay.rear, Math.min(av.x1 + 24, W - Lay.L * 1.04));
    this.Lay = Lay;
    const s = this.seq;
    if (s && s.phase !== 'impact' && s.phase !== 'wait' && s.phase !== 'drop') { this.advanceResin(g, W, H, now, s); return; }
    if (s && (s.phase === 'impact' || s.phase === 'wait')) this.advanceImpact(now, s);
    const S = this.scene(Lay, now);
    this.lastS = S;
    g.clearRect(0, 0, W, H);
    g.save();
    if (s && !s.reduced && s.phase === 'impact') {           // camera shake for the first instants
      const e = (now - s.t0) / 1000;
      if (e < 0.18) { const k = 7 * (1 - e / 0.18), r = rng(Math.round(now)); g.translate((r() - 0.5) * 2 * k, (r() - 0.5) * 2 * k); }
    }
    drawScene(g, Lay, S);
    g.restore();
    if (!this.signal && !s) {                                  // no telemetry: grey the hall out
      g.fillStyle = 'rgba(228,229,225,.6)';
      g.fillRect(0, 0, W, H);
    }
    if (s && (s.phase === 'impact' || s.phase === 'wait')) this.cameraOverlay(g, Lay, now, s);
    if (s && s.phase === 'drop') this.advanceDrop(now, s);
    void dt;
  }

  /* ---------------- impact: the high-speed camera ---------------- */
  dvAt(ms) {
    const rec = this.seq?.rec;
    if (!rec) return null;
    const i = clamp(ms / 10, 0, rec.dv_kmh.length - 1);
    const a = Math.floor(i), b = Math.min(rec.dv_kmh.length - 1, a + 1);
    return rec.dv_kmh[a] + (rec.dv_kmh[b] - rec.dv_kmh[a]) * (i - a);
  }
  advanceImpact(now, s) {
    const elapsed = (now - s.t0) / 1000;
    // the camera can't run ahead of the data: until the record arrives it holds the frame
    // at time zero, and the slow-motion clock starts when the record lands, so neither the
    // picture nor the number depends on how long the record took to arrive;
    // with only the trigger seal so far, run as far as its delta-V goes
    const rec = s.rec;
    if (rec && s.recAt == null) s.recAt = now;
    let ms = s.reduced ? 250 : rec ? clamp((now - s.recAt) / SLOW, 0, 250) : 0;
    const complete = rec && (!rec.preOnly || elapsed > 10);
    if (rec && !complete) ms = Math.min(ms, (rec.dv_kmh.length - 1) * 10);
    s.ms = Math.max(s.ms || 0, ms);
    const max = rec ? Math.max(1, Math.abs(rec.max_dv_kmh)) : 40;
    const cmax = rec ? clamp(max / 40, 0.35, 1) : (s.kind === 'barrier' ? 0.9 : 0.5);
    const dv = rec ? Math.abs(this.dvAt(s.ms)) : (s.ms / 250) * max * 0.3;
    // crush only grows: the frame freezes at maximum crush, never after a rebound
    this.crumple = Math.max(this.crumple, clamp(dv / max, 0, 1) * cmax);
    this.lurch = Math.max(this.lurch, clamp(dv / max, 0, 1));
    const bag = rec ? rec.airbag : s.kind === 'barrier';
    this.airbag = bag ? clamp((dv - 8) / 6, 0, 1) : 0;
    if (this.debris) this.debris.t = s.ms / 1000;
    // the clock shows crash time from the record only: until the record lands it is
    // hidden, so no number ever stands next to the wait (that would read as a seal time)
    $('slowmo-ms').textContent = `+${Math.round(s.ms)}`;
    document.querySelector('.slowmo-clock').hidden = !rec;
    const sub = document.querySelector('.slowmo-sub');
    if (!rec) sub.textContent = 'Waiting for the sealed record';
    else if (rec && !complete && s.ms >= (rec.dv_kmh.length - 1) * 10) sub.textContent = 'Sealed at the trigger, completing the record';
    else sub.textContent = s.reduced ? 'Crash recorded: 250 ms after time zero' : 'after time zero, slowed 10 times';
    if (complete && s.ms >= Math.min(250, (rec.dv_kmh.length - 1) * 10)) {
      if (!s.endAt) s.endAt = now;
      if (now - s.endAt > (s.reduced ? 0 : 500)) this.startResin(now, s);
    }
    if (!rec && elapsed > 12) {                 // nothing came back
      this.abort();
      this.onNoRecord?.();
    }
  }

  cameraOverlay(g, Lay, now, s) {
    const { W, H } = Lay;
    // registration marks of the camera frame
    g.strokeStyle = '#24272C'; g.lineWidth = 2;
    const m = 14, l = 26;
    for (const [x, y, sx, sy] of [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]]) {
      g.beginPath(); g.moveTo(x, y + sy * l); g.lineTo(x, y); g.lineTo(x + sx * l, y); g.stroke();
    }
    // delta-V drawn on the wall's measurement grid
    this.wallPlot(g, Lay, s);
    // the strobe: one white flash
    const e = (now - s.t0) / 1000;
    if (!s.reduced && e < 0.32) {
      g.fillStyle = `rgba(255,255,255,${0.94 * (1 - easeOut(e / 0.32))})`;
      g.fillRect(0, 0, W, H);
    }
  }

  wallPlot(g, Lay, s) {
    const { W, H } = Lay;
    const box = Lay.mobile
      ? { x: 34, y: H * 0.2, w: W * 0.44, h: H * 0.3 }
      : { x: Math.max(64, W * 0.045), y: H * 0.22, w: W * 0.3, h: H * 0.32 };
    const lo = -Math.max(45, Math.ceil((Math.abs(s.rec?.max_dv_kmh || 40) + 4) / 5) * 5);
    const X = (ms) => box.x + (ms / 250) * box.w;
    const Y = (v) => box.y + (v / lo) * box.h;
    g.save();
    g.font = `600 13px ${FONT_UI}`;
    g.fillStyle = '#24272C';
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    if (!Lay.mobile) g.fillText('Delta-V from the sealed record, km/h', box.x, box.y - 12);
    g.strokeStyle = '#24272C'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(box.x, box.y); g.lineTo(box.x + box.w, box.y); g.stroke();
    g.font = `600 13px ${FONT_NUM}`;
    g.fillStyle = '#24272C';
    g.textAlign = 'right';
    g.fillText('0', box.x - 8, box.y + 4);
    g.fillText(minus(String(lo)), box.x - 8, Y(lo) + 4);
    g.strokeStyle = '#24272C'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(box.x, box.y); g.lineTo(box.x, Y(lo)); g.stroke();
    g.textAlign = 'center';
    const ticks = Lay.mobile ? [0, 100, 200] : [0, 50, 100, 150, 200, 250];
    for (const ms of ticks) g.fillText(`${ms}`, X(ms), Y(lo) + 18);
    g.textAlign = 'left';
    g.fillText('ms', box.x + box.w + 8, Y(lo) + 18);
    // thresholds: labels at the right end, above the line, on a plaster chip
    g.setLineDash([6, 5]); g.lineWidth = 1.2; g.strokeStyle = '#24272C';
    for (const [v, label] of [[-8, 'Trigger, 8 km/h'], [-25, 'Lock, 25 km/h']]) {
      g.beginPath(); g.moveTo(box.x, Y(v)); g.lineTo(box.x + box.w, Y(v)); g.stroke();
      if (Lay.mobile) continue;
      g.font = `500 13px ${FONT_UI}`;
      const tw = g.measureText(label).width;
      g.fillStyle = 'rgba(236,237,233,.92)';
      g.fillRect(box.x + box.w - tw - 6, Y(v) - 20, tw + 6, 16);
      g.fillStyle = '#24272C'; g.textAlign = 'right';
      g.fillText(label, box.x + box.w - 3, Y(v) - 7);
    }
    g.setLineDash([]);
    const rec = s.rec;
    if (rec) {
      g.strokeStyle = '#B8650F'; g.lineWidth = 3; g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      const end = s.ms;
      for (let ms = 0; ms <= end; ms += 2) {
        const v = this.dvAt(ms);
        ms ? g.lineTo(X(ms), Y(v)) : g.moveTo(X(ms), Y(v));
      }
      g.stroke();
      const v = this.dvAt(end);
      g.fillStyle = '#ECEDE9'; g.beginPath(); g.arc(X(end), Y(v), 7, 0, 7); g.fill();
      g.fillStyle = '#B8650F'; g.beginPath(); g.arc(X(end), Y(v), 5, 0, 7); g.fill();
      // once the curve has passed the record's maximum delta-V, the big number is
      // that maximum, on a ring at its point, not the value at the end of the window
      const pk = rec.phase === 'full' && Number.isFinite(rec.max_dv_kmh) && rec.max_dv_time_ms != null
        ? { ms: rec.max_dv_time_ms, v: rec.max_dv_kmh } : null;
      if (pk && end >= pk.ms) {
        g.strokeStyle = '#24272C'; g.lineWidth = 2;
        g.beginPath(); g.arc(X(pk.ms), Y(pk.v), 9, 0, 7); g.stroke();
        const big = `${minus(pk.v.toFixed(1))} km/h`;
        g.font = `800 ${Lay.mobile ? 15 : 24}px ${FONT_NUM}`;
        const bw = g.measureText(big).width;
        g.font = `600 ${Lay.mobile ? 12 : 14}px ${FONT_UI}`;
        const cap = `maximum, at ${pk.ms} ms`;
        const cw = g.measureText(cap).width;
        const lx = X(pk.ms) + 14, by = Y(pk.v) - (Lay.mobile ? 14 : 18);
        g.fillStyle = 'rgba(236,237,233,.92)';
        g.fillRect(lx - 4, by - (Lay.mobile ? 30 : 42), Math.max(bw, cw) + 8, Lay.mobile ? 36 : 48);
        g.fillStyle = '#24272C'; g.textAlign = 'left';
        g.fillText(cap, lx, by - (Lay.mobile ? 16 : 24));
        g.font = `800 ${Lay.mobile ? 15 : 24}px ${FONT_NUM}`;
        g.fillText(big, lx, by);
      } else {
        g.font = `800 ${Lay.mobile ? 15 : 24}px ${FONT_NUM}`; g.fillStyle = '#24272C'; g.textAlign = 'left';
        g.fillText(`${minus(v.toFixed(1))} km/h`, X(end) + 10, Y(v) + 8);
      }
      // trigger crossing: the calibration-yellow marker
      const ti = rec.dv_kmh.findIndex((d) => d <= -8);
      if (ti >= 0 && ti * 10 <= end) {
        g.fillStyle = '#F2C200'; g.strokeStyle = '#24272C'; g.lineWidth = 1.5;
        g.beginPath(); g.arc(X(ti * 10), Y(-8), 5, 0, 7); g.fill(); g.stroke();
      }
    } else {
      g.font = `500 15px ${FONT_UI}`; g.fillStyle = '#24272C'; g.textAlign = 'left';
      g.fillText('Waiting for the recorder to seal the record', box.x, box.y + 28);
    }
    g.restore();
  }

  /* ---------------- the amber ---------------- */
  startResin(now, s) {
    const Lay = this.Lay;
    const { W, H } = Lay;
    const S = this.lastS;
    // the impact speed from the record is part of the evidence: cut it into the frame before freezing
    this.burnSpeed(s.rec);
    const fr = document.createElement('canvas');
    fr.width = this.c.width; fr.height = this.c.height;
    fr.getContext('2d').drawImage(this.c, 0, 0);
    s.frozen = fr;
    // the block's picture: a clean 4:3 crop around the car, without the overlays
    s.thumbRect = thumbRect(Lay, S.carX);
    s.thumb = renderThumb(Lay, S);
    s.bubbles = makeBubbles(W, H, s.rec.seq);
    s.caustics = makeCaustics(W, H, s.rec.seq * 13 + 1);
    s.focus = { x: S.carX + Lay.L * 0.55, y: Lay.gy - Lay.L * 0.16 };
    s.phase = s.reduced ? 'hold' : 'flood';
    s.pt = now;
    $('slowmo').hidden = true;
    this.el.classList.remove('camera');
    this.el.classList.add('resin');
    this.onFreeze?.(s.rec, s.thumb);
  }

  advanceResin(g, W, H, now, s) {
    const e = (now - s.pt) / 1000;
    const rec = s.rec;
    const lines = this.etchLines(W, H, rec);
    const base = { bubbles: s.bubbles, caustics: s.caustics, focus: s.focus, refr: 1 };
    let st;
    if (s.phase === 'flood') {
      const p = ease(e / FLOOD_S);
      st = { ...base, level: H + 30 - p * (H + 110), t: e, amp: 1, set: 0 };
      if (e >= FLOOD_S) { s.phase = 'crystal'; s.pt = now; s.tFreeze = e; }
    } else if (s.phase === 'crystal') {
      const p = clamp(e / CRYSTAL_S, 0, 1);
      st = { ...base, level: -80, t: s.tFreeze, amp: 1 - p, sweep: p, set: ease(p) };
      if (e >= CRYSTAL_S) { s.phase = 'etch'; s.pt = now; }
    } else if (s.phase === 'etch') {
      st = { ...base, level: -80, t: s.tFreeze, amp: 0, set: 1, etch: { lines, p: e / ETCH_S } };
      if (e >= ETCH_S + HOLD_S) { this.startDrop(now, s); }
    } else if (s.phase === 'hold') {           // reduced motion: the sealed state, shown directly
      st = { ...base, level: -80, t: 0, amp: 0, set: 1, etch: { lines, p: 1 } };
      if (e >= 3.2) { this.finish(s); return; }
    } else if (s.phase === 'predrop') {        // waiting for the page to bring the shelf into view
      st = { ...base, level: -80, t: s.tFreeze || 0, amp: 0, set: 1, etch: { lines, p: 1 } };
      if (now >= s.dropAt) this.beginDrop(now, s);
    }
    g.clearRect(0, 0, W, H);
    drawResin(g, s.frozen, W, H, st);
  }

  burnSpeed(rec) {
    const v = recordSpeed(rec);
    if (v == null) return;
    const text = v.toFixed(1);
    const g = this.c.getContext('2d');
    g.save();
    g.fillStyle = this.burnInk || '#24272C';     // the 3D hall's picture is dark
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    if (this.Lay.mobile) {                    // the readout sits below the canvas on phones
      g.font = `800 36px ${FONT_NUM}`;
      g.fillText(text, 16, 44);
      const w = g.measureText(text).width;
      g.font = `700 15px ${FONT_NUM}`;
      g.fillText('km/h at impact', 22 + w, 44);
      g.restore();
      return;
    }
    const el = $('speed');
    el.textContent = text;
    const cr = this.c.getBoundingClientRect(), r = el.getBoundingClientRect();
    const cs = getComputedStyle(el.parentElement);
    g.font = `800 ${cs.fontSize} ${FONT_NUM}`;
    // a zero-size inline-block sits exactly on the numeral's baseline
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:0;height:0';
    el.parentElement.append(probe);
    const base = probe.getBoundingClientRect().top - cr.top;
    probe.remove();
    g.fillText(text, r.left - cr.left, base);
    const u = el.nextElementSibling.getBoundingClientRect();
    g.font = `700 24px ${FONT_NUM}`;
    g.fillText('km/h at impact', u.left - cr.left, base);
    g.restore();
  }

  etchLines(W, H, rec) {
    const mobile = W < 760;
    const big = mobile ? 48 : Math.round(clamp(H * 0.2, 80, 140));
    const x = mobile ? W * 0.5 : W * 0.56;
    const y = mobile ? H * 0.24 : H * 0.3;
    return [
      { text: `Record ${rec.seq}`, font: `800 ${big}px ${FONT_NUM}`, x, y },
      { text: 'Sealed, signed and chained', font: `700 ${mobile ? 16 : 30}px ${FONT_NUM}`, x: x + 3, y: y + (mobile ? 24 : 46) },
      { text: `Hash ${hashFrag(rec.hash, 16)}`, font: `700 ${mobile ? 15 : 26}px ${FONT_NUM}`, x: x + 3, y: y + (mobile ? 44 : 80) },
    ];
  }

  /* ---------------- the drop onto the shelf ---------------- */
  startDrop(now, s) {
    const target = this.onDropTarget?.(s.rec);
    if (!target) { this.finish(s); return; }
    s.target = target;
    // the shelf slot and the hall must both be on screen; if not, scroll first, then drop
    const tr = target.rect(), hr = this.c.getBoundingClientRect();
    const shelfW = target.viewWidth?.() ?? innerWidth;
    if (tr.top + tr.height > innerHeight - 8 || hr.top < -hr.height * 0.25 || tr.left < 0 || tr.left + tr.width > shelfW) {
      target.scrollIn();
      s.phase = 'predrop';
      s.dropAt = now + 700;
      return;
    }
    this.beginDrop(now, s);
  }

  beginDrop(now, s) {
    const hallR = this.c.getBoundingClientRect();
    const fly = document.createElement('div');
    fly.className = 'flyer';
    const img = document.createElement('canvas');
    img.width = this.c.width; img.height = this.c.height;
    img.getContext('2d').drawImage(this.c, 0, 0);
    img.style.cssText = `position:absolute;left:0;top:0;width:${hallR.width}px;height:${hallR.height}px;transform-origin:0 0;`;
    fly.style.cssText = 'overflow:hidden;border-radius:0;';
    fly.append(img);
    document.body.append(fly);
    s.fly = { el: fly, img, target: s.target, hall0: { left: hallR.left, top: hallR.top, width: hallR.width, height: hallR.height } };
    s.phase = 'drop';
    s.pt = now;
    this.el.classList.remove('resin');
  }

  advanceDrop(now, s) {
    const f = s.fly;
    const e = (now - s.pt) / 1000;
    const p = clamp(e / DROP_S, 0, 1);
    const hallR = f.hall0;                      // pinned where the hall was when the drop began
    const tr = f.target.rect();                 // block body rect
    const crop = s.thumbRect;                   // in hall CSS px
    // stage 1 (0-0.4): the frame closes in on the car and shrinks a little in place;
    // stage 2: it falls onto the shelf and shrinks to the block.
    const p1 = ease(clamp(p / 0.4, 0, 1));
    const p2 = clamp((p - 0.4) / 0.6, 0, 1);
    const SC1 = 0.82, K = tr.width / crop.w;
    let scale, box;
    if (!f.cr) {                                // where stage 1 ends; a late first frame can skip stage 1
      const cx = hallR.left + crop.x + crop.w / 2, cy = hallR.top + crop.y + crop.h / 2;
      f.cr = { x: cx - crop.w * SC1 / 2, y: cy - crop.h * SC1 / 2, w: crop.w * SC1, h: crop.h * SC1 };
    }
    if (p2 <= 0) {
      scale = 1 + (SC1 - 1) * p1;
      const cx = hallR.left + crop.x + crop.w / 2, cy = hallR.top + crop.y + crop.h / 2;
      const ox = cx - (crop.x + crop.w / 2) * scale, oy = cy - (crop.y + crop.h / 2) * scale;
      const cr = { x: ox + crop.x * scale, y: oy + crop.y * scale, w: crop.w * scale, h: crop.h * scale };
      box = {
        x: hallR.left + (cr.x - hallR.left) * p1, y: hallR.top + (cr.y - hallR.top) * p1,
        w: hallR.width + (cr.w - hallR.width) * p1, h: hallR.height + (cr.h - hallR.height) * p1,
      };
      f.o = { x: ox, y: oy };
      f.cr = cr;
    } else {
      const q = ease(p2), fall = easeIn(p2);
      scale = SC1 + (K - SC1) * q;
      const cr = f.cr;
      box = {
        x: cr.x + (tr.left - cr.x) * q,
        y: cr.y + (tr.top - cr.y) * fall - Math.sin(p2 * Math.PI) * 40,
        w: crop.w * scale, h: crop.h * scale,
      };
      f.o = { x: box.x - crop.x * scale, y: box.y - crop.y * scale };
    }
    f.el.style.left = `${box.x}px`; f.el.style.top = `${box.y}px`;
    f.el.style.width = `${box.w}px`; f.el.style.height = `${box.h}px`;
    f.el.style.borderRadius = `${9 * p1}px`;
    f.el.style.boxShadow = `0 ${16 * p1}px ${28 * p1}px rgba(36,39,44,${0.28 * p1})`;
    f.img.style.transform = `translate(${f.o.x - box.x}px, ${f.o.y - box.y}px) scale(${scale})`;
    if (p >= 1) this.finish(s);
  }

  finish(s) {
    s.fly?.el.remove();
    $('slowmo').hidden = true;
    this.el.classList.remove('camera', 'resin');
    this.seq = null;
    this.dirty = true;
    this.onLanded?.(s.rec);
  }
}
