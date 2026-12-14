/* A crash-test dummy built from primitives (yellow skin, black joints,
 * calibration targets), a seat belt and an airbag. Their motion is an
 * illustration driven by the recorded delta-V (see physics.js occupant()).
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { targetTexture, fabricBump } from './textures.js';

const SKIN = new THREE.MeshPhysicalMaterial({ color: '#E2AE1C', roughness: 0.48, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.4 });
const JOINT = new THREE.MeshStandardMaterial({ color: '#1E2023', roughness: 0.55, metalness: 0.3 });
const STEEL = new THREE.MeshStandardMaterial({ color: '#9aa0a5', roughness: 0.35, metalness: 1 });

function capsule(r, len, mat) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 6, 14), mat);
  m.castShadow = true;
  return m;
}
function ball(r, mat) { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), mat); m.castShadow = true; return m; }
function box(w, h, d, r, mat) { const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat); m.castShadow = true; return m; }
function decal(size, tex) {
  const m = new THREE.Mesh(new THREE.CircleGeometry(size / 2, 28), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -2 }));
  return m;
}

/**
 * Seated dummy in car coordinates (+z forward, +x left, y up), hips at `hip`.
 * Joints are Groups so the pose is a handful of angles.
 */
export class Dummy {
  constructor({ hip = new THREE.Vector3(0, 0.27, 0.34), scale = 0.9 } = {}) {
    const tgt = targetTexture(128);
    const g = this.root = new THREE.Group();
    g.position.copy(hip);
    g.scale.setScalar(scale);
    // pelvis
    const pelvis = box(0.34, 0.15, 0.24, 0.05, SKIN);
    pelvis.position.set(0, 0.04, -0.03);
    g.add(pelvis);
    // spine: torso pivots about the hip
    const spine = this.spine = new THREE.Group();
    spine.rotation.x = -0.42;                     // reclined seat back
    g.add(spine);
    const lumbar = capsule(0.07, 0.1, JOINT); lumbar.position.set(0, 0.15, -0.03); spine.add(lumbar);
    const chest = box(0.38, 0.34, 0.23, 0.07, SKIN); chest.position.set(0, 0.36, -0.02); spine.add(chest);
    const ribs = box(0.3, 0.2, 0.02, 0.01, JOINT); ribs.position.set(0, 0.36, 0.1); spine.add(ribs);
    const chestT = decal(0.07, tgt); chestT.position.set(0.191, 0.38, 0); chestT.rotation.y = Math.PI / 2; spine.add(chestT);
    const chestT2 = chestT.clone(); chestT2.position.x = -0.191; chestT2.rotation.y = -Math.PI / 2; spine.add(chestT2);
    // neck and head
    const neck = this.neck = new THREE.Group();
    neck.position.set(0, 0.54, -0.02);
    spine.add(neck);
    const nk = capsule(0.045, 0.07, JOINT); nk.position.y = 0.05; neck.add(nk);
    for (let i = 0; i < 3; i++) { const ring = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.008, 6, 18), STEEL); ring.rotation.x = Math.PI / 2; ring.position.y = 0.025 + i * 0.03; neck.add(ring); }
    const head = this.head = new THREE.Group();
    head.position.y = 0.12;
    neck.add(head);
    const skull = ball(0.1, SKIN); skull.scale.set(0.82, 1.08, 0.96); skull.position.set(0, 0.07, 0.01); head.add(skull);
    const jaw = box(0.12, 0.07, 0.1, 0.03, SKIN); jaw.position.set(0, -0.0, 0.05); head.add(jaw);
    const hT = decal(0.085, tgt); hT.position.set(0.083, 0.08, 0.01); hT.rotation.y = Math.PI / 2; head.add(hT);
    const hT2 = hT.clone(); hT2.position.x = -0.083; hT2.rotation.y = -Math.PI / 2; head.add(hT2);
    // arms
    this.arms = [];
    for (const s of [1, -1]) {
      const sh = new THREE.Group();
      sh.position.set(0.23 * s, 0.48, -0.02);
      spine.add(sh);
      sh.add(ball(0.055, JOINT));
      const ua = capsule(0.045, 0.2, SKIN); ua.position.y = -0.14; sh.add(ua);
      const el = new THREE.Group(); el.position.y = -0.28; sh.add(el);
      el.add(ball(0.045, JOINT));
      const fa = capsule(0.04, 0.2, SKIN); fa.position.y = -0.14; el.add(fa);
      const hand = box(0.05, 0.09, 0.08, 0.02, JOINT); hand.position.y = -0.29; el.add(hand);
      sh.rotation.set(-0.95, 0, 0.12 * s);         // reaching for the wheel
      el.rotation.set(-0.75, 0, 0);
      this.arms.push({ sh, el, s });
    }
    // legs
    this.legs = [];
    for (const s of [1, -1]) {
      const hp = new THREE.Group();
      hp.position.set(0.1 * s, 0.03, 0.02);
      g.add(hp);
      hp.add(ball(0.07, JOINT));
      const th = capsule(0.07, 0.3, SKIN); th.rotation.x = Math.PI / 2; th.position.z = 0.2; hp.add(th);
      const kn = new THREE.Group(); kn.position.z = 0.42; hp.add(kn);
      kn.add(ball(0.06, JOINT));
      const sn = capsule(0.055, 0.32, SKIN); sn.position.y = -0.2; kn.add(sn);
      const ft = box(0.09, 0.07, 0.24, 0.03, JOINT); ft.position.set(0, -0.41, 0.07); kn.add(ft);
      hp.rotation.x = -0.32;
      kn.rotation.x = -0.55;                       // shin forward to the pedals
      this.legs.push({ hp, kn });
    }
    this.base = { spine: spine.rotation.x, neck: 0, hipZ: g.position.z, hipY: g.position.y };
  }

  /**
   * Pose from the occupant's travel relative to the car (m, forward +),
   * its rate (m/s) for the head lag, and whether the belt holds the pelvis.
   */
  pose(x, belted) {
    const torsoLen = 0.5;
    const pelvisSlide = belted ? Math.min(0.04, x * 0.15) : Math.min(0.18, x * 0.35);
    this.root.position.z = this.base.hipZ + pelvisSlide;
    const lean = Math.atan2(Math.max(-0.05, x - pelvisSlide), torsoLen);
    this.spine.rotation.x = this.base.spine + lean * 1.05;
    this.neck.rotation.x = lean * 0.75;
    this.head.rotation.x = lean * 0.4;
    for (const a of this.arms) { a.sh.rotation.x = -0.95 + lean * 0.5; a.el.rotation.x = -0.75 + lean * 0.6; }
  }
}

