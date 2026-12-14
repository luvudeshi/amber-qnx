/* A Hybrid-III-style crash-test dummy (vinyl skin, segmented rubber neck,
 * rib jacket, quadrant calibration targets), a lap-and-sash belt that
 * pretensions and loads, and an airbag that unfolds, inflates and vents.
 * Their motion is an illustration driven by the recorded delta-V (see
 * physics.js occupant()); nothing here is measured.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { targetTexture, fabricBump } from './textures.js';

// vinyl skin: warm yellow, satin with a faint rubber sheen
const SKIN = new THREE.MeshPhysicalMaterial({
  color: '#D9A41E', roughness: 0.58, metalness: 0, clearcoat: 0.18, clearcoatRoughness: 0.55,
  sheen: 0.35, sheenRoughness: 0.6, sheenColor: new THREE.Color('#ffe7a0'),
  // a little of the light bounced around the cabin, so the dummy reads under the roof's shadow
  emissive: new THREE.Color('#D9A41E'), emissiveIntensity: 0.1,
});
const RUBBER = new THREE.MeshPhysicalMaterial({ color: '#16171a', roughness: 0.72, metalness: 0, sheen: 0.25, sheenRoughness: 0.7, sheenColor: new THREE.Color('#6a6e75') });
const JACKET = new THREE.MeshPhysicalMaterial({ color: '#202226', roughness: 0.5, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.5 });
const ALU = new THREE.MeshStandardMaterial({ color: '#b4b9be', roughness: 0.32, metalness: 1 });
const SHOE = new THREE.MeshStandardMaterial({ color: '#111214', roughness: 0.62, metalness: 0 });

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const bump = (u) => (u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u));

function shadow(m) { m.castShadow = true; return m; }
function capsule(r, len, mat, seg = 16) { return shadow(new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 6, seg), mat)); }
/** a tapered limb segment along -y from its joint: rounded ends, r0 at the top, r1 at the bottom */
function limb(r0, r1, len, mat) {
  const pts = [];
  const n = 8;
  for (let i = 0; i <= n; i++) { const a = -Math.PI / 2 + (i / n) * Math.PI / 2; pts.push(new THREE.Vector2(r1 * Math.cos(a), -len + r1 * Math.sin(a))); }
  for (let i = 0; i <= n; i++) { const a = (i / n) * Math.PI / 2; pts.push(new THREE.Vector2(r0 * Math.cos(a), r0 * Math.sin(a))); }
  return shadow(new THREE.Mesh(new THREE.LatheGeometry(pts, 18), mat));
}
function ball(r, mat) { return shadow(new THREE.Mesh(new THREE.SphereGeometry(r, 22, 16), mat)); }
function box(w, h, d, r, mat) { return shadow(new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat)); }
function cyl(r0, r1, h, mat, seg = 20) { return shadow(new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, seg), mat)); }
let targetMat = null;
function decal(size) {
  targetMat = targetMat || new THREE.MeshStandardMaterial({ map: targetTexture(128), roughness: 0.45, polygonOffset: true, polygonOffsetFactor: -2 });
  return new THREE.Mesh(new THREE.CircleGeometry(size / 2, 28), targetMat);
}
/** a target on a sphere-ish surface at local point p, facing along n */
function targetAt(parent, size, p, n) {
  const d = decal(size);
  d.position.copy(p);
  d.lookAt(p.clone().add(n));
  parent.add(d);
  return d;
}

/** second-order follower in real time (lateral sway in live driving) */
class Spring {
  constructor(w, z) { this.w = w; this.z = z; this.a = 0; this.v = 0; }
  step(target, dt) {
    const n = Math.max(1, Math.ceil(dt / (1 / 240))), h = dt / n;
    for (let i = 0; i < n; i++) {
      const acc = this.w * this.w * (target - this.a) - 2 * this.z * this.w * this.v;
      this.v += acc * h; this.a += this.v * h;
    }
    return this.a;
  }
}

/**
 * Seated dummy in car coordinates (+z forward, +x left, y up), hips at `hip`.
 * Joints are Groups so the pose is a handful of angles.
 */
