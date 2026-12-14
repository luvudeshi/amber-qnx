/* The 3D test hall: renderer, lighting (a dark crash lab: a studio
 * environment of light panels for the reflections, overhead area floods and a
 * shadow-casting key on the car), the hall itself (polished concrete runway,
 * measurement-grid backdrop, light strips, camera towers), planar floor
 * reflections and the post-processing chain, with adaptive quality.
 * SPDX-License-Identifier: Apache-2.0 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { runwayTexture, gridWallTexture, impactZoneTexture } from './textures.js';

const HALL_DARK = '#07080A';        // the hall beyond the lights

export const LAYER_NO_REFLECT = 2;   // glass and small interior parts: not drawn in the floor reflection
export const LAYER_REFLECT = 3;      // what stands on the floor and shows in it

/** Let an object (and its children) show in the floor, except parts kept out of it and floor decals. */
export function reflectInFloor(root) {
  root.traverse((o) => { if (o.layers.isEnabled(0) && !o.userData.noReflect) o.layers.enable(LAYER_REFLECT); });
}
const ASSETS = 'assets/';
const PERIOD = 12;                   // m: columns and light strips repeat every 12 m

/* Film look applied last: vignette, a touch of lateral chroma, grain, and the strobe flash. */
const LensShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uFlash: { value: 0 }, uGrain: { value: 0.03 }, uVignette: { value: 0.5 }, uRes: { value: new THREE.Vector2(1, 1) } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uFlash, uGrain, uVignette; uniform vec2 uRes; varying vec2 vUv;
    float hash(vec2 p){ p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
    void main(){
      vec2 d = vUv - 0.5;
      float r2 = dot(d, d);
      vec2 off = d * r2 * 0.006;
      vec3 c = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
      // the high-speed strobes fire: the plate over-exposes, highlights first and rolled off,
      // while the blacks stay nearly black (an exposure, not a white fade over the picture)
      float fl = clamp(uFlash, 0.0, 1.0);
      vec3 ex = c * (1.0 + 1.8 * fl);
      c = ex / (1.0 + 0.45 * fl * ex) + 0.04 * fl;
      // grade, as a print film would: lifted, slightly cool blacks; warm, rolled-off highlights;
      // a gentle S-curve and a touch of saturation, then the vignette
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, 1.08);
      c = clamp(c, 0.0, 1.0);
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.24);
      vec3 shadowTint = vec3(0.985, 1.0, 1.03), highTint = vec3(1.025, 1.0, 0.965);
      c *= mix(shadowTint, highTint, smoothstep(0.15, 0.75, l));
      c = 0.012 + c * 0.988;
      c *= 1.0 - uVignette * smoothstep(0.06, 0.62, r2 * 1.6);
      float n = hash(vUv * uRes + fract(uTime * 7.13) * 100.0) - 0.5;
      c += n * uGrain * (1.0 - 0.6 * dot(c, vec3(0.33)));
      gl_FragColor = vec4(c, 1.0);
    }`,
};

/**
 * Depth of field, as a real lens: the circle of confusion grows with |1/focus - 1/z| (thin
 * lens), scaled by the focal length, so close shots of the car throw the hall and the near
 * barrier soft and the wide shots stay sharp. A gather over a golden-angle disc; a sample
 * behind the pixel may only spread as far as the pixel's own blur, so a sharp car never
 * bleeds into a soft background and a soft background never smears over the car. Reads the
 * depth the scene pass just wrote. Quality 2 and up.
 */
class DofPass extends Pass {
  constructor() {
    super();
    this.uniforms = { tColor: { value: null }, tDepth: { value: null }, uNear: { value: 0.1 }, uFar: { value: 320 }, uFocus: { value: 6 }, uK: { value: 40 }, uMax: { value: 6 }, uTexel: { value: new THREE.Vector2(1, 1) } };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform sampler2D tColor, tDepth; uniform float uNear, uFar, uFocus, uK, uMax; uniform vec2 uTexel; varying vec2 vUv;
        float zAt(vec2 uv){ float d = texture2D(tDepth, uv).r; return uNear * uFar / (uFar - d * (uFar - uNear)); }
        float coc(float z){ return clamp((abs(1.0 / uFocus - 1.0 / z) - 0.025) * uK, 0.0, uMax); }
        void main(){
          vec4 c0 = texture2D(tColor, vUv);
          float z0 = zAt(vUv), k0 = coc(z0);
          vec3 acc = c0.rgb; float wsum = 1.0;
          for (int i = 0; i < 16; i++) {
            float r = sqrt((float(i) + 0.5) / 16.0) * uMax;
            float a = float(i) * 2.39996;
            vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uTexel;
            float z = zAt(uv), k = coc(z);
            float reach = z < z0 ? k : min(k, k0);
            float w = clamp(reach - r + 1.0, 0.0, 1.0);
            acc += texture2D(tColor, uv).rgb * w; wsum += w;
          }
          gl_FragColor = vec4(acc / wsum, c0.a);
        }`,
    });
    this.quad = new FullScreenQuad(this.material);
  }
  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tColor.value = readBuffer.texture;
    this.uniforms.tDepth.value = readBuffer.depthTexture;
    this.uniforms.uTexel.value.set(1 / readBuffer.width, 1 / readBuffer.height);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  dispose() { this.material.dispose(); this.quad.dispose(); }
}

