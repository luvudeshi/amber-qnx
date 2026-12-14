/* Props: the barrier trolley (frontal), debris and glass, cones, the pothole
 * plate, tyre marks. Obstacle motion after impact is an illustration (a
 * perfectly plastic push, see physics.js); its position before impact comes
 * from the scenario script, not from a measurement.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { honeycombTextures, chevronTexture, targetTexture, potholeTexture, blobTexture, brushedTexture } from './textures.js';

/**
 * A mobile deformable barrier: an aluminium honeycomb block (cells end-on at the
 * struck face) on a steel face plate, a ladder-frame trolley with stacked steel
 * ballast plates, yellow side skirts with calibration targets, an instrument box
 * and four braked wheels. Its local frame: struck face at z = 0, body toward +z.
 * It looks generic on purpose (no real barrier maker's design).
 */
export class Barrier {
  constructor() {
    const g = this.root = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: '#202327', roughness: 0.42, metalness: 0.8 });
    const brushed = brushedTexture();
    const plate = new THREE.MeshStandardMaterial({ map: brushed, color: '#C4C9CE', roughness: 0.38, metalness: 0.55 });
    const paint = new THREE.MeshPhysicalMaterial({ color: '#E8B512', roughness: 0.32, metalness: 0.05, clearcoat: 0.8, clearcoatRoughness: 0.18 });
    const rubber = new THREE.MeshStandardMaterial({ color: '#141517', roughness: 0.82 });
    const hc = honeycombTextures();
    hc.map.repeat.set(1.7, 0.5); hc.bump.repeat.set(1.7, 0.5);
    hc.side.repeat.set(0.45, 0.5);
    const hFace = new THREE.MeshStandardMaterial({ map: hc.map, bumpMap: hc.bump, bumpScale: 3, roughness: 0.4, metalness: 0.6 });
    const hSide = new THREE.MeshStandardMaterial({ map: hc.side, roughness: 0.32, metalness: 0.6 });
    const box = (w, h, d, mat, x, y, z, r = 0) => {
      const m = new THREE.Mesh(r ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); g.add(m); return m;
    };
    const W = 1.7;
    // the honeycomb block: crushes along z (setCrush)
    this.face = new THREE.Group();
    const hb = new THREE.Mesh(new THREE.BoxGeometry(W, 0.5, 0.45), [hSide, hSide, hSide, hSide, hFace, hFace]);
    hb.position.set(0, 0.55, 0.225);
    this.face.add(hb);
    // its aluminium edge trim
    for (const y of [0.3, 0.8]) { const t = new THREE.Mesh(new THREE.BoxGeometry(W + 0.02, 0.025, 0.45), plate); t.position.set(0, y, 0.225); this.face.add(t); }
    g.add(this.face);
    // face plate and its stiffeners
    box(W + 0.12, 0.66, 0.05, steel, 0, 0.55, 0.475);
    for (const x of [-0.6, 0, 0.6]) box(0.06, 0.66, 0.12, steel, x, 0.55, 0.56);
    // ladder frame and deck
    for (const x of [-0.72, 0.72]) box(0.12, 0.16, 2.7, steel, x, 0.3, 1.85);
    for (const z of [0.62, 1.85, 3.1]) box(1.56, 0.1, 0.12, steel, 0, 0.3, z);
    box(1.62, 0.03, 2.55, steel, 0, 0.395, 1.9);
    // stacked ballast plates, two stacks
    const ballast = new THREE.MeshStandardMaterial({ map: brushed, color: '#8C9298', roughness: 0.55, metalness: 0.65 });
    for (const z of [1.25, 2.45]) for (let k = 0; k < 4; k++) box(1.42, 0.085, 0.95, ballast, 0, 0.455 + k * 0.092, z, 0.012);
    // tie rods through the stacks
    for (const z of [0.85, 1.65, 2.05, 2.85]) for (const x of [-0.62, 0.62]) {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.42, 10), steel);
      rod.position.set(x, 0.6, z); g.add(rod);
    }
    // yellow side skirts with targets
    const tgt = new THREE.MeshStandardMaterial({ map: targetTexture(128), roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -2 });
    for (const sx of [1, -1]) {
      box(0.03, 0.2, 2.7, paint, sx * 0.84, 0.3, 1.85, 0.01);
      for (const z of [0.95, 2.75]) {
        const d = new THREE.Mesh(new THREE.CircleGeometry(0.085, 28), tgt);
        d.position.set(sx * 0.857, 0.3, z); d.rotation.y = sx * Math.PI / 2; g.add(d);
      }
    }
    // the front skirt below the face plate, hazard striped
    const chev = chevronTexture(); chev.repeat.set(2, 1);
    box(W + 0.12, 0.14, 0.03, new THREE.MeshStandardMaterial({ map: chev, roughness: 0.4 }), 0, 0.2, 0.5);
    // instrument box (accelerometers) with a status lamp
    box(0.34, 0.14, 0.26, new THREE.MeshStandardMaterial({ color: '#2B2F35', roughness: 0.5, metalness: 0.4 }), 0, 0.88, 1.85, 0.02);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 8), new THREE.MeshStandardMaterial({ color: '#111', emissive: new THREE.Color('#3BE07A'), emissiveIntensity: 6 }));
    lamp.position.set(0.12, 0.96, 1.74); g.add(lamp);
    // tow hitch at the back
    box(0.1, 0.08, 0.35, steel, 0, 0.3, 3.3);
    // nuts on the tie rods
    const nutGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.03, 6);
    for (const z of [0.85, 1.65, 2.05, 2.85]) for (const x of [-0.62, 0.62]) { const n = new THREE.Mesh(nutGeo, steel); n.position.set(x, 0.825, z); g.add(n); }
    // wheels: a lathed tyre (bead, bulged sidewall, rounded shoulders, grooved tread with
    // cross-cut blocks) on a dished steel rim with five wheel nuts
    this.wheels = [];
    const rimMat = new THREE.MeshStandardMaterial({ color: '#34373B', roughness: 0.42, metalness: 0.6, side: THREE.DoubleSide });
    const tyre = trolleyTyre();
    for (const [x, z] of [[0.86, 0.95], [-0.86, 0.95], [0.86, 2.75], [-0.86, 2.75]]) {
      const w = new THREE.Group();
      w.add(new THREE.Mesh(tyre.geo, tyre.mat), new THREE.Mesh(tyre.rim, rimMat));
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2, n = new THREE.Mesh(nutGeo, steel);
        n.scale.set(0.55, 0.9, 0.55); n.position.set(Math.cos(a) * 0.04, 0.066, Math.sin(a) * 0.04);
        w.add(n);
      }
      w.rotation.z = x > 0 ? -Math.PI / 2 : Math.PI / 2; w.position.set(x * 1.06, 0.21, z);
      g.add(w); this.wheels.push(w);
    }
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.depth = 0.45;
  }
  /** crushed: 0..1 of the honeycomb's crush (illustration) */
  setCrush(f) { const k = 1 - 0.55 * f; this.face.scale.z = k; this.face.position.z = 0.45 * (1 - k); }
}