export class Dummy {
  constructor({ hip = new THREE.Vector3(0, 0.27, 0.34), scale = 0.9 } = {}) {
    const g = this.root = new THREE.Group();
    g.position.copy(hip);
    g.scale.setScalar(scale);
    const V = (x, y, z) => new THREE.Vector3(x, y, z);

    // pelvis: skin moulding with the H-point pin and a black rubber seat pad
    const pelvis = box(0.35, 0.15, 0.26, 0.06, SKIN);
    pelvis.position.set(0, 0.04, -0.03);
    g.add(pelvis);
    const hpin = cyl(0.018, 0.018, 0.37, ALU, 12); hpin.rotation.z = Math.PI / 2; hpin.position.set(0, 0.03, 0.0); g.add(hpin);

    // spine: torso pivots about the hip
    const spine = this.spine = new THREE.Group();
    spine.rotation.x = -0.4;                      // reclined seat back
    g.add(spine);
    // lumbar: a curved black rubber column with steel cable plates
    const lumbar = cyl(0.07, 0.08, 0.13, RUBBER); lumbar.position.set(0, 0.13, -0.05); spine.add(lumbar);
    for (const y of [0.075, 0.195]) { const p = cyl(0.085, 0.085, 0.012, ALU); p.position.set(0, y, -0.05); spine.add(p); }
    // abdomen insert (skin) and the rib jacket (black vinyl) with the sternum plate
    const abd = box(0.3, 0.14, 0.2, 0.06, SKIN); abd.position.set(0, 0.2, 0.02); spine.add(abd);
    const chest = box(0.39, 0.33, 0.24, 0.09, JACKET); chest.position.set(0, 0.39, -0.01); spine.add(chest);
    for (let i = 0; i < 4; i++) {                // rib seams on the jacket
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.006, 5, 36, Math.PI), RUBBER);
      rib.rotation.set(0, 0, 0); rib.scale.set(1.12, 0.62, 1); rib.rotation.x = Math.PI / 2;
      rib.position.set(0, 0.29 + i * 0.055, 0.0); spine.add(rib);
    }
    const sternum = box(0.09, 0.15, 0.02, 0.008, ALU); sternum.position.set(0, 0.4, 0.112); spine.add(sternum);
    const zip = box(0.012, 0.3, 0.01, 0.004, ALU); zip.position.set(0, 0.38, 0.118); zip.scale.set(0.6, 1, 1); spine.add(zip);
    // shoulders: skin clavicle mouldings
    for (const s of [1, -1]) { const c = box(0.14, 0.09, 0.17, 0.04, SKIN); c.position.set(0.15 * s, 0.53, -0.02); spine.add(c); }
    targetAt(spine, 0.07, V(0.197, 0.4, 0.0), V(1, 0, 0));
    targetAt(spine, 0.07, V(-0.197, 0.4, 0.0), V(-1, 0, 0));

    // neck: alternating butyl discs and aluminium plates, bending in two stages
    const neck = this.neck = new THREE.Group();
    neck.position.set(0, 0.57, -0.03);
    spine.add(neck);
    const nb = cyl(0.055, 0.06, 0.02, ALU); nb.position.y = 0.0; neck.add(nb);
    for (let i = 0; i < 3; i++) {
      const d = cyl(0.043, 0.046, 0.022, RUBBER); d.position.y = 0.022 + i * 0.03; neck.add(d);
      const p = cyl(0.048, 0.048, 0.007, ALU); p.position.y = 0.037 + i * 0.03; neck.add(p);
    }
    const cable = cyl(0.008, 0.008, 0.11, ALU, 8); cable.position.set(0, 0.05, -0.03); neck.add(cable);
    const head = this.head = new THREE.Group();
    head.position.y = 0.115;
    neck.add(head);
    const nod = box(0.07, 0.025, 0.06, 0.01, RUBBER); nod.position.set(0, -0.005, 0.0); head.add(nod);
    // head: skull, face plane, brow, nose, chin, ears
    const skull = ball(0.1, SKIN); skull.scale.set(0.8, 1.04, 0.98); skull.position.set(0, 0.085, -0.005); head.add(skull);
    const face = box(0.13, 0.13, 0.06, 0.03, SKIN); face.position.set(0, 0.06, 0.055); head.add(face);
    const brow = box(0.13, 0.025, 0.03, 0.012, SKIN); brow.position.set(0, 0.105, 0.085); head.add(brow);
    const nose = box(0.026, 0.045, 0.03, 0.012, SKIN); nose.position.set(0, 0.07, 0.093); nose.rotation.x = -0.25; head.add(nose);
    const chin = box(0.09, 0.04, 0.06, 0.02, SKIN); chin.position.set(0, 0.0, 0.06); head.add(chin);
    for (const s of [1, -1]) {
      const eye = ball(0.014, RUBBER); eye.scale.set(1, 0.7, 0.4); eye.position.set(0.032 * s, 0.085, 0.087); head.add(eye);
      const ear = cyl(0.022, 0.022, 0.014, SKIN, 14); ear.rotation.z = Math.PI / 2; ear.position.set(0.081 * s, 0.07, -0.01); head.add(ear);
      targetAt(head, 0.07, V(0.0815 * s + 0.009 * s, 0.07, -0.01), V(s, 0, 0));
    }
    targetAt(head, 0.06, V(0, 0.19, -0.01), V(0, 1, 0));   // vertex target for the overhead camera
    const seam = new THREE.Mesh(new THREE.TorusGeometry(0.083, 0.003, 4, 40), RUBBER);
    seam.position.set(0, 0.11, -0.01); seam.rotation.x = Math.PI / 2 - 0.25; seam.scale.set(1, 1.18, 1); head.add(seam);

    // arms: lag behind the torso and whip forward
    this.arms = [];
    for (const s of [1, -1]) {
      const sh = new THREE.Group();
      sh.position.set(0.235 * s, 0.5, -0.02);
      spine.add(sh);
      sh.add(ball(0.058, RUBBER));
      sh.add(limb(0.055, 0.045, 0.24, SKIN));
      const el = new THREE.Group(); el.position.y = -0.28; sh.add(el);
      const eb = cyl(0.042, 0.042, 0.08, ALU, 14); eb.rotation.z = Math.PI / 2; el.add(eb);
      el.add(limb(0.044, 0.034, 0.22, SKIN));
      const wr = new THREE.Group(); wr.position.y = -0.255; el.add(wr);
      wr.add(ball(0.03, RUBBER));
      const palm = box(0.045, 0.1, 0.085, 0.022, SKIN); palm.position.set(0, -0.055, 0.01); wr.add(palm);
      const thumb = capsule(0.013, 0.03, SKIN, 8); thumb.position.set(-0.02 * s, -0.04, 0.05); thumb.rotation.x = 0.6; wr.add(thumb);
      wr.rotation.x = 0.35;
      this.arms.push({ sh, el, wr, s });
    }

    // legs
    this.legs = [];
    for (const s of [1, -1]) {
      const hp = new THREE.Group();
      hp.position.set(0.1 * s, 0.03, 0.02);
      g.add(hp);
      hp.add(ball(0.072, RUBBER));
      const th = limb(0.085, 0.065, 0.38, SKIN); th.rotation.x = Math.PI / 2; hp.add(th);
      const kn = new THREE.Group(); kn.position.z = 0.42; hp.add(kn);
      kn.add(ball(0.06, RUBBER));
      const cap = box(0.1, 0.09, 0.04, 0.02, SKIN); cap.position.set(0, 0.0, 0.045); kn.add(cap);
      targetAt(kn, 0.05, V(0.051 * s, 0, 0), V(s, 0, 0));
      kn.add(limb(0.056, 0.042, 0.38, SKIN));
      const ankle = ball(0.038, RUBBER); ankle.position.y = -0.4; kn.add(ankle);
      const ft = box(0.1, 0.08, 0.27, 0.035, SHOE); ft.position.set(0, -0.43, 0.08); kn.add(ft);
      const sole = box(0.104, 0.018, 0.272, 0.008, RUBBER); sole.position.set(0, -0.472, 0.08); kn.add(sole);
      hp.rotation.x = -0.3;
      kn.rotation.x = -0.55;                       // shin forward to the pedals
      this.legs.push({ hp, kn, s });
    }

    // belt anchor points, on the body surface (moved by pose for slack and load)
    const anchor = (parent, x, y, z) => { const o = new THREE.Object3D(); o.position.set(x, y, z); parent.add(o); return o; };
    this.beltPts = {
      shoulder: anchor(spine, -0.14, 0.58, 0.02),       // over the right clavicle
      chestHi: anchor(spine, -0.07, 0.47, 0.13),
      chestMid: anchor(spine, 0.01, 0.37, 0.135),
      chestLo: anchor(spine, 0.09, 0.25, 0.125),
      hipL: anchor(g, 0.17, 0.08, 0.1),                  // buckle side
      lapMid: anchor(g, 0.0, 0.09, 0.115),
      hipR: anchor(g, -0.17, 0.08, 0.1),
    };
    this.beltBase = Object.fromEntries(Object.entries(this.beltPts).map(([k, o]) => [k, o.position.clone()]));
    this.base = { spine: spine.rotation.x, hipZ: g.position.z, hipX: g.position.x, hipY: g.position.y };
    this.st = { xPk: 0, leanPk: 0, last: 0, rebound: false, t: 0 };
    this.latS = new Spring(9, 0.45); this.headLat = new Spring(13, 0.28); this.yawS = new Spring(8, 0.6);
    this.tension = 0; this.load = 0;
    Dummy.current = this;
  }

  /**
   * Pose from the occupant's travel relative to the car (m, forward +; from the
   * recorded pulse via physics.js) and whether the belt holds the pelvis.
   * opts.lateral (m, + left) and opts.yaw (rad) sway the occupant in swerves.
   * The torso, neck and arm lag/whip are shaped kinematically from the travel
   * and its peak, so they look the same at any replay speed.
   */
  pose(x, belted, opts = {}) {
    x = Number.isFinite(x) ? x : 0;
    const st = this.st;
    const now = performance.now() / 1000;
    const dt = clamp(st.t ? now - st.t : 0, 0, 1 / 20);
    st.t = now;
    // event bookkeeping: peak travel (either direction) and loading vs rebound
    const ax = Math.abs(x);
    if (ax < 0.002) { st.xPk = 0; st.rebound = false; }
    if (ax > st.xPk) { st.xPk = ax; st.rebound = false; } else if (ax < st.xPk - 0.004) st.rebound = true;
    const sgn = x >= 0 ? 1 : -1;
    const r = st.xPk > 0.004 ? ax / st.xPk : 1;        // 1 at the peak, falling to 0 as it rebounds

    const torsoLen = 0.5;
    let spineA = 0, neckA = 0, headA = 0, armA = 0, elbowA = 0, pelvisSlide = 0;
    if (sgn > 0) {
      // frontal: pelvis held by the lap belt (submarines a little unbelted), torso pivots over the sash
      pelvisSlide = belted ? Math.min(0.04, x * 0.15) : Math.min(0.2, x * 0.38);
      const lean = Math.atan2(x - pelvisSlide, torsoLen);
      const leanPk = Math.atan2(st.xPk * (belted ? 0.85 : 0.62), torsoLen);
      spineA = lean * 1.05;
      // the head lags at onset (slight extension), flexes past the torso, whips at the peak
      // and lags again on the rebound before it settles
      const onset = !st.rebound ? -0.22 * bump(clamp(x / 0.07, 0, 1)) * (st.xPk < 0.07 ? 1 : 0) : 0;
      const whip = st.rebound ? leanPk * 0.55 * Math.sin(Math.PI * clamp(1 - r, 0, 1)) : leanPk * 0.35 * clamp((x - 0.05) / 0.1, 0, 1) ** 2;
      const flex = lean * 0.85 + onset + whip;
      neckA = flex * 0.55; headA = flex * 0.45;
      // arms swing forward and up, ahead of the torso, and straighten
      const fling = (belted ? 1.0 : 1.4) * leanPk * (st.rebound ? 0.5 + 0.5 * Math.sqrt(r) : clamp(x / Math.max(0.05, st.xPk), 0, 1) ** 1.5);
      armA = lean * 0.5 + fling * 1.1;
      elbowA = fling * 0.9;
    } else {
      // rear impact: the seat back stops the torso; the head extends over the restraint, then rebounds
      spineA = Math.max(-0.05, Math.atan2(x, torsoLen));
      const ext = -Math.min(0.55, ax * 3.2);
      const reb = st.rebound ? 0.35 * Math.min(0.55, st.xPk * 3.2) * Math.sin(Math.PI * clamp(1 - r, 0, 1)) : 0;
      neckA = (ext + reb) * 0.5; headA = (ext + reb) * 0.5;
      armA = -Math.min(0.35, ax * 2.2) + reb * 0.5; elbowA = -armA * 0.4;
    }
    // swerves: occupant slides toward the outside of the turn (limited by bolsters), head rolls later
    const latT = clamp(Number(opts.lateral) || 0, -0.3, 0.3);
    const lat = this.latS.step(latT, dt);
    const roll = Math.atan2(lat, 0.55);
    const headRoll = this.headLat.step(roll * 1.35, dt) - roll;
    const yaw = this.yawS.step(clamp(Number(opts.yaw) || 0, -0.6, 0.6), dt);

    this.root.position.z = this.base.hipZ + pelvisSlide;
    this.root.position.x = this.base.hipX + lat * 0.25;
    this.spine.rotation.set(this.base.spine + spineA, yaw * 0.5, -roll);
    this.neck.rotation.set(neckA, yaw * 0.3, -headRoll * 0.5);
    this.head.rotation.set(headA, yaw * 0.2, -headRoll * 0.5);
    for (const a of this.arms) {
      const out = a.s * lat * 0.8;
      a.sh.rotation.set(-0.95 - armA, 0, (0.14 + Math.max(0, out)) * a.s - roll * 0.6);
      a.el.rotation.set(-0.8 + elbowA, 0, 0);
    }
    for (const l of this.legs) { l.hp.rotation.z = -roll * 0.15; l.kn.rotation.x = -0.55 + pelvisSlide * 1.2; }

    // belt: the pretensioner pulls the slack in early, then the webbing loads into the chest
    const tensionT = belted && sgn > 0 && x > 0.001 ? 1 : (belted && Math.abs(latT) > 0.05 ? 0.5 : 0);
    this.tension = Math.max(this.tension * (ax < 0.002 ? 0.9 : 1), tensionT);
    if (ax < 0.002 && tensionT === 0) this.tension *= 0.9;
    this.load = belted && sgn > 0 ? clamp(x / 0.2, 0, 1) : 0;
    const slack = 0.016 * (1 - this.tension) - 0.006 * this.load;
    for (const [k, o] of Object.entries(this.beltPts)) {
      const b = this.beltBase[k];
      o.position.copy(b);
      if (k === 'shoulder') continue;
      o.position.z = b.z + slack * (k === 'chestMid' ? 1.2 : 1);
    }
    if (Dummy.belt) Dummy.belt.update(this);
  }
}

