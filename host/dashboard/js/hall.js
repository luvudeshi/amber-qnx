/* The test hall: live view and the one loud moment (impact, high-speed
 * camera, amber flood, the block dropping onto the shelf).
 * SPDX-License-Identifier: Apache-2.0 */
import { $, clamp, ease, easeOut, easeIn, fitCanvas, reducedMotion, FONT_NUM, FONT_UI, hashFrag, minus } from './util.js';
import { layout, drawScene, thumbRect, CAR_M, WHEEL_R_M } from './scene.js';
import { drawResin, makeBubbles, BLOCK } from './resin.js';

const G0 = 9.81;
/* Scenario timing from src/common/scenario.c (seconds after the scenario starts). */
export const PLAN = {
  frontal: { impact: 7.5, brake: 6.45, a: 0.9 * G0, kind: 'barrier' },
  'rear-end': { impact: 6.7, brake: 6.0, a: 0.8 * G0, kind: 'car' },
  pothole: { impact: 6.0, kind: 'pothole' },
};
const SLOW = 10;               // time dilation of the high-speed camera
const FLOOD_S = 1.9, CRYSTAL_S = 0.9, ETCH_S = 0.7, HOLD_S = 1.3, DROP_S = 1.25;

export class Hall {
  constructor(canvas) {
    this.c = canvas;
    this.v = 0; this.vTel = 0;
    this.dist = 0; this.wheelAng = 0; this.wheelDelta = 0;
    this.tel = null;
    this.scn = null; this.tau = null; this.tauAt = 0;
    this.contact = false; this.crumple = 0; this.lurch = 0; this.airbag = 0;
    this.bounceT = null; this.potholeSeen = 0;
    this.seq = null;            // the crash sequence in progress
    this.absPhase = 0;
    this.last = performance.now();
    this.onDrop = null;         // (rec, flyerApi) => void
    this.ro = new ResizeObserver(() => { this.Lay = null; });
    this.ro.observe(canvas);
    requestAnimationFrame((t) => this.frame(t));
  }

  /* ---------------- inputs ---------------- */
  update(m, tau) {
    this.tel = m;
    this.vTel = m.v;
    if (tau != null) { this.tau = tau; this.tauAt = performance.now(); }
  }
  scenario(name, known) {
    this.scn = name;
    this.tau = known ? 0 : null;
    this.tauAt = performance.now();
    this.contact = false; this.crumple = 0; this.lurch = 0; this.airbag = 0;
    this.bounceT = null; this.potholeSeen = 0;
    if (this.seq && (this.seq.phase === 'impact' || this.seq.phase === 'wait')) this.abort();
  }
  tauNow() {
    if (this.tau == null) return null;
    return this.tau + Math.min(0.15, (performance.now() - this.tauAt) / 1000);
  }

  /** The recorder says it's capturing: the hall becomes a high-speed camera. */
  crash() {
    if (this.seq) return;
    const plan = PLAN[this.scn];
    this.contact = true;
    this.seq = {
      phase: 'impact', t0: performance.now(), rec: null, kind: plan?.kind || 'barrier',
      impactV: Math.round(this.v), reduced: reducedMotion(),
    };
    $('slowmo').hidden = false;
    document.querySelector('.hall').classList.add('camera');
    if (this.seq.reduced) this.seq.phase = 'wait';
  }
  /** The record it sealed. */
  sealed(rec) {
    if (!this.seq) return false;
    this.seq.rec = rec;
    return true;
  }
  abort() {
    $('slowmo').hidden = true;
    document.querySelector('.hall').classList.remove('camera', 'resin');
    this.seq = null;
  }
  busy() { return !!this.seq; }

  /* ---------------- the frame loop ---------------- */
  frame(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    try { this.render(now, dt); } catch (e) { console.error(e); }
    requestAnimationFrame((t) => this.frame(t));
  }