/**
 * Contact reflection in the floor. A mirrored camera renders only what stands on the
 * floor (cars, barrier, cones, debris: LAYER_REFLECT), with its depth. The floor shader
 * rebuilds where each reflected point is and fades it with its distance from the floor
 * point that shows it, as sealed concrete does: the tyres and sills reflect, the flanks
 * barely, the hall and its lights not at all.
 */
class FloorMirror {
  constructor(renderer) {
    this.renderer = renderer;
    this.cam = new THREE.PerspectiveCamera();
    this.cam.layers.set(LAYER_REFLECT);
    this.rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, samples: 0 });
    this.rt.depthTexture = new THREE.DepthTexture(16, 16, THREE.UnsignedIntType);
    this.matrix = new THREE.Matrix4();
    this.inv = new THREE.Matrix4();
    this.scale = 0.5;
    this.enabled = true;
    this.clear = new THREE.Color(0, 0, 0);
  }
  setSize(w, h) { this.rt.setSize(Math.max(16, Math.round(w * this.scale)), Math.max(16, Math.round(h * this.scale))); }
  render(scene, camera) {
    const c = this.cam;
    camera.updateMatrixWorld();
    const p = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const q = camera.getWorldQuaternion(new THREE.Quaternion());
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(q).add(p);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    c.position.set(p.x, -p.y, p.z);
    c.up.set(up.x, -up.y, up.z);
    c.lookAt(look.x, -look.y, look.z);
    c.near = camera.near; c.far = camera.far;
    c.projectionMatrix.copy(camera.projectionMatrix);
    c.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    c.updateMatrixWorld();
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.matrix.multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    this.inv.copy(c.matrixWorld).multiply(c.projectionMatrixInverse);
    const r = this.renderer;
    const prev = r.getRenderTarget();
    // the shadow maps are the main pass's business (this camera sees only a few layers)
    const sm = r.shadowMap.needsUpdate;
    r.shadowMap.needsUpdate = false;
    const bg = scene.background, fog = scene.fog;
    scene.background = null; scene.fog = null;
    const cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha();
    r.setRenderTarget(this.rt);
    r.setClearColor(this.clear, 0);
    r.clear();
    r.render(scene, c);
    r.setRenderTarget(prev);
    r.setClearColor(cc, ca);
    scene.background = bg; scene.fog = fog;
    r.shadowMap.needsUpdate = sm;
  }
}

/**
 * The reflections: a dark studio baked once into a PMREM (a crash lab is dark between its
 * lights, so no photographed HDRI). The probe sits about a car's height above a black floor:
 * every direction below the horizon is near black, which draws the dark horizon line along
 * the lower body. Long thin light bars run the length of both side walls, a few degrees
 * either side of the horizon, so the doors and sills carry two or three crisp highlight
 * lines; strip banks overhead give the hood and roof theirs; warm and cool kickers ahead
 * and behind.
 */
