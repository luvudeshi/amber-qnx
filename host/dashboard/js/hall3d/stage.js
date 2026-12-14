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
import { runwayTexture, gridWallTexture, impactZoneTexture } from './textures.js';

const HALL_DARK = '#07080A';        // the hall beyond the lights

export const LAYER_NO_REFLECT = 2;   // glass and small interior parts: not drawn in the floor reflection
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
      // grade: a gentle S-curve and a touch of saturation, then the vignette
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, 1.08);
      c = clamp(c, 0.0, 1.0);
      c = mix(c, c * c * (3.0 - 2.0 * c), 0.22);
      c *= 1.0 - uVignette * smoothstep(0.06, 0.62, r2 * 1.6);
      float n = hash(vUv * uRes + fract(uTime * 7.13) * 100.0) - 0.5;
      c += n * uGrain * (1.0 - 0.6 * dot(c, vec3(0.33)));
      c = mix(c, vec3(1.0), clamp(uFlash, 0.0, 1.0));
      gl_FragColor = vec4(c, 1.0);
    }`,
};

/** Planar reflection of the scene in the floor: a mirrored camera rendered at reduced size, mip-mapped for roughness. */
class FloorMirror {
  constructor(renderer) {
    this.renderer = renderer;
    this.cam = new THREE.PerspectiveCamera();
    this.cam.layers.enableAll();
    this.cam.layers.disable(LAYER_NO_REFLECT);
    this.rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, samples: 0 });
    this.matrix = new THREE.Matrix4();
    this.scale = 0.5;
    this.enabled = true;
  }
  setSize(w, h) { this.rt.setSize(Math.max(16, Math.round(w * this.scale)), Math.max(16, Math.round(h * this.scale))); }
  render(scene, camera, hide) {
    const c = this.cam;
    camera.updateMatrixWorld();
    const p = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const look = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion())).add(p);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion()));
    c.position.set(p.x, -p.y, p.z);
    c.up.set(up.x, -up.y, up.z);
    c.lookAt(look.x, -look.y, look.z);
    c.near = camera.near; c.far = camera.far;
    c.projectionMatrix.copy(camera.projectionMatrix);
    c.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    c.updateMatrixWorld();
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.matrix.multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    for (const o of hide) o.visible = false;
    const r = this.renderer;
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.rt);
    r.clear();
    r.render(scene, c);
    r.setRenderTarget(prev);
    for (const o of hide) o.visible = true;
  }
}

/**
 * The reflections: a dark studio of light panels (overhead strip banks along the
 * runway, tall softboxes either side, warm and cool kickers), baked once into a
 * PMREM. Replaces a photographed HDRI: a crash lab is dark between its lights.
 */
function studioEnvironment(renderer) {
  const s = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(60, 16, 60), new THREE.MeshBasicMaterial({ color: '#0b0c0e', side: THREE.BackSide }));
  room.position.y = 7.99;
  s.add(room);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#16171a' }));
  floor.position.y = 0.01;
  s.add(floor);
  const panel = (w, h, pos, look, k, color = '#ffffff') => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(...pos);
    m.lookAt(...look);
    s.add(m);
  };
  for (const x of [-3.2, 0, 3.2]) panel(0.7, 36, [x, 13, 0], [x, 0, 0], 7);           // overhead strip banks
  panel(22, 2.2, [-15, 3.2, 0], [0, 3.2, 0], 2.6);                                  // side softboxes: door highlight lines
  panel(22, 2.2, [15, 3.2, 0], [0, 3.2, 0], 3.2);
  panel(22, 0.5, [15, 7.5, 0], [0, 7.5, 0], 5);
  panel(8, 3, [0, 4, 24], [0, 1, 0], 1.6, '#FFD9B0');                               // warm kicker ahead
  panel(8, 3, [0, 4, -24], [0, 1, 0], 1.2, '#B4CCFF');                              // cool behind
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(s, 0.03);
  pm.dispose();
  s.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  return rt.texture;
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
    const floorMat = new THREE.MeshStandardMaterial({ map: fd, normalMap: fn, normalScale: new THREE.Vector2(0.16, 0.16), roughnessMap: fa, aoMap: fa, aoMapIntensity: 0.8, roughness: 0.42, envMapIntensity: 0.5, metalness: 0, color: new THREE.Color('#7E7C77') });
    const refl = this.floorRefl = { tReflect: { value: this.mirror.rt.texture }, uReflMat: { value: this.mirror.matrix }, uReflOn: { value: 1 }, uBlurX: { value: 0 } };
    floorMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, refl);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos; uniform sampler2D tReflect; uniform mat4 uReflMat; uniform float uReflOn; uniform float uBlurX;')
        // motion blur of the concrete along the direction of travel (an exposure, not a filter on the car)
        .replace('#include <map_fragment>', `
          #ifdef USE_MAP
            vec4 sampledDiffuseColor;
            if (uBlurX > 0.0001) {
              sampledDiffuseColor = vec4(0.0);
              for (int i = 0; i < 6; i++) { sampledDiffuseColor += texture2D(map, vMapUv + vec2(0.0, uBlurX * (float(i) / 5.0 - 0.5))); }
              sampledDiffuseColor /= 6.0;
            } else sampledDiffuseColor = texture2D(map, vMapUv);
            diffuseColor *= sampledDiffuseColor;
          #endif`)
        .replace('float roughnessFactor = roughness;', 'float roughnessFactor = roughness;')
        .replace('#include <opaque_fragment>', `
          if (uReflOn > 0.5) {
            vec4 rc = uReflMat * vec4(vWPos, 1.0);
            vec2 ruv = rc.xy / rc.w + normal.xy * 0.018;
            float lod = clamp(roughnessFactor * 6.0, 2.2, 5.5);
            vec3 rcol = textureLod(tReflect, ruv, lod).rgb;
            vec3 V = normalize(vViewPosition);
            float fres = 0.05 + 0.95 * pow(1.0 - clamp(dot(V, normal), 0.0, 1.0), 5.0);
            float k = clamp((1.0 - roughnessFactor) * 0.9, 0.0, 1.0) * mix(0.35, 1.0, fres);
            outgoingLight = mix(outgoingLight, outgoingLight + rcol, k * 0.5);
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
  }

  buildPost() {
    const r = this.renderer;
    const c = this.composer = new EffectComposer(r);
    c.setPixelRatio(1);
    this.renderPass = new RenderPass(this.scene, this.camera);
    c.addPass(this.renderPass);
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
    this.bloom.setSize = (w, h) => bloomSize(Math.ceil(w / 2), Math.ceil(h / 2));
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
    this.mirror.enabled = q >= 1;
    this.mirror.scale = q >= 3 ? 0.5 : q >= 2 ? 0.42 : 0.33;
    this.floorRefl.uReflOn.value = this.mirror.enabled ? 1 : 0;
    this.bloom.enabled = true;
    this.smaa.enabled = q >= 1;
    const ms = q >= 1 ? 2048 : 1024;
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

  render(hide = []) {
    const r = this.renderer;
    r.shadowMap.needsUpdate = true;
    if (this.mirror.enabled) this.mirror.render(this.scene, this.camera, [this.floor, this.runway, this.impactZone.children[0], ...hide]);
    this.composer.render();
  }
}