  live(dt) {
    const rm = reducedMotion();
    const frozen = this.seq || (this.contact && this.scn === 'frontal');
    const prevV = this.v;
    this.v += (this.vTel - this.v) * Math.min(1, dt * 10);
    if (Math.abs(this.v - this.vTel) < 0.05) this.v = this.vTel;
    const ms = frozen || rm ? 0 : this.v / 3.6;
    this.dist += ms * dt;
    this.wheelDelta = rm ? 0 : (ms / WHEEL_R_M) * (1 / 60);
    this.wheelAng += (ms / WHEEL_R_M) * dt;
    this.absPhase += dt;
    void prevV;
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
    let carX = Lay.rear;
    const c = this.crumple;
    let obstacle = null, pothole = null;
    const gap = this.gapM();
    if (plan && plan.kind !== 'pothole') {
      if (gap != null && gap <= 0 && !this.contact) this.contact = true;
      const visible = gap != null && gap * Lay.pxm < Lay.W && (!rm || this.contact);
      if (this.contact || visible) {
        const face = carX + Lay.L * (1 - 0.13 * c) + (this.contact ? 0 : gap * Lay.pxm);
        const shift = this.contact && plan.kind === 'barrier' ? c * 0.3 * Lay.pxm : 0;
        obstacle = { kind: plan.kind, face: face + shift, push: plan.kind === 'car' ? c * 0.25 * Lay.pxm : 0 };
        carX += shift;
      }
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
    const pxPerFrame = (this.seq || (this.contact && this.scn === 'frontal')) || rm ? 0 : (this.v / 3.6) * Lay.pxm / 60;
    const brake = !!t?.brake;
    const abs = !!t?.abs;
    return {
      floorOff: this.dist * Lay.pxm, dist: this.dist, pxPerFrame, blur: rm || this.seq ? 0 : clamp((this.v - 25) / 90, 0, 1),
      carX, crumple: c, brake, belt: t ? t.belt !== 0 : true,
      brakeGlow: brake ? (abs && !rm ? 0.35 + 0.65 * (Math.sin(this.absPhase * 2 * Math.PI * 5) > 0 ? 1 : 0.2) : 0.8) : 0,
      airbag: this.airbag, lurch: this.lurch, wheelAng: this.wheelAng, wheelDelta: this.wheelDelta,
      bounce, obstacle, pothole, camera: !!this.seq,
    };
  }

  render(now, dt) {
    const { g, w: W, h: H, dpr } = fitCanvas(this.c);
    const Lay = layout(W, H);
    this.Lay = Lay;
    this.live(dt);
    const s = this.seq;
    if (!s || s.phase === 'impact' || s.phase === 'wait' || s.phase === 'drop' || s.phase === 'reduced-hold' && false) {
      if (s && (s.phase === 'impact' || s.phase === 'wait')) this.advanceImpact(now, s);
      const S = this.scene(Lay, now);
      g.clearRect(0, 0, W, H);
      drawScene(g, Lay, S);
      if (s && (s.phase === 'impact' || s.phase === 'wait')) this.cameraOverlay(g, Lay, now, s, S);
      if (s && s.phase === 'drop') this.advanceDrop(now, s);
      return;
    }
    // resin phases draw over the frozen frame
    this.advanceResin(g, W, H, now, s);
    void dpr;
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
    let ms = s.reduced ? 250 : clamp((elapsed * 1000) / SLOW, 0, 250);
    // the camera can't run ahead of the data: until the record arrives, hold near the start
    if (!s.rec && !s.reduced) ms = Math.min(ms, 40 + elapsed * 6);
    s.ms = Math.max(s.ms || 0, ms);
    const rec = s.rec;
    const max = rec ? Math.max(1, Math.abs(rec.max_dv_kmh)) : 40;
    const cmax = rec ? clamp(max / 42, 0.3, 1) : (s.kind === 'barrier' ? 0.9 : 0.5);
    const dv = rec ? Math.abs(this.dvAt(s.ms)) : (s.ms / 250) * max * 0.3;
    this.crumple = Math.max(this.crumple, clamp(dv / max, 0, 1) * cmax);
    this.lurch = clamp(dv / max, 0, 1);
    const bag = rec ? rec.airbag : s.kind === 'barrier';
    this.airbag = bag ? clamp((dv - 8) / 7, 0, 1) : 0;
    $('slowmo-ms').textContent = `+${Math.round(s.ms)}`;
    const sub = document.querySelector('.slowmo-sub');
    if (!rec && (s.ms >= 250 || elapsed > 2.5)) sub.textContent = 'Sealing the record';
    else sub.textContent = s.reduced ? 'Crash recorded: 250 ms after time zero' : 'after time zero, slowed 10 times';
    if (s.ms >= 250 && rec) {
      if (!s.endAt) s.endAt = now;
      if (now - s.endAt > (s.reduced ? 0 : 450)) this.startResin(now, s);
    }
    if (!rec && elapsed > 12) {                 // nothing came back
      this.abort();
      this.onNoRecord?.();
    }
  }

  cameraOverlay(g, Lay, now, s, S) {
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
      g.fillStyle = `rgba(255,255,255,${0.92 * (1 - easeOut(e / 0.32))})`;
      g.fillRect(0, 0, W, H);
    }
    void S;
  }

