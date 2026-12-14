/* The test car (the logo-free CarConcept): wheel and steering rig, body
 * pitch and roll, brake lights, crash-test targets, and front/rear crush
 * done in the vertex shader. The crush is an illustration driven by the
 * recorded pulse; no crush depth is ever shown as a number.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { LAYER_NO_REFLECT } from './stage.js';
import { targetTexture, rimBlurTexture } from './textures.js';

export const CAR = {
  front: 2.417, rear: -1.94, width: 2.22, height: 1.149,
  wheelR: 0.384, wheelbase: 2.8,
  cg: new THREE.Vector3(0, 0.48, 0.25),          // estimated centre of gravity, car frame
};
const FRONT_ZONE = 1.0, REAR_ZONE = 0.85;        // m of car that can crush, front and rear
const WHEEL = { y: 0.384, z: 1.49, zr: -1.31, r: 0.384 };   // front and rear wheel centres and radius, car frame

/* Crush in car space, an illustration of folded sheet metal: the struck end shortens
 * (more toward the face), the face flattens against the obstacle, the panels fold in
 * accordion creases (a triangle wave along the car, pushed out of the surface), the hood
 * buckles up into a ridge, the wheel arch stays with the wheel (which is pushed back a
 * little), and the hood's rear edge lifts off its gap. Inner parts (engine bay,
 * interior) only shorten, so they never poke through the skin. uCrushF / uCrushR are metres. */
const DEFORM_GLSL = `
uniform float uCrushF; uniform float uCrushR; uniform float uSeed; uniform float uWheelShift; uniform float uWheelShiftR;
uniform mat4 uCarInv; uniform mat4 uCarMat;
varying float vCrushK;
varying float vCrease;
float amberCreaseV = 0.0;
float amberTri(float x) { return 1.0 - 4.0 * abs(fract(x) - 0.5); }
vec3 amberCrush(vec3 p, out float k) {
  k = 0.0;
  float zs = ${(CAR.front - FRONT_ZONE).toFixed(3)};
  if (uCrushF > 0.0001 && p.z > zs) {
    float L = ${FRONT_ZONE.toFixed(3)};
    float c = uCrushF;
    float u = clamp((p.z - zs) / L, 0.0, 1.0);
    float g = u * u * (1.5 - 0.5 * u);
    float shift = c * g;
    float z0 = p.z;
#ifdef AMBER_INNER
    p.z = min(p.z - shift, ${CAR.front.toFixed(3)} - c - 0.02);
    p.x *= 1.0 - 0.06 * c * u;
#else
    float dw = length(vec2(p.y - ${WHEEL.y.toFixed(3)}, p.z - ${WHEEL.z.toFixed(3)}));
    float arch = (1.0 - smoothstep(${(WHEEL.r + 0.05).toFixed(3)}, ${(WHEEL.r + 0.28).toFixed(3)}, dw)) * smoothstep(0.42, 0.66, abs(p.x));
    shift = mix(shift, uWheelShift, arch);
    p.z = min(p.z - shift, ${CAR.front.toFixed(3)} - c + 0.012 * sin(p.x * 9.0 + p.y * 7.0 + uSeed));
    // accordion creases, mostly outward
    float amp = c * 0.12 * smoothstep(0.12, 0.55, u) * (1.0 - arch);
    float wave = amberTri((z0 - zs) / 0.16 + 0.3 * sin(p.x * 3.3 + uSeed)) * 0.65 + 0.35;
    vec3 nrm = normalize(vec3(p.x, (p.y - 0.42) * 1.6, 0.0) + vec3(0.0, 0.0001, 0.0));
    p += nrm * amp * wave;
    amberCreaseV = max(amberCreaseV, (1.0 - smoothstep(-0.3, 0.45, wave)) * smoothstep(0.12, 0.55, u) * (1.0 - arch));
    // the hood buckles up into a ridge across the car, peaking mid-zone
    float top = smoothstep(0.6, 0.78, p.y) * (1.0 - smoothstep(0.5, 0.85, abs(p.x)));
    float ridge = 1.0 - abs(2.0 * smoothstep(0.08, 0.92, u) - 1.0);
    p.y += c * 0.32 * top * ridge * ridge * (0.85 + 0.15 * sin(p.x * 5.0 + uSeed));
    p.x *= 1.0 + 0.05 * c * u * (1.0 - arch);
#endif
    k = smoothstep(0.02, 0.14, c) * smoothstep(0.1, 0.45, u);
  }
#ifdef AMBER_HOOD
  // the hood's rear edge lifts: the panel gap at the windscreen opens
  if (uCrushF > 0.0001) p.y += uCrushF * 0.1 * (1.0 - smoothstep(0.95, 1.45, p.z)) * smoothstep(0.55, 0.75, p.y);
#endif
  float zr = ${(CAR.rear + REAR_ZONE).toFixed(3)};
  if (uCrushR > 0.0001 && p.z < zr) {
    float L = ${REAR_ZONE.toFixed(3)};
    float u = clamp((zr - p.z) / L, 0.0, 1.0);
    float c = uCrushR;
    float z0 = p.z;
    float shift = c * u * u * (1.5 - 0.5 * u);
#ifndef AMBER_INNER
    float dw = length(vec2(p.y - ${WHEEL.y.toFixed(3)}, p.z - (${WHEEL.zr.toFixed(3)})));
    float arch = (1.0 - smoothstep(${(WHEEL.r + 0.05).toFixed(3)}, ${(WHEEL.r + 0.28).toFixed(3)}, dw)) * smoothstep(0.42, 0.66, abs(p.x));
    shift = mix(shift, uWheelShiftR, arch);
#endif
    p.z = max(p.z + shift, ${CAR.rear.toFixed(3)} + c);
#ifndef AMBER_INNER
    float wave = amberTri((zr - z0) / 0.15 + 0.3 * sin(p.x * 2.7 + uSeed)) * 0.65 + 0.35;
    vec3 nrm = normalize(vec3(p.x, (p.y - 0.5) * 1.6, 0.0) + vec3(0.0, 0.0001, 0.0));
    p += nrm * c * 0.1 * smoothstep(0.12, 0.55, u) * wave * (1.0 - arch);
    amberCreaseV = max(amberCreaseV, (1.0 - smoothstep(-0.3, 0.45, wave)) * smoothstep(0.12, 0.55, u) * (1.0 - arch));
    p.y += c * 0.16 * sin(u * 3.14159) * smoothstep(0.55, 0.85, p.y);
    p.x *= 1.0 + 0.04 * c * u;
#else
    p.x *= 1.0 - 0.05 * c * u;
#endif
    k = max(k, smoothstep(0.02, 0.14, c) * smoothstep(0.1, 0.45, u));
  }
  return p;
}`;

