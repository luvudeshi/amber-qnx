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
    const hb = this.hb = new THREE.Mesh(new THREE.BoxGeometry(W, 0.5, 0.45, 34, 10, 18), [hSide, hSide, hSide, hSide, hFace, hFace]);
    this.hb0 = hb.geometry.attributes.position.array.slice();
    hb.position.set(0, 0.55, 0.225);
    this.face.add(hb);
    // its aluminium edge trim
    this.trim = [];
    for (const y of [0.3, 0.8]) { const t = new THREE.Mesh(new THREE.BoxGeometry(W + 0.02, 0.025, 0.45), plate); t.position.set(0, y, 0.225); this.face.add(t); this.trim.push(t); }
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
    this.crush = 0;
    // the dust shaken out of the honeycomb at impact (lives in the barrier's frame)
    PUFF ||= puffTexture();
    this.dust = new SpriteCloud(90, { map: PUFF, color: '#C9C2B4', shade: 0.45 });
    g.add(this.dust.points);
    this.dustParts = null; this.dustItems = [];
    const ob = this.dust.points.onBeforeRender;
    this.dust.points.onBeforeRender = (...args) => { ob(...args); this._dustTick(); };
  }
  /**
   * crushed: 0..1 of the honeycomb's crush (illustration). The block shortens by up to 55 %
   * of its depth, deeper in the middle where the car's nose bears, and the crushed cells fold
   * up in accordion pleats that bulge out at the sides, top and bottom near the struck face.
   */
  setCrush(f) {
    f = Math.max(0, Math.min(1, f || 0));
    if (f > 0.03 && this.crush <= 0.01) this._dustStart();
    if (f < 0.005) this.dustParts = null;
    if (Math.abs(f - (this._lastF ?? -1)) < 1e-4) { this.crush = f; return; }
    this._lastF = this.crush = f;
    this.face.scale.z = 1; this.face.position.z = 0;
    const D = 0.45, z0 = 0.225, hw = 0.85;
    const pos = this.hb.geometry.attributes.position, a = pos.array, o = this.hb0;
    const c = D * 0.55 * f;                              // mean crush depth, as index.js expects
    for (let i = 0; i < a.length; i += 3) {
      const x = o[i], y = o[i + 1], zl = o[i + 2];        // zl: -0.225 (struck face) .. +0.225
      const u = (zl + z0) / D;                            // 0 at the face, 1 at the back
      const xn = Math.min(1, Math.abs(x) / hw);
      const cx = c * (0.82 + 0.3 * (1 - xn * xn)) + c * 0.06 * Math.sin(x * 23 + y * 9);  // nose shape, uneven cells
      const zf = cx;                                      // the struck face, from the barrier's z = 0
      let z = zf + (D - zf) * u;
      // pleats: the crushed length folds into the front of the block
      const fold = Math.max(0, 1 - u / Math.max(0.05, 0.75 * f));
      const pleat = Math.abs(Math.sin(u * Math.PI * 16)) * fold * f;
      let nx = x, ny = y - 0.0;
      const side = Math.abs(Math.abs(x) - 0.85) < 1e-4, topb = Math.abs(Math.abs(y) - 0.25) < 1e-4;
      if (side) nx = x + Math.sign(x) * 0.03 * pleat;
      if (topb) ny = y + Math.sign(y) * 0.022 * pleat;
      if (Math.abs(u) < 1e-4) z += Math.sin(x * 41) * Math.sin(y * 37) * 0.006 * f;  // torn cell walls on the face
      a[i] = nx; a[i + 1] = ny; a[i + 2] = z - z0;
    }
    pos.needsUpdate = true;
    this.hb.geometry.computeVertexNormals();
    this.hb.position.z = z0;
    // the edge trims buckle with it
    const k = 1 - 0.55 * f;
    for (const t of this.trim) { t.scale.z = k; t.position.z = D * (1 - k) + D * k / 2; t.rotation.x = 0.04 * f * (t.position.y > 0.5 ? -1 : 1); }
  }
  _dustStart() {
    let s = (Math.random() * 1e9) | 0 || 1;
    const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s & 0xffffff) / 0x1000000; };
    const n = [30, 50, 75, 90][QUALITY] ?? 60;
    this.dustT0 = performance.now();
    this.dustParts = Array.from({ length: n }, () => {
      const edge = r() < 0.5;
      const x = edge ? (r() < 0.5 ? -1 : 1) * (0.8 + r() * 0.1) : (r() - 0.5) * 1.6;
      const y = edge ? 0.3 + r() * 0.5 : (r() < 0.5 ? 0.3 : 0.8) + (r() - 0.5) * 0.05;
      return {
        p0: new THREE.Vector3(x, y, 0.05 + r() * 0.15),
        v: new THREE.Vector3(x * (0.6 + r() * 1.4) + (r() - 0.5), (y - 0.55) * 2.5 + 0.3 + r() * 0.5, -0.3 - r() * 1.4),
        delay: r() * 0.12, life: 1.6 + r() * 1.8, s0: 0.12 + r() * 0.12, a0: 0.12 + r() * 0.16, spin: r() * 6.28,
        p: new THREE.Vector3(),
      };
    });
  }
  _dustTick() {
    const now = performance.now();
    if (this._dustAt === now) return;
    this._dustAt = now;
    const items = this.dustItems;
    let n = 0;
    if (this.dustParts) {
      const T = (now - this.dustT0) / 1000;
      for (const d of this.dustParts) {
        const t = T - d.delay;
        if (t <= 0 || t >= d.life) continue;
        // drag-limited spread: x(t) = v (1 - e^-kt) / k, a slow sink
        const k = 2.6, e = (1 - Math.exp(-k * t)) / k;
        d.p.copy(d.p0).addScaledVector(d.v, e);
        d.p.y = Math.max(0.05, d.p.y - 0.04 * t);
        const u = t / d.life;
        const it = items[n] ||= {};
        it.p = d.p; it.size = d.s0 + 0.5 * Math.sqrt(t); it.alpha = d.a0 * Math.min(1, t / 0.05) * (1 - u) * (1 - u); it.spin = d.spin + 0.2 * t;
        n++;
      }
      if (n === 0 && T > 4) this.dustParts = null;
    }
    this.dust.write(items, n);
  }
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

