/* The 3D test hall. It is the 2D Hall (hall.js) with a WebGL picture: the
 * crash sequence, the record wait, the amber seal and the drop onto the
 * shelf are the 2D hall's own code; this class replaces what is drawn.
 * Until the assets are in, or if WebGL fails, the 2D hall draws as before.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { Hall, PLAN } from '../hall.js';
import { $, clamp, ease, fitCanvas, reducedMotion, FONT_NUM, FONT_UI, minus } from '../util.js';
import { makeBubbles, makeCaustics } from '../resin.js';
import { renderStillFrame } from '../scene.js';
import { Stage, reflectInFloor } from './stage.js';
import { CarRig, CAR } from './car.js';
import { Dummy, makeBelt, Airbag } from './dummy.js';
import { Barrier, Debris, coneRow, makePothole, contactBlob, TyreMarks, labDressing } from './props.js';
import * as Props from './props.js';
import { Body, yawRateOf, slipAngle } from './dynamics.js';
import { Hud, dark } from './hud.js';
import { crashPhysics, at, stopping, dv150, yawRate, G } from './physics.js';
import * as Phys from './physics.js';

const SLOW = 20;                          // the high-speed camera: 250 ms take 5 s
/* overlay colours: lifted for the dark picture on desktop; the page's own on phones */
const PAL_DARK = { SPEED: '#86A8FF', ACCEL: '#F27FBC', INK: '#F1F1EC', DVC: '#F2A33A', CHIP: 'rgba(12,13,16,.74)', HALO: 'rgba(0,0,0,.55)' };
const PAL_LIGHT = { SPEED: '#2F5BD3', ACCEL: '#A23B72', INK: '#24272C', DVC: '#B8650F', CHIP: 'rgba(236,237,233,.9)', HALO: 'rgba(255,255,255,.85)' };
const V_SCALE = 1 / 20;                   // arrow metres per km/h
const A_SCALE = 2;                        // arrow metres per g (live)
const A_SCALE_CRASH = 0.12;               // arrow metres per g (crash)
const ARROW_LIFT = 0.32;                  // the arrows start this far over the roof (m)
// the high-speed side camera stands a little above the car, looking down through the open
// side windows so the dummy and the airbag read in the replay (at door height the door hides them)
const SIDE_CAM_H = 3.0;
const UP = new THREE.Vector3(0, 1, 0);
const DEBUG = new URLSearchParams(location.search).has('debug');

/** Scripted path of the frontal swerve (scenario.c): lateral offset and heading at impact. */
function predictSwerve() {
  let psi = 0, x = 0;
  const dt = 0.002;
  for (let tau = 6.3; tau < 7.5; tau += dt) {
    const steer = 15 * clamp((tau - 6.3) / 0.3, 0, 1);
    const v = tau < 6.45 ? 90 : Math.max(0, 90 - 0.9 * G * 3.6 * (tau - 6.45));
    const ay = steer * v * 0.0002;
    psi += yawRate(ay, v) * dt;
    x += (v / 3.6) * Math.sin(psi) * dt;
  }
  return { x, psi };
}

const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-dt * k));

export class Hall3D extends Hall {
  constructor(canvas) {
    super(canvas);
    this.mode3d = false;
    this.gl = document.createElement('canvas');
    this.gl.className = 'gl';
    this.gl.setAttribute('aria-hidden', 'true');
    canvas.before(this.gl);
    // live state of the car in the road frame (the hall scrolls under it)
    this.sRoad = 0; this.xLat = 0; this.psi = 0; this.spin = 0;
    this.pitch = 0; this.roll = 0; this.heave = 0; this.axS = 0; this.ayS = 0;
    this.axHist = [];
    this.body = new Body();
    this.camState = null; this.orbitA = 0.6; this.shotT = 0;
    this.fps = { dts: [], t0: performance.now(), prev: 0, value: 0, low: 0, high: 0, grace: Infinity, block: [0, 0, 0, 0], backoff: [15e3, 15e3, 15e3, 40e3] };   // the top level waits longer after a failure: each retry is a visible judder
    this.after = null;                    // the crashed scene, kept until the next test
    this.burnInk = '#F1F1EC';
    try {
      this.stage = new Stage(this.gl);
    } catch (e) {
      console.warn('3D hall: WebGL unavailable, keeping the 2D hall.', e);
      this.fail();
      return;
    }
    // a holding frame while the assets load and the shaders compile (no 2D-to-3D pop)
    this.el.classList.add('three', 'loading3d');
    this.loadEl = document.createElement('div');
    this.loadEl.className = 'hall-load';
    this.loadEl.innerHTML = '<svg class="target" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="#F2C200"/><path d="M16 1a15 15 0 0 1 15 15H16zM16 31A15 15 0 0 1 1 16h15z" fill="#24272C"/></svg><span>Setting up the test hall</span><span class="bar"><i></i></span>';
    canvas.after(this.loadEl);
    THREE.DefaultLoadingManager.onProgress = (_u, done, total) => this.loadProgress(0.85 * done / Math.max(1, total));
    // the slow-motion clock reads as part of the title card
    this.slowmoHome = $('slowmo').parentElement;
    this.el.querySelector('.test-id')?.append($('slowmo'));
    this.gl.addEventListener('webglcontextlost', (e) => { e.preventDefault(); console.warn('3D hall: WebGL context lost, back to the 2D hall.'); this.fail(); });
    this.ready = this.init().catch((e) => { console.warn('3D hall: could not load, keeping the 2D hall.', e); this.fail(); });
  }

  loadProgress(p) { const i = this.loadEl?.querySelector('.bar i'); if (i) i.style.width = `${Math.round(clamp(p, 0, 1) * 100)}%`; }

  fail() {
    this.mode3d = false;
    this.failed = true;
    // stills asked for while loading: the 2D hall's drawing
    for (const [, job] of this.stills || []) { const c = renderStillFrame(job.rec); for (const cb of job.cbs) cb(c); }
    this.stills?.clear();
    this.el.classList.remove('loading3d', 'three');
    this.loadEl?.remove();
    if (this.slowmoHome && $('slowmo').parentElement !== this.slowmoHome) this.slowmoHome.insertBefore($('slowmo'), this.slowmoHome.querySelector('.hall-readout'));
    this.burnInk = null;
    this.gl?.remove();
    this.hud?.el.remove();
    this.dirty = true;
  }