/** Add the crush to a material (shared uniforms object per car). role: 'outer' (skin), 'inner' (bay, interior), 'hood'. */
export function crushable(mat, U, role = 'outer') {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    const def = role === 'inner' ? '#define AMBER_INNER\n' : role === 'hood' ? '#define AMBER_HOOD\n' : '';
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + def + DEFORM_GLSL)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          mat4 l2c = uCarInv * modelMatrix;
          vec3 pc = (l2c * vec4(transformed, 1.0)).xyz;
          float k;
          vec3 pd = amberCrush(pc, k);
          vCrushK = k;
          vCrease = amberCreaseV * k;
          transformed += inverse(mat3(l2c)) * (pd - pc);
        }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCrushK; varying float vCrease;')
      .replace('#include <clearcoat_normal_fragment_maps>', `#include <clearcoat_normal_fragment_maps>
        if (vCrushK > 0.001) {
          // folded steel: a little of the facet normal (the folds), dark in the creases
          // (occlusion), and paint that has lost its gloss where it buckled
          vec3 fn = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
          normal = normalize(mix(normal, fn, vCrushK * 0.35));
          #ifdef USE_CLEARCOAT
            clearcoatNormal = normalize(mix(clearcoatNormal, fn, vCrushK * 0.3));
          #endif
          diffuseColor.rgb *= 1.0 - 0.75 * clamp(vCrease, 0.0, 1.0) - 0.15 * vCrushK;
          roughnessFactor = mix(roughnessFactor, 0.62, 0.6 * vCrushK);
        }`)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= 1.0 - 0.7 * vCrushK;
          material.clearcoatRoughness = max(material.clearcoatRoughness, 0.3 * vCrushK);
        #endif`)
      // the key light's pin-point highlight in the clearcoat stays under the bloom threshold
      // (no star sprites on the roof); lamps keep their glow
      .replace('#include <opaque_fragment>', 'outgoingLight = min(outgoingLight, vec3(3.0) + totalEmissiveRadiance);\n#include <opaque_fragment>');
  };
  mat.customProgramCacheKey = () => 'amber-crush-' + role;
  mat.needsUpdate = true;
}

