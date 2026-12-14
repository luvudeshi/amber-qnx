/* Props: the barrier trolley (frontal), debris and glass, cones, the pothole
 * plate, tyre marks. Obstacle motion after impact is an illustration (a
 * perfectly plastic push, see physics.js); its position before impact comes
 * from the scenario script, not from a measurement.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { honeycombTextures, chevronTexture, targetTexture, potholeTexture, blobTexture } from './textures.js';

/**
 * A moving barrier on a trolley: steel chassis, ballast, and an aluminium
 * honeycomb face that the car strikes. Its local frame: face at z = 0, body toward +z.
 */
export class Barrier {
  constructor(wallTex) {
    const g = this.root = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: '#2E3238', roughness: 0.42, metalness: 0.75 });
    const paint = new THREE.MeshPhysicalMaterial({ color: '#E5B310', roughness: 0.35, metalness: 0.1, clearcoat: 0.5, clearcoatRoughness: 0.3 });
    const hc = honeycombTextures();
    hc.map.repeat.set(2, 0.7); hc.bump.repeat.set(2, 0.7);
    const faceMat = new THREE.MeshStandardMaterial({ map: hc.map, bumpMap: hc.bump, bumpScale: 2.5, roughness: 0.38, metalness: 0.9 });
    const ballast = new THREE.MeshStandardMaterial({ map: wallTex.map, normalMap: wallTex.normalMap, roughnessMap: wallTex.arm, color: '#d2d2cc' });
    const chev = chevronTexture();
    const chevMat = new THREE.MeshStandardMaterial({ map: chev, roughness: 0.5 });
    const W = 2.0, Dz = 2.4;
    // honeycomb block: two stacked layers like an ODB/MDB face
    this.face = new THREE.Group();
    const f1 = new THREE.Mesh(new THREE.BoxGeometry(W, 0.5, 0.45), faceMat); f1.position.set(0, 0.55, 0.225);
    const f2 = new THREE.Mesh(new THREE.BoxGeometry(W, 0.25, 0.3), faceMat); f2.position.set(0, 0.2, 0.15);
    for (const f of [f1, f2]) { f.castShadow = f.receiveShadow = true; this.face.add(f); }
    g.add(this.face);
    // backing plate and chassis
    const plate = new THREE.Mesh(new THREE.BoxGeometry(W + 0.1, 0.95, 0.08), steel); plate.position.set(0, 0.5, 0.5); g.add(plate);
    const chassis = new THREE.Mesh(new RoundedBoxGeometry(W, 0.3, Dz, 2, 0.04), paint); chassis.position.set(0, 0.3, 0.54 + Dz / 2); g.add(chassis);
    const stripeL = new THREE.Mesh(new THREE.PlaneGeometry(Dz - 0.2, 0.18), chevMat); stripeL.position.set(W / 2 + 0.002, 0.3, 0.54 + Dz / 2); stripeL.rotation.y = Math.PI / 2; g.add(stripeL);
    const stripeR = stripeL.clone(); stripeR.position.x = -W / 2 - 0.002; stripeR.rotation.y = -Math.PI / 2; g.add(stripeR);
    // ballast blocks
    for (let i = 0; i < 3; i++) {
      const b = new THREE.Mesh(new RoundedBoxGeometry(W - 0.15, 0.55, 0.7, 2, 0.02), ballast);
      b.position.set(0, 0.73, 0.85 + i * 0.75);
      g.add(b);
    }
    // targets on the sides of the ballast
    const tgt = new THREE.MeshStandardMaterial({ map: targetTexture(128), roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -2 });
    for (const s of [1, -1]) for (const z of [0.85, 2.35]) {
      const d = new THREE.Mesh(new THREE.CircleGeometry(0.1, 24), tgt);
      d.position.set(s * ((W - 0.15) / 2 + 0.003), 0.73, z); d.rotation.y = s * Math.PI / 2; g.add(d);
    }
    // wheels
    this.wheels = [];
    const tyre = new THREE.MeshStandardMaterial({ color: '#151617', roughness: 0.7 });
    for (const [x, z] of [[0.82, 0.95], [-0.82, 0.95], [0.82, 2.35], [-0.82, 2.35]]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 24), tyre);
      w.rotation.z = Math.PI / 2; w.position.set(x * 1.12, 0.16, z);
      g.add(w); this.wheels.push(w);
    }
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.depth = 0.45;
  }
  /** crushed: 0..1 of the honeycomb's crush (illustration) */
  setCrush(f) { const k = 1 - 0.55 * f; this.face.scale.z = k; this.face.position.z = 0.45 * (1 - k); }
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