/** The trolley's tyre and rim, lathed about +y (the rim's face at +y). Radius 0.21 m. */
function trolleyTyre() {
  const V = (x, y) => new THREE.Vector2(x, y);
  const prof = [V(0.135, -0.074), V(0.16, -0.079), V(0.186, -0.077), V(0.2, -0.068), V(0.208, -0.055), V(0.21, -0.04),
    V(0.21, -0.03), V(0.2, -0.028), V(0.2, -0.016), V(0.21, -0.014), V(0.21, 0.014), V(0.2, 0.016), V(0.2, 0.028), V(0.21, 0.03),
    V(0.21, 0.04), V(0.208, 0.055), V(0.2, 0.068), V(0.186, 0.077), V(0.16, 0.079), V(0.135, 0.074)];
  const geo = new THREE.LatheGeometry(prof, 56);
  // cross-cut tread blocks: a bump pattern on the crown (u around, v along the profile)
  const c = document.createElement('canvas'); c.width = 512; c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = '#808080'; x.fillRect(0, 0, 512, 64);
  x.fillStyle = '#202020';
  for (let i = 0; i < 48; i++) { const u = (i / 48) * 512; x.fillRect(u, 15, 3.5, 13); x.fillRect(u + 5, 36, 3.5, 13); }
  x.fillStyle = '#9a9a9a';
  for (const v of [4, 58]) for (let i = 0; i < 96; i++) x.fillRect((i / 96) * 512, v, 2, 2);     // sidewall ribs
  const bump = new THREE.CanvasTexture(c);
  const mat = new THREE.MeshStandardMaterial({ color: '#17181A', roughness: 0.78, bumpMap: bump, bumpScale: 2.5 });
  const rimProf = [V(0.0, 0.062), V(0.05, 0.062), V(0.058, 0.055), V(0.07, 0.04), V(0.115, 0.036), V(0.124, 0.048), V(0.13, 0.07),
    V(0.138, 0.074), V(0.138, 0.066), V(0.13, 0.06), V(0.128, -0.06), V(0.138, -0.066), V(0.138, -0.074), V(0.12, -0.074)];
  const rim = new THREE.LatheGeometry(rimProf, 40);
  return { geo, mat, rim };
}

