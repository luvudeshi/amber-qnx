/* The test car (the logo-free CarConcept): wheel and steering rig, body
 * pitch and roll, brake lights, crash-test targets, and front/rear crush
 * done in the vertex shader. The crush is an illustration driven by the
 * recorded pulse; no crush depth is ever shown as a number.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { LAYER_NO_REFLECT } from './stage.js';
import { targetTexture } from './textures.js';

export const CAR = {
  front: 2.417, rear: -1.94, width: 2.22, height: 1.149,
  wheelR: 0.384, wheelbase: 2.8,
  cg: new THREE.Vector3(0, 0.48, 0.25),          // estimated centre of gravity, car frame
};
const FRONT_ZONE = 1.25, REAR_ZONE = 0.9;        // m of car that can crush, front and rear

/* Crush in car space: the zone shortens toward the struck end, the struck face
 * flattens against the obstacle and the panels fold. uCrushF / uCrushR are metres. */
const DEFORM_GLSL = `
uniform float uCrushF; uniform float uCrushR; uniform float uSeed;
uniform mat4 uCarInv; uniform mat4 uCarMat;
varying float vCrushK;
vec3 amberCrush(vec3 p, out float k) {
  k = 0.0;
  float zs = ${(CAR.front - FRONT_ZONE).toFixed(3)};
  if (uCrushF > 0.0001 && p.z > zs) {
    float L = ${FRONT_ZONE.toFixed(3)};
    float u = clamp((p.z - zs) / L, 0.0, 1.0);
    float c = uCrushF;
    float back = c * pow(u, 1.55);
    p.z = min(p.z - back, ${CAR.front.toFixed(3)} - c + 0.015 * sin(p.x * 7.0 + uSeed));
    float fold = sin(u * 9.4 + p.x * 3.1 + uSeed) * 0.5 + 0.5;
    float tent = sin(u * 3.14159);
    float amp = c * 0.26 * tent;
    float upper = smoothstep(0.42, 0.8, p.y);
    p.y += amp * (0.35 + 0.65 * fold) * upper;
    p.y -= amp * 0.25 * (1.0 - upper) * fold;
    p.x *= 1.0 + 0.07 * c * u;
    p.x += c * 0.045 * u * sin(p.z * 11.0 + p.y * 9.0 + uSeed);
    k = smoothstep(0.02, 0.2, c) * smoothstep(0.05, 0.35, u);
  }
  float zr = ${(CAR.rear + REAR_ZONE).toFixed(3)};
  if (uCrushR > 0.0001 && p.z < zr) {
    float L = ${REAR_ZONE.toFixed(3)};
    float u = clamp((zr - p.z) / L, 0.0, 1.0);
    float c = uCrushR;
    p.z = max(p.z + c * pow(u, 1.5), ${CAR.rear.toFixed(3)} + c);
    float fold = sin(u * 8.0 + p.x * 2.7 + uSeed) * 0.5 + 0.5;
    p.y += c * 0.18 * sin(u * 3.14159) * (0.3 + 0.7 * fold) * smoothstep(0.5, 0.9, p.y);
    p.x *= 1.0 + 0.05 * c * u;
    k = max(k, smoothstep(0.02, 0.2, c) * smoothstep(0.05, 0.35, u));
  }
  return p;
}`;

/** Add the crush to a material (shared uniforms object per car). */
export function crushable(mat, U) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + DEFORM_GLSL)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          mat4 l2c = uCarInv * modelMatrix;
          vec3 pc = (l2c * vec4(transformed, 1.0)).xyz;
          float k;
          vec3 pd = amberCrush(pc, k);
          vCrushK = k;
          transformed += inverse(mat3(l2c)) * (pd - pc);
        }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCrushK;')
      .replace('#include <clearcoat_normal_fragment_maps>', `#include <clearcoat_normal_fragment_maps>
        if (vCrushK > 0.001) {
          vec3 fn = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
          normal = normalize(mix(normal, fn, vCrushK * 0.55));
          #ifdef USE_CLEARCOAT
            clearcoatNormal = normalize(mix(clearcoatNormal, fn, vCrushK * 0.55));
          #endif
        }`);
  };
  mat.customProgramCacheKey = () => 'amber-crush';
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
      uCrushF: { value: 0 }, uCrushR: { value: 0 }, uSeed: { value: Math.random() * 6 },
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
    if (hl) hl.emissiveIntensity = 7;
    // body materials crush; wheels don't
    const bodyMats = new Set();
    body.traverse((o) => { if (o.isMesh) [].concat(o.material).forEach((m) => bodyMats.add(m)); });
    for (const m of bodyMats) crushable(m, this.U);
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
    for (const w of this.wheels) w.spin.rotation.x = o.spin;
    this.wheels[0].pivot.rotation.y = this.wheels[1].pivot.rotation.y = THREE.MathUtils.degToRad(o.roadWheel || 0);
    if (this.steerPivot) this.steerPivot.quaternion.setFromAxisAngle(this.steerAxis, THREE.MathUtils.degToRad(o.steerWheel || 0));
    this.pivot.rotation.set(o.pitch || 0, 0, o.roll || 0);
    this.pivot.position.y = CAR.cg.y + (o.heave || 0);
    if (this.brake) this.brake.emissiveIntensity = 0.5 + 4.5 * (o.brake || 0);
    this.U.uCrushF.value = o.crushF || 0;
    this.U.uCrushR.value = o.crushR || 0;
  }
  /** Call after the car's world matrix changes (before rendering). */
  sync() {
    this.root.updateMatrixWorld(true);
    this.U.uCarMat.value.copy(this.car.matrixWorld);
    this.U.uCarInv.value.copy(this.car.matrixWorld).invert();
  }
}