  async init() {
    const st = this.stage;
    const draco = new DRACOLoader().setDecoderPath('vendor/three/addons/libs/draco/gltf/');
    const gl = new GLTFLoader().setDRACOLoader(draco);
    const [carG, coneG] = await Promise.all([
      gl.loadAsync('assets/models/car-concept.glb'),
      gl.loadAsync('assets/models/traffic-cone.glb'),
      st.load(),
    ]);
    const S = st.scene;
    // the test car, and a second one (pearl white) to be struck in the rear-end test
    const other = carG.scene.clone(true);
    this.car = new CarRig(carG.scene, { targets: true, name: 'test car' });
    this.other = new CarRig(other, { paint: { color: '#E9E7E1', metalness: 0.35, roughness: 0.3, trim: '#3b3e42' }, name: 'struck car' });
    S.add(this.car.root, this.other.root);
    this.other.root.visible = false;
    // contact shadows, whatever the quality level: a soft one under the body and a dark one under each tyre
    for (const rig of [this.car, this.other]) {
      rig.root.add(contactBlob(2.7, 5.2, 0.8));
      for (const [x, z] of [[0.98, 1.49], [-0.98, 1.49], [0.98, -1.31], [-0.98, -1.31]]) {
        const b = contactBlob(0.5, 0.85, 1.0); b.position.x = x; b.position.z = z; rig.root.add(b);
        const c = contactBlob(0.3, 0.42, 1.0); c.position.x = x; c.position.z = z; c.position.y = 0.007; rig.root.add(c);
      }
    }
    // driver, belt, airbag (in the car's body frame so they pitch with it)
    const hip = new THREE.Vector3(0, 0.25, 0.3).sub(CAR.cg);
    this.dummy = new Dummy({ hip });
    this.car.pivot.add(this.dummy.root);
    this.belt = makeBelt(hip);
    this.car.pivot.add(this.belt);
    this.bag = new Airbag();
    const holder = new THREE.Group();
    if (this.car.steerPivot) {
      holder.position.copy(this.car.wheelCentre);
      holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), this.car.steerAxis);
    }
    holder.add(this.bag.mesh);
    this.car.pivot.add(holder);
    // props
    this.barrier = new Barrier();
    this.barrier.root.add(contactBlob(2.3, 3.8, 0.75));
    this.barrier.root.children.at(-1).position.z = 1.8;
    this.barrier.root.visible = false;
    S.add(this.barrier.root);
    this.shards = new Debris();
    S.add(this.shards.root);
    this.pothole = makePothole();
    this.pothole.visible = false;
    S.add(this.pothole);
    this.marks = new TyreMarks();
    S.add(this.marks.mesh);
    // tyre smoke (props.js, when it has it): wisps off the tyres under hard braking and in a swerve
    try {
      if (Props.TyreSmoke) {
        this.smoke = new Props.TyreSmoke(320);
        const o = this.smoke.root || this.smoke.mesh || this.smoke.points || (this.smoke.isObject3D ? this.smoke : null);
        if (o) S.add(o); else this.smoke = null;
      }
    } catch (e) { console.warn('3D hall: no tyre smoke.', e); this.smoke = null; }
    const cones = coneRow(coneG.scene, 8, [[-3.3, 3.6], [-3.3, 5.6], [-3.3, 7.6], [3.3, 6.4], [3.3, 8.4], [3.3, 10.4], [-3.3, -6.5], [-3.3, -9]].map(([x, z]) => ({ x, z })));
    st.impactZone.add(cones);
    st.impactZone.add(labDressing());
    // what shows in the floor: the cars, the barrier, the cones, the debris
    for (const o of [this.car.root, this.other.root, this.barrier.root, this.shards.root, cones]) reflectInFloor(o);
    this.swerve = predictSwerve();
    this.hud = new Hud(this.el);
    // compile every program up front so the first crash doesn't stutter
    this.barrier.root.visible = this.other.root.visible = this.pothole.visible = true;
    this.bag.set(1); this.shards.spawn(1, 10, { w: 1.6, y0: 0.2, y1: 0.8 }); this.shards.update(0.05);
    st.impactZone.visible = true;
    this.loadProgress(0.9);
    this.layout();
    this.car.sync(); this.other.sync();
    try { await st.renderer.compileAsync(S, st.camera); } catch { /* older drivers: compile on first use */ }
    st.render();
    st.render();
    this.barrier.root.visible = this.other.root.visible = this.pothole.visible = false;
    this.bag.set(0); this.shards.clear();
    st.impactZone.visible = false;
    st.setQuality(st.qFloor >= 1 ? 2 : 1);   // start in the middle, then let the frame rate decide
    this.mode3d = true;
    this.grace(4500);
    this.loadProgress(1);
    requestAnimationFrame(() => {
      this.gl.classList.add('on');
      this.el.classList.remove('loading3d');
      this.loadEl.style.opacity = '0';
      setTimeout(() => this.loadEl?.remove(), 700);
    });
    if (DEBUG) window.__amber3d = this;
  }

  /* ---------------- inputs from main.js (the 2D hall's, plus resets) ---------------- */
  scenario(name, known) {
    super.scenario(name, known);
    this.after = null; this.pendingAfter = null; this.pendingRetry = null;
    this.marks?.clear();
    this.shards?.clear();
    this.potholeHit = 0; this.bump = null; this.potT = null;
    this.body?.reset();
    this.camCut = true;
  }
  /**
   * The page opened on a car that has already crashed: show the wreck at rest against the
   * obstacle instead of a clean car. getRec() returns the newest sealed record (or null while
   * the records load); with it the pose and the instruments come from the record, without it
   * the crush is a fixed illustration and no number is shown.
   */
  aftermath(scn, getRec) {
    const plan = PLAN[scn];
    if (!plan || plan.kind === 'pothole' || this.seq) return;
    this.pendingAfter = { kind: plan.kind, getRec, t: performance.now() };
  }

  buildAftermath() {
    const pa = this.pendingAfter;
    const rec = pa.getRec?.() || null;
    const P = rec && !rec.preOnly && rec.dv_kmh?.length > 1 ? crashPhysics(rec) : null;
    const psi = pa.kind === 'barrier' ? this.swerve.psi : 0;
    const d = new THREE.Vector3(Math.sin(psi), 0, Math.cos(psi)), n = new THREE.Vector3(Math.cos(psi), 0, -Math.sin(psi));
    const travel = P?.v ? at(P.s, Math.min(250, P.end)) : 0;
    const car0 = new THREE.Vector3(pa.kind === 'barrier' ? this.swerve.x : 0, 0, 0).addScaledVector(d, -travel);
    this.psi = psi; this.xLat = car0.x;
    this.after = { O: car0.clone().addScaledVector(d, CAR.front), d, n, car0, psi, kind: pa.kind, P, belt: true, fixedF: P ? 0 : 0.75, rec, reloaded: true };
    // with no record yet, keep asking for a while (the records may still be loading)
    if (!P && performance.now() - pa.t < 15000) { pa.retryAt = performance.now() + 500; this.pendingRetry = pa; }
    this.pendingAfter = null;
    this.camCut = true;
    if (P?.v) { this.hud?.setMode('crash'); this.hud?.updateCrash(P, P.end); }
  }

  crash() {
    this.pendingAfter = null; this.pendingRetry = null;
    const had = !!this.seq;
    super.crash();
    if (had || !this.seq || !this.mode3d) return;
    const s = this.seq;
    s.d = new THREE.Vector3(Math.sin(this.psi), 0, Math.cos(this.psi));
    s.n = new THREE.Vector3(Math.cos(this.psi), 0, -Math.sin(this.psi));
    s.car0 = new THREE.Vector3(this.xLat, 0, 0);
    s.psi = this.psi;
    s.O = s.car0.clone().addScaledVector(s.d, CAR.front);
    s.v0 = this.v;
    s.belt = this.tel ? this.tel.belt !== 0 : true;
    if (!s.reduced) this.shards.spawn(Math.round(performance.now()), Math.max(4, this.v / 3.6), { w: CAR.width * 0.8, y0: 0.25, y1: 0.85 });
    this.camCut = true;
    this.flashAt = performance.now();
  }

  /* ---------------- stills for the shelf ---------------- */
  /** Queue a still of a record's crash (the wreck at rest, posed from the record). */
  stillFor(rec, deliver) {
    if (this.failed) return false;
    this.stills ||= new Map();
    const key = `${rec.seq}-${rec.time_zero_ms}`;
    const job = this.stills.get(key);
    if (job) job.cbs.push(deliver);
    else this.stills.set(key, { rec, cbs: [deliver] });
    return true;
  }

  /** One queued still per frame, between frames of the live picture (which is redrawn after it). */
  renderStillJob(now) {
    const [key, job] = this.stills.entries().next().value;
    this.stills.delete(key);
    const rec = job.rec;
    let P = null;
    try { P = rec.dv_kmh?.length > 1 ? crashPhysics(rec) : null; } catch { P = null; }
    // which test it was (the scene only, no number): the barrier test is the one that swerves
    // before the impact, or that locks the record; the car-to-car test brakes straight. Both
    // phases of one crash share a still, so it must not depend on the phase.
    const steer = (rec.pre?.steering_deg || []).reduce((m, x) => Math.max(m, Math.abs(x || 0)), 0);
    const kind = rec.locked || rec.airbag || steer > 5 ? 'barrier' : 'car';
    const psi = kind === 'barrier' ? this.swerve.psi : 0;
    const d = new THREE.Vector3(Math.sin(psi), 0, Math.cos(psi)), n = new THREE.Vector3(Math.cos(psi), 0, -Math.sin(psi));
    const travel = P?.v ? at(P.s, Math.min(250, P.end)) : 0;
    const car0 = new THREE.Vector3(kind === 'barrier' ? this.swerve.x : 0, 0, 0).addScaledVector(d, -travel);
    const O = car0.clone().addScaledVector(d, CAR.front);
    const keep = { after: this.after, xLat: this.xLat, psi: this.psi, pitch: this.pitch, roll: this.roll, crumple: this.crumple, obstacle: this.obstacle, shards: this.shards.root.visible };
    let c = null;
    try {
      this.after = { O, d, n, car0, psi, kind, P: P?.v ? P : null, belt: true, fixedF: P?.v ? 0 : 0.75, rec };
      this.pitch = 0; this.roll = 0;
      this.simulate(0, now);
      this.shards.root.visible = false;
      // the hero shot of the amber moment, at its end
      const cam = this.stillCam ||= new THREE.PerspectiveCamera(30, 4 / 3, 0.1, 320);
      cam.layers.enableAll();
      cam.position.copy(O).addScaledVector(n, 5.6).addScaledVector(d, 3.2).add(new THREE.Vector3(0, 1.35, 0));
      cam.up.copy(UP);
      cam.lookAt(O.clone().addScaledVector(d, -0.6).addScaledVector(n, 0.2).add(new THREE.Vector3(0, 0.45, 0)));
      cam.fov = 40;
      c = this.stage.renderStill(cam);
    } catch (e) { console.warn('3D hall: still failed, using the 2D one.', e); }
    Object.assign(this, { after: keep.after, xLat: keep.xLat, psi: keep.psi, pitch: keep.pitch, roll: keep.roll, crumple: keep.crumple });
    this.shards.root.visible = keep.shards;
    if (!c) c = renderStillFrame(rec);
    for (const cb of job.cbs) cb(c);
  }

  /* ---------------- frame loop ---------------- */
  frame(now) {
    if (!this.mode3d) return super.frame(now);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    requestAnimationFrame((t) => this.frame(t));
    if (document.hidden || (!this.visible && !this.seq)) {
      // scrolled away: the shelf below may still want its stills
      if (!document.hidden && !this.seq && this.stills?.size && !this.pendingAfter && !this.pendingRetry) { this.layout(); this.renderStillJob(now); }
      this.fps.t0 = now; this.fps.n = 0; return;
    }
    this.live(dt);
    try { this.render3d(now, dt); } catch (e) { console.error(e); }
    this.measure(now);
  }

  /** Hold off judging the frame rate for a while (after load, a camera cut, a quality change: shaders compile, textures upload). */
  grace(ms) { this.fps.grace = Math.max(this.fps.grace === Infinity ? 0 : this.fps.grace, performance.now() + ms); this.fps.dts.length = 0; }

  /**
   * Adaptive quality. Per one-second window: the mean frame rate and the share of frames that
   * missed the display (over 20 ms). A window is slow below 55 fps or with more than 8 % of
   * frames late (a steady 10 % late is a visible judder at 60 Hz, though a trimmed mean hides
   * it); fast above 58.5 fps with under 2 % late. Two slow windows step down; four fast ones
   * step back up, unless that level failed recently (it then waits 15 s, doubling each time
   * it fails again, up to 2 min; the top level waits 40 s first). Never below the stage's floor.
   */
  measure(now) {
    const f = this.fps;
    const dt = f.prev ? now - f.prev : 0;
    f.prev = now;
    // the amber and the drop are 2D canvas work, not the GPU: don't let them move the 3D quality
    if ((this.seq && !['impact', 'wait'].includes(this.seq.phase)) || now < f.grace) { f.dts.length = 0; f.t0 = now; return; }
    if (dt > 0 && dt < 250) f.dts.push(dt);
    if (now - f.t0 < 1000 || f.dts.length < 10) return;
    const d = f.dts;
    f.value = 1000 / (d.reduce((x, y) => x + y, 0) / d.length);
    f.late = d.filter((x) => x > 20).length / d.length;
    f.dts.length = 0; f.t0 = now;
    const st = this.stage, q = st.quality;
    const slow = f.value < 55 || f.late > 0.08, fast = f.value > 58.5 && f.late < 0.02;
    if (slow) { f.low++; f.high = 0; } else if (fast) { f.high++; f.low = 0; } else { f.low = 0; f.high = 0; }
    if (f.low >= 2 && q > st.qFloor) {
      f.block[q] = now + f.backoff[q];
      f.backoff[q] = Math.min(120e3, f.backoff[q] * 2);
      if (st.setQuality(q - 1)) this.grace(2500);
      f.low = 0;
    } else if (f.high >= 4 && q < 3 && now >= f.block[q + 1]) {
      if (st.setQuality(q + 1)) this.grace(2500);
      f.high = 0;
    }
    if (DEBUG) { let el = $('fps3d'); if (!el) { el = document.createElement('p'); el.id = 'fps3d'; el.className = 'fps3d'; this.el.append(el); } el.textContent = `${f.value.toFixed(0)} fps, quality ${st.quality}`; }
  }

  layout() {
    const r = this.gl.getBoundingClientRect();
    this.stage.resize(r.width, r.height);
  }

  render3d(now, dt) {
    this.layout();
    const s = this.seq;
    const resin = s && ['flood', 'crystal', 'etch', 'hold', 'predrop'].includes(s.phase);
    if (s && (s.phase === 'impact' || s.phase === 'wait')) this.advanceImpact3d(now, s);
    if (resin) { this.renderResin(now, dt, s); return; }
    // a shelf still first (never during a test sequence or while the aftermath is rebuilt)
    if (this.stills?.size && !s && !this.pendingAfter && !this.pendingRetry) this.renderStillJob(now);
    this.simulate(dt, now);
    this.direct(dt, now);
    this.stage.lens.uniforms.uTime.value = now / 1000;
    const fl = this.flashAt != null && !reducedMotion() ? (now - this.flashAt) / 1000 : 9;
    this.stage.lens.uniforms.uFlash.value = fl < 0.3 ? 0.9 * (1 - fl / 0.3) ** 2 : 0;
    this.stage.render();
    this.overlay(now);
    if (s && s.phase === 'drop') this.advanceDrop(now, s);
  }

  /* ---------------- the car in the road frame ---------------- */
  simulate(dt, now) {
    const m = this.tel, s = this.seq, rm = reducedMotion();
    const plan = PLAN[this.scn];
    const tau = this.tauNow();
    const car = this.car;
    // smoothed accelerations for the body and the arrows
    if (m && !s) { this.axS = damp(this.axS, m.ax, 8, dt); this.ayS = damp(this.ayS, m.ay, 8, dt); }
    if (!s && this.pendingAfter) this.buildAftermath();
    if (!s && this.pendingRetry && performance.now() >= this.pendingRetry.retryAt && this.after?.reloaded && !this.after.P) { this.pendingAfter = this.pendingRetry; this.pendingRetry = null; this.buildAftermath(); }
    const crashFrame = s || this.after;
    let carPos, carPsi, crushF = 0, crushR = 0, barrierCrush = 0, obstacle = null;
    if (!crashFrame) {
      const v = this.contact ? 0 : this.v / 3.6;
      if (m && !this.contact) {
        const swerving = this.scn === 'frontal' && tau != null && tau >= 6.25;
        // the measured yaw rate when the sample carries one, else a_y / v (dynamics.js)
        const yr = yawRateOf(m, this.v);
        this.yawR = yr.src === 'measured' ? yr.r : yawRate(m.ay, this.v);
        this.psi += this.yawR * dt;
        if (!swerving) { this.psi -= this.psi * 0.6 * dt; this.xLat -= this.xLat * 0.35 * dt; }
        this.xLat += v * Math.sin(this.psi) * dt;
      }
      if (!rm) this.sRoad += v * Math.cos(this.psi) * dt;
      this.spin += rm ? 0 : clamp((v / CAR.wheelR) * dt, 0, 0.45);
      carPos = new THREE.Vector3(this.xLat, 0, 0);
      carPsi = this.psi;
      // tyre marks while ABS works the brakes
      if (m && m.abs && this.v > 15 && !rm) {
        this.markAcc = (this.markAcc || 0) + v * dt;
        if (this.markAcc > 0.35) {
          for (const [wx, wz] of [[0.98, 1.49], [-0.98, 1.49], [0.98, -1.31], [-0.98, -1.31]]) {
            this.marks.add(this.xLat + wx * Math.cos(this.psi) + wz * Math.sin(this.psi), this.sRoad + wz * Math.cos(this.psi) - this.markAcc / 2, this.markAcc, this.psi);
          }
          this.markAcc = 0;
        }
      }
      // hard braking without ABS, or a swerve with real lateral load: short skid strokes too
      if (m && !m.abs && this.v > 20 && !rm && (m.ax < -0.75 || Math.abs(m.ay) > 0.22)) {
        this.markAcc2 = (this.markAcc2 || 0) + v * dt;
        if (this.markAcc2 > 0.5) {
          const front = Math.abs(m.ay) > 0.22 ? [[0.98, 1.49], [-0.98, 1.49], [0.98, -1.31], [-0.98, -1.31]] : [[0.98, 1.49], [-0.98, 1.49]];
          for (const [wx, wz] of front) {
            this.marks.add(this.xLat + wx * Math.cos(this.psi) + wz * Math.sin(this.psi), this.sRoad + wz * Math.cos(this.psi) - this.markAcc2 / 2, this.markAcc2, this.psi);
          }
          this.markAcc2 = 0;
        }
      }
      this.emitSmoke(m, v, dt, rm);
      obstacle = this.placeObstacle(plan, carPos);
    } else {
      // the crash: everything in record time from the impact pose
      const sq = s || this.after;
      const P = sq.P;
      const ms = DEBUG && this.debugMs != null ? this.debugMs : Math.min(s ? (s.ms || 0) : 250, P?.end ?? 250);
      carPsi = sq.psi;
      let travel = 0, f = 0;
      if (P && P.v) {
        travel = at(P.s, ms);
        const cmax = P.crushMono[P.n - 1] || 1;
        f = clamp(at(P.crushMono, ms) / cmax, 0, 1);
      } else if (sq.fixedF) f = sq.fixedF;
      const kind = sq.kind;
      if (kind === 'car') { crushF = 0.34 * f; crushR = 0; }
      else { crushF = 0.52 * f; barrierCrush = f; }
      this.crumple = f;
      carPos = sq.car0.clone().addScaledVector(sq.d, travel);
      const cR = kind === 'car' ? 0.3 * f : 0;
      obstacle = { kind, pos: sq.O.clone().addScaledVector(sq.d, travel - crushF - cR - (kind === 'barrier' ? 0.45 * 0.55 * f : 0)), psi: sq.psi, crushR: cR, barrierCrush };
      if (!s?.reduced) this.shards.update(s ? ms / 1000 : 4);
      // occupant and airbag
      const occ = P?.occ ? P.occ[Math.min(250, Math.round(ms))] : 0;
      this.dummy.pose(occ, P ? P.belted : sq.belt, { lateral: 0, yaw: 0 });
      if (P && P.airbag && P.deploy != null) {
        const fb = clamp((ms - P.deploy) / 30, 0, 1);
        this.bag.set(fb, clamp((ms - P.deploy - 90) / 160, 0, 1));
      } else this.bag.set(0);
    }
    // live: the dummy sways with the lateral load (illustration: 6 cm per g, belted)
    if (!crashFrame) { this.dummy.pose(0, true, { lateral: clamp(-this.ayS * 0.06, -0.08, 0.08), yaw: clamp(-this.ayS * 0.08, -0.1, 0.1) }); this.bag.set(0); }
    this.smoke?.update?.(dt);
    const beltOn = crashFrame ? ((s || this.after).P ? (s || this.after).P.belted : (s || this.after).belt) : (m ? m.belt !== 0 : true);
    this.belt.visible = !!beltOn;
    // body attitude (illustration): the measured g through an assumed suspension, a damped
    // spring per axis (dynamics.js: 2°/g pitch, 4°/g roll, about 1.4 Hz, ζ 0.3), plus the pothole kicks
    const deg = Math.PI / 180;
    let heave = 0;
    if (crashFrame) {
      const sq = s || this.after;
      const ms = s ? (s.ms || 0) : 250;
      const P = sq.P;
      let pitchT = 0;
      // nose dives into the impact and settles: driven by the deceleration
      if (P && P.v) { const gNow = Math.abs(P.g[Math.min(P.n - 1, Math.max(1, Math.ceil(ms / 10)))] || 0); pitchT = clamp(gNow * 0.35, 0, 4) * deg; }
      this.pitch = rm ? pitchT : damp(this.pitch, pitchT, 30, dt);
      this.roll = rm ? 0 : damp(this.roll, 0, 6, dt);
      this.body.reset();
    } else {
      if (this.bump && !this.bump.kicked && !rm) {
        // the left wheels drop into the hole: nose (or tail) down, roll to the left, the body drops
        this.bump.kicked = true;
        const a = this.bump.a;
        this.body.impulse(a > 0.8 ? 0.28 * a : -0.22 * a, -0.35 * a, -0.45 * a);
      }
      const ax = m ? this.axS : 0, ay = m ? this.ayS : 0;
      const b = this.body.step(dt, ax, ay);
      if (rm) { this.pitch = -ax * 2 * deg; this.roll = ay * 4 * deg; }
      else { this.pitch = b.pitch; this.roll = b.roll; heave = b.heave; }
      if (this.bump && !rm) { const e = (now - this.bump.t) / 1000; heave += e < 0.7 ? -this.bump.a * 0.02 * Math.exp(-e * 6) * Math.sin(e * 28) : 0; }
    }
    const brake = m?.brake ? (m.abs && !rm ? 0.6 + 0.4 * Math.sin(now / 1000 * Math.PI * 2 * 2.5) : 1) : 0;
    car.root.position.copy(carPos);
    car.root.rotation.y = carPsi;
    car.pose({
      spin: this.spin, steerWheel: crashFrame ? 0 : (m?.steer || 0), roadWheel: crashFrame ? 0 : (m?.steer || 0) / 15,
      wheelDrop: crashFrame || rm ? null : this.potholeDrop(now),
      pitch: this.pitch, roll: this.roll, heave, brake: crashFrame ? 1 : brake, crushF, crushR: 0,
      // the rims smear into rotational blur above about 30 km/h (a camera effect, not data)
      blur: crashFrame || rm ? 0 : clamp((this.v - 30) / 50, 0, 1),
    });
    car.sync();
    // obstacle
    const st = this.stage;
    this.barrier.root.visible = false; this.other.root.visible = false; this.pothole.visible = false;
    st.impactZone.visible = false;
    if (obstacle) {
      if (obstacle.kind === 'barrier') {
        this.barrier.root.visible = true;
        this.barrier.root.position.copy(obstacle.pos);
        this.barrier.root.rotation.y = obstacle.psi;
        this.barrier.setCrush(obstacle.barrierCrush || 0);
      } else if (obstacle.kind === 'car') {
        const o = this.other;
        o.root.visible = true;
        o.root.position.copy(obstacle.pos).addScaledVector(new THREE.Vector3(Math.sin(obstacle.psi), 0, Math.cos(obstacle.psi)), -CAR.rear);
        o.root.rotation.y = obstacle.psi;
        // the struck car squats, nose up, as it is shoved forward (illustration)
        const sq2 = obstacle.crushR ? clamp(this.crumple || 0, 0, 1) : 0;
        o.pose({ spin: 0, pitch: -sq2 * 2.5 * Math.PI / 180, roll: 0, brake: 0, crushF: 0, crushR: obstacle.crushR || 0 });
        o.sync();
      } else if (obstacle.kind === 'pothole') {
        this.pothole.visible = true;
        this.pothole.position.copy(obstacle.pos);
      }
      if (obstacle.kind !== 'pothole') {
        st.impactZone.visible = true;
        st.impactZone.position.copy(obstacle.pos);
        st.impactZone.rotation.y = obstacle.psi;
        // the impact zone's lights: already on (low) when the approach shot begins, so the barrier
        // or the stopped car reads in the foreground; full as the car arrives
        const near = clamp(1 - (obstacle.gap ?? 0) / 60, 0.35, 1);
        st.izSpot.intensity = 55 * near;
      }
    }
    this.obstacle = obstacle;
    this.marks.update(crashFrame ? this.sRoad : this.sRoad);
    st.setDistance(this.sRoad);
    st.focusShadow(carPos.clone(), carPsi);
    // the shutter (1/30 s) on the tracking shots: the hall smears by the distance driven while
    // it is open, 0.8 m at 90 km/h (a camera effect, not data). A camera standing in the hall
    // (the approach) sees the hall sharp.
    const smear = rm || crashFrame || !['track', 'dive', 'pothole'].includes(this.shot) ? 0 : clamp(this.v / 3.6 / 30, 0, 1.1);
    st.smear.value = smear;
    st.floorRefl.uBlurX.value = smear / st.floorTile;
  }

  /**
   * Tyre smoke (illustration): wisps where the tyres slide. Front wheels under ABS or a hard
   * stop, all four when the lateral load passes 0.2 g. Scales with the stage's quality level.
   */
  emitSmoke(m, v, dt, rm) {
    const sm = this.smoke;
    if (!sm || !sm.emit || rm || !m) return;
    const q = this.stage.quality ?? 2;
    if (q <= 0 || this.v < 12) return;
    const brakeI = m.abs ? 0.55 : (m.ax < -0.75 ? 0.4 : 0);
    const latI = clamp((Math.abs(m.ay || 0) - 0.2) * 3, 0, 0.9);
    const I = Math.max(brakeI, latI) * clamp((this.v - 12) / 40, 0.3, 1);
    if (I <= 0.02) return;
    this.smokeAcc = (this.smokeAcc || 0) + dt * (10 + 8 * q) * I;
    if (this.smokeAcc < 1) return;
    this.smokeAcc = Math.min(this.smokeAcc - 1, 2);
    const c = Math.cos(this.psi), sn = Math.sin(this.psi);
    const wheels = latI > brakeI ? [[0.98, 1.49], [-0.98, 1.49], [0.98, -1.31], [-0.98, -1.31]] : [[0.98, 1.49], [-0.98, 1.49]];
    // the car's velocity over the road (props.js keeps the puffs in the road frame; they are dragged a little along)
    const air = new THREE.Vector3(v * sn, 0, v * c);
    if (sm.quality !== q) { sm.quality = q; Props.setPropsQuality?.(q); }
    for (const [wx, wz] of wheels) {
      const p = new THREE.Vector3(this.xLat + wx * c + wz * sn, 0.12, wz * c - wx * sn);
      try { sm.emit(p, I, air); } catch { this.smoke = null; return; }
    }
  }

  /**
   * The left wheels in the pothole (illustration): each tyre drops about 5 cm while it is over
   * the hole (by where it is, so the drop lines up with the hole), is thrown up a little as it
   * climbs out against the far edge, and the spring settles. [FL, FR, RL, RR] in metres, or null.
   */
  potholeDrop(now) {
    if (!this.potT || PLAN[this.scn]?.kind !== 'pothole') return null;
    const gap = this.gapM();
    if (gap == null) return null;
    const HALF = 0.45;                                   // the hole is 0.9 m long
    const one = (off, t0) => {
      const u = off / HALF;                              // -1 at the near edge, +1 at the far edge
      if (u > -1 && u < 1) return 0.05 * Math.sin(((u + 1) / 2) * Math.PI) ** 0.6;
      if (u >= 1 && t0 != null) {
        const e = (now - t0) / 1000 - 2 * HALF / Math.max(1, this.v / 3.6);
        if (e > 0 && e < 0.6) return -0.014 * Math.exp(-e * 9) * Math.sin(e * 30);
      }
      return 0;
    };
    const f = one(-gap, this.potT[0]), r = one(-gap - CAR.wheelbase, this.potT[1]);
    return f || r ? [f, 0, r, 0] : null;
  }

  /** The vehicle dynamics row on the instrument card (hud.js, when it has it): measured or by stated formula. */
  feedDynamics(m) {
    const h = this.hud;
    if (!h?.setDynamics || !m) return;
    const yr = yawRateOf(m, this.v);
    const slip = Phys.slipAngle ? Phys.slipAngle(m.ay || 0, this.v, m.steer || 0) : slipAngle(m.steer, m.ay) * 180 / Math.PI;
    try {
      h.setDynamics({
        steerDeg: m.steer || 0, latG: m.ay || 0, yawRateDps: yr.r * 180 / Math.PI, yawMeasured: yr.src === 'measured',
        slipDeg: Number.isFinite(slip) ? slip : 0,
        rollDeg: this.roll * 180 / Math.PI, pitchDeg: this.pitch * 180 / Math.PI,
      });
    } catch (e) { console.warn('3D hall: dynamics row failed.', e); h.setDynamics = null; }
  }

  /** Where the scripted obstacle is (road frame, car at the origin). null when none. */
  placeObstacle(plan, carPos) {
    if (!plan) return null;
    const gap = this.gapM();
    if (gap == null) return null;
    if (plan.kind === 'pothole') {
      if (gap < -6 || gap > 90) return null;
      // left wheels go through it; the jolt (illustration) when each axle drops in
      if (gap <= 0.45 && !this.potT) this.potT = [performance.now(), null];
      if (gap <= 0.45 - CAR.wheelbase && this.potT && this.potT[1] == null) this.potT[1] = performance.now();
      if (gap <= 0 && !this.potholeHit) { this.potholeHit = 1; this.bump = { t: performance.now(), a: 1 }; }
      if (gap <= -CAR.wheelbase && this.potholeHit === 1) { this.potholeHit = 2; this.bump = { t: performance.now(), a: 0.7 }; }
      return { kind: 'pothole', pos: new THREE.Vector3(carPos.x + 0.98, 0, 1.49 + gap), psi: 0, gap };
    }
    if (gap > 140) return null;
    if (this.contact || gap <= 0) {
      this.contact = true;
      const d = new THREE.Vector3(Math.sin(this.psi), 0, Math.cos(this.psi));
      return { kind: plan.kind, pos: carPos.clone().addScaledVector(d, CAR.front), psi: this.psi, gap: 0 };
    }
    if (plan.kind === 'barrier') {
      const sw = this.swerve;
      return { kind: 'barrier', pos: new THREE.Vector3(sw.x + CAR.front * Math.sin(sw.psi), 0, CAR.front + gap), psi: sw.psi, gap };
    }
    return { kind: plan.kind, pos: new THREE.Vector3(0, 0, CAR.front + gap), psi: 0, gap };
  }

  /** Live: is there a reason for the low shot (a hard stop under way, or the pothole coming up)? */
  diveShot(ob) {
    const m = this.tel;
    if (!m || this.v < 3) { this.diveUntil = 0; return false; }
    const now = performance.now();
    if (ob && ob.kind === 'pothole' && ob.gap != null && ob.gap < 30 && ob.gap > -8) return true;
    if ((m.brake && m.ax < -0.5) || m.abs) this.diveUntil = now + 1200;
    return now < (this.diveUntil || 0);
  }

  /* ---------------- the camera ---------------- */
  direct(dt, now) {
    const cam = this.stage.camera;
    if (DEBUG && this.debugCam) {           // ?debug=1: a fixed camera for inspecting poses (relative to the car)
      const c = this.debugCam, o = this.car.root.position;
      cam.position.set(o.x + c.pos[0], c.pos[1], o.z + c.pos[2]); cam.up.copy(UP); cam.lookAt(o.x + c.tgt[0], c.tgt[1], o.z + c.tgt[2]);
      cam.fov = c.fov || 30; cam.clearViewOffset(); cam.updateProjectionMatrix();
      return;
    }
    const s = this.seq, rm = reducedMotion();
    const car = this.car.root;
    const cpos = car.position.clone();
    const d = new THREE.Vector3(Math.sin(car.rotation.y), 0, Math.cos(car.rotation.y));
    const n = new THREE.Vector3(d.z, 0, -d.x);
    const aspect = this.stage.w / this.stage.h;
    const fovFor = (span, dist) => clamp((2 * Math.atan((span / 2 / dist) / aspect) * 180) / Math.PI, 16, 52);
    let pos, tgt, fov, cut = this.camCut, k = 2.2;
    const plan = PLAN[this.scn];
    const ob = this.obstacle;
    if (s || this.after) {
      const sq = s || this.after;
      const O = sq.O, dd = sq.d, nn = sq.n;
      if (s && s.phase !== 'drop') {
        // the high-speed camera: square to the impact, low, long lens; a slow push during the replay
        // desktop: the instrument card stands over the right quarter of the picture, so the
        // frame is wider and the impact sits left of centre (the car's tail clears the card)
        const wide = this.stage.w >= 760;
        const push = rm ? 0 : clamp((s.ms || 0) / 250, 0, 1) * 0.6;
        const dist = (wide ? 9.4 : 8.2) - push;
        const aim = wide ? -2.0 : -0.8;
        pos = O.clone().addScaledVector(dd, aim - 0.2).addScaledVector(nn, dist).add(new THREE.Vector3(0, SIDE_CAM_H, 0));
        tgt = O.clone().addScaledVector(dd, aim).add(new THREE.Vector3(0, 0.5, 0));
        fov = fovFor(wide ? 10.6 : 8.4, dist);
        if (this.shot !== 'side') cut = true;
        this.shot = 'side';
      } else {
        // aftermath: the crushed front at three-quarters, swinging slowly between the
        // side and the front corner (never round to the undamaged rear)
        if (this.shot !== 'after') { this.orbitA = 0; cut = true; }
        this.shot = 'after';
        if (!rm) this.orbitA += dt;
        const th = 0.4 + 0.24 * Math.sin(this.orbitA * 0.16);
        const front = sq.car0.clone().addScaledVector(dd, (sq.P?.v ? at(sq.P.s, Math.min(250, sq.P.end)) : 0) + CAR.front - 0.9);
        const R = 6.6;
        const dir = nn.clone().multiplyScalar(Math.cos(th)).addScaledVector(dd, Math.sin(th));
        pos = front.clone().addScaledVector(dir, R).add(new THREE.Vector3(0, 2.4, 0));
        tgt = front.clone().addScaledVector(dd, -0.7).add(new THREE.Vector3(0, 0.35, 0));
        fov = fovFor(7.2, R);
        k = 1.2;
      }
    } else if (!this.signal || !this.scn || this.scn === 'idle' || this.v < 1) {
      // parked: orbit
      if (this.shot !== 'orbit') cut = cut || this.shot == null;
      this.shot = 'orbit';
      if (!rm) this.orbitA += dt * 0.08;
      const R = 9.5;
      pos = cpos.clone().add(new THREE.Vector3(Math.sin(this.orbitA) * R, 1.7, Math.cos(this.orbitA) * R));
      tgt = cpos.clone().add(new THREE.Vector3(0, 0.5, 0.25));
      fov = fovFor(10.5, R);
      k = 1.4;
    } else if (ob && ob.kind !== 'pothole' && ob.gap != null && ob.gap < Math.max(26, this.v / 3.6 * 2.6)) {
      // the approach: a long lens standing beyond the obstacle, off the lane, the obstacle
      // in the foreground and the car coming down the lane at it
      if (this.shot !== 'approach') cut = true;
      this.shot = 'approach';
      const od = new THREE.Vector3(Math.sin(ob.psi || 0), 0, Math.cos(ob.psi || 0));
      const on = new THREE.Vector3(od.z, 0, -od.x);
      pos = ob.pos.clone().addScaledVector(od, 7).addScaledVector(on, 2.6).add(new THREE.Vector3(0, 1.45, 0));
      tgt = cpos.clone().lerp(ob.pos, 0.42).add(new THREE.Vector3(0, 0.5, 0));
      fov = clamp(fovFor(ob.gap * 0.3 + 7, pos.distanceTo(tgt)), 12, 40);
      k = 3;
    } else if (this.diveShot(ob)) {
      // braking hard (no obstacle close): low and wide at the front corner, so the nose dive,
      // the ABS skids and the smoke read; or the pothole: low on the side of the wheels that drop in
      const pot = ob && ob.kind === 'pothole' && ob.gap != null && ob.gap < 30 && ob.gap > -8;
      const shot = pot ? 'pothole' : 'dive';
      if (this.shot !== shot) cut = true;
      this.shot = shot;
      const o = pot ? [5.0, 0.95, 2.6] : [4.3, 0.55, 5.4], t = pot ? [0.6, 0.25, 0.5] : [0, 0.5, 0.2];
      pos = cpos.clone().addScaledVector(n, o[0]).add(new THREE.Vector3(0, o[1], 0)).addScaledVector(d, o[2]);
      tgt = cpos.clone().addScaledVector(n, t[0]).add(new THREE.Vector3(0, t[1], 0)).addScaledVector(d, t[2]);
      fov = fovFor(pot ? 6.8 : 9.5, pos.distanceTo(tgt));
      k = 3.2;
    } else {
      // tracking shots: low chase, front three-quarter, profile, high rear three-quarter
      this.shot = 'track';
      if (!rm) this.shotT += dt;
      const shots = [
        { o: [1.6, 1.05, -9.0], t: [0, 0.55, 3.0], span: 9.0 },
        { o: [5.6, 1.2, 6.0], t: [0, 0.45, 0.4], span: 10.5 },
        { o: [8.4, 1.1, 0.6], t: [0, 0.45, 0.25], span: 10.0 },
        { o: [4.6, 2.8, -7.6], t: [0, 0.3, 3.0], span: 11.5 },
      ];
      const T = 7.5, i = rm ? 1 : Math.floor(this.shotT / T) % shots.length, j = (i + 1) % shots.length;
      const u = rm ? 0 : ease(clamp((this.shotT % T - (T - 1.6)) / 1.6, 0, 1));
      const A = shots[i], B = shots[j];
      const lerpA = (a, b) => a.map((x, q) => x + (b[q] - x) * u);
      const o = lerpA(A.o, B.o), t = lerpA(A.t, B.t);
      pos = cpos.clone().addScaledVector(n, o[0]).add(new THREE.Vector3(0, o[1], 0)).addScaledVector(d, o[2]);
      tgt = cpos.clone().addScaledVector(n, t[0]).add(new THREE.Vector3(0, t[1], 0)).addScaledVector(d, t[2]);
      fov = fovFor(A.span + (B.span - A.span) * u, pos.distanceTo(tgt));
      k = 3.5;
      void plan;
    }
    if (cut && this.camState) this.grace(1200);
    if (!this.camState || cut || rm) {
      this.camState = { pos: pos.clone(), tgt: tgt.clone(), fov };
    } else {
      const c = this.camState;
      c.pos.set(damp(c.pos.x, pos.x, k, dt), damp(c.pos.y, pos.y, k, dt), damp(c.pos.z, pos.z, k, dt));
      c.tgt.set(damp(c.tgt.x, tgt.x, k * 1.4, dt), damp(c.tgt.y, tgt.y, k * 1.4, dt), damp(c.tgt.z, tgt.z, k * 1.4, dt));
      c.fov = damp(c.fov, fov, k, dt);
    }
    this.camCut = false;
    cam.position.copy(this.camState.pos);
    // a hand-held tremor that grows with speed on the moving shots (none when reduced motion)
    if (!rm && (this.shot === 'track' || this.shot === 'approach' || this.shot === 'dive' || this.shot === 'pothole')) {
      const a = 0.006 * clamp(this.v / 100, 0, 1.3), t = performance.now() / 1000;
      cam.position.x += a * (Math.sin(t * 11.3) + 0.6 * Math.sin(t * 23.1 + 1.7));
      cam.position.y += a * (Math.sin(t * 13.7 + 0.4) + 0.5 * Math.sin(t * 29.3));
    }
    cam.up.copy(UP);
    cam.lookAt(this.camState.tgt);
    cam.fov = this.camState.fov;
    // shift the lens: up so the subject clears the cards at the bottom, and on the live
    // shots a little right, so the car sits in the left two-thirds, clear of the instrument card
    this.lensShift(this.shot === 'side' ? 0.1 : 0.15, { track: 0.1, orbit: 0.1, after: 0.08, approach: -0.04, dive: 0.1, pothole: 0.1 }[this.shot] || 0);
  }

  /** Shift the lens (as a view camera does): up by ky of the height, the subject left by kx of the width. */
  lensShift(ky, kx = 0) {
    const cam = this.stage.camera, W = this.stage.w, H = this.stage.h;
    if (W < 760) cam.clearViewOffset();
    else cam.setViewOffset(W, H, W * kx, H * ky, W, H);
    cam.updateProjectionMatrix();
  }

  /* ---------------- the replay clock (the 2D hall's, slowed 20 times) ---------------- */
  advanceImpact3d(now, s) {
    const elapsed = (now - s.t0) / 1000;
    const rec = s.rec;
    if (rec && s.recAt == null) s.recAt = now;
    if (rec && s.Prec !== rec) { s.Prec = rec; s.P = crashPhysics(rec); }
    let ms = s.reduced ? 250 : rec ? clamp((now - s.recAt) / SLOW, 0, 250) : 0;
    const complete = rec && (!rec.preOnly || elapsed > 10);
    if (rec && !complete) ms = Math.min(ms, (rec.dv_kmh.length - 1) * 10);
    s.ms = Math.max(s.ms || 0, ms);
    // no number stands next to the wait: the clock shows crash time from the record only
    $('slowmo-ms').textContent = `+${Math.round(s.ms)}`;
    document.querySelector('.slowmo-clock').hidden = !rec;
    const sub = document.querySelector('.slowmo-sub');
    if (!rec) sub.textContent = 'Waiting for the sealed record';
    else if (!complete && s.ms >= (rec.dv_kmh.length - 1) * 10) sub.textContent = 'Sealed at the trigger, completing the record';
    else sub.textContent = s.reduced ? 'Crash recorded: 250 ms after time zero' : `after time zero, slowed ${SLOW} times`;
    if (this.hud) {
      this.hud.setMode(rec && s.P?.v ? 'crash' : 'wait');
      if (rec && s.P?.v) this.hud.updateCrash(s.P, s.ms);
    }
    if (complete && s.ms >= Math.min(250, (rec.dv_kmh.length - 1) * 10)) {
      if (!s.endAt) s.endAt = now;
      if (now - s.endAt > (s.reduced ? 0 : 900)) this.startResin3d(now, s);
    }
    if (!rec && elapsed > 12) { this.abort(); this.onNoRecord?.(); }
  }

  abort() {
    super.abort();
    this.hud?.setMode('live');
  }

  /* ---------------- the amber ---------------- */
  heroCamera(s, p) {
    const O = s.O, d = s.d, n = s.n;
    const cam = this.stage.camera;
    const pos = O.clone().addScaledVector(n, 5.6 - 0.6 * p).addScaledVector(d, 2.9).add(new THREE.Vector3(0, 1.25 - 0.1 * p, 0));
    const tgt = O.clone().addScaledVector(d, -1.0).addScaledVector(n, 0.2).add(new THREE.Vector3(0, 0.4, 0));
    cam.position.copy(pos); cam.lookAt(tgt);
    const aspect = this.stage.w / this.stage.h;
    cam.fov = clamp((2 * Math.atan((8.2 / 2 / pos.distanceTo(tgt)) / aspect) * 180) / Math.PI, 18, 50);
    this.lensShift(0.04);
    this.camState = { pos, tgt, fov: cam.fov };
    this.shot = 'hero';
  }

  startResin3d(now, s) {
    const { g, w: W, h: H } = fitCanvas(this.c, 1.5);
    this.Lay = { W, H, mobile: W < 760 };
    this.simulate(0, now);
    this.heroCamera(s, 0);
    this.stage.lens.uniforms.uFlash.value = 0;
    this.stage.render();
    // the speed from the record is part of the evidence: burnt into its own layer
    g.clearRect(0, 0, W, H);
    this.burnSpeed(s.rec);
    s.burn = document.createElement('canvas');
    s.burn.width = this.c.width; s.burn.height = this.c.height;
    s.burn.getContext('2d').drawImage(this.c, 0, 0);
    s.frozen = document.createElement('canvas');
    s.frozen.width = this.c.width; s.frozen.height = this.c.height;
    this.compose(s);
    s.bubbles = makeBubbles(W, H, s.rec.seq);
    s.caustics = makeCaustics(W, H, s.rec.seq * 13 + 1);
    s.focus = this.project(s.O.clone().addScaledVector(s.d, -1.6).add(new THREE.Vector3(0, 0.5, 0)), W, H);
    this.thumbFrom(s, W, H);
    s.phase = s.reduced ? 'hold' : 'flood';
    s.pt = now;
    $('slowmo').hidden = true;
    this.el.classList.remove('camera');
    this.el.classList.add('resin');
    this.onFreeze?.(s.rec, s.thumb);
  }

  /** The frame under the resin: the WebGL picture plus the burnt-in speed, copied in the task that rendered it. */
  compose(s) {
    const f = s.frozen, g = f.getContext('2d');
    g.drawImage(this.gl, 0, 0, f.width, f.height);
    g.drawImage(s.burn, 0, 0);
  }

  /** The shelf block's picture: a 4:3 crop around the car, without the burnt-in text. */
  thumbFrom(s, W, H) {
    const box = new THREE.Box3().setFromObject(this.car.root);
    const pts = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) pts.push(this.project(new THREE.Vector3(x, y, z), W, H));
    const x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
    const y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
    let w = (x1 - x0) * 1.12, hh = w * 0.75;
    if (hh < (y1 - y0) * 1.2) { hh = (y1 - y0) * 1.2; w = hh / 0.75; }
    w = Math.min(w, W); hh = Math.min(hh, H);
    const cx = clamp((x0 + x1) / 2, w / 2, W - w / 2), cy = clamp((y0 + y1) / 2, hh / 2, H - hh / 2);
    s.thumbRect = { x: cx - w / 2, y: cy - hh / 2, w, h: hh };
    const t = document.createElement('canvas');
    t.width = 352; t.height = 264;
    const k = this.gl.width / W;
    t.getContext('2d').drawImage(this.gl, s.thumbRect.x * k, s.thumbRect.y * k, w * k, hh * k, 0, 0, 352, 264);
    s.thumb = t;
  }

  renderResin(now, dt, s) {
    const { g, w: W, h: H } = fitCanvas(this.c, 1.5);
    if (s.phase === 'flood' && !s.reduced) {
      // a slow push on the hero shot while the resin rises, then the frame sets
      const p = clamp((now - s.pt) / 1000 / 1.9, 0, 1);
      this.simulate(0, now);
      this.heroCamera(s, ease(p));
      // under the rising resin the depth of field, the ambient occlusion and the floor's contact
      // reflection are lost detail, and they are what pushed these frames past 16 ms: off for
      // the flood (the cut to the hero shot hides the change)
      const st = this.stage, dof = st.dof.enabled, mir = st.mirror.enabled, ao = st.gtao.enabled, refl = st.floorRefl.uReflOn.value;
      st.dof.enabled = false; st.mirror.enabled = false; st.gtao.enabled = false; st.floorRefl.uReflOn.value = 0;
      st.render();
      st.dof.enabled = dof; st.mirror.enabled = mir; st.gtao.enabled = ao; st.floorRefl.uReflOn.value = refl;
      this.compose(s);
    }
    const before = s.phase;
    this.advanceResin(g, W, H, now, s);
    if (before === 'flood' && s.phase === 'crystal') {
      this.thumbFrom(s, W, H);
      this.onFreeze?.(s.rec, s.thumb);
    }
  }

  /* ---------------- vectors and labels, drawn crisp over the picture ---------------- */
  project(v, W, H) {
    const p = v.clone().project(this.stage.camera);
    return { x: (p.x * 0.5 + 0.5) * W, y: (-p.y * 0.5 + 0.5) * H, ok: p.z < 1 && p.z > -1 };
  }

  overlay(now) {
    const { g, w: W, h: H } = fitCanvas(this.c, 1.5);
    g.clearRect(0, 0, W, H);
    const C = this.C = dark() ? PAL_DARK : PAL_LIGHT;
    const { SPEED, ACCEL, INK, DVC } = C;
    const s = this.seq;
    if (!this.signal && !s) {                 // no telemetry: nothing pretends to be live
      g.fillStyle = 'rgba(8,9,11,.6)';
      g.fillRect(0, 0, W, H);
      return;
    }
    if (W < 520) return;                      // phones: the numbers below the picture say it
    // labels keep clear of the instrument cards drawn over the picture
    const cr = this.c.getBoundingClientRect();
    this.blocked = [...this.el.querySelectorAll('.phys, .hall-readout, .slowmo, .hall-top > *, .hall-note')]
      .filter((e) => e.offsetParent && getComputedStyle(e).visibility !== 'hidden')
      .map((e) => { const r = e.getBoundingClientRect(); return { x0: r.left - cr.left, y0: r.top - cr.top, x1: r.right - cr.left, y1: r.bottom - cr.top }; })
      .filter((r) => r.x1 > r.x0 && r.y1 > r.y0);
    const car = this.car.root;
    const d = new THREE.Vector3(Math.sin(car.rotation.y), 0, Math.cos(car.rotation.y));
    const n = new THREE.Vector3(d.z, 0, -d.x);
    const cg = car.localToWorld(CAR.cg.clone());
    // the arrows start over the roof, straight above the centre of gravity (a dashed line drops
    // to the CG mark), so they read against the hall and never run through the paint
    const top = cg.clone(); top.y = car.position.y + CAR.height + ARROW_LIFT;
    const P = (v) => this.project(v, W, H);
    // a tight shot that cuts off the roof: no arrows (they would start out of the picture)
    const T0 = P(top), topIn = T0.ok && T0.x > 0 && T0.x < W && T0.y > 28 && T0.y < H - 8;
    const m = this.tel;
    const crashFrame = s || this.after;
    if (s && s.phase === 'drop') return;
    if (!crashFrame && m) {
      // live: velocity and acceleration at the centre of gravity
      const a = new THREE.Vector3().addScaledVector(d, this.axS * A_SCALE).addScaledVector(n, this.ayS * A_SCALE);
      const showV = topIn && this.v > 0.5, showA = topIn && a.length() > 0.08;
      this.cgMark(g, P(cg), (showV || showA) ? P(top) : null);
      if (showV) this.arrow(g, P(top), P(top.clone().addScaledVector(d, this.v * V_SCALE)), SPEED, `${Math.round(this.v)} km/h`);
      if (showA) this.arrow(g, P(top), P(top.clone().add(a)), ACCEL, `${minus(Math.hypot(this.axS, this.ayS).toFixed(2))} g`);
      // stopping distance on the floor, and the scripted obstacle
      const ob = this.obstacle;
      const crashTest = ob && ob.kind !== 'pothole';
      if ((crashTest || this.scn === 'hard-brake') && this.v > 3 && !this.contact) {
        const st = stopping(this.v, m.ax, !!m.brake);
        const front = car.localToWorld(new THREE.Vector3(0, 0, CAR.front));
        const c = front.clone().addScaledVector(d, st.d);
        const l = P(c.clone().addScaledVector(n, 2.7)), r = P(c.clone().addScaledVector(n, -2.7));
        if (l.ok && r.ok && st.d < 140) {
          g.save();
          g.setLineDash([10, 7]); g.lineWidth = 2.5; g.strokeStyle = C.HALO;
          g.beginPath(); g.moveTo(l.x, l.y); g.lineTo(r.x, r.y); g.stroke();
          g.lineWidth = 1.6; g.strokeStyle = INK;
          g.beginPath(); g.moveTo(l.x, l.y); g.lineTo(r.x, r.y); g.stroke();
          g.restore();
          this.label(g, l.x + 6, l.y + 24, `Stops here: ${st.d.toFixed(0)} m at ${st.aG.toFixed(2)} g${st.measured ? '' : ', assumed'}`);
        }
      }
      if (crashTest && ob.gap > 0.3) {
        const top = P(ob.pos.clone().add(new THREE.Vector3(0, ob.kind === 'car' ? 1.35 : 1.25, ob.kind === 'car' ? 0 : 1.2)));
        if (top.ok) this.label(g, top.x, top.y - 6, `${ob.kind === 'car' ? 'Stopped car' : 'Barrier'} in ${ob.gap.toFixed(0)} m, scripted`, 'center');
      }
    } else if (crashFrame) {
      const sq = s || this.after;
      const Pp = sq.P;
      const ms = Math.min(s ? (s.ms || 0) : 250, Pp?.end ?? 250);
      if (!Pp || !Pp.v) { this.cgMark(g, P(cg)); return; }
      if (s) {
        // during the replay only: the record's velocity and deceleration at the cursor
        const v = Pp.v0 + at(Pp.dv, ms);
        this.cgMark(g, P(cg), topIn ? P(top) : null);
        if (topIn) this.arrow(g, P(top), P(top.clone().addScaledVector(d, Math.max(0, v) * V_SCALE)), SPEED, `${v.toFixed(1)} km/h`);
        const gi = ms > 0 ? Pp.g[Math.min(Pp.n - 1, Math.max(1, Math.ceil(ms / 10)))] : 0;
        if (topIn && Math.abs(gi) > 0.3) this.arrow(g, P(top), P(top.clone().addScaledVector(d, gi * A_SCALE_CRASH)), ACCEL, `${Math.abs(gi).toFixed(1)} g`, true);
      }
      // the floor ruler: car travel from the impact point
      const O = sq.O, dd = sq.d, nn = sq.n;
      const base = O.clone().addScaledVector(nn, CAR.width / 2 + 0.35);
      const a0 = P(base), a1 = P(base.clone().addScaledVector(dd, 2.25));
      if (a0.ok && a1.ok) {
        g.save();
        g.strokeStyle = INK; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(a0.x, a0.y); g.lineTo(a1.x, a1.y); g.stroke();
        for (let k = 0; k <= 9; k++) {
          const p = P(base.clone().addScaledVector(dd, k * 0.25)), q = P(base.clone().addScaledVector(dd, k * 0.25).addScaledVector(nn, k % 4 === 0 ? 0.25 : 0.12));
          g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
        }
        const tr = at(Pp.s, ms);
        const c = P(base.clone().addScaledVector(dd, tr).addScaledVector(nn, 0.3));
        g.fillStyle = DVC;
        g.beginPath(); g.moveTo(c.x, c.y - 7); g.lineTo(c.x - 6, c.y - 17); g.lineTo(c.x + 6, c.y - 17); g.closePath(); g.fill();
        g.restore();
        this.label(g, c.x + 9, c.y - 12, s ? `${tr.toFixed(2)} m travelled` : `${tr.toFixed(2)} m in the 250 ms recorded`);
      }
    }
  }

  /** The CG mark; with up, a dashed leader from it to where the arrows start, over the roof. */
  cgMark(g, p, up = null) {
    if (!p.ok) return;
    const r = 7;
    g.save();
    const INK = '#24272C';
    if (up && up.ok && Math.hypot(up.x - p.x, up.y - p.y) > r + 4) {
      const L = Math.hypot(up.x - p.x, up.y - p.y), ux = (up.x - p.x) / L, uy = (up.y - p.y) / L;
      g.lineCap = 'round';
      g.setLineDash([3, 4]);
      for (const [col, w] of [[this.C.HALO, 3.5], [this.C.INK, 1.4]]) {
        g.strokeStyle = col; g.lineWidth = w;
        g.beginPath(); g.moveTo(p.x + ux * (r + 1), p.y + uy * (r + 1)); g.lineTo(up.x, up.y); g.stroke();
      }
      g.setLineDash([]);
      g.fillStyle = this.C.HALO; g.beginPath(); g.arc(up.x, up.y, 4.5, 0, 7); g.fill();
      g.fillStyle = this.C.INK; g.beginPath(); g.arc(up.x, up.y, 2.8, 0, 7); g.fill();
    }
    g.fillStyle = '#F2C200'; g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.fill();
    g.fillStyle = INK;
    g.beginPath(); g.moveTo(p.x, p.y); g.arc(p.x, p.y, r, -Math.PI / 2, 0); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(p.x, p.y); g.arc(p.x, p.y, r, Math.PI / 2, Math.PI); g.closePath(); g.fill();
    g.strokeStyle = INK; g.lineWidth = 1.2; g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.stroke();
    g.restore();
  }

  arrow(g, a, b, color, text, below = false) {
    if (!a.ok || !b.ok) return;
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
    if (L < 4) return;
    const ux = dx / L, uy = dy / L, hl = Math.min(13, L * 0.45), hw = hl * 0.48;
    const bx = b.x - ux * hl, by = b.y - uy * hl;
    g.save();
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const [col, w] of [[this.C.HALO, 6], [color, 3]]) {
      g.strokeStyle = col; g.lineWidth = w;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(bx, by); g.stroke();
      g.fillStyle = col;
      const o = w > 3 ? 2.5 : 0;
      g.beginPath(); g.moveTo(b.x + ux * o, b.y + uy * o); g.lineTo(bx - uy * (hw + o), by + ux * (hw + o)); g.lineTo(bx + uy * (hw + o), by - ux * (hw + o)); g.closePath(); g.fill();
    }
    g.restore();
    if (text) {
      const right = ux >= 0;
      this.label(g, b.x + (right ? 10 : -10), b.y + (below ? 22 : -10), text, right ? 'left' : 'right', color);
    }
  }

  label(g, x, y, text, align = 'left', color = null) {
    const C = this.C || PAL_LIGHT;
    color = color || C.INK;
    g.save();
    g.font = `700 17px ${FONT_NUM}`;
    g.textAlign = align; g.textBaseline = 'alphabetic';
    const w = g.measureText(text).width;
    const W = this.c.clientWidth, H = this.c.clientHeight;
    const lo = align === 'left' ? 12 : align === 'right' ? w + 12 : w / 2 + 12;
    const hi = W - (align === 'left' ? w + 12 : align === 'right' ? 12 : w / 2 + 12);
    x = clamp(x, lo, Math.max(lo, hi)); y = clamp(y, 24, H - 8);
    const x0 = align === 'left' ? x - 5 : align === 'right' ? x - w - 5 : x - w / 2 - 5;
    // under a card: lift it above the card, or drop it if there is no room
    for (const r of this.blocked || []) {
      if (x0 < r.x1 && x0 + w + 10 > r.x0 && y - 15 < r.y1 && y + 6 > r.y0) {
        if (r.y0 - 10 < 24) { g.restore(); return; }
        y = r.y0 - 10;
      }
    }
    g.fillStyle = C.CHIP;
    g.fillRect(x0, y - 15, w + 10, 21);
    g.fillStyle = color;
    g.fillText(text, x, y);
    g.restore();
    void FONT_UI;
  }

  /* ---------------- live HUD ---------------- */
  update(m, tau) {
    super.update(m, tau);
    if (!this.mode3d || !this.hud) return;
    this.axHist.push(m.ax);
    if (this.axHist.length > 3) this.axHist.shift();
    if (this.seq) return;
    const P = this.after?.P;
    if (P?.v) { this.hud.setMode('crash'); this.hud.updateCrash(P, P.end, true); return; }   // the record's physics stay up until the next test
    // the dynamics row first, so the card draws it from this very sample (no 50 ms lag behind the live card)
    this.feedDynamics(m);
    this.hud.setMode('live'); this.hud.updateLive(m, dv150(this.axHist), performance.now());
  }

  finish(s) {
    // keep the crashed scene until the next test
    if (s && s.O) this.after = { O: s.O, d: s.d, n: s.n, car0: s.car0, psi: s.psi, kind: s.kind, P: s.P, belt: s.belt, rec: s.rec };
    super.finish(s);
    if (this.after?.P?.v && this.hud) { this.hud.setMode('crash'); this.hud.updateCrash(this.after.P, this.after.P.end, true); }
  }
}