/** Glass and plastic fragments: ballistic from the contact face, in record time. */
export class Debris {
  constructor(n = 140) {
    this.n = n;
    const geo = new THREE.TetrahedronGeometry(1, 0);
    const glass = new THREE.MeshPhysicalMaterial({ color: '#dfe9ec', roughness: 0.05, metalness: 0, transmission: 0, clearcoat: 1, envMapIntensity: 2.2, transparent: true, opacity: 0.85 });
    const plastic = new THREE.MeshStandardMaterial({ color: '#2a2c30', roughness: 0.4 });
    this.glass = new THREE.InstancedMesh(geo, glass, n);
    this.plastic = new THREE.InstancedMesh(geo, plastic, Math.round(n * 0.25));
    this.glass.frustumCulled = this.plastic.frustumCulled = false;
    this.glass.castShadow = this.plastic.castShadow = true;
    this.root = new THREE.Group();
    this.root.add(this.glass, this.plastic);
    this.root.visible = false;
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(); this.v = new THREE.Vector3(); this.s = new THREE.Vector3();
  }
  /** seed the fragments at the contact face (car frame of the impact: face at z = 0, travel +z). */
  spawn(seed, v0, face) {
    let s = seed >>> 0 || 1;
    const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s & 0xffffff) / 0x1000000; };
    const mk = (k, glass) => {
      const out = [];
      for (let i = 0; i < k; i++) {
        out.push({
          p: new THREE.Vector3((r() - 0.5) * face.w, face.y0 + r() * (face.y1 - face.y0), (r() - 0.6) * 0.15),
          u: new THREE.Vector3((r() - 0.5) * 6, 0.5 + r() * 3.2, v0 * (glass ? 0.55 + r() * 0.6 : 0.35 + r() * 0.6) - 1.5 * r()),
          w: new THREE.Vector3(r() * 30, r() * 30, r() * 30),
          size: glass ? 0.01 + r() * 0.022 : 0.02 + r() * 0.04,
          start: r() * 0.03,
        });
      }
      return out;
    };
    this.parts = [mk(this.n, true), mk(this.plastic.count, false)];
    this.root.visible = true;
  }
  /** t: seconds after time zero (record time) */
  update(t) {
    if (!this.parts) return;
    const { m, q, e, v, s } = this;
    [this.glass, this.plastic].forEach((mesh, k) => {
      this.parts[k].forEach((d, i) => {
        // ballistic until it lands, then it stays where it fell
        const land = (d.u.y + Math.sqrt(d.u.y * d.u.y + 2 * 9.81 * d.p.y)) / 9.81;
        const tt = Math.min(Math.max(0, t - d.start), land);
        v.copy(d.p).addScaledVector(d.u, tt);
        v.y += -0.5 * 9.81 * tt * tt;
        if (v.y < 0.01) v.y = 0.01;
        e.set(d.w.x * tt, d.w.y * tt, d.w.z * tt);
        q.setFromEuler(e);
        const sz = t >= d.start ? d.size : 0.00001;
        s.set(sz, sz * 0.4, sz * 0.8);
        m.compose(v, q, s);
        mesh.setMatrixAt(i, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
    });
  }
  clear() { this.parts = null; this.root.visible = false; }
}

/** A row of traffic cones along the runway edge (positions in the road frame). */
export function coneRow(coneScene, n, positions) {
  const meshes = [];
  coneScene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const group = new THREE.Group();
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const im = new THREE.InstancedMesh(mesh.geometry, mesh.material, positions.length);
    im.castShadow = true; im.receiveShadow = true;
    const m = new THREE.Matrix4();
    positions.forEach((p, i) => { m.makeTranslation(p.x, 0, p.z).multiply(mesh.matrixWorld); im.setMatrixAt(i, m); });
    group.add(im);
  }
  return group;
}

/** The pothole plate: a dark sunken patch with a raised broken rim (visual only; the bounce is an illustration). */
export function makePothole() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ map: potholeTexture(), transparent: true, roughness: 0.95, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.9).rotateX(-Math.PI / 2), mat);
  m.position.y = 0.004; m.renderOrder = 3;
  g.add(m);
  return g;
}