/** Lap-and-sash belt as two flat ribbons, in car coordinates; hidden when the record says unbuckled. */
export function makeBelt(hip) {
  const mat = new THREE.MeshStandardMaterial({ color: '#2b2f36', roughness: 0.75, side: THREE.DoubleSide });
  const g = new THREE.Group();
  const lap = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.05), mat);
  lap.position.set(hip.x, hip.y + 0.09, hip.z + 0.1);
  lap.rotation.x = -0.3;
  const sash = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.62), mat);
  sash.position.set(hip.x - 0.02, hip.y + 0.36, hip.z + 0.04);
  sash.rotation.set(-0.42, 0, -0.62);
  g.add(lap, sash);
  return g;
}

/** Airbag: a soft ellipsoid that grows out of the wheel hub toward the driver. */
export class Airbag {
  constructor() {
    const bump = fabricBump();
    const mat = new THREE.MeshPhysicalMaterial({ color: '#ECEAE4', roughness: 0.9, sheen: 0.6, sheenRoughness: 0.8, sheenColor: new THREE.Color('#ffffff'), bumpMap: bump, bumpScale: 0.6 });
    const geo = new THREE.SphereGeometry(1, 40, 28);
    // a little lumpy, like a bag held by its tethers
    const p = geo.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const k = 1 + 0.05 * Math.sin(v.x * 9 + v.y * 4) * Math.cos(v.y * 7 - v.z * 5) - 0.18 * Math.max(0, -v.z) ** 2;
      p.setXYZ(i, v.x * k, v.y * k, v.z * k);
    }
    geo.computeVertexNormals();
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.castShadow = true;
    this.mesh.visible = false;
  }
  /** f: 0..1 inflation; deflate: 0..1 */
  set(f, deflate = 0) {
    const m = this.mesh;
    m.visible = f > 0.001;
    const s = Math.pow(f, 0.6) * (1 - 0.25 * deflate);
    m.scale.set(0.27 * s, 0.24 * s, 0.17 * Math.max(0.15, s));
    m.position.z = -0.16 * s;
  }
}
