# Third-party assets in the dashboard

Everything here ships in the repo so the 3D test hall runs offline. Every asset below
allows redistribution. Where an asset was changed for Amber, the change is listed with it.
No real car brand, badge or trademark appears in any of them.

## host/dashboard/vendor/three/: three.js r187

- Source: npm package `three@0.187.0` (`npm pack three`), https://github.com/mrdoob/three.js
- Licence: MIT, (c) 2010-2026 three.js authors. See `vendor/three/LICENSE`.
- Vendored: `build/three.module.js` and `build/three.core.js` (unmodified). `addons/` is a subset of
  `examples/jsm/`, unmodified, with the same relative layout so its relative imports keep working:
  loaders (GLTF, DRACO, HDR/RGBE, UltraHDR), OrbitControls, postprocessing (EffectComposer, RenderPass,
  OutputPass, UnrealBloom, GTAO, SAO, SMAA, FXAA, TAA/SSAA, SSR, Bokeh, Shader, Mask) and their shaders,
  RoomEnvironment, Reflector, GroundedSkybox, RectAreaLight libs, RoundedBox/Decal geometry,
  Line2/LineSegments2, CSS2DRenderer, FlakesTexture, WebGL capability check, BufferGeometryUtils,
  SkeletonUtils, SimplexNoise.
- `addons/libs/draco/gltf/` (draco_decoder.wasm, draco_wasm_wrapper.js): Google Draco, Apache-2.0,
  https://github.com/google/draco (shipped with three.js, see `addons/libs/draco/README.md`).
- `addons/libs/meshopt_decoder.module.js`: meshoptimizer, MIT, (c) Arseny Kapoulkine.

## models/car-concept.glb: the test vehicle

- Source: Khronos glTF Sample Assets, "Car Concept",
  https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept
- Author: Eric Chadwick, (c) 2024 Darmstadt Graphics Group GmbH, based on a public-domain (CC0) concept
  car model by "Unity Fan" on Sketchfab.
- Licence: CC-BY 4.0, https://creativecommons.org/licenses/by/4.0/
  The Khronos licence file excludes logos and trademarks from that grant.
- Changes for Amber:
  - Logos removed. The Khronos and 3D Commerce logos were on the licence plate, the rim centre caps,
    the brake calipers, the steering-wheel emblem, the mirrors and the tyre sidewalls (colour and
    embossed normal map). The plate now has a neutral "EDR 563 / TEST VEHICLE" texture. The logo
    emissive maps are gone. The sidewall colour is flat #1e1e1e, and the two logo sectors of the
    sidewall normal map were replaced by a rotated copy of a clean sector of the same rings.
  - Rigging: a top-level `Car` node was added, holding the body and four wheel pivots. Each wheel
    has a pivot (`Wheel<FrontL|FrontR|RearL|RearR>`) and a spin child (`...Spin`). The source posed
    the front wheels steered 30 degrees; they are now straight.
  - Optimised with glTF-Transform 4.5.1: WebP textures (normal maps lossless), Draco geometry.
- Attribution to show (e.g. in the UI's About/credits): "Car Concept" by Eric Chadwick / Darmstadt
  Graphics Group, CC-BY 4.0, from the Khronos glTF Sample Assets. Modified: logos removed, re-rigged,
  compressed.

## models/traffic-cone.glb

- Source: Khronos glTF Sample Assets, "Traffic Cone",
  https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/TrafficCone
- Author: hinndia (original model, https://sketchfab.com/hinndia), adapted by Khronos.
- Licence: CC-BY 4.0.
- Changes: one cone kept (no retroreflection extension) and stood upright at the origin. The ground
  plane, light and camera were removed. Textures are 512 px WebP and the geometry is Draco.
- Attribution: "Traffic Cone" by hinndia, CC-BY 4.0, via the Khronos glTF Sample Assets.

## hdri/empty_warehouse_01_{1k,2k}.hdr

- Source: Poly Haven, "Empty Warehouse 01", https://polyhaven.com/a/empty_warehouse_01
- Author: Sergej Majboroda
- Licence: CC0 1.0 (public domain), https://polyhaven.com/license. Unmodified.

## textures/concrete_floor_worn_001_{diff,nor_gl,arm}_2k.webp

- Source: Poly Haven, "Concrete Floor Worn 001", https://polyhaven.com/a/concrete_floor_worn_001
- Authors: Dimitrios Savva (photography), Rico Cilliers (processing)
- Licence: CC0 1.0. Converted from 2K JPG to WebP. The `arm` map packs AO in R, roughness in G and
  metalness in B. The normal map is OpenGL convention (`nor_gl`), as three.js expects.

## textures/concrete_wall_008_{diff,nor_gl,arm}_2k.webp

- Source: Poly Haven, "Concrete Wall 008", https://polyhaven.com/a/concrete_wall_008
- Authors: Charlotte Baglioni (photography), Dario Barresi (processing)
- Licence: CC0 1.0. Converted from 2K JPG to WebP. The channels are the same as the floor's.