/** Soft contact shadow blob (cheap ambient occlusion under a body). */
export function contactBlob(w, l, strength = 0.7) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, opacity: strength, color: '#000', polygonOffset: true, polygonOffsetFactor: -5 }));
  m.position.y = 0.006;
  m.renderOrder = 4;
  m.userData.noReflect = true;       // a floor decal: not in the floor mirror
  return m;
}

/** Tyre marks laid while braking hard, stored in the road frame (metres along the runway). */
export class TyreMarks {
  constructor(max = 400) {
    this.max = max;
    const mat = new THREE.MeshBasicMaterial({ color: '#141414', transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.marks = [];
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.s = new THREE.Vector3();
  }
  add(x, s, len, yaw) { this.marks.push({ x, s, len, yaw }); if (this.marks.length > this.max) this.marks.shift(); }
  clear() { this.marks.length = 0; }
  /** sCar: road distance of the car's origin */
  update(sCar) {
    const { m, q, v, s } = this;
    let n = 0;
    for (const k of this.marks) {
      const z = k.s - sCar;
      if (z < -80) continue;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), k.yaw);
      v.set(k.x, 0.0045, z);
      s.set(0.22, 1, k.len);
      m.compose(v, q, s);
      this.mesh.setMatrixAt(n++, m);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/**
 * Crash-lab set dressing around the impact point (impact-zone frame: obstacle face at
 * z = 0, the car arriving from -z): a cantilevered light gantry over the zone, and two
 * high-speed camera towers with LED panels on the backdrop side, aimed at the impact.
 */
export function labDressing() {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: '#1C1F23', roughness: 0.45, metalness: 0.75 });
  const alu = new THREE.MeshStandardMaterial({ color: '#7D838A', roughness: 0.35, metalness: 0.9 });
  const black = new THREE.MeshStandardMaterial({ color: '#0E0F11', roughness: 0.5, metalness: 0.3 });
  const glass = new THREE.MeshStandardMaterial({ color: '#0A1018', roughness: 0.05, metalness: 0.2, envMapIntensity: 2 });
  const led = new THREE.MeshStandardMaterial({ color: '#111', emissive: new THREE.Color('#F4F1EA'), emissiveIntensity: 12, roughness: 1 });
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
  // gantry: two posts on the backdrop side, beams across the zone over the light panels
  for (const z of [-3.2, 1.2]) {
    add(new THREE.BoxGeometry(0.22, 6.5, 0.22), steel, -4.6, 3.25, z);
    add(new THREE.BoxGeometry(7.8, 0.18, 0.18), steel, -0.8, 6.48, z);
    add(new THREE.BoxGeometry(7.8, 0.06, 0.06), alu, -0.8, 6.3, z + 0.3);
  }
  add(new THREE.BoxGeometry(0.16, 0.16, 4.6), steel, -0.8, 6.62, -1.0);
  // high-speed camera towers aimed at the impact point
  const aim = new THREE.Vector3(0, 0.55, -0.6);
  for (const [x, z, h] of [[-3.7, 0.9, 1.9], [-3.7, -4.2, 2.4]]) {
    const t = new THREE.Group();
    t.position.set(x, 0, z);
    g.add(t);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = add(new THREE.CylinderGeometry(0.018, 0.022, 0.75, 8), alu, Math.cos(a) * 0.22, 0.33, Math.sin(a) * 0.22, t);
      leg.rotation.set(Math.sin(a) * 0.55, 0, -Math.cos(a) * 0.55);
    }
    add(new THREE.CylinderGeometry(0.03, 0.03, h, 10), alu, 0, h / 2 + 0.3, 0, t);
    const head = new THREE.Group();
    head.position.set(0, h + 0.38, 0);
    const dx = aim.x - x, dy = aim.y - (h + 0.38), dz = aim.z - z;
    head.rotation.order = 'YXZ';
    head.rotation.y = Math.atan2(dx, dz);
    head.rotation.x = -Math.atan2(dy, Math.hypot(dx, dz));
    t.add(head);
    add(new THREE.BoxGeometry(0.16, 0.15, 0.26), black, 0, 0, 0, head);
    const lens = add(new THREE.CylinderGeometry(0.05, 0.055, 0.16, 20), black, 0, 0, 0.2, head);
    lens.rotation.x = Math.PI / 2;
    add(new THREE.CircleGeometry(0.045, 20), glass, 0, 0, 0.281, head).castShadow = false;
    add(new THREE.BoxGeometry(0.42, 0.28, 0.04), black, 0, 0.3, 0.02, head).castShadow = false;
    add(new THREE.PlaneGeometry(0.38, 0.24), led, 0, 0.3, 0.041, head).castShadow = false;
  }
  return g;
}