/** A webbing ribbon through a polyline (positions rewritten every frame). */
class Webbing {
  constructor(n, width, mat) {
    this.n = n; this.w = width;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2 * 2), 2));
    const idx = [];
    for (let i = 0; i < n - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this._t = new THREE.Vector3(); this._s = new THREE.Vector3(); this._p = new THREE.Vector3();
  }
  /** pts: Vector3 control points; up: approximate surface normal (the side the webbing lies flat against) */
  set(pts, up) {
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const pos = this.mesh.geometry.attributes.position, uv = this.mesh.geometry.attributes.uv;
    let len = 0;
    const prev = new THREE.Vector3();
    for (let i = 0; i < this.n; i++) {
      const u = i / (this.n - 1);
      curve.getPoint(u, this._p);
      curve.getTangent(u, this._t);
      this._s.crossVectors(this._t, up).normalize().multiplyScalar(this.w / 2);
      if (i) len += this._p.distanceTo(prev);
      prev.copy(this._p);
      pos.setXYZ(i * 2, this._p.x + this._s.x, this._p.y + this._s.y, this._p.z + this._s.z);
      pos.setXYZ(i * 2 + 1, this._p.x - this._s.x, this._p.y - this._s.y, this._p.z - this._s.z);
      uv.setXY(i * 2, len * 12, 0); uv.setXY(i * 2 + 1, len * 12, 1);
    }
    pos.needsUpdate = true; uv.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
    this.mesh.geometry.computeBoundingSphere();
  }
}

function webbingTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 32;
  const x = c.getContext('2d');
  x.fillStyle = '#2a2d33'; x.fillRect(0, 0, 64, 32);
  for (let i = 0; i < 64; i += 2) { x.fillStyle = i % 4 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.18)'; x.fillRect(i, 0, 1, 32); }
  x.fillStyle = 'rgba(0,0,0,0.35)'; x.fillRect(0, 0, 64, 2); x.fillRect(0, 30, 64, 2);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Lap-and-sash belt in car coordinates: B-pillar D-ring over the right shoulder,
 * across the sternum to the buckle at the left hip, and a lap section across the
 * pelvis. It follows the dummy (Dummy.pose updates it) and is hidden when the
 * record says unbuckled.
 */
export function makeBelt(hip) {
  const tex = webbingTexture();
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex, roughness: 0.78, side: THREE.DoubleSide });
  const g = new THREE.Group();
  const sash = new Webbing(24, 0.048, mat), lap = new Webbing(16, 0.048, mat);
  g.add(sash.mesh, lap.mesh);
  // fixed hardware: D-ring on the pillar, buckle stalk, outboard lap anchor
  const ringP = new THREE.Vector3(hip.x - 0.3, hip.y + 0.68, hip.z - 0.2);
  const buckleP = new THREE.Vector3(hip.x + 0.21, hip.y + 0.05, hip.z + 0.02);
  const anchorP = new THREE.Vector3(hip.x - 0.25, hip.y + 0.03, hip.z - 0.04);
  const metal = new THREE.MeshStandardMaterial({ color: '#8d939a', roughness: 0.3, metalness: 1 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.007, 6, 16), metal); ring.position.copy(ringP); ring.rotation.y = 0.6; g.add(ring);
  const buckle = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.075, 0.022, 2, 0.008), new THREE.MeshStandardMaterial({ color: '#1a1b1e', roughness: 0.5 }));
  buckle.position.copy(buckleP); buckle.rotation.x = -0.5; g.add(buckle);
  const tongue = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.005), metal); tongue.position.copy(buckleP).add(new THREE.Vector3(0, 0.05, 0.015)); g.add(tongue);
  const P = (o) => { o.updateWorldMatrix(true, false); const v = o.getWorldPosition(new THREE.Vector3()); return g.parent ? g.parent.worldToLocal(v) : v; };
  const upChest = new THREE.Vector3(), upLap = new THREE.Vector3(), q = new THREE.Quaternion();
  g.update = (d) => {
    if (!g.parent || !d) return;
    const b = d.beltPts;
    // the webbing lies flat on the chest and pelvis: their forward normals in the car frame
    q.copy(d.root.quaternion).multiply(d.spine.quaternion);
    upChest.set(0, 0.15, 1).applyQuaternion(q).normalize();
    upLap.set(0, 0.6, 1).applyQuaternion(d.root.quaternion).normalize();
    const sh = P(b.shoulder), hi = P(b.chestHi), mid = P(b.chestMid), lo = P(b.chestLo), hl = P(b.hipL), lm = P(b.lapMid), hr = P(b.hipR);
    // slack: the free length between the D-ring and the shoulder bows until the pretensioner fires
    const sag = 0.025 * (1 - d.tension);
    const free = ringP.clone().lerp(sh, 0.5); free.y -= sag; free.z += sag * 0.5;
    sash.set([ringP, free, sh, hi, mid, lo, buckleP.clone().add(new THREE.Vector3(0, 0.07, 0.015))], upChest);
    lap.set([anchorP, hr, lm, hl, buckleP.clone().add(new THREE.Vector3(-0.01, 0.06, 0.01))], upLap);
  };
  g.addEventListener('added', () => { if (Dummy.current) Dummy.current.pose(0, true); });
  Dummy.belt = g;
  return g;
}