/* ---------------- soft sprites: smoke, dust, glints ---------------- */

let QUALITY = 2;
/** The adaptive quality level (0..3, stage.quality): particle budgets scale with it. */
export function setPropsQuality(q) { if (Number.isFinite(q)) QUALITY = Math.max(0, Math.min(3, q | 0)); }
/** Road distance of the car (set by TyreMarks.update): smoke and marks live in the road frame. */
const ROAD = { s: 0, set: false };

function puffTexture() {
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  let s = 7;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let i = 0; i < 26; i++) {
    const a = r() * Math.PI * 2, d = r() * S * 0.2, x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d, rad = S * (0.14 + r() * 0.2);
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(255,255,255,0.22)'); gr.addColorStop(0.55, 'rgba(255,255,255,0.08)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, S, S);
  }
  // fade the corners out so no square edge shows
  g.globalCompositeOperation = 'destination-in';
  const m = g.createRadialGradient(S / 2, S / 2, S * 0.2, S / 2, S / 2, S / 2);
  m.addColorStop(0, 'rgba(0,0,0,1)'); m.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = m; g.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace;
  return t;
}
function starTexture() {
  const S = 64, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.12, 'rgba(255,255,255,0.7)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.08)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'lighter';
  for (const [w, h] of [[S, 2], [2, S]]) {
    const l = g.createLinearGradient(w > h ? 0 : 0, 0, w > h ? S : 0, w > h ? 0 : S);
    l.addColorStop(0, 'rgba(255,255,255,0)'); l.addColorStop(0.5, 'rgba(255,255,255,0.9)'); l.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = l; g.fillRect((S - w) / 2, (S - h) / 2, w, h);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace;
  return t;
}
let PUFF = null, STAR = null;
const _dbs = new THREE.Vector2();

/**
 * A cloud of camera-facing soft sprites with per-sprite world size, alpha and spin,
 * shaded lighter on top (a fake key light from above) and depth-sorted by the owner.
 */
class SpriteCloud {
  constructor(max, { map, color = '#bfbfbf', additive = false, shade = 0.55 }) {
    this.max = max;
    const g = this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3); this.size = new Float32Array(max); this.alpha = new Float32Array(max); this.spin = new Float32Array(max);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSpin', new THREE.BufferAttribute(this.spin, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    const mat = this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: map }, color: { value: new THREE.Color(color) }, uScale: { value: 400 }, uShade: { value: shade } },
      vertexShader: `attribute float aSize; attribute float aAlpha; attribute float aSpin;
        uniform float uScale; varying float vA; varying float vSpin;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = min(aSize * projectionMatrix[1][1] * uScale / max(0.05, -mv.z), 360.0);
          vA = aAlpha; vSpin = aSpin;
        }`,
      fragmentShader: `uniform sampler2D map; uniform vec3 color; uniform float uShade; varying float vA; varying float vSpin;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float cs = cos(vSpin), sn = sin(vSpin);
          vec4 t = texture2D(map, vec2(cs * c.x - sn * c.y, sn * c.x + cs * c.y) + 0.5);
          float lit = mix(1.0 - uShade, 1.0 + uShade * 0.4, 1.0 - gl_PointCoord.y);
          gl_FragColor = vec4(color * lit, t.a * vA);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.points.userData.noReflect = true;
    this.points.onBeforeRender = (renderer) => {
      const rt = renderer.getRenderTarget();
      mat.uniforms.uScale.value = (rt ? rt.height : renderer.getDrawingBufferSize(_dbs).y) / 2;
    };
  }
  /** write n sprites; items are {p, size, alpha, spin}, sorted far to near from camPos when given */
  write(items, n, camPos) {
    if (camPos && n > 1) {
      for (let i = 0; i < n; i++) items[i].d = items[i].wp ? items[i].wp.distanceToSquared(camPos) : 0;
      items.length = n; items.sort((a, b) => b.d - a.d);
    }
    for (let i = 0; i < n; i++) {
      const it = items[i];
      this.pos[i * 3] = it.p.x; this.pos[i * 3 + 1] = it.p.y; this.pos[i * 3 + 2] = it.p.z;
      this.size[i] = it.size; this.alpha[i] = it.alpha; this.spin[i] = it.spin || 0;
    }
    const g = this.geo;
    for (const k of ['position', 'aSize', 'aAlpha', 'aSpin']) g.attributes[k].needsUpdate = true;
    g.setDrawRange(0, n);
  }
}

/**
 * Tyre smoke: soft lit puffs from the contact patches of locked or sliding tyres. The puffs
 * live in the road frame (they stay where the tyre made them while the hall scrolls past),
 * get dragged a little by the car's wake, rise, spread and fade. An illustration, sized by
 * the caller's intensity; the budget scales with the adaptive quality.
 */
export class TyreSmoke {
  constructor(maxParticles = 220) {
    PUFF ||= puffTexture();
    this.max = maxParticles;
    this.cloud = new SpriteCloud(maxParticles, { map: PUFF, color: '#B9BBBE', shade: 0.5 });
    this.root = this.mesh = this.points = this.cloud.points;
    this.parts = [];
    this.items = [];
    this.acc = 0;
    this.quality = null;
    this._wp = new THREE.Vector3();
    this.camera = null;            // optional: set for depth sorting (else the last renderer camera is used)
    this.cloud.points.onAfterRender = (r, s, cam) => { this.camera = cam; };
    this.cloud.points.matrixAutoUpdate = true;
  }
  budget() { const q = this.quality ?? QUALITY; return Math.min(this.max, [40, 90, 160, 220][q] ?? 160); }
  /**
   * posWorld: a contact patch (world), intensity01: how hard it slides, carVelocity: the car's
   * velocity over the road (m/s, world axes; optional). Call every frame while it slides.
   */
  emit(posWorld, intensity01 = 0.5, carVelocity) {
    const k = Math.max(0, Math.min(1, intensity01));
    if (k <= 0.01 || !posWorld) return;
    const q = this.quality ?? QUALITY;
    // emission per call, thinned at low quality
    this.acc += k * [0.25, 0.45, 0.7, 0.9][q];
    while (this.acc >= 1) {
      this.acc -= 1;
      if (this.parts.length >= this.budget()) this.parts.shift();
      const vx = carVelocity ? carVelocity.x : 0, vz = carVelocity ? carVelocity.z : 0;
      this.parts.push({
        p: new THREE.Vector3(posWorld.x + (Math.random() - 0.5) * 0.15, 0.06 + Math.random() * 0.08, posWorld.z + ROAD.s + (Math.random() - 0.5) * 0.2),
        v: new THREE.Vector3(vx * 0.18 + (Math.random() - 0.5) * 1.2, 0.25 + Math.random() * 0.5, vz * 0.18 + (Math.random() - 0.5) * 1.2),
        age: 0, life: 1.6 + Math.random() * 1.6 + k,
        s0: 0.25 + 0.2 * Math.random(), grow: 0.8 + 0.7 * k + Math.random() * 0.4,
        a0: 0.16 + 0.3 * k, spin: Math.random() * 6.28, w: (Math.random() - 0.5) * 0.8,
      });
    }
  }
  update(dt = 1 / 60, sCar) {
    if (Number.isFinite(sCar)) { ROAD.s = sCar; ROAD.set = true; }
    dt = Math.min(Math.max(dt, 0), 0.1);
    const cloud = this.cloud, items = this.items;
    this.root.position.z = -ROAD.s;
    let n = 0;
    const keep = [];
    for (const d of this.parts) {
      d.age += dt;
      if (d.age >= d.life) continue;
      keep.push(d);
      const drag = Math.exp(-1.8 * dt);
      d.v.x *= drag; d.v.z *= drag;
      d.v.y = d.v.y * Math.exp(-0.6 * dt) + 0.12 * dt;                  // a little buoyancy
      d.p.addScaledVector(d.v, dt);
      d.p.x += Math.sin(d.age * 1.7 + d.spin) * 0.05 * dt;                 // lazy curl
      d.spin += d.w * dt;
      const u = d.age / d.life;
      const a = d.a0 * Math.min(1, d.age / 0.12) * (1 - u) * (1 - u);
      const it = items[n] ||= { p: null, wp: new THREE.Vector3() };
      it.p = d.p; it.size = d.s0 + d.grow * Math.sqrt(d.age); it.alpha = a; it.spin = d.spin;
      it.wp.set(d.p.x, d.p.y, d.p.z - ROAD.s);
      n++;
    }
    this.parts = keep;
    cloud.write(items, n, this.camera ? this.camera.getWorldPosition(this._wp) : null);
    this.root.visible = n > 0;
  }
  clear() { this.parts.length = 0; this.cloud.write(this.items, 0); }
}

/* ---------------- debris ---------------- */

/**
 * Crash debris in record time from the contact face: tempered side-glass dice, clear
 * headlamp lens shards, black bumper plastic and a few bits of trim metal. Each piece flies
 * ballistic, bounces on the floor (restitution and friction by material), slides, and
 * settles flat; glass pieces throw short glints as their facets turn through the light.
 * An illustration (nothing in the record measures debris).
 */
export class Debris {
  constructor(n = 140) {
    STAR ||= starTexture();
    this.n = n;
    const dice = new THREE.BoxGeometry(1, 1, 1);
    const shard = new THREE.TetrahedronGeometry(1, 0);
    const glass = new THREE.MeshPhysicalMaterial({ color: '#cfe3df', roughness: 0.04, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 3, transparent: true, opacity: 0.8, flatShading: true, specularIntensity: 1 });
    const lens = new THREE.MeshPhysicalMaterial({ color: '#f4f7fa', roughness: 0.02, metalness: 0, clearcoat: 1, envMapIntensity: 3.2, transparent: true, opacity: 0.55, flatShading: true });
    const plastic = new THREE.MeshStandardMaterial({ color: '#1e2024', roughness: 0.45, flatShading: true });
    const metal = new THREE.MeshStandardMaterial({ color: '#9aa0a6', roughness: 0.3, metalness: 0.9, flatShading: true });
    const nLens = Math.round(n * 0.18), nPl = Math.round(n * 0.25), nMe = Math.round(n * 0.08);
    this.kinds = [
      { mesh: new THREE.InstancedMesh(dice, glass, n), glass: true, e: 0.32, mu: 0.45 },
      { mesh: new THREE.InstancedMesh(shard, lens, nLens), glass: true, lens: true, e: 0.28, mu: 0.4 },
      { mesh: new THREE.InstancedMesh(shard, plastic, nPl), e: 0.42, mu: 0.55 },
      { mesh: new THREE.InstancedMesh(shard, metal, nMe), e: 0.22, mu: 0.6, metal: true },
    ];
    this.root = new THREE.Group();
    for (const k of this.kinds) {
      k.mesh.frustumCulled = false; k.mesh.castShadow = true;
      k.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.root.add(k.mesh);
    }
    // keep the old names working
    this.glass = this.kinds[0].mesh; this.plastic = this.kinds[2].mesh;
    this.glint = new SpriteCloud(n + nLens, { map: STAR, color: '#ffffff', additive: true, shade: 0 });
    this.root.add(this.glint.points);
    this.root.visible = false;
    this.items = [];
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.q2 = new THREE.Quaternion(); this.e = new THREE.Euler(); this.v = new THREE.Vector3(); this.s = new THREE.Vector3();
    this.up = new THREE.Vector3(0, 1, 0);
  }
  /** seed the fragments at the contact face (car frame of the impact: face at z = 0, travel +z). */
  spawn(seed, v0, face) {
    let s = seed >>> 0 || 1;
    const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s & 0xffffff) / 0x1000000; };
    const g = 9.81, hw = face.w / 2;
    this.parts = this.kinds.map((K) => {
      const out = [];
      for (let i = 0; i < K.mesh.count; i++) {
        let p, u, size, sx, sy, sz;
        if (K.lens) {                                    // headlamp lenses at the front corners
          const side = r() < 0.5 ? -1 : 1;
          p = new THREE.Vector3(side * hw * (0.7 + 0.25 * r()), face.y0 + 0.35 * (face.y1 - face.y0) + r() * 0.08, (r() - 0.5) * 0.1);
          u = new THREE.Vector3(side * (0.5 + r() * 2.5), 0.4 + r() * 2.2, v0 * (0.3 + r() * 0.5) - r());
          size = 0.015 + r() * 0.03; sx = 1; sy = 0.18; sz = 0.7 + r() * 0.6;
        } else if (K.glass) {                            // tempered glass breaks into dice
          p = new THREE.Vector3((r() - 0.5) * face.w, face.y0 + r() * (face.y1 - face.y0), (r() - 0.6) * 0.15);
          u = new THREE.Vector3((r() - 0.5) * 6, 0.5 + r() * 3.2, v0 * (0.55 + r() * 0.6) - 1.5 * r());
          size = 0.007 + r() * 0.01; sx = 1; sy = 0.6 + r() * 0.3; sz = 0.8 + r() * 0.4;
        } else {
          p = new THREE.Vector3((r() - 0.5) * face.w, face.y0 + r() * 0.5 * (face.y1 - face.y0), (r() - 0.6) * 0.15);
          u = new THREE.Vector3((r() - 0.5) * 4.5, 0.3 + r() * 2.4, v0 * (0.3 + r() * 0.55) - 1.5 * r());
          size = K.metal ? 0.012 + r() * 0.02 : 0.02 + r() * 0.045; sx = 1; sy = K.metal ? 0.15 : 0.3; sz = 0.6 + r() * 0.8;
        }
        const w = new THREE.Vector3((r() - 0.5) * 60, (r() - 0.5) * 60, (r() - 0.5) * 60);
        // the bounces, worked out once: ballistic arcs until the hop is tiny, then a slide to rest
        const segs = [];
        let t0 = r() * 0.03, P = p.clone(), U = u.clone();
        const floorY = size * sy * 0.5;
        P.y = Math.max(P.y, floorY);
        for (let b = 0; b < 4; b++) {
          const h = P.y - floorY;
          const tl = (U.y + Math.sqrt(U.y * U.y + 2 * g * h)) / g;
          segs.push({ t0, t1: t0 + tl, P: P.clone(), U: U.clone() });
          P.addScaledVector(U, tl); P.y = floorY;
          const vy = U.y - g * tl;
          U.set(U.x * (1 - K.mu * 0.5), -vy * K.e * (0.7 + 0.6 * r()), U.z * (1 - K.mu * 0.5));
          // a hop off a corner kicks it sideways a little
          U.x += (r() - 0.5) * 0.4 * Math.abs(vy) * K.e; U.z += (r() - 0.5) * 0.4 * Math.abs(vy) * K.e;
          t0 += tl;
          if (U.y < 0.25) break;
        }
        // the slide: friction decelerates it to a stop
        const vh = Math.hypot(U.x, U.z), dec = K.mu * g, ts = vh / dec;
        const slide = { t0, t1: t0 + ts, P: P.clone(), dir: vh > 1e-4 ? new THREE.Vector3(U.x / vh, 0, U.z / vh) : new THREE.Vector3(), vh, dec };
        out.push({ segs, slide, w, size, sx, sy, sz, yaw: r() * 6.28, ph: r() * 6.28, start: segs[0].t0 });
      }
      return out;
    });
    this.root.visible = true;
  }
  /** t: seconds after time zero (record time) */
  update(t) {
    if (!this.parts) return;
    const { m, q, q2, e, v, s } = this;
    let ng = 0;
    const items = this.items;
    this.kinds.forEach((K, k) => {
      const mesh = K.mesh;
      this.parts[k].forEach((d, i) => {
        let spinT, settle = 0;
        const sl = d.slide;
        const seg = d.segs.find((g) => t < g.t1);
        if (t < d.start) { v.copy(d.segs[0].P); spinT = 0; }
        else if (seg) {
          const tt = t - seg.t0;
          v.copy(seg.P).addScaledVector(seg.U, tt); v.y -= 0.5 * 9.81 * tt * tt;
          // spin slows at every bounce
          const nb = d.segs.indexOf(seg);
          spinT = Math.min(t, d.segs[0].t1) + (nb ? 0.35 * (t - d.segs[0].t1) : 0);
          settle = nb ? Math.min(1, nb * 0.3) : 0;
        } else {
          const tt = Math.min(t, sl.t1) - sl.t0;
          v.copy(sl.P).addScaledVector(sl.dir, sl.vh * tt - 0.5 * sl.dec * tt * tt);
          spinT = d.segs[0].t1 + 0.35 * (sl.t0 - d.segs[0].t1);
          settle = Math.min(1, 0.6 + (t - sl.t0) / 0.12);
        }
        e.set(d.w.x * spinT * 0.1, d.w.y * spinT * 0.1, d.w.z * spinT * 0.1);
        q.setFromEuler(e);
        if (settle > 0) { q2.setFromAxisAngle(this.up, d.yaw + d.w.y * spinT * 0.1); q.slerp(q2, settle); }
        const sz = t >= d.start ? d.size : 0.00001;
        s.set(sz * d.sx, sz * d.sy, sz * d.sz);
        m.compose(v, q, s);
        mesh.setMatrixAt(i, m);
        // a glint when a facet turns through the light: sharp, brief, mostly while it tumbles
        if (K.glass && t >= d.start) {
          const ph = Math.sin(d.ph + spinT * (2.5 + (i % 7)) * 1.3);
          const gl = Math.pow(Math.max(0, ph), 24) * (1 - 0.7 * settle);
          if (gl > 0.04) {
            const it = items[ng] ||= { p: new THREE.Vector3() };
            it.p.copy(v); it.size = d.size * (K.lens ? 7 : 9) * (0.5 + gl); it.alpha = Math.min(1, gl * 1.4); it.spin = d.ph;
            ng++;
          }
        }
      });
      mesh.instanceMatrix.needsUpdate = true;
    });
    this.glint.write(items, Math.min(ng, this.glint.max));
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

/** Rubber laid on the floor: a soft-edged strip, streaked along its length (u across, v along). */
function rubberTexture() {
  const W = 64, H = 8, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const img = g.createImageData(W, H);
  let s = 11;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const col = [];
  for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W, edge = Math.min(1, Math.min(u, 1 - u) / 0.12);
    // tread grooves leave lighter streaks, the shoulders darker ones
    const groove = [0.3, 0.5, 0.7].some((gq) => Math.abs(u - gq) < 0.025) ? 0.45 : 1;
    col.push(edge * edge * groove * (0.75 + 0.25 * r()));
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
    img.data[i + 3] = Math.round(255 * col[x] * (0.92 + 0.08 * r()));
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace;
  t.wrapT = THREE.RepeatWrapping;
  return t;
}

/**
 * Tyre marks, stored in the road frame (x across, s metres along the runway). Each mark is a
 * short strip; addSkid() joins each wheel's contact point to where that wheel was last frame,
 * so the marks curve with the car's yaw. Darkness follows the slide intensity; with ABS the
 * brakes release and re-apply, so the marks come out dashed. Marks are only laid when the
 * caller says the tyres slide (an illustration driven by the brake, ABS and yaw telemetry).
 */
export class TyreMarks {
  constructor(max = 2400) {
    this.max = max;
    const mat = new THREE.MeshBasicMaterial({ color: '#0B0B0C', map: rubberTexture(), transparent: true, opacity: 1, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    // per-mark darkness rides in the instance colour's red channel and becomes alpha
    mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', '#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )\n diffuseColor.a *= vColor.r;\n#endif');
    };
    mat.customProgramCacheKey = () => 'tyremarks-alpha';
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat, max);
    this.mesh.setColorAt(0, new THREE.Color(0, 0, 0));
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.count = 0;
    this.mesh.userData.noReflect = true;
    this.head = 0; this.n = 0;
    this.last = [null, null, null, null];
    this.dist = 0;
    this.sCar = 0;
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.s = new THREE.Vector3(); this.c = new THREE.Color();
    this.up = new THREE.Vector3(0, 1, 0);
  }
  _put(x, s, len, yaw, dark, width = 0.2) {
    const { m, q, v } = this;
    q.setFromAxisAngle(this.up, yaw);
    v.set(x, 0.0045, s);
    this.s.set(width, 1, Math.max(0.02, len));
    m.compose(v, q, this.s);
    const i = this.head;
    this.mesh.setMatrixAt(i, m);
    this.mesh.setColorAt(i, this.c.setRGB(Math.max(0, Math.min(1, dark)), 0, 0));
    this.head = (this.head + 1) % this.max;
    this.n = Math.min(this.max, this.n + 1);
    this.dirty = true;
  }
  /** the old call: a strip at road (x, s) of length len, heading yaw */
  add(x, s, len, yaw) { this._put(x, s, len, yaw, 0.55); }
  /**
   * points4: the four contact points (world, FL FR RL RR; null to skip a wheel),
   * intensity01: how hard the tyres slide (0 lifts the pen), opts.abs: ABS cycling (dashed).
   */
  addSkid(points4, intensity01 = 0.6, opts = {}) {
    if (!points4) return;
    const k = Math.max(0, Math.min(1, intensity01));
    for (let w = 0; w < 4; w++) {
      const p = points4[w];
      if (!p || k <= 0.02) { this.last[w] = null; continue; }
      const cur = { x: p.x, s: p.z + this.sCar };
      const prev = this.last[w];
      if (prev) {
        const dx = cur.x - prev.x, ds = cur.s - prev.s, L = Math.hypot(dx, ds);
        if (L < 0.08) continue;                      // wait until the wheel has moved a little
        if (L < 3) {
          const yaw = Math.atan2(dx, ds);
          // split long steps so the dashes and the curve stay fine
          const nSeg = Math.max(1, Math.ceil(L / 0.25));
          for (let j = 0; j < nSeg; j++) {
            const f0 = j / nSeg, f1 = (j + 1) / nSeg, fm = (f0 + f1) / 2;
            const sm = prev.s + ds * fm;
            let dark = k * (w < 2 ? 1 : 0.8);         // the fronts carry more of the braking
            if (opts.abs) dark *= ((sm / 0.85) % 1 + 1) % 1 < 0.55 ? 1 : 0.18;
            this._put(prev.x + dx * fm, sm, L / nSeg * 1.04, yaw, 0.12 + 0.75 * dark, 0.19 + 0.03 * k);
          }
        }
      }
      this.last[w] = cur;
    }
  }
  /** lift the pen on every wheel (the next addSkid starts fresh marks) */
  lift() { this.last = [null, null, null, null]; }
  clear() { this.head = 0; this.n = 0; this.mesh.count = 0; this.lift(); }
  /** sCar: road distance of the car's origin */
  update(sCar) {
    if (Number.isFinite(sCar)) { this.sCar = sCar; ROAD.s = sCar; ROAD.set = true; }
    this.mesh.position.z = -this.sCar;
    this.mesh.count = this.n;
    if (this.dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
      this.dirty = false;
    }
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