function studioEnvironment(renderer) {
  const s = new THREE.Scene();
  const basic = (c, k = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide });
  const room = new THREE.Mesh(new THREE.BoxGeometry(70, 20, 70), new THREE.MeshBasicMaterial({ color: '#08090b', side: THREE.BackSide }));
  room.position.y = 7;
  s.add(room);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(70, 70).rotateX(-Math.PI / 2), basic('#000000'));
  floor.position.y = -2.95;
  s.add(floor);
  const panel = (w, h, pos, look, mat) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(...pos);
    m.lookAt(...look);
    s.add(m);
  };
  // the side walls: a dim grey cyclorama above a black skirt (the horizon), with light bars
  for (const x of [-16, 16]) {
    const side = x > 0 ? 1.15 : 0.85;
    panel(70, 12, [x, 4.6, 0], [0, 4.6, 0], basic('#20232a', side));
    panel(70, 0.9, [x * 0.99, -1.25, 0], [0, -1.25, 0], basic('#ffffff', 5.5 * side));   // low bar: the sill line
    panel(70, 0.35, [x * 0.99, -0.35, 0], [0, -0.35, 0], basic('#ffffff', 9 * side));    // just under the horizon: the door's crisp line
    panel(70, 0.6, [x * 0.99, 1.1, 0], [0, 1.1, 0], basic('#F4F1EA', 4.5 * side));       // shoulder line
    panel(70, 2.6, [x * 0.99, 4.2, 0], [0, 4.2, 0], basic('#E8EEF8', 1.8 * side));       // soft upper box
  }
  for (const x of [-4.5, -1.5, 1.5, 4.5]) panel(0.5, 50, [x, 12, 0], [x, 0, 0], basic('#ffffff', 8));   // overhead strip banks
  panel(10, 3.5, [0, 3, 30], [0, 1, 0], basic('#F6E6D2', 1.6));                                          // warm kicker ahead
  panel(10, 3.5, [0, 3, -30], [0, 1, 0], basic('#DCE4F0', 1.1));                                         // cool behind
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(s, 0.012, 0.1, 200);
  pm.dispose();
  s.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  return rt.texture;
}

/**
 * The camera's shutter on the hall going by: a texture smeared along the direction of
 * travel by the distance covered while the shutter is open (uSmear, metres, shared).
 * perUnit: metres per texture unit along that axis; axis 'u' or 'v'. Map and emissive map.
 */