  wallPlot(g, Lay, s) {
    const { W, H } = Lay;
    const box = Lay.mobile
      ? { x: 34, y: H * 0.17, w: W * 0.5, h: H * 0.3 }
      : { x: Math.max(64, W * 0.045), y: H * 0.25, w: W * 0.32, h: H * 0.34 };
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
    g.fillStyle = '#5B6068';
    g.textAlign = 'right';
    g.fillText('0', box.x - 8, box.y + 4);
    g.fillText(minus(String(lo)), box.x - 8, Y(lo) + 4);
    g.strokeStyle = '#24272C'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(box.x, box.y); g.lineTo(box.x, Y(lo)); g.stroke();
    g.textAlign = 'center';
    for (const ms of [0, 50, 100, 150, 200, 250]) g.fillText(`${ms}`, X(ms), Y(lo) + 18);
    g.textAlign = 'right';
    g.fillText('ms', box.x + box.w + 24, Y(lo) + 18);
    // thresholds
    g.setLineDash([6, 5]); g.lineWidth = 1.2; g.strokeStyle = '#24272C';
    for (const [v, label] of [[-8, 'Trigger, 8 km/h'], [-25, 'Lock, 25 km/h']]) {
      g.beginPath(); g.moveTo(box.x, Y(v)); g.lineTo(box.x + box.w, Y(v)); g.stroke();
      g.font = `500 13px ${FONT_UI}`; g.fillStyle = '#24272C'; g.textAlign = 'right';
      g.fillText(label, box.x + box.w, Y(v) - 5);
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
      g.font = `800 ${Lay.mobile ? 15 : 24}px ${FONT_NUM}`; g.fillStyle = '#24272C'; g.textAlign = 'left';
      g.fillText(`${minus(v.toFixed(1))} km/h`, X(end) + 10, Y(v) + 8);
      // trigger crossing: the calibration-yellow marker
      const ti = rec.dv_kmh.findIndex((d) => d <= -8);
      if (ti >= 0 && ti * 10 <= end) {
        g.fillStyle = '#F2C200'; g.strokeStyle = '#24272C'; g.lineWidth = 1.5;
        g.beginPath(); g.arc(X(ti * 10), Y(-8), 5, 0, 7); g.fill(); g.stroke();
      }
    } else {
      g.font = `500 15px ${FONT_UI}`; g.fillStyle = '#5B6068'; g.textAlign = 'left';
      g.fillText('Waiting for the recorder to seal the record', box.x, box.y + 28);
    }
    g.restore();
  }

  /* ---------------- the amber ---------------- */
  startResin(now, s) {
    const Lay = this.Lay;
    const { W, H } = Lay;
    // the impact speed is part of the evidence: cut it into the frame before freezing
    this.burnSpeed();
    // freeze the frame exactly as the camera saw it, wall plot included
    const fr = document.createElement('canvas');
    fr.width = this.c.width; fr.height = this.c.height;
    fr.getContext('2d').drawImage(this.c, 0, 0);
    s.frozen = fr;
    // the 4:3 crop around the car becomes the block's picture
    const tr = thumbRect(Lay, this.scene(Lay, now).carX);
    const sx = this.c.width / W;
    const th = document.createElement('canvas');
    th.width = 352; th.height = 264;
    // draw a clean crop without the camera marks
    th.getContext('2d').drawImage(this.c, tr.x * sx, tr.y * sx, tr.w * sx, tr.h * sx, 0, 0, 352, 264);
    s.thumb = th;
    s.thumbRect = tr;
    s.bubbles = makeBubbles(W, H, s.rec.seq);
    s.phase = s.reduced ? 'hold' : 'flood';
    s.pt = now;
    $('slowmo').hidden = true;
    const hallEl = document.querySelector('.hall');
    hallEl.classList.remove('camera');
    hallEl.classList.add('resin');
    this.onFreeze?.(s.rec, th);
  }