export class CarRig {
  /** gltfScene: the loaded (or cloned) scene. paint: optional colour for the body paint. */
  constructor(gltfScene, { paint = null, targets = false, name = 'car' } = {}) {
    this.root = new THREE.Group();
    this.root.name = name;
    const car = gltfScene.getObjectByName('Car');
    this.root.add(car);
    this.car = car;
    this.U = {
      uCrushF: { value: 0 }, uCrushR: { value: 0 }, uSeed: { value: Math.random() * 6 }, uWheelShift: { value: 0 }, uWheelShiftR: { value: 0 },
      uCarInv: { value: new THREE.Matrix4() }, uCarMat: { value: new THREE.Matrix4() },
    };
    // body pivot at the centre of gravity: pitch and roll without moving the wheels
    const body = car.getObjectByName('BodyUnderside');
    this.pivot = new THREE.Group();
    this.pivot.position.copy(CAR.cg);
    car.add(this.pivot);
    this.pivot.attach(body);
    this.body = body;
    this.wheels = ['FrontL', 'FrontR', 'RearL', 'RearR'].map((p) => ({
      pivot: car.getObjectByName('Wheel' + p), spin: car.getObjectByName(`Wheel${p}Spin`),
    }));
    // materials: one copy per car, so two cars can be crushed and lit separately
    const mats = new Map();
    const own = (m) => { if (!mats.has(m)) mats.set(m, m.clone()); return mats.get(m); };
    car.traverse((o) => {
      if (!o.isMesh) return;
      o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material);
      o.castShadow = true; o.receiveShadow = true;
    });
    this.mats = {};
    for (const m of mats.values()) this.mats[m.name] = m;
    const pm = this.mats['Paint 1 Carmine'];
    if (pm) {
      pm.normalScale?.set(0.12, 0.12);
      pm.clearcoatRoughness = 0.04;
      pm.roughness = 0.32;
      if (paint) { pm.color.set(paint.color); pm.metalness = paint.metalness ?? pm.metalness; pm.roughness = paint.roughness ?? pm.roughness; }
    }
    if (paint && this.mats['Paint 2 Carmine']) this.mats['Paint 2 Carmine'].color.set(paint.trim || '#2c2e31');
    const glass = this.mats.Glass;
    if (glass) {
      // reflective tinted glass without the transmission pre-pass (which doubled the cost of a frame)
      glass.transmission = 0; glass.transparent = true; glass.opacity = 0.32; glass.depthWrite = false;
      glass.roughness = 0.0; glass.metalness = 0; glass.color.set('#20262a'); glass.envMapIntensity = 1.6;
      glass.specularIntensity = 1; glass.ior = 1.5;
    }
    this.brake = this.mats.Brakelight;
    if (this.brake) { this.brake.emissiveIntensity = 0.5; }
    const rim = this.mats.Rim2;
    if (rim) { rim.color.set('#9a9da0'); rim.roughness = 0.22; }
    const hl = this.mats.Headlight;
    if (hl) { hl.emissiveIntensity = 7; this.headlight = hl; this.hlColor = hl.color.clone(); }
    // body materials crush, wheels don't. Inner parts and the hood get their own copies:
    // the bay and the interior only shorten, the hood's rear edge lifts
    const roleOf = (o) => /^(Interior|Engine|Axles|BodyHoodInterior|BodyHoodUnder)/.test(o.name) ? 'inner' : /^(BodyHood|BodyHoodTopgrill)$/.test(o.name) ? 'hood' : 'outer';
    const variants = new Map();
    const variant = (m, role) => {
      if (role === 'outer') return m;
      const k = m.uuid + role;
      if (!variants.has(k)) variants.set(k, m.clone());
      return variants.get(k);
    };
    const crushMats = new Map();
    body.traverse((o) => {
      if (!o.isMesh) return;
      const role = roleOf(o);
      o.material = Array.isArray(o.material) ? o.material.map((m) => variant(m, role)) : variant(o.material, role);
      for (const m of [].concat(o.material)) crushMats.set(m, role);
    });
    for (const [m, role] of crushMats) crushable(m, this.U, role);
    this.wheelZ = this.wheels.map((w) => w.pivot.position.z);
    // a rotational-blur disc on each wheel's outer face, faded in with speed (see pose: blur)
    this.blurMat = new THREE.MeshBasicMaterial({ map: rimBlurTexture(), transparent: true, opacity: 0, depthWrite: false, toneMapped: true });
    car.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(car.matrixWorld).invert();
    for (const w of this.wheels) {
      const bb = new THREE.Box3().setFromObject(w.spin).applyMatrix4(inv);
      const side = Math.sign(bb.getCenter(new THREE.Vector3()).x) || 1;
      const outer = side > 0 ? bb.max.x : bb.min.x;
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.29, 40), this.blurMat);
      disc.position.set(outer - w.pivot.position.x - side * 0.006, 0, 0);
      disc.rotation.y = side * Math.PI / 2;
      disc.visible = false;
      disc.layers.set(LAYER_NO_REFLECT);
      w.pivot.add(disc);
      w.blur = disc;
    }
    // windows wound down for the side camera, as in a real test; glass and small interior bits stay out of the floor mirror
    for (const n of ['BodyDoorLWindow', 'BodyDoorRWindow']) { const w = car.getObjectByName(n); if (w) w.visible = false; }
    car.traverse((o) => { if (o.isMesh && (o.material.name === 'Glass' || /^Interior(Pedal|Steering|Door)/.test(o.name))) { o.layers.set(LAYER_NO_REFLECT); o.castShadow = false; } });
    // the steering wheel turns about its column
    this.rigSteering(car);
    if (targets) this.addTargets(car, body);
    this.steer = 0; this.spinAng = 0;
  }

  rigSteering(car) {
    const sw = car.getObjectByName('InteriorSteeringCylinder');
    const rim = car.getObjectByName('InteriorSteeringWheel01');
    if (!sw || !rim) return;
    car.updateMatrixWorld(true);
    const pos = rim.geometry.attributes.position, v = new THREE.Vector3();
    let top = null, bot = null;
    const c = new THREE.Vector3(); let n = 0;
    for (let i = 0; i < pos.count; i += 3) {
      v.fromBufferAttribute(pos, i).applyMatrix4(rim.matrixWorld);
      c.add(v); n++;
      if (!top || v.y > top.y) top = v.clone();
      if (!bot || v.y < bot.y) bot = v.clone();
    }
    c.divideScalar(n);
    const t = top.clone().sub(bot); t.x = 0; t.normalize();
    // the column axis is perpendicular to the rim's top-bottom line, pointing at the driver (-z)
    const axis = new THREE.Vector3(0, -t.z, t.y);
    if (axis.z > 0) axis.negate();
    const p = new THREE.Group();
    this.pivot.add(p);
    p.position.copy(this.pivot.worldToLocal(c.clone()));
    p.attach(sw);
    this.steerPivot = p; this.steerAxis = axis.normalize();
    this.wheelCentre = p.position.clone();
  }

  addTargets(car, body) {
    car.updateMatrixWorld(true);
    const mat = new THREE.MeshStandardMaterial({ map: targetTexture(256), transparent: true, roughness: 0.45, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, depthWrite: false });
    crushable(mat, this.U);
    const put = (meshName, p, dir, size) => {
      const m = car.getObjectByName(meshName);
      if (!m) return;
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize());
      const e = new THREE.Euler().setFromQuaternion(q);
      const g = new DecalGeometry(m, p, e, new THREE.Vector3(size, size, 0.3));
      if (!g.attributes.position || g.attributes.position.count === 0) return;
      const d = new THREE.Mesh(g, mat);
      d.renderOrder = 3;
      d.receiveShadow = true;
      body.parent.attach(d);        // into the pitching body, kept where it is in the world
      body.attach(d);
    };
    const L = new THREE.Vector3(1, 0, 0), R = new THREE.Vector3(-1, 0, 0), U = new THREE.Vector3(0, 1, 0);
    put('BodyDoorLColor1', new THREE.Vector3(1.12, 0.62, 0.18), L, 0.2);
    put('BodyDoorRColor1', new THREE.Vector3(-1.12, 0.62, 0.18), R, 0.2);
    put('BodyRearPanelsColor1', new THREE.Vector3(1.08, 0.72, -1.25), L, 0.18);
    put('BodyRearPanelsColor1', new THREE.Vector3(-1.08, 0.72, -1.25), R, 0.18);
    put('BodyHood', new THREE.Vector3(1.0, 0.66, 1.8), L, 0.16);
    put('BodyHood', new THREE.Vector3(-1.0, 0.66, 1.8), R, 0.16);
    put('BodyRoofPanel', new THREE.Vector3(0, 1.15, -0.1), U, 0.22);
    put('BodyHood', new THREE.Vector3(0.45, 0.85, 1.75), U, 0.14);
    put('BodyHood', new THREE.Vector3(-0.45, 0.85, 1.75), U, 0.14);
  }

  /**
   * Pose for this frame.
   * o: { spin (rad), steerWheel (deg, + left), roadWheel (deg), pitch (rad, + nose down), roll (rad, + left side up),
   *      brake (0..1 glow), crushF, crushR (m) }
   */
  pose(o) {
    for (const w of this.wheels) { w.spin.rotation.x = o.spin; w.blur.visible = (o.blur || 0) > 0.01; }
    this.blurMat.opacity = Math.min(1, o.blur || 0) * 0.82;
    this.wheels[0].pivot.rotation.y = this.wheels[1].pivot.rotation.y = THREE.MathUtils.degToRad(o.roadWheel || 0);
    if (this.steerPivot) this.steerPivot.quaternion.setFromAxisAngle(this.steerAxis, THREE.MathUtils.degToRad(o.steerWheel || 0));
    this.pivot.rotation.set(o.pitch || 0, 0, o.roll || 0);
    this.pivot.position.y = CAR.cg.y + (o.heave || 0);
    if (this.brake) this.brake.emissiveIntensity = 0.5 + 4.5 * (o.brake || 0);
    const cF = o.crushF || 0;
    this.U.uCrushF.value = cF;
    this.U.uCrushR.value = o.crushR || 0;
    // the front wheels are pushed back with the arch (the crush at the tyre's front, z 1.87)
    const uw = Math.min(1, Math.max(0, (WHEEL.z + WHEEL.r - (CAR.front - FRONT_ZONE)) / FRONT_ZONE));
    const ws = cF * uw * uw * (1.5 - 0.5 * uw);
    this.U.uWheelShift.value = ws;
    for (let i = 0; i < 2; i++) {
      this.wheels[i].pivot.position.z = this.wheelZ[i] - ws;
      this.wheels[i].pivot.rotation.y += (i ? -1 : 1) * ws * 0.6;      // toe-out as the suspension gives
    }
    // and the rear wheels forward, for a rear crush (the crush at the tyre's back, z -1.69)
    const cR = o.crushR || 0;
    const ur = Math.min(1, Math.max(0, (CAR.rear + REAR_ZONE - (WHEEL.zr - WHEEL.r)) / REAR_ZONE));
    const wr = cR * ur * ur * (1.5 - 0.5 * ur);
    this.U.uWheelShiftR.value = wr;
    for (let i = 2; i < 4; i++) this.wheels[i].pivot.position.z = this.wheelZ[i] + wr;
    // the headlamps break at first contact
    if (this.headlight) {
      const broken = cF > 0.03;
      this.headlight.emissiveIntensity = broken ? 0 : 7;
      this.headlight.color.copy(this.hlColor).multiplyScalar(broken ? 0.15 : 1);
    }
  }
  /** Call after the car's world matrix changes (before rendering). */
  sync() {
    this.root.updateMatrixWorld(true);
    this.U.uCarMat.value.copy(this.car.matrixWorld);
    this.U.uCarInv.value.copy(this.car.matrixWorld).invert();
  }
}