function shutterSmear(mat, smear, perUnit, axis) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.uniforms.uSmear = smear;
    const d = axis === 'u' ? `vec2(uSmear / ${perUnit.toFixed(3)}, 0.0)` : `vec2(0.0, uSmear / ${perUnit.toFixed(3)})`;
    const tap = (tex, uv) => `(uSmear > 0.002 ? (texture2D(${tex}, ${uv} - 0.5 * ${d}) + texture2D(${tex}, ${uv} - 0.3 * ${d}) + texture2D(${tex}, ${uv} - 0.1 * ${d}) + texture2D(${tex}, ${uv} + 0.1 * ${d}) + texture2D(${tex}, ${uv} + 0.3 * ${d}) + texture2D(${tex}, ${uv} + 0.5 * ${d})) / 6.0 : texture2D(${tex}, ${uv}))`;
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uSmear;');
    if (mat.map && !sh.fragmentShader.includes('uBlurX')) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#ifdef USE_MAP\n  diffuseColor *= ${tap('map', 'vMapUv')};\n#endif`);
    }
    if (mat.emissiveMap) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#ifdef USE_EMISSIVEMAP\n  totalEmissiveRadiance *= ${tap('emissiveMap', 'vEmissiveMapUv')}.rgb;\n#endif`);
    }
  };
  mat.customProgramCacheKey = () => 'smear-' + axis + perUnit;
  mat.needsUpdate = true;
}

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.0;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = false;
    this.scene = new THREE.Scene();
    this.fogColor = new THREE.Color(HALL_DARK);
    this.scene.background = this.fogColor.clone();
    this.scene.fog = new THREE.FogExp2(this.fogColor, 0.011);
    this.camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 320);
    this.camera.position.set(6, 1.6, 6);
    this.camera.lookAt(0, 0.5, 0);
    this.camera.layers.enable(LAYER_NO_REFLECT);
    this.camera.layers.enable(LAYER_REFLECT);
    this.mirror = new FloorMirror(r);
    this.quality = 3;
    this.w = 1; this.h = 1;
    this.scroll = new THREE.Group();     // repeating hall features, moved by the distance driven
    this.scene.add(this.scroll);
    this.shadowFocus = new THREE.Vector3();
    // the GPU, for the quality floor: Apple silicon never needs the lowest rung
    try {
      const gl = r.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
      this.gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    } catch { this.gpu = ''; }
    this.qFloor = /Apple/i.test(this.gpu) && !/Software|SwiftShader/i.test(this.gpu) ? 1 : 0;
  }

  async load(onProgress) {
    const r = this.renderer;
    const tl = new THREE.TextureLoader();
    const tx = (name, srgb, rep) => tl.loadAsync(ASSETS + 'textures/' + name).then((t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]);
      t.anisotropy = Math.min(8, r.capabilities.getMaxAnisotropy());
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    });
    const [fd, fn, fa, wd, wn, wa] = await Promise.all([
      tx('concrete_floor_worn_001_diff_2k.webp', true, [20, 80]),
      tx('concrete_floor_worn_001_nor_gl_2k.webp', false, [20, 80]),
      tx('concrete_floor_worn_001_arm_2k.webp', false, [20, 80]),
      tx('concrete_wall_008_diff_2k.webp', true, [1, 1]),
      tx('concrete_wall_008_nor_gl_2k.webp', false, [1, 1]),
      tx('concrete_wall_008_arm_2k.webp', false, [1, 1]),
    ]);
    onProgress?.(0.5);
    this.envMap = studioEnvironment(r);
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = 1.0;
    this.wallTex = { map: wd, normalMap: wn, arm: wa };
    this.buildHall({ fd, fn, fa });
    this.buildLights();
    this.buildPost();
  }

  /* ---------------- the hall ---------------- */
  buildHall({ fd, fn, fa }) {
    const S = this.scene;
    // polished concrete: the worn-floor PBR set, sealed (lower roughness) and mirrored
    const floorMat = new THREE.MeshStandardMaterial({ map: fd, normalMap: fn, normalScale: new THREE.Vector2(0.16, 0.16), roughnessMap: fa, aoMap: fa, aoMapIntensity: 0.8, roughness: 0.5, envMapIntensity: 0.32, metalness: 0, color: new THREE.Color('#74726D') });
    const refl = this.floorRefl = { tReflect: { value: this.mirror.rt.texture }, tReflDepth: { value: this.mirror.rt.depthTexture }, uReflMat: { value: this.mirror.matrix }, uReflInv: { value: this.mirror.inv }, uReflOn: { value: 1 }, uBlurX: { value: 0 }, uDirSpec: { value: 0.6 }, uLampRough: { value: 0.62 }, uReflTexel: { value: new THREE.Vector2(1 / 16, 1 / 16) } };
    floorMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, refl);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos; uniform sampler2D tReflect; uniform sampler2D tReflDepth; uniform mat4 uReflMat; uniform mat4 uReflInv; uniform float uReflOn; uniform float uBlurX; uniform float uDirSpec; uniform float uLampRough; uniform vec2 uReflTexel;\nfloat vhash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\nfloat vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(vhash(i), vhash(i + vec2(1.0, 0.0)), f.x), mix(vhash(i + vec2(0.0, 1.0)), vhash(i + 1.0), f.x), f.y); }')
        // motion blur of the concrete along the direction of travel (an exposure, not a filter on the car)
        .replace('#include <map_fragment>', `
          #ifdef USE_MAP
            vec4 sampledDiffuseColor;
            if (uBlurX > 0.0001) {
              sampledDiffuseColor = vec4(0.0);
              for (int i = 0; i < 8; i++) { sampledDiffuseColor += texture2D(map, vMapUv + vec2(0.0, uBlurX * (float(i) / 7.0 - 0.5))); }
              sampledDiffuseColor /= 8.0;
            } else sampledDiffuseColor = texture2D(map, vMapUv);
            diffuseColor *= sampledDiffuseColor;
          #endif`)
        // sealed concrete is never evenly polished: broad patches of duller and glossier seal
        // (a few metres across, they scroll with the floor), and two worn, rubber-darkened,
        // burnished lanes where every test car's tyres have run
        .replace('#include <roughnessmap_fragment>', `
          #include <roughnessmap_fragment>
          #ifdef USE_MAP
          {
            vec2 wq = vMapUv;
            float blot = vnoise(wq * 0.9) * 0.6 + vnoise(wq * 3.1 + 7.3) * 0.3 + vnoise(wq * 11.0 + 2.1) * 0.1;
            float lane = exp(-pow((abs(vWPos.x) - 0.78) / 0.24, 2.0));
            roughnessFactor = clamp(roughnessFactor * mix(0.72, 1.32, blot) - lane * 0.12, 0.18, 0.95);
            diffuseColor.rgb *= mix(1.0, 0.86, lane) * mix(0.93, 1.05, blot);
          }
          #endif`)
        // the lamps' own glare in the sealed concrete: a point light makes a hard, bright streak
        // (the rim behind the car, seen from a low camera in front of it) that a real, large,
        // diffused HMI head does not. The lamps see a rougher floor (a wider, dimmer lobe, as an
        // area light gives) and their specular is held down; the image-based sheen and the
        // contact reflection below keep their own roughness
        .replace('#include <lights_fragment_begin>', `float roughFloor0 = material.roughness;
          material.roughness = max(material.roughness, uLampRough);
          #include <lights_fragment_begin>`)
        .replace('#include <lights_fragment_maps>', `material.roughness = roughFloor0;
          #include <lights_fragment_maps>`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          reflectedLight.directSpecular *= uDirSpec;`)
        .replace('#include <opaque_fragment>', `
          if (uReflOn > 0.5) {
            vec4 rc = uReflMat * vec4(vWPos, 1.0);
            vec2 ruv = rc.xy / rc.w;
            // where the reflected point is: its distance from this floor point sets the fade and the blur
            float dep = texture2D(tReflDepth, ruv).r;
            if (dep < 0.99999) {
              vec4 q = uReflInv * vec4(ruv * 2.0 - 1.0, dep * 2.0 - 1.0, 1.0);
              float dist = length(q.xyz / q.w - vWPos);
              float fade = exp(-dist * 2.6);
              ruv += normal.xy * 0.01 * (0.3 + dist);
              float lod = clamp(0.8 + dist * 3.5 + roughnessFactor * 1.5, 0.8, 5.0);
              vec2 o = uReflTexel * exp2(lod) * 0.6;
              vec4 r4 = textureLod(tReflect, ruv + vec2(o.x, o.y * 0.4), lod) + textureLod(tReflect, ruv - vec2(o.x, o.y * 0.4), lod)
                      + textureLod(tReflect, ruv + vec2(-o.x * 0.4, o.y), lod) + textureLod(tReflect, ruv + vec2(o.x * 0.4, -o.y), lod);
              vec3 rcol = r4.rgb * 0.25;
              float cover = clamp(r4.a * 0.25, 0.0, 1.0);
              vec3 V = normalize(vViewPosition);
              float fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(V, normal), 0.0, 1.0), 5.0);
              float k = clamp(1.0 - roughnessFactor, 0.0, 1.0) * mix(0.35, 1.0, fres) * fade;
              // the reflection replaces some of the floor's own light where something stands on it
              outgoingLight = mix(outgoingLight, outgoingLight * (1.0 - 0.45 * cover) + rcol, k * 0.6);
            }
          }
          #include <opaque_fragment>`);
    };
    const floorGeo = new THREE.PlaneGeometry(80, 320);
    floorGeo.rotateX(-Math.PI / 2);
    floorGeo.translate(0, 0, 110);
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.receiveShadow = true;
    S.add(this.floor);
    this.floorTex = [fd, fn, fa];
    this.floorTile = 320 / 80;

    // runway paint, a separate decal layer just above the concrete
    const rw = runwayTexture();
    rw.repeat.set(1, 8);
    const runMat = new THREE.MeshStandardMaterial({ map: rw, transparent: true, roughness: 0.42, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const runGeo = new THREE.PlaneGeometry(8, 320);
    runGeo.rotateX(-Math.PI / 2);
    runGeo.translate(0, 0.002, 110);
    this.smear = { value: 0 };
    shutterSmear(runMat, this.smear, 40, 'v');
    this.runway = new THREE.Mesh(runGeo, runMat);
    this.runway.receiveShadow = true;
    this.runway.renderOrder = 1;
    S.add(this.runway);
    this.runTex = rw;

    // the backdrop: a plaster wall with the 10 cm measurement grid, left of the runway as the side camera sees it
    const gw = gridWallTexture();
    gw.repeat.set(80, 1);
    const wallMat = new THREE.MeshStandardMaterial({ map: gw, emissiveMap: gw, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0.16, roughness: 0.78, metalness: 0 });
    const wallGeo = new THREE.PlaneGeometry(320, 4);
    wallGeo.rotateY(Math.PI / 2);
    wallGeo.translate(-5.2, 2, 110);
    shutterSmear(wallMat, this.smear, 4, 'u');
    this.gridWall = new THREE.Mesh(wallGeo, wallMat);
    this.gridWall.receiveShadow = true;
    S.add(this.gridWall);
    this.gridTex = gw;
    // a plinth under it
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.22, 320), new THREE.MeshStandardMaterial({ color: '#3a3c3f', roughness: 0.6 }));
    plinth.position.set(-5.1, 0.11, 110);
    plinth.receiveShadow = true;
    S.add(plinth);

    // far walls (concrete), and the ceiling
    const cw = this.wallTex;
    const tiled = (rep) => { const o = {}; for (const [k, t] of Object.entries(cw)) { o[k] = t.clone(); o[k].repeat.set(rep[0], rep[1]); o[k].needsUpdate = true; } return o; };
    const farT = tiled([80, 3]);
    const farMat = new THREE.MeshStandardMaterial({ map: farT.map, normalMap: farT.normalMap, roughnessMap: farT.arm, aoMap: farT.arm, color: '#4a4c4f', envMapIntensity: 0.6 });
    shutterSmear(farMat, this.smear, 4, 'u');
    for (const x of [-14, 14]) {
      const g = new THREE.PlaneGeometry(320, 11);
      g.rotateY(x < 0 ? Math.PI / 2 : -Math.PI / 2);
      g.translate(x, 5.5, 110);
      const m = new THREE.Mesh(g, farMat);
      m.receiveShadow = true;
      S.add(m);
    }
    this.farWallTex = farT;
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(28, 320), new THREE.MeshStandardMaterial({ color: '#101113', roughness: 0.9 }));
    ceil.rotation.x = Math.PI / 2; ceil.position.set(0, 10, 110);
    S.add(ceil);

    // repeating features: steel columns on the far walls, light strips under the ceiling
    const colMat = new THREE.MeshStandardMaterial({ color: '#5d6166', roughness: 0.45, metalness: 0.6 });
    const colGeo = new THREE.BoxGeometry(0.4, 10, 0.4);
    const stripMat = new THREE.MeshStandardMaterial({ color: '#111', emissive: new THREE.Color('#FFF6E8'), emissiveIntensity: 16, roughness: 1 });
    const stripGeo = new THREE.BoxGeometry(0.35, 0.08, 4.2);
    const housingMat = new THREE.MeshStandardMaterial({ color: '#2a2d31', roughness: 0.5, metalness: 0.5 });
    const housingGeo = new THREE.BoxGeometry(0.5, 0.18, 4.4);
    const nCopies = Math.ceil(330 / PERIOD);
    const cols = new THREE.InstancedMesh(colGeo, colMat, nCopies * 2);
    const strips = new THREE.InstancedMesh(stripGeo, stripMat, nCopies * 3);
    const housings = new THREE.InstancedMesh(housingGeo, housingMat, nCopies * 3);
    const m4 = new THREE.Matrix4();
    let ci = 0, si = 0;
    for (let k = 0; k < nCopies; k++) {
      const z = -60 + k * PERIOD;
      for (const x of [-13.7, 13.7]) { m4.makeTranslation(x, 5, z); cols.setMatrixAt(ci++, m4); }
      for (const x of [-4.5, 0, 4.5]) {
        m4.makeTranslation(x, 8.2, z + 6); strips.setMatrixAt(si, m4);
        m4.makeTranslation(x, 8.32, z + 6); housings.setMatrixAt(si++, m4);
      }
    }
    cols.castShadow = false; cols.receiveShadow = true;
    this.scroll.add(cols, strips, housings);

    // the impact zone: hatched floor box and an overhead light gantry; placed by the hall at the obstacle
    const iz = this.impactZone = new THREE.Group();
    const izMat = new THREE.MeshStandardMaterial({ map: impactZoneTexture(), transparent: true, roughness: 0.45, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const izPlane = new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2), izMat);
    izPlane.position.set(0, 0.003, -1.0);
    izPlane.receiveShadow = true;
    izPlane.renderOrder = 2;
    iz.add(izPlane);
    const panelMat = new THREE.MeshStandardMaterial({ color: '#111', emissive: new THREE.Color('#FFFFFF'), emissiveIntensity: 16, roughness: 1 });
    const frameMat = housingMat;
    for (const [x, z] of [[-2.2, -3.2], [2.2, -3.2], [-2.2, 1.2], [2.2, 1.2]]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.06, 1.6), panelMat);
      p.position.set(x, 6.2, z);
      const f = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.16, 1.8), frameMat);
      f.position.set(x, 6.3, z);
      iz.add(p, f);
    }
    const spot = this.izSpot = new THREE.SpotLight('#FFF8EE', 0, 18, 0.75, 0.6, 1.2);
    spot.position.set(0, 7.5, -1);
    spot.target.position.set(0, 0, -1);
    iz.add(spot, spot.target);
    iz.visible = false;
    S.add(iz);
  }

  buildLights() {
    // the lighting rig over the car: it follows the action (focusShadow)
    const rig = this.rig = new THREE.Group();
    this.scene.add(rig);
    // key: a hard overhead HMI flood, slightly ahead of the car; it alone casts the shadows
    const key = this.key = new THREE.SpotLight('#FFF1E0', 420, 40, 0.62, 0.55, 2);
    key.position.set(1.6, 9.5, 2.2);
    key.target.position.set(0, 0, 0.3);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 4; key.shadow.camera.far = 22;
    key.shadow.bias = -0.00025;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 5;
    key.shadow.blurSamples = 12;
    rig.add(key, key.target);
    this.keyColor = key.color.clone();
    this.strobeColor = new THREE.Color('#EEF4FF');
    // floods high on both sides, raking the flanks (the long highlight lines in the
    // clearcoat come from the matching softboxes in the studio environment)
    this.floods = [];
    for (const [x, k] of [[5, 1.1], [-5, 0.7]]) {
      const f = new THREE.DirectionalLight('#F1F4FF', k);
      f.position.set(x, 5, 0.6);
      f.target.position.set(0, 0.4, 0.4);
      rig.add(f, f.target);
      this.floods.push(f);
    }
    // rim from behind and above: separates the roofline from the dark hall
    const rim = this.rim = new THREE.SpotLight('#CFE0FF', 160, 30, 0.5, 0.7, 2);
    rim.position.set(-2.5, 5.5, -8.5);
    rim.target.position.set(0, 0.6, 0.6);
    rig.add(rim, rim.target);
    const fill = this.fill = new THREE.HemisphereLight('#B9C4D6', '#16171A', 0.18);
    this.scene.add(fill);
    // the mirror camera sees only LAYER_REFLECT: the lights have to be on it too
    this.scene.traverse((o) => { if (o.isLight) o.layers.enable(LAYER_REFLECT); });
  }

  buildPost() {
    const r = this.renderer;
    const c = this.composer = new EffectComposer(r);
    c.setPixelRatio(1);
    this.renderPass = new RenderPass(this.scene, this.camera);
    c.addPass(this.renderPass);
    // the scene pass keeps its depth, for the lens's depth of field (either buffer may hold the scene)
    for (const rt of [c.renderTarget1, c.renderTarget2]) rt.depthTexture = new THREE.DepthTexture(16, 16, THREE.UnsignedIntType);
    this.dof = new DofPass();
    this.dofOpts = { enabled: true, focus: null, strength: 1 };   // focus null: on the car (the lighting rig's position)
    c.addPass(this.dof);
    this.gtao = new GTAOPass(this.scene, this.camera, 16, 16);
    this.gtao.output = GTAOPass.OUTPUT.Default;
    const gtaoSize = this.gtao.setSize.bind(this.gtao);       // ambient occlusion at half resolution
    this.gtao.setSize = (w, h) => gtaoSize(Math.ceil(w / 2), Math.ceil(h / 2));
    this.gtao.blendIntensity = 0.9;
    this.gtao.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.5, thickness: 1.2, scale: 1.0, samples: 10, distanceFallOff: 1, screenSpaceRadius: false });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 8 });
    c.addPass(this.gtao);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(16, 16), 0.16, 0.2, 9.0);
    const bloomSize = this.bloom.setSize.bind(this.bloom);     // bloom only has to catch the light fixtures: half resolution
    this.bloom.setSize = (w, h) => { const d = this.quality >= 3 ? 2 : 3; bloomSize(Math.ceil(w / d), Math.ceil(h / d)); };
    c.addPass(this.bloom);
    c.addPass(new OutputPass());
    this.smaa = new SMAAPass();
    c.addPass(this.smaa);
    this.lens = new ShaderPass(LensShader);
    c.addPass(this.lens);
  }

  /* ---------------- size and quality ---------------- */
  pixelRatio() {
    const dpr = window.devicePixelRatio || 1;
    return [Math.min(dpr, 1), Math.min(dpr, 1), Math.min(dpr, 1.25), Math.min(dpr, 1.5)][this.quality] ?? 1;
  }
  resize(w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    const pr = this.pixelRatio();
    if (w === this.w && h === this.h && pr === this.pr) return;
    this.w = w; this.h = h; this.pr = pr;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.mirror.setSize(w * pr, h * pr);
    this.floorRefl.uReflTexel.value.set(1 / this.mirror.rt.width, 1 / this.mirror.rt.height);
    this.lens.uniforms.uRes.value.set(w * pr, h * pr);
  }
  /**
   * 3 = everything at up to 1.5x pixels; 2 = no ambient occlusion, 1.25x; 1 = 1x pixels, a smaller
   * reflection; 0 = no floor reflection, no SMAA, smaller shadows. Never below qFloor.
   */
  setQuality(q) {
    q = Math.max(this.qFloor || 0, Math.min(3, q));
    if (q === this.quality && this.qualitySet) return false;
    this.quality = q; this.qualitySet = true;
    this.gtao.enabled = q >= 3;
    this.dof.enabled = q >= 2 && this.dofOpts.enabled;
    this.mirror.enabled = q >= 1;
    this.mirror.scale = q >= 2 ? 0.5 : 0.4;
    this.floorRefl.uReflOn.value = this.mirror.enabled ? 1 : 0;
    this.bloom.enabled = true;
    this.smaa.enabled = q >= 1;
    // crisper contact shadows as the budget allows: a 4k map at the top, a wider filter
    // at the bottom where the texels are big (the PCF kernel stands in for an area light)
    const ms = q >= 3 ? 4096 : q >= 1 ? 2048 : 1024;
    this.key.shadow.radius = q >= 3 ? 6 : q >= 2 ? 4.5 : 3.5;
    this.key.shadow.bias = q >= 3 ? -0.00015 : -0.00025;
    if (this.key.shadow.mapSize.x !== ms) {
      this.key.shadow.mapSize.set(ms, ms);
      this.key.shadow.map?.dispose(); this.key.shadow.map = null;
    }
    const w = this.w, h = this.h;
    this.w = 0;
    this.resize(w, h);
    return true;
  }

  /** Scroll the hall under a car that has driven s metres. */
  setDistance(s) {
    const [fd, fn, fa] = this.floorTex;
    const off = -s / this.floorTile;
    fd.offset.y = fn.offset.y = fa.offset.y = off;
    this.runTex.offset.y = -s / 40;
    this.gridTex.offset.x = -s / 4;
    const ft = this.farWallTex;
    ft.map.offset.x = ft.normalMap.offset.x = ft.arm.offset.x = -s / 4;
    this.scroll.position.z = -(((s % PERIOD) + PERIOD) % PERIOD);
  }

  /** Keep the sun's shadow box on the action. */
  focusShadow(p, yaw = 0) {
    this.rig.position.copy(p);
    this.rig.rotation.y = yaw;
    this.rig.updateMatrixWorld(true);
  }

  /**
   * A 4:3 still for the shelf, from camera cam: drawn straight to the top-left of the canvas
   * (tone-mapped, no post chain, no floor mirror) and copied out in the same task; the
   * caller renders the real frame over it before it is ever shown.
   */
  renderStill(cam, outW = 352, outH = 264) {
    const r = this.renderer, W = this.w, H = this.h;
    const vh = Math.max(1, Math.min(H, Math.round(W * 0.75))), vw = Math.round(vh * 4 / 3);
    cam.aspect = 4 / 3; cam.updateProjectionMatrix();
    const reflOn = this.floorRefl.uReflOn.value;
    this.floorRefl.uReflOn.value = 0;
    r.setRenderTarget(null);
    r.shadowMap.needsUpdate = true;
    r.setViewport(0, H - vh, vw, vh); r.setScissor(0, H - vh, vw, vh); r.setScissorTest(true);
    r.render(this.scene, cam);
    r.setScissorTest(false); r.setViewport(0, 0, W, H);
    this.floorRefl.uReflOn.value = reflOn;
    const c = document.createElement('canvas');
    c.width = outW; c.height = outH;
    const pr = r.getPixelRatio();
    c.getContext('2d').drawImage(this.canvas, 0, 0, Math.round(vw * pr), Math.round(vh * pr), 0, 0, outW, outH);
    return c;
  }

  render() {
    const r = this.renderer;
    r.shadowMap.needsUpdate = true;
    // the high-speed camera strobes: when the lens flash fires (index.js sets uFlash at time
    // zero), the HMI banks over the impact zone and the key go to full power for that moment,
    // cold and hard, so the flash lights the scene rather than only whitening the picture
    const f = Math.max(0, Math.min(1, this.lens.uniforms.uFlash.value || 0));
    const key = this.key, iz = this.izSpot;
    const k0 = key.intensity, i0 = iz.intensity;
    if (f > 0.001) {
      key.intensity = k0 * (1 + 2.2 * f);
      key.color.copy(this.keyColor).lerp(this.strobeColor, f);
      iz.intensity = i0 + 260 * f;
    }
    if (this.dof.enabled) {
      const cam = this.camera, u = this.dof.uniforms, o = this.dofOpts;
      const focus = o.focus ?? cam.position.distanceTo(this.rig.position);
      u.uNear.value = cam.near; u.uFar.value = cam.far;
      u.uFocus.value = Math.max(0.5, focus);
      // a longer lens (narrower view) blurs more; the blur scales with the picture's height in pixels
      const hpx = this.h * (this.pr || 1);
      u.uK.value = 34 * (30 / cam.fov) * (hpx / 900) * (o.strength ?? 1);
      u.uMax.value = (this.quality >= 3 ? 8 : 6) * Math.max(0.6, hpx / 900);
    }
    if (this.mirror.enabled) this.mirror.render(this.scene, this.camera);
    this.composer.render();
    if (f > 0.001) { key.intensity = k0; key.color.copy(this.keyColor); iz.intensity = i0; }
  }
}