  advanceResin(g, W, H, now, s) {
    const e = (now - s.pt) / 1000;
    const rec = s.rec;
    const lines = this.etchLines(W, H, rec);
    let st;
    if (s.phase === 'flood') {
      const p = ease(e / FLOOD_S);
      st = { level: H + 30 - p * (H + 110), t: e, amp: 1, refr: 1, bubbles: s.bubbles };
      if (e >= FLOOD_S) { s.phase = 'crystal'; s.pt = now; s.tFreeze = e; }
    } else if (s.phase === 'crystal') {
      const p = clamp(e / CRYSTAL_S, 0, 1);
      st = { level: -80, t: s.tFreeze, amp: 1 - p, refr: 1, sweep: p, bubbles: s.bubbles, full: true };
      if (e >= CRYSTAL_S) { s.phase = 'etch'; s.pt = now; }
    } else if (s.phase === 'etch') {
      st = { level: -80, t: s.tFreeze, amp: 0, refr: 1, bubbles: s.bubbles, full: true, etch: { lines, p: e / ETCH_S } };
      if (e >= ETCH_S + HOLD_S) this.startDrop(now, s);
    } else if (s.phase === 'hold') {           // reduced motion: the sealed state, shown directly
      st = { level: -80, t: 0, amp: 0, refr: 1, bubbles: s.bubbles, full: true, etch: { lines, p: 1 } };
      if (e >= 3.2) { this.finish(s); return; }
    }
    g.clearRect(0, 0, W, H);
    drawResin(g, s.frozen, W, H, st);
  }

  burnSpeed() {
    const el = $('speed');
    if (!el || this.Lay.mobile) return;
    const cr = this.c.getBoundingClientRect(), r = el.getBoundingClientRect();
    const cs = getComputedStyle(el.parentElement);
    const g = this.c.getContext('2d');
    g.save();
    g.font = `800 ${cs.fontSize} ${FONT_NUM}`;
    g.fillStyle = '#24272C';
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    // a zero-size inline-block sits exactly on the numeral's baseline
    const probe = document.createElement('span');
    probe.style.cssText = 'display:inline-block;width:0;height:0';
    el.parentElement.append(probe);
    const base = probe.getBoundingClientRect().top - cr.top;
    probe.remove();
    g.fillText(el.textContent, r.left - cr.left, base);
    const u = el.nextElementSibling.getBoundingClientRect();
    g.font = `700 24px ${FONT_NUM}`;
    g.fillText('km/h at impact', u.left - cr.left, base);
    g.restore();
  }

  etchLines(W, H, rec) {
    const mobile = W < 760;
    const big = mobile ? 64 : Math.round(clamp(H * 0.2, 80, 140));
    const x = mobile ? 18 : W * 0.56;
    const y = mobile ? H * 0.42 : H * 0.3;
    return [
      { text: `Record ${rec.seq}`, font: `800 ${big}px ${FONT_NUM}`, x, y },
      { text: 'Sealed, signed and chained', font: `700 ${mobile ? 18 : 28}px ${FONT_NUM}`, x: x + 3, y: y + (mobile ? 28 : 44) },
      { text: `Hash ${hashFrag(rec.hash, 16)}`, font: `600 ${mobile ? 15 : 22}px ${FONT_NUM}`, x: x + 3, y: y + (mobile ? 50 : 76) },
    ];
  }

  /* ---------------- the drop onto the shelf ---------------- */
  startDrop(now, s) {
    const target = this.onDropTarget?.(s.rec);
    if (!target) { this.finish(s); return; }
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
    s.fly = { el: fly, img, hall: { w: hallR.width, h: hallR.height }, target };
    s.phase = 'drop';
    s.pt = now;
    document.querySelector('.hall').classList.remove('resin');
    target.scrollIn?.();
  }

  advanceDrop(now, s) {
    const f = s.fly;
    const e = (now - s.pt) / 1000;
    const p = clamp(e / DROP_S, 0, 1);
    const hallR = this.c.getBoundingClientRect();
    const tr = f.target.rect();                 // block body rect, live (the page may be scrolling)
    const crop = s.thumbRect;                   // in hall CSS px
    // stage 1 (0-0.38): the frame closes in on the car and shrinks a little in place;
    // stage 2: it falls onto the shelf and shrinks to the block.
    const p1 = ease(clamp(p / 0.38, 0, 1));
    const p2 = clamp((p - 0.38) / 0.62, 0, 1);
    const SC1 = 0.82, K = tr.width / crop.w;
    let scale, box;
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
        y: cr.y + (tr.top - cr.y) * fall - Math.sin(p2 * Math.PI) * 50,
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
    document.querySelector('.hall').classList.remove('camera', 'resin');
    this.seq = null;
    this.onLanded?.(s.rec);
  }
}