/** Airbag: folds out of the hub, inflates taut against its tethers, then vents and sags. */
export class Airbag {
  constructor() {
    const bump = fabricBump();
    // white nylon; the faint emissive stands for the cabin's bounce light, so the bag reads in the replay
    const mat = new THREE.MeshPhysicalMaterial({ color: '#ECEAE4', roughness: 0.88, sheen: 0.7, sheenRoughness: 0.75, sheenColor: new THREE.Color('#ffffff'), bumpMap: bump, bumpScale: 0.6, emissive: new THREE.Color('#ECEAE4'), emissiveIntensity: 0.16 });
    const geo = new THREE.SphereGeometry(1, 56, 36);
    const p = geo.attributes.position, v = new THREE.Vector3();
    const base = new Float32Array(p.count * 3), fold = new Float32Array(p.count * 3), sag = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const th = Math.atan2(v.y, v.x), rr = Math.hypot(v.x, v.y);
      // inflated: flattened face toward the driver (-z), tether dimples, a sewn seam round the rim
      let k = 1 - 0.18 * Math.max(0, -v.z) ** 2;
      k -= 0.05 * Math.exp(-((rr - 0.45) ** 2) / 0.01) * Math.max(0, -v.z) * (0.6 + 0.4 * Math.cos(th * 4));
      k -= 0.035 * Math.exp(-(v.z * v.z) / 0.004);
      k += 0.025 * Math.sin(th * 7 + v.z * 3) * rr * rr;
      base.set([v.x * k, v.y * k, v.z * k], i * 3);
      // folding out: a flat pleated pancake, radial pleats
      const pl = 1 + 0.16 * Math.sin(th * 14) * rr;
      fold.set([v.x * 0.75 * pl, v.y * 0.75 * pl, v.z * 0.22 + 0.15], i * 3);
      // vented: soft, wrinkled, sagging under its own weight
      const w = 0.07 * Math.sin(v.x * 13 + v.y * 5) * Math.cos(v.y * 11 - v.z * 7) + 0.05 * Math.sin(th * 9 + v.z * 6);
      const ks = 0.72 + w;
      sag.set([v.x * k * ks * 1.05, v.y * k * ks * 0.86 - 0.12 * (1 - v.y) * 0.5, v.z * k * ks * 0.6 + 0.12], i * 3);
    }
    p.array.set(base);
    geo.computeVertexNormals();
    const normalsFor = (arr) => { const t = new THREE.BufferGeometry(); t.setAttribute('position', new THREE.BufferAttribute(arr, 3)); t.setIndex(geo.index); t.computeVertexNormals(); return t.attributes.normal; };
    geo.morphAttributes.position = [new THREE.BufferAttribute(fold, 3), new THREE.BufferAttribute(sag, 3)];
    geo.morphAttributes.normal = [normalsFor(fold), normalsFor(sag)];
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.castShadow = true;
    this.mesh.visible = false;
    this.mesh.morphTargetInfluences = [0, 0];
    // two vent holes on the steering-wheel side
    const ventMat = new THREE.MeshBasicMaterial({ color: '#2a2a28' });
    for (const s of [1, -1]) {
      const vent = new THREE.Mesh(new THREE.CircleGeometry(0.07, 16), ventMat);
      vent.position.set(0.55 * s, 0.25, 0.8); vent.lookAt(vent.position.clone().multiplyScalar(2));
      this.mesh.add(vent);
    }
  }
  /** f: 0..1 inflation; deflate: 0..1 venting */
  set(f, deflate = 0) {
    const m = this.mesh;
    m.visible = f > 0.001;
    if (!m.visible) return;
    const unfold = 1 - clamp((f - 0.15) / 0.75, 0, 1) ** 0.7;
    const sag = clamp(deflate, 0, 1) ** 0.8;
    m.morphTargetInfluences[0] = unfold * (1 - sag);
    m.morphTargetInfluences[1] = sag;
    const s = Math.pow(f, 0.55) * (1 - 0.18 * sag);
    // slight overshoot as the tethers catch it
    const catchK = 1 + 0.06 * bump(clamp((f - 0.7) / 0.3, 0, 1));
    m.scale.set(0.27 * s * catchK, 0.24 * s * catchK, 0.17 * Math.max(0.15, s) / catchK);
    m.position.z = -0.16 * s;
  }
}
