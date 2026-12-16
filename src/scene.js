// src/scene.js
//
// Everything Three.js lives here. layout.js produces plain data; this module
// turns it into a lit, animated night-time city and handles camera motion and
// picking. main.js talks to it only through the API returned by
// createCityScene().

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DISTRICT_GAP } from './layout.js';
import { planOutskirts } from './outskirts.js';
import { LANGUAGES, mulberry32, hashString, prefersReducedMotion } from './utils.js';

// --- Look ----------------------------------------------------------------------

const SKY_TOP = '#04070f';
const SKY_MID = '#0c1528';
const HORIZON = '#1f2b45'; // also the fog colour, so the ground melts into the sky
const GROUND_COLOR = '#121826';
const BLOCK_COLOR = '#202939';
const INNER_BLOCK_COLOR = '#29334a';
const PARK_COLOR = '#16291f';
const MARKING_COLOR = '#6d6553';
const LAMP_COLOR = '#ffc46b';
const HOVER_EDGE_COLOR = '#ffe2b0';
const SELECT_EDGE_COLOR = '#ffb547';
const DIM_COLOR = new THREE.Color('#1a2132');
const WHITE = new THREE.Color('#ffffff');
const TREE_COLORS = ['#1d4630', '#24553a', '#2c6043', '#1a3d2a', '#2f5a3a'];
const CAR_COLORS = ['#c9ced8', '#2a2f3a', '#8b1e24', '#1f3f6e', '#d8d2c4', '#4a4f58', '#6b5a3e'];

// --- Geometry ------------------------------------------------------------------

const SLAB_HEIGHT = 0.35; // district plots are raised slightly above the street
const SLAB_PAD = 1.4; // plot extends this far past its outermost buildings
const INNER_SLAB_RISE = 0.1; // neighbourhood blocks sit a touch higher still
const INNER_SLAB_PAD = 0.55;
const PARK_HEIGHT = 0.22;
const DASH_LENGTH = 2.2;
const DASH_GAP = 2.4;
const DASH_WIDTH = 0.26;
const LAMP_SPACING = 15;
const LANE_OFFSET = 1.9; // cars drive this far right of the centre line
const GROW_DURATION = 0.9; // seconds for one building to rise
const FLIGHT_DURATION = 1.6;
const LABEL_LIMIT = 48;
const COLLISION_CELL = 12;
const MAX_CARS = 260;
const MAX_TREES = 4000;
const KERB_WIDTH = 0.55; // pale pavement edge around each district plot
const WATER_LEVEL = 0.1;
const HOUSE_COLORS = ['#6b6a78', '#5e6573', '#73685c', '#585f6b', '#7a7166', '#66605e'];
const ROOF_COLORS = ['#2e2b33', '#3d302c', '#2b323b', '#36343a'];

const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const smooth = (t) => t * t * (3 - 2 * t);

/**
 * @param {HTMLElement} container
 * @param {{
 *   onHover?: (index: number|null, clientX: number, clientY: number) => void,
 *   onSelect?: (index: number|null) => void,
 *   onInteract?: () => void,
 * }} callbacks
 */
export function createCityScene(container, { onHover, onSelect, onInteract } = {}) {
  const reducedMotion = prefersReducedMotion();

  // --- Renderer ----------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.className = 'city-canvas';
  container.appendChild(renderer.domElement);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'city-labels';
  container.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(HORIZON, 100, 800);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 5000);
  camera.position.set(160, 120, 160);

  // Post-processing: render in HDR with 4x MSAA (so edges stay crisp), bloom
  // the bright bits (windows, lamps, car lights), then tone map once.
  const composerTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, composerTarget);
  composer.setPixelRatio(pixelRatio);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.4, 0.68);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false; // pan across the ground, never into it
  controls.minPolarAngle = 0.05;
  controls.maxPolarAngle = THREE.MathUtils.degToRad(83); // never look from under the ground
  controls.minDistance = 6;
  controls.maxDistance = 2000;
  controls.zoomToCursor = true;
  controls.rotateSpeed = 0.6;
  controls.zoomSpeed = 1.0;
  controls.panSpeed = 0.9;
  controls.autoRotateSpeed = 0.35;
  controls.addEventListener('start', () => {
    flight = null;
    onInteract?.();
  });

  // --- Sky dome -----------------------------------------------------------------
  // A camera-centred dome (rotation only, so it never gets closer) whose colour
  // at the horizon is exactly the fog colour: the fogged ground meets it with
  // no visible seam whatever the camera angle.
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(1, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uTop: { value: new THREE.Color(SKY_TOP) },
        uMid: { value: new THREE.Color(SKY_MID) },
        uHorizon: { value: new THREE.Color(HORIZON) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        varying vec3 vDir;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 c = mix(uHorizon, uMid, smoothstep(0.0, 0.2, h));
          c = mix(c, uTop, smoothstep(0.2, 0.8, h));
          // Far hills: a dark ridge just above the horizon whose base melts
          // into the haze, with a few distant lights scattered on it.
          float az = atan(d.z, d.x);
          float ridge = 0.016 + 0.02 * (0.5 + 0.5 * sin(az * 3.0 + 1.3)) * (0.65 + 0.35 * sin(az * 7.0 + 0.4))
            + 0.005 * sin(az * 19.0 + 2.0) + 0.0025 * sin(az * 41.0);
          float hill = smoothstep(ridge + 0.0015, ridge - 0.0015, h) * smoothstep(-0.004, ridge * 0.7, h);
          c = mix(c, uHorizon * 0.55, hill * 0.8);
          vec2 lc = vec2(az * 420.0, h * 900.0);
          float lights = step(0.985, hash(floor(lc))) * smoothstep(0.3, 0.0, length(fract(lc) - 0.5));
          c += vec3(1.0, 0.72, 0.4) * lights * hill * smoothstep(ridge, ridge * 0.3, h) * 0.55;
          // A sparse, faint star field in the upper sky.
          vec2 cell = vec2(atan(d.z, d.x) * 90.0, asin(clamp(h, -1.0, 1.0)) * 90.0);
          vec2 id = floor(cell);
          float star = step(0.993, hash(id));
          float r = length(fract(cell) - 0.5);
          c += vec3(0.75, 0.8, 1.0) * star * smoothstep(0.22, 0.0, r) * smoothstep(0.25, 0.6, h) * 0.5;
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    })
  );
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);

  // --- Lights -------------------------------------------------------------------
  scene.add(new THREE.HemisphereLight('#7f95d6', '#1c1610', 0.7));

  const moon = new THREE.DirectionalLight('#c4d3ff', 1.25);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  scene.add(moon, moon.target);

  const cityGlow = new THREE.DirectionalLight('#ff9d5c', 0.35); // warm bounce from the streets
  cityGlow.position.set(-1, 0.25, 1);
  scene.add(cityGlow, cityGlow.target);

  // --- Ground -------------------------------------------------------------------
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshStandardMaterial({ color: GROUND_COLOR, roughness: 0.95, metalness: 0 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // --- Shared materials -----------------------------------------------------------
  const uniforms = { uTime: { value: 100 }, uWindow: { value: 1.35 } };
  const { material: buildingMaterial, depthMaterial: buildingDepthMaterial } = createBuildingMaterials(uniforms);
  const blockMaterial = new THREE.MeshStandardMaterial({ color: BLOCK_COLOR, roughness: 0.9 });
  const innerBlockMaterial = new THREE.MeshStandardMaterial({ color: INNER_BLOCK_COLOR, roughness: 0.85 });
  const parkMaterial = new THREE.MeshStandardMaterial({ color: PARK_COLOR, roughness: 1 });
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: '#3a2c22', roughness: 1 });
  const crownMaterial = new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true });
  const markingMaterial = new THREE.MeshBasicMaterial({
    color: MARKING_COLOR,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const poleMaterial = new THREE.MeshStandardMaterial({ color: '#3a4152', roughness: 0.6, metalness: 0.4 });
  // Light sources are pushed above 1.0 so the bloom pass picks them up.
  const lampMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(LAMP_COLOR).multiplyScalar(1.7) });
  const glowTexture = createGlowTexture();
  const poolMaterial = new THREE.MeshBasicMaterial({
    map: glowTexture,
    color: '#ffb35c',
    transparent: true,
    opacity: 0.17,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const propMaterial = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.3 });
  const kerbMaterial = new THREE.MeshStandardMaterial({ color: '#3a4459', roughness: 0.85 });
  const plazaMaterial = new THREE.MeshStandardMaterial({ color: '#363d4d', roughness: 0.8 });
  const parkingMaterial = new THREE.MeshStandardMaterial({ color: '#181d28', roughness: 0.95 });
  const stoneMaterial = new THREE.MeshStandardMaterial({ color: '#4a5163', roughness: 0.8 });
  const wallMaterial = new THREE.MeshStandardMaterial({ color: '#4a5163', roughness: 0.8, side: THREE.DoubleSide });
  const fountainMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#7fd8ff').multiplyScalar(1.5) });
  // Water: deep blue looking down, reflecting the sky's horizon glow at
  // grazing angles (so far off it meets the haze instead of a dark band), with
  // slow ripples catching a little moonlight.
  const waterMaterial = new THREE.ShaderMaterial({
    fog: true,
    side: THREE.DoubleSide,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color('#0b1730') },
        uSky: { value: new THREE.Color(HORIZON) },
      },
    ]),
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        vec4 mvPosition = viewMatrix * world;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      uniform float uTime;
      uniform vec3 uDeep;
      uniform vec3 uSky;
      varying vec3 vWorld;
      void main() {
        vec3 view = normalize(cameraPosition - vWorld);
        float t = uTime * 0.6;
        vec2 p = vWorld.xz;
        float ripple = sin(p.x * 0.31 + t) * sin(p.y * 0.27 - t * 0.8)
          + 0.5 * sin(p.x * 0.83 - p.y * 0.61 + t * 1.7);
        // Fade the ripples with distance so they never alias into noise.
        float detail = 1.0 - smoothstep(60.0, 260.0, length(cameraPosition - vWorld));
        float fres = pow(1.0 - clamp(view.y, 0.0, 1.0), 3.0);
        vec3 c = mix(uDeep, uSky * 1.15, clamp(fres + ripple * 0.04 * detail, 0.0, 1.0));
        c += vec3(0.55, 0.62, 0.8) * smoothstep(1.1, 1.45, ripple) * 0.05 * detail;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const reflectionMaterial = new THREE.MeshBasicMaterial({
    map: glowTexture,
    color: '#ffb35c',
    transparent: true,
    opacity: 0.32,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const bridgeMaterial = new THREE.MeshStandardMaterial({ color: '#555d6e', roughness: 0.6, metalness: 0.35 });
  const cableMaterial = new THREE.LineBasicMaterial({ color: '#8d97ab', transparent: true, opacity: 0.75 });
  const houseMaterial = new THREE.MeshStandardMaterial({ roughness: 0.92 });
  const roofMaterial = new THREE.MeshStandardMaterial({ roughness: 0.85, flatShading: true });
  const houseWindowMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffcf8a').multiplyScalar(1.15) });
  const navLightMaterial = new THREE.PointsMaterial({
    size: 7,
    sizeAttenuation: false,
    map: glowTexture,
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const cloudMaterial = new THREE.MeshBasicMaterial({
    map: createCloudTexture(),
    color: '#5d6d92',
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const heliMaterial = new THREE.MeshStandardMaterial({ color: '#2a2f3a', roughness: 0.5, metalness: 0.5 });
  const searchlightMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color('#cfe0ff') } },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying float vFacing;
      void main() {
        vAlong = clamp(-position.y, 0.0, 1.0); // 0 at the lamp, 1 on the ground
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        // Guarded normalisation: some GPUs turn normalize(0) into NaN, which
        // the bloom pass would smear across the whole screen.
        vec3 n = normalMatrix * normal;
        vec3 v = -mv.xyz;
        float len = sqrt(max(dot(n, n), 1e-8) * max(dot(v, v), 1e-8));
        vFacing = clamp(abs(dot(n, v)) / len, 0.0, 1.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vAlong;
      varying float vFacing;
      void main() {
        float f = clamp(vFacing, 0.0, 1.0);
        float a = (0.16 * (1.0 - clamp(vAlong, 0.0, 1.0)) + 0.03) * f * f;
        gl_FragColor = vec4(clamp(uColor * a, 0.0, 1.0), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const searchPoolMaterial = new THREE.MeshBasicMaterial({
    map: glowTexture,
    color: '#dbe7ff',
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const carBodyGeometry = () =>
    mergeGeometries([
      new THREE.BoxGeometry(2.0, 0.5, 1.0).translate(0, 0.42, 0),
      new THREE.BoxGeometry(1.05, 0.42, 0.88).translate(-0.12, 0.88, 0),
    ]);
  const antennaMaterial = new THREE.MeshStandardMaterial({ color: '#59606e', roughness: 0.5, metalness: 0.6 });
  const beaconMaterial = new THREE.MeshBasicMaterial({ color: '#ff2a2a' });
  const beaconOn = new THREE.Color('#ff2a2a').multiplyScalar(4);
  const beaconOff = new THREE.Color('#ff2a2a').multiplyScalar(0.25);
  const carMaterial = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.5 });
  const headlightMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff2d6').multiplyScalar(3.2) });
  const taillightMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff2a1a').multiplyScalar(2.6) });

  // Unit box with its base at y = 0: instances only need scale + translate.
  const unitBox = () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const edgesGeometry = new THREE.EdgesGeometry(unitBox());
  const hoverEdges = new THREE.LineSegments(edgesGeometry, new THREE.LineBasicMaterial({ color: HOVER_EDGE_COLOR }));
  const selectEdges = new THREE.LineSegments(edgesGeometry, new THREE.LineBasicMaterial({ color: SELECT_EDGE_COLOR }));
  hoverEdges.visible = false;
  selectEdges.visible = false;
  scene.add(hoverEdges, selectEdges);

  // --- Per-city state -------------------------------------------------------------
  const cityGroup = new THREE.Group();
  scene.add(cityGroup);

  let city = null;
  let interactive = false;
  let growStart = -100;
  let hovered = null;
  let selected = null;
  let flight = null;
  let autoRotate = false;
  let labelsWanted = true;
  let frameCount = 0;
  let lastPick = 0;

  const clock = new THREE.Clock();
  const tmpMatrix = new THREE.Matrix4();
  const tmpColor = new THREE.Color();
  const tmpVec = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const raycaster = new THREE.Raycaster();

  // --- Building the city ------------------------------------------------------------

  function clearCity() {
    const meshes = [];
    cityGroup.traverse((obj) => {
      if (obj !== cityGroup) meshes.push(obj);
    });
    for (const obj of meshes) {
      if (obj.isInstancedMesh) obj.dispose();
      obj.geometry?.dispose();
    }
    cityGroup.clear();
    if (city?.labels) {
      for (const label of city.labels) label.obj.parent?.remove(label.obj);
    }
    city = null;
    hovered = null;
    selected = null;
    hoverEdges.visible = false;
    selectEdges.visible = false;
  }

  /**
   * Replaces the current city.
   * @param {ReturnType<import('./layout.js').computeLayout>} layout
   * @param {{interactive?: boolean, animate?: boolean, seed?: string}} options
   */
  function setCity(layout, { interactive: isInteractive = true, animate = true, seed = 'city' } = {}) {
    clearCity();
    interactive = isInteractive;
    renderer.domElement.style.cursor = '';

    const { buildings, districts, blocks, parks, pockets = [], streets, bounds, anchor } = layout;
    const rand = mulberry32(hashString(seed));
    const center = new THREE.Vector3((bounds.minX + bounds.maxX) / 2, 0, (bounds.minZ + bounds.maxZ) / 2);
    const downtown = new THREE.Vector3(anchor.x, 0, anchor.z);
    const spanX = bounds.maxX - bounds.minX + DISTRICT_GAP * 2;
    const spanZ = bounds.maxZ - bounds.minZ + DISTRICT_GAP * 2;
    const radius = Math.hypot(spanX, spanZ) / 2;

    // Ground: far larger than any zoom level can reach, and fog hides its edge.
    const groundSize = Math.max(20000, radius * 40);
    ground.position.set(center.x, 0, center.z);
    ground.scale.set(groundSize, groundSize, 1);

    // Rooftop details, traffic and parked cars appear once the skyline has
    // finished rising.
    const lateGroup = new THREE.Group();
    lateGroup.visible = false;
    cityGroup.add(lateGroup);

    const outskirts = planOutskirts(bounds, anchor, seed);
    const trees = createTreeBatch();
    buildPlots(districts, blocks);
    buildLots(parks, downtown, radius, rand, trees, lateGroup);
    buildCourtyards(pockets, rand, trees);
    const { lanes, lamps } = buildStreets([...streets, ...outskirts.streets]);
    buildRiver(outskirts, lamps, rand);
    buildHouses(outskirts.houses, trees, outskirts.trees, rand);
    trees.flush();
    const towers = buildBuildings(buildings, downtown, radius, rand);

    const beacons = buildRooftops(buildings, rand, lateGroup);
    const traffic = buildTraffic(lanes, rand, lateGroup);
    const sky = buildSkyTraffic(center, downtown, radius, bounds.maxHeight, outskirts.reach, rand);

    const labels = buildLabels(districts);

    city = {
      buildings,
      bounds,
      center,
      downtown,
      radius,
      labels,
      lateGroup,
      beacons: beacons || !!outskirts.bridge,
      traffic,
      sky,
      grid: buildCollisionGrid(buildings),
      ...towers,
    };

    fitShadowToCity(center, radius, bounds.maxHeight);
    controls.maxDistance = Math.max(radius * 3.2, 120);

    growStart = animate && !reducedMotion ? clock.getElapsedTime() + 0.15 : -100;
    labelRenderer.domElement.classList.remove('is-ready');
  }

  function addInstanced(geometry, material, matrices, { colors = null, castShadow = false, receiveShadow = false, parent = cityGroup } = {}) {
    if (!matrices.length) return null;
    const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    if (colors) colors.forEach((c, i) => mesh.setColorAt(i, c));
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.computeBoundingSphere();
    parent.add(mesh);
    return mesh;
  }

  const boxMatrix = (x, y, z, w, h, d) => new THREE.Matrix4().makeScale(w, h, d).setPosition(x, y, z);

  /** District slabs with a pale kerb, plus slightly raised neighbourhood blocks. */
  function buildPlots(districts, blocks) {
    addInstanced(
      unitBox(),
      kerbMaterial,
      districts.map((d) =>
        boxMatrix(
          d.x + d.width / 2,
          0,
          d.y + d.depth / 2,
          d.width + (SLAB_PAD + KERB_WIDTH) * 2,
          SLAB_HEIGHT * 0.75,
          d.depth + (SLAB_PAD + KERB_WIDTH) * 2
        )
      ),
      { receiveShadow: true }
    );
    addInstanced(
      unitBox(),
      blockMaterial,
      districts.map((d) =>
        boxMatrix(d.x + d.width / 2, 0, d.y + d.depth / 2, d.width + SLAB_PAD * 2, SLAB_HEIGHT, d.depth + SLAB_PAD * 2)
      ),
      { receiveShadow: true }
    );
    addInstanced(
      unitBox(),
      innerBlockMaterial,
      blocks.map((b) =>
        boxMatrix(
          b.x + b.width / 2,
          0,
          b.y + b.depth / 2,
          b.width + INNER_SLAB_PAD * 2,
          SLAB_HEIGHT + INNER_SLAB_RISE * b.level,
          b.depth + INNER_SLAB_PAD * 2
        )
      ),
      { receiveShadow: true }
    );
  }

  /** Collects trees from several builders into one pair of instanced meshes. */
  function createTreeBatch() {
    const trunks = [];
    const crowns = [];
    const colors = [];
    return {
      add(x, y, z, s, rand) {
        trunks.push(boxMatrix(x, y, z, s, 1.1 * s, s));
        crowns.push(
          new THREE.Matrix4().compose(
            new THREE.Vector3(x, y + 1.9 * s, z),
            tmpQuat.setFromAxisAngle(yAxis, rand() * Math.PI),
            new THREE.Vector3(1.05 * s, 1.3 * s, 1.05 * s)
          )
        );
        colors.push(new THREE.Color(TREE_COLORS[Math.floor(rand() * TREE_COLORS.length)]));
      },
      flush() {
        addInstanced(new THREE.CylinderGeometry(0.12, 0.17, 1, 5).translate(0, 0.5, 0), trunkMaterial, trunks, { castShadow: true });
        addInstanced(new THREE.IcosahedronGeometry(1, 0), crownMaterial, crowns, { colors, castShadow: true, receiveShadow: true });
      },
    };
  }

  /**
   * Leftover lots: one plaza with a fountain near downtown, some parking
   * lots, and parks with trees for the rest.
   */
  function buildLots(parks, downtown, radius, rand, trees, lateParent) {
    const inset = 0.8;
    const lots = parks
      .filter((p) => p.width > inset * 2 + 2 && p.depth > inset * 2 + 2)
      .map((p) => ({ ...p, dist: Math.hypot(p.x + p.width / 2 - downtown.x, p.y + p.depth / 2 - downtown.z) }))
      .sort((a, b) => a.dist - b.dist);

    let plazas = 0;
    for (const lot of lots) {
      const area = lot.width * lot.depth;
      const small = Math.min(lot.width, lot.depth);
      if (plazas < 1 && area >= 70 && small >= 8 && lot.dist < radius * 0.7) {
        lot.kind = 'plaza';
        plazas += 1;
      } else if (small >= 11 && area <= 1600 && rand() < 0.4) {
        lot.kind = 'parking';
      } else {
        lot.kind = 'park';
      }
    }

    const slab = (p) => boxMatrix(p.x + p.width / 2, 0, p.y + p.depth / 2, p.width - inset * 2, PARK_HEIGHT, p.depth - inset * 2);
    const byKind = (kind) => lots.filter((p) => p.kind === kind);
    addInstanced(unitBox(), parkMaterial, byKind('park').map(slab), { receiveShadow: true });
    addInstanced(unitBox(), plazaMaterial, byKind('plaza').map(slab), { receiveShadow: true });
    addInstanced(unitBox(), parkingMaterial, byKind('parking').map(slab), { receiveShadow: true });

    // Parks: a loose scatter of trees.
    const parkLots = byKind('park');
    const totalArea = parkLots.reduce((s, p) => s + p.width * p.depth, 0);
    const density = Math.min(1 / 15, MAX_TREES / Math.max(totalArea, 1));
    for (const p of parkLots) {
      const count = Math.round(p.width * p.depth * density);
      const margin = inset + 1.3;
      for (let i = 0; i < count; i++) {
        const x = p.x + margin + rand() * (p.width - margin * 2);
        const z = p.y + margin + rand() * (p.depth - margin * 2);
        trees.add(x, PARK_HEIGHT, z, 0.7 + rand() * 0.7, rand);
      }
    }

    // Plaza: paving, a ring of trees and a lit fountain in the middle.
    const basins = [];
    const pools = [];
    for (const p of byKind('plaza')) {
      const cx = p.x + p.width / 2;
      const cz = p.y + p.depth / 2;
      const r = THREE.MathUtils.clamp(Math.min(p.width, p.depth) * 0.16, 1.4, 4.5);
      basins.push(boxMatrix(cx, PARK_HEIGHT, cz, r, 0.45, r));
      pools.push(boxMatrix(cx, PARK_HEIGHT + 0.46, cz, r * 0.86, 1, r * 0.86));
      const margin = inset + 1.6;
      const spacing = 5.5;
      for (let x = p.x + margin; x <= p.x + p.width - margin; x += spacing) {
        trees.add(x, PARK_HEIGHT, p.y + margin, 0.75, rand);
        trees.add(x, PARK_HEIGHT, p.y + p.depth - margin, 0.75, rand);
      }
      for (let z = p.y + margin + spacing; z <= p.y + p.depth - margin - spacing * 0.5; z += spacing) {
        trees.add(p.x + margin, PARK_HEIGHT, z, 0.75, rand);
        trees.add(p.x + p.width - margin, PARK_HEIGHT, z, 0.75, rand);
      }
    }
    addInstanced(new THREE.CylinderGeometry(1, 1.08, 1, 24).translate(0, 0.5, 0), stoneMaterial, basins, { castShadow: true, receiveShadow: true });
    addInstanced(new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2), fountainMaterial, pools);

    // Parking: painted bays in rows either side of an aisle, most of them taken.
    const stripes = [];
    const parked = [];
    const parkedColors = [];
    const BAY = 2.6;
    const BAY_DEPTH = 5;
    const AISLE = 6;
    for (const p of byKind('parking')) {
      const alongX = p.width >= p.depth;
      const long = alongX ? p.width : p.depth;
      const short = alongX ? p.depth : p.width;
      const margin = inset + 1;
      const usableShort = short - margin * 2;
      const pair = BAY_DEPTH * 2 + AISLE;
      const pairs = Math.max(1, Math.floor((usableShort + AISLE) / (pair + AISLE)));
      const usedShort = pairs * pair + (pairs - 1) * AISLE;
      let c = margin + (usableShort - usedShort) / 2;
      const bays = Math.floor((long - margin * 2) / BAY);
      const start = (long - bays * BAY) / 2;
      const toWorld = (a, b) => (alongX ? [p.x + a, p.y + b] : [p.x + b, p.y + a]);

      for (let k = 0; k < pairs; k++) {
        for (const rowStart of [c, c + BAY_DEPTH + AISLE]) {
          for (let i = 0; i <= bays; i++) {
            const [x, z] = toWorld(start + i * BAY, rowStart + BAY_DEPTH / 2);
            stripes.push(alongX ? boxMatrix(x, PARK_HEIGHT + 0.01, z, 0.14, 1, BAY_DEPTH * 0.9) : boxMatrix(x, PARK_HEIGHT + 0.01, z, BAY_DEPTH * 0.9, 1, 0.14));
            if (i === bays || rand() > 0.68) continue;
            const [px, pz] = toWorld(start + (i + 0.5) * BAY, rowStart + BAY_DEPTH / 2);
            const heading = (alongX ? Math.PI / 2 : 0) + (rand() < 0.5 ? Math.PI : 0) + (rand() - 0.5) * 0.08;
            parked.push(new THREE.Matrix4().compose(new THREE.Vector3(px, PARK_HEIGHT, pz), new THREE.Quaternion().setFromAxisAngle(yAxis, heading), new THREE.Vector3(1, 1, 1)));
            parkedColors.push(new THREE.Color(CAR_COLORS[Math.floor(rand() * CAR_COLORS.length)]));
          }
        }
        c += pair + AISLE;
      }
    }
    addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), markingMaterial, stripes);
    addInstanced(carBodyGeometry(), carMaterial, parked, { colors: parkedColors, castShadow: true, parent: lateParent });
  }

  /**
   * The river along one side: water, stone embankments, reflections of the
   * lamps along the banks, and a suspension bridge across it.
   */
  function buildRiver({ river, bridge }, lampMatrices, rand) {
    if (!river) return;
    const { axis, samples } = river;
    const at = (across, along) => (axis === 'x' ? [across, along] : [along, across]);
    const size = (acrossSize, alongSize) => (axis === 'x' ? [acrossSize, alongSize] : [alongSize, acrossSize]);
    const a0 = samples[0].a;
    const step = samples[1].a - a0;
    const bankAt = (along) => {
      const f = THREE.MathUtils.clamp((along - a0) / step, 0, samples.length - 1.001);
      const i = Math.floor(f);
      const t = f - i;
      const s0 = samples[i];
      const s1 = samples[i + 1];
      const n = s0.near + (s1.near - s0.near) * t;
      const fa = s0.far + (s1.far - s0.far) * t;
      return { lo: Math.min(n, fa), hi: Math.max(n, fa) };
    };

    // Water: a ribbon between the two winding banks.
    const positions = [];
    const index = [];
    samples.forEach((smp, i) => {
      const [x1, z1] = at(smp.near, smp.a);
      const [x2, z2] = at(smp.far, smp.a);
      positions.push(x1, WATER_LEVEL, z1, x2, WATER_LEVEL, z2);
      if (i > 0) {
        const k = i * 2;
        index.push(k - 2, k - 1, k, k - 1, k + 1, k);
      }
    });
    const waterGeometry = new THREE.BufferGeometry();
    waterGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    waterGeometry.setIndex(index);
    const water = new THREE.Mesh(waterGeometry, waterMaterial);
    water.frustumCulled = false;
    cityGroup.add(water);

    // Low stone embankment walls following each bank.
    for (const key of ['near', 'far']) {
      const wall = [];
      const wallIndex = [];
      samples.forEach((smp, i) => {
        const c = smp[key];
        for (const [off, y] of [[-0.6, 0], [-0.6, 0.55], [0.6, 0.55], [0.6, 0]]) {
          const [x, z] = at(c + off, smp.a);
          wall.push(x, y, z);
        }
        if (i > 0) {
          const k = i * 4;
          for (let q = 0; q < 3; q++) wallIndex.push(k - 4 + q, k - 3 + q, k + q, k - 3 + q, k + 1 + q, k + q);
        }
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(wall, 3));
      geometry.setIndex(wallIndex);
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, wallMaterial);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      cityGroup.add(mesh);
    }

    // Lights near the water smear into long reflections across it.
    const streaks = [];
    const p = new THREE.Vector3();
    for (const m of lampMatrices) {
      p.setFromMatrixPosition(m);
      const across = axis === 'x' ? p.x : p.z;
      const along = axis === 'x' ? p.z : p.x;
      const { lo, hi } = bankAt(along);
      const overWater = across > lo && across < hi;
      const fromBank = Math.min(Math.abs(across - lo), Math.abs(across - hi));
      if (!overWater && fromBank > 16) continue;
      const len = 7 + rand() * 6;
      const c = overWater ? across : across < lo ? lo + len / 2 + 0.6 : hi - len / 2 - 0.6;
      const [x, z] = at(c, along + (rand() - 0.5) * 0.6);
      const [w, d] = size(len, 1.1 + rand() * 0.5);
      streaks.push(boxMatrix(x, WATER_LEVEL + 0.02, z, w, 1, d));
    }
    addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), reflectionMaterial, streaks);

    if (!bridge) return;
    const lo = bridge.waterFrom;
    const hi = bridge.waterTo;
    const width = hi - lo;
    const alongCentre = axis === 'x' ? (bridge.z1 + bridge.z2) / 2 : (bridge.x1 + bridge.x2) / 2;

    // Deck and railings run the whole way from the ring road to the far bank.
    const horizontal = axis === 'x';
    const bx = (bridge.x1 + bridge.x2) / 2;
    const bz = (bridge.z1 + bridge.z2) / 2;
    const span = horizontal ? bridge.x2 - bridge.x1 : bridge.z2 - bridge.z1;
    const deckBox = (offset, w, y, h) =>
      horizontal ? boxMatrix(bx, y, bz + offset, span, h, w) : boxMatrix(bx + offset, y, bz, w, h, span);
    const deck = [deckBox(0, bridge.width, bridge.deck - 0.6, 0.6)];
    const rails = [deckBox(bridge.width / 2 - 0.15, 0.3, bridge.deck, 0.7), deckBox(-bridge.width / 2 + 0.15, 0.3, bridge.deck, 0.7)];
    addInstanced(unitBox(), bridgeMaterial, deck, { castShadow: true, receiveShadow: true });
    addInstanced(unitBox(), stoneMaterial, rails, { castShadow: true });

    // Piers under the deck, and two towers carrying the suspension cables.
    const pierCount = Math.max(2, Math.round(width / 16));
    const piers = [];
    for (let i = 1; i < pierCount; i++) {
      const c = lo + (width * i) / pierCount;
      const [x, z] = at(c, alongCentre);
      piers.push(horizontal ? boxMatrix(x, 0, z, 1.6, bridge.deck, bridge.width * 0.7) : boxMatrix(x, 0, z, bridge.width * 0.7, bridge.deck, 1.6));
    }
    const towerHeight = THREE.MathUtils.clamp(width * 0.32, 12, 30);
    const towerAt = [lo + width * 0.22, hi - width * 0.22];
    const towers = [];
    const tops = [];
    for (const c of towerAt) {
      for (const side of [-1, 1]) {
        const off = side * (bridge.width / 2 + 0.4);
        const [x, z] = horizontal ? [c, bz + off] : [bx + off, c];
        towers.push(boxMatrix(x, 0, z, 0.9, towerHeight, 0.9));
        tops.push(new THREE.Vector3(x, towerHeight, z));
      }
      const [x, z] = at(c, alongCentre);
      towers.push(horizontal ? boxMatrix(x, towerHeight - 2.2, z, 0.8, 0.8, bridge.width + 1.6) : boxMatrix(x, towerHeight - 2.2, z, bridge.width + 1.6, 0.8, 0.8));
    }
    addInstanced(unitBox(), bridgeMaterial, piers, { castShadow: true });
    addInstanced(unitBox(), bridgeMaterial, towers, { castShadow: true, receiveShadow: true });
    addInstanced(new THREE.SphereGeometry(0.3, 8, 6), beaconMaterial, tops.map((t) => new THREE.Matrix4().makeTranslation(t.x, t.y + 0.3, t.z)));

    // Cables: a sagging main cable over each side, plus vertical hangers.
    const points = [];
    const cableAt = (c, side) => {
      const off = side * (bridge.width / 2 + 0.4);
      return horizontal ? [c, bz + off] : [bx + off, c];
    };
    for (const side of [-1, 1]) {
      const anchors = [lo - 6, towerAt[0], towerAt[1], hi + 6];
      const heights = [bridge.deck + 0.6, towerHeight, towerHeight, bridge.deck + 0.6];
      for (let s = 0; s < 3; s++) {
        const steps = 14;
        for (let i = 0; i < steps; i++) {
          const curve = (k) => {
            const t = k / steps;
            const c = THREE.MathUtils.lerp(anchors[s], anchors[s + 1], t);
            const straight = THREE.MathUtils.lerp(heights[s], heights[s + 1], t);
            const sag = (s === 1 ? 0.72 : 0.25) * (towerHeight - bridge.deck) * 4 * t * (1 - t);
            const y = Math.max(bridge.deck + 0.8, straight - sag);
            const [x, z] = cableAt(c, side);
            return new THREE.Vector3(x, y, z);
          };
          const a = curve(i);
          const b = curve(i + 1);
          points.push(a, b);
          if (i > 0) points.push(a, new THREE.Vector3(a.x, bridge.deck + 0.5, a.z));
        }
      }
    }
    const cables = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), cableMaterial);
    cityGroup.add(cables);
  }

  /** Gaps inside districts become small raised gardens with a few trees. */
  function buildCourtyards(pockets, rand, trees) {
    const inset = 0.35;
    const lots = pockets.filter((p) => p.width > inset * 2 + 1.5 && p.depth > inset * 2 + 1.5);
    const top = (p) => SLAB_HEIGHT + INNER_SLAB_RISE * (p.level + 1) + 0.06;
    addInstanced(
      unitBox(),
      parkMaterial,
      lots.map((p) => boxMatrix(p.x + p.width / 2, 0, p.y + p.depth / 2, p.width - inset * 2, top(p), p.depth - inset * 2)),
      { receiveShadow: true }
    );
    for (const p of lots) {
      const count = Math.min(40, Math.max(1, Math.round((p.width * p.depth) / 12)));
      const margin = inset + 0.9;
      for (let i = 0; i < count; i++) {
        const x = p.x + margin + rand() * Math.max(0, p.width - margin * 2);
        const z = p.y + margin + rand() * Math.max(0, p.depth - margin * 2);
        trees.add(x, top(p), z, 0.55 + rand() * 0.45, rand);
      }
    }
  }

  /** Low-rise suburbs: houses with pitched roofs and the odd lit window. */
  function buildHouses(houses, trees, outskirtsTrees, rand) {
    for (const t of outskirtsTrees) trees.add(t.x, 0, t.z, t.s, rand);
    if (!houses.length) return;

    const walls = [];
    const wallColors = [];
    const roofs = [];
    const roofColors = [];
    const windows = [];
    const quarter = new THREE.Quaternion().setFromAxisAngle(yAxis, Math.PI / 2);
    const none = new THREE.Quaternion();
    for (const h of houses) {
      const w = h.turn ? h.d : h.w;
      const d = h.turn ? h.w : h.d;
      walls.push(boxMatrix(h.x, 0, h.z, w, h.h, d));
      wallColors.push(new THREE.Color(HOUSE_COLORS[Math.floor(h.tone * HOUSE_COLORS.length)]));
      if (!h.flat) {
        // Prism geometry has its ridge along z, 1.5 tall and ~1.73 wide.
        const roofH = Math.min(h.w, h.d) * 0.32;
        roofs.push(
          new THREE.Matrix4().compose(
            new THREE.Vector3(h.x, h.h, h.z),
            h.turn ? quarter : none,
            new THREE.Vector3((h.w * 1.08) / 1.732, roofH / 1.5, h.d * 1.06)
          )
        );
        roofColors.push(new THREE.Color(ROOF_COLORS[Math.floor(rand() * ROOF_COLORS.length)]));
      }
      const count = h.flat ? 2 + Math.floor(rand() * 4) : h.lit;
      for (let i = 0; i < count; i++) {
        const face = Math.floor(rand() * 4);
        const y = h.flat ? 0.8 + rand() * (h.h - 1.6) : h.h * (0.35 + rand() * 0.25);
        const slide = (rand() - 0.5) * 0.6;
        let x = h.x;
        let z = h.z;
        let ww = 0.55;
        let wd = 0.55;
        if (face < 2) {
          z += (face === 0 ? 1 : -1) * (d / 2 + 0.02);
          x += slide * w;
          wd = 0.06;
        } else {
          x += (face === 2 ? 1 : -1) * (w / 2 + 0.02);
          z += slide * d;
          ww = 0.06;
        }
        windows.push(boxMatrix(x, y, z, ww, 0.5, wd));
      }
    }
    addInstanced(unitBox(), houseMaterial, walls, { colors: wallColors });
    addInstanced(
      new THREE.CylinderGeometry(1, 1, 1, 3).rotateX(-Math.PI / 2).translate(0, 0.5, 0),
      roofMaterial,
      roofs,
      { colors: roofColors }
    );
    addInstanced(unitBox(), houseWindowMaterial, windows);
  }

  /**
   * Life overhead: a couple of planes crossing high up (just their navigation
   * lights), and a helicopter circling downtown with a searchlight.
   */
  function buildSkyTraffic(center, downtown, radius, maxHeight, reach, rand) {
    const group = new THREE.Group();
    cityGroup.add(group);

    const planeCount = 2;
    const lightCount = planeCount * 3 + 2;
    const positions = new Float32Array(lightCount * 3);
    const colors = new Float32Array(lightCount * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
    const points = new THREE.Points(geometry, navLightMaterial);
    points.frustumCulled = false;
    group.add(points);

    const travel = (radius + reach) * 3;
    const planes = [];
    const launch = (plane, first) => {
      const angle = rand() * Math.PI * 2;
      plane.dir = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      const side = new THREE.Vector3(-plane.dir.z, 0, plane.dir.x).multiplyScalar((rand() - 0.5) * radius * 1.2);
      plane.from = center.clone().add(side).addScaledVector(plane.dir, -travel / 2);
      plane.from.y = plane.altitude;
      plane.t = first ? rand() * travel : 0;
    };
    for (let i = 0; i < planeCount; i++) {
      const plane = { altitude: maxHeight * 1.6 + radius * 0.35 + 40 + i * 18, speed: 26 + rand() * 10, phase: rand() * 2 };
      launch(plane, true);
      planes.push(plane);
    }

    // Helicopter: a small dark body, a blinking light, a searchlight cone and
    // the bright pool it throws on the ground.
    const orbit = THREE.MathUtils.clamp(radius * 0.32, 30, 160);
    const heliAltitude = maxHeight + 24;
    const heli = new THREE.Mesh(
      mergeGeometries([
        new THREE.BoxGeometry(2.4, 1.1, 1.2),
        new THREE.BoxGeometry(2.6, 0.3, 0.3).translate(-2.2, 0.2, 0),
        new THREE.BoxGeometry(5, 0.05, 0.3).translate(0, 0.75, 0),
      ]),
      heliMaterial
    );
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 1, 1, 28, 1, true).translate(0, -0.5, 0), searchlightMaterial);
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), searchPoolMaterial);
    group.add(heli, cone, pool);
    const heliState = { angle: rand() * Math.PI * 2, speed: 11 / orbit };

    // Soft clouds drifting over the outskirts (kept off the city itself so
    // they never veil it from the default view).
    const cloudAltitude = maxHeight * 1.3 + radius * 0.25 + 40;
    const cloudInner = radius * 1.05 + 20;
    const cloudOuter = radius + reach * 1.6 + 60;
    const clouds = [];
    const cloudGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const placeCloud = (cloud) => {
      cloud.userData.angle = rand() * Math.PI * 2;
      cloud.userData.dist = cloudInner + rand() * (cloudOuter - cloudInner);
      cloud.position.y = cloudAltitude + (rand() - 0.5) * 30;
      const size = THREE.MathUtils.clamp(radius * 0.5, 50, 180) * (0.7 + rand() * 0.7);
      cloud.scale.set(size * (1.3 + rand() * 0.6), 1, size);
      cloud.rotation.y = rand() * Math.PI;
    };
    for (let i = 0; i < 12; i++) {
      const cloud = new THREE.Mesh(cloudGeometry, cloudMaterial);
      placeCloud(cloud);
      cloud.renderOrder = 2;
      group.add(cloud);
      clouds.push(cloud);
    }

    const white = new THREE.Color('#ffffff').multiplyScalar(3);
    const red = new THREE.Color('#ff3030').multiplyScalar(2.4);
    const green = new THREE.Color('#38ff7a').multiplyScalar(2.2);
    const off = new THREE.Color(0, 0, 0);
    const setLight = (i, pos, color) => {
      pos.toArray(positions, i * 3);
      color.toArray(colors, i * 3);
    };
    const pos = new THREE.Vector3();
    const wing = new THREE.Vector3();
    const target = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    function update(now, delta) {
      planes.forEach((plane, i) => {
        plane.t += plane.speed * delta;
        if (plane.t > travel) launch(plane, false);
        pos.copy(plane.from).addScaledVector(plane.dir, plane.t);
        wing.set(-plane.dir.z, 0, plane.dir.x).multiplyScalar(1.8);
        const strobe = (now + plane.phase) % 1.3 < 0.08;
        setLight(i * 3, pos, strobe ? white : off);
        setLight(i * 3 + 1, pos.clone().sub(wing), red);
        setLight(i * 3 + 2, pos.clone().add(wing), green);
      });

      heliState.angle += heliState.speed * delta;
      const a = heliState.angle;
      pos.set(downtown.x + Math.cos(a) * orbit, heliAltitude + Math.sin(now * 0.5) * 1.5, downtown.z + Math.sin(a) * orbit);
      heli.position.copy(pos);
      heli.rotation.set(0, -a - Math.PI / 2, 0.06); // nose along the direction of travel
      setLight(planeCount * 3, pos.clone().add(new THREE.Vector3(0, -0.7, 0)), (now * 1.25) % 1 < 0.12 ? red : off);
      setLight(planeCount * 3 + 1, pos.clone().add(new THREE.Vector3(0, 0.8, 0)), off);

      // The searchlight sweeps ahead of the helicopter, inside its circle.
      const sweep = a + 0.7 + Math.sin(now * 0.37) * 0.35;
      target.set(downtown.x + Math.cos(sweep) * orbit * 0.55, 0, downtown.z + Math.sin(sweep) * orbit * 0.55);
      const beam = target.clone().sub(pos);
      const beamLength = beam.length();
      const spread = beamLength * 0.16;
      cone.position.copy(pos);
      cone.quaternion.setFromUnitVectors(up, beam.normalize().negate());
      cone.scale.set(spread, beamLength, spread);
      pool.position.set(target.x, 0.12, target.z);
      pool.scale.set(spread * 2.6, 1, spread * 2.6);

      geometry.attributes.position.needsUpdate = true;
      geometry.attributes.color.needsUpdate = true;

      // Clouds circle slowly around the city, so they never cross it.
      for (const cloud of clouds) {
        const { dist } = cloud.userData;
        cloud.userData.angle += (2.5 / dist) * delta;
        cloud.position.x = center.x + Math.cos(cloud.userData.angle) * dist;
        cloud.position.z = center.z + Math.sin(cloud.userData.angle) * dist;
      }
    }
    update(0, 0);
    return { update };
  }

  /**
   * Lane markings and street lamps down every street. A street may carry
   * options: `lamps` (spacing, 0 for none), `dashes`, `cars` (whether traffic
   * uses it) and `elev` (road height, for the bridge). Returns drivable lanes
   * and the lamp positions.
   */
  function buildStreets(streets) {
    const half = DISTRICT_GAP / 2;
    const dashes = [];
    const lamps = [];
    const lanes = [];
    const trim = half + 1;
    const lampOffset = half - 1.9;

    for (const [x1, z1, x2, z2, opts = {}] of streets) {
      const { lamps: lampSpacing = LAMP_SPACING, dashes: withDashes = true, cars = true, elev = 0 } = opts;
      const horizontal = Math.abs(z1 - z2) < 1e-6;
      const length = horizontal ? x2 - x1 : z2 - z1;
      if (cars && length > DISTRICT_GAP) lanes.push({ x1, z1, horizontal, length, elev });

      const usable = length - trim * 2;
      if (usable <= DASH_LENGTH) continue;

      if (withDashes) {
        const step = DASH_LENGTH + DASH_GAP;
        const count = Math.floor((usable + DASH_GAP) / step);
        const startOffset = trim + (usable - (count * step - DASH_GAP)) / 2;
        for (let i = 0; i < count; i++) {
          const t = startOffset + i * step + DASH_LENGTH / 2;
          dashes.push(
            horizontal
              ? boxMatrix(x1 + t, elev + 0.02, z1, DASH_LENGTH, 1, DASH_WIDTH)
              : boxMatrix(x1, elev + 0.02, z1 + t, DASH_WIDTH, 1, DASH_LENGTH)
          );
        }
      }

      if (!lampSpacing) continue;
      const lampCount = Math.max(1, Math.floor(usable / lampSpacing));
      for (let i = 0; i <= lampCount; i++) {
        const t = trim + (usable * i) / lampCount;
        // Alternate sides so the street reads as lit on both kerbs.
        const side = i % 2 === 0 ? 1 : -1;
        const [lx, lz] = horizontal ? [x1 + t, z1 + lampOffset * side] : [x1 + lampOffset * side, z1 + t];
        lamps.push(new THREE.Matrix4().makeTranslation(lx, elev, lz));
      }
    }

    addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), markingMaterial, dashes);
    addInstanced(new THREE.CylinderGeometry(0.08, 0.12, 2.8, 6).translate(0, 1.4, 0), poleMaterial, lamps, { castShadow: true });
    addInstanced(new THREE.SphereGeometry(0.3, 10, 8).translate(0, 2.9, 0), lampMaterial, lamps);
    addInstanced(new THREE.PlaneGeometry(9, 9).rotateX(-Math.PI / 2).translate(0, 0.03, 0), poolMaterial, lamps);
    return { lanes, lamps };
  }

  /**
   * One instance per tower tier (stepped towers have 2 or 3), all in a single
   * InstancedMesh. `instBuilding` maps an instance back to its building and
   * `buildingInst` gives each building's [first instance, count].
   */
  function buildBuildings(buildings, downtown, radius, rand) {
    const tierCount = buildings.reduce((n, b) => n + (b.tiers ? b.tiers.length : 1), 0);
    const geometry = unitBox();
    const delays = new Float32Array(tierCount);
    const seeds = new Float32Array(tierCount);
    const tierAttr = new Float32Array(tierCount * 2);
    const dims = new Float32Array(tierCount);
    const baseColors = new Float32Array(buildings.length * 3);
    const instBuilding = new Int32Array(tierCount);
    const buildingInst = new Int32Array(buildings.length * 2);

    const mesh = new THREE.InstancedMesh(geometry, buildingMaterial, tierCount);
    mesh.customDepthMaterial = buildingDepthMaterial;

    // The skyline rises from downtown outwards.
    let maxDist = 1;
    for (const b of buildings) maxDist = Math.max(maxDist, Math.hypot(b.x - downtown.x, b.y - downtown.z));
    const spread = Math.min(1.7, 0.7 + buildings.length / 2500);

    const langColors = {};
    for (const [key, lang] of Object.entries(LANGUAGES)) langColors[key] = new THREE.Color(lang.color);

    let k = 0;
    buildings.forEach((b, i) => {
      const cx = b.x + b.width / 2;
      const cz = b.y + b.depth / 2;
      const delay = (Math.hypot(cx - downtown.x, cz - downtown.z) / maxDist) * spread + rand() * 0.3;
      const seed = Math.floor(rand() * 97); // integer: rounded again in the shader

      tmpColor.copy(langColors[b.lang] || langColors.other);
      tmpColor.offsetHSL(0, 0, (rand() - 0.5) * 0.05);
      tmpColor.toArray(baseColors, i * 3);

      const tiers = b.tiers || [[0, 1, 1]];
      buildingInst[i * 2] = k;
      buildingInst[i * 2 + 1] = tiers.length;
      for (const [start, len, scale] of tiers) {
        tmpMatrix.makeScale(b.width * scale, b.height * len, b.depth * scale);
        tmpMatrix.setPosition(cx, SLAB_HEIGHT + b.height * start, cz);
        mesh.setMatrixAt(k, tmpMatrix);
        mesh.setColorAt(k, tmpColor);
        delays[k] = delay;
        seeds[k] = seed;
        tierAttr[k * 2] = start;
        tierAttr[k * 2 + 1] = len;
        instBuilding[k] = i;
        k += 1;
      }
    });

    geometry.setAttribute('aDelay', new THREE.InstancedBufferAttribute(delays, 1));
    geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    geometry.setAttribute('aTier', new THREE.InstancedBufferAttribute(tierAttr, 2));
    const dimAttr = new THREE.InstancedBufferAttribute(dims, 1);
    dimAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aDim', dimAttr);

    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    cityGroup.add(mesh);

    return { mesh, baseColors, dims, instBuilding, buildingInst, growSpread: spread };
  }

  /** Water tanks, AC units, and antennas with aircraft beacons on the tallest. */
  function buildRooftops(buildings, rand, parent) {
    const tanks = [];
    const boxes = [];
    const antennas = [];
    const beacons = [];

    const byHeight = buildings.map((b, i) => i).sort((a, b) => buildings[b].height - buildings[a].height);
    const antennaCount = Math.max(1, Math.round(buildings.length * 0.03));
    const withAntenna = new Set(byHeight.slice(0, antennaCount).filter((i) => buildings[i].height > 9));

    buildings.forEach((b, i) => {
      if (b.height < 2.5) return;
      const top = b.tiers ? b.tiers[b.tiers.length - 1][2] : 1;
      const rw = b.width * top;
      const rd = b.depth * top;
      const cx = b.x + b.width / 2;
      const cz = b.y + b.depth / 2;
      const roof = SLAB_HEIGHT + b.height;

      if (withAntenna.has(i)) {
        const h = Math.min(9, 2 + b.height * 0.16);
        antennas.push(boxMatrix(cx, roof, cz, 1, h, 1));
        beacons.push(boxMatrix(cx, roof + h, cz, 1, 1, 1));
        return;
      }
      if (rw < 2 || rd < 2) return;

      const place = (w, d) => [cx + (rand() - 0.5) * (rw - w - 0.5), cz + (rand() - 0.5) * (rd - d - 0.5)];
      if (rand() < 0.26) {
        const r = Math.min(rw, rd) * (0.1 + rand() * 0.05);
        const [x, z] = place(r * 2, r * 2);
        tanks.push(boxMatrix(x, roof, z, r, r * 2.4, r));
      }
      const units = Math.floor(rand() * 3);
      for (let u = 0; u < units; u++) {
        const w = 0.45 + rand() * 0.45;
        const d = 0.4 + rand() * 0.4;
        const [x, z] = place(w, d);
        boxes.push(boxMatrix(x, roof, z, w, 0.3 + rand() * 0.2, d));
      }
    });

    const tankColor = new THREE.Color('#4b4038');
    const boxColor = new THREE.Color('#4a5160');
    addInstanced(new THREE.CylinderGeometry(1, 1, 1, 10).translate(0, 0.5, 0), propMaterial, tanks, {
      colors: tanks.map(() => tankColor),
      castShadow: true,
      parent,
    });
    addInstanced(unitBox(), propMaterial, boxes, { colors: boxes.map(() => boxColor), castShadow: true, parent });
    addInstanced(new THREE.CylinderGeometry(0.05, 0.09, 1, 5).translate(0, 0.5, 0), antennaMaterial, antennas, { parent });
    addInstanced(new THREE.SphereGeometry(0.2, 8, 6), beaconMaterial, beacons, { parent });
    return beacons.length > 0;
  }

  /** Cars on the right-hand side of each street, with head- and taillights. */
  function buildTraffic(lanes, rand, parent) {
    const total = lanes.reduce((s, l) => s + l.length, 0);
    const count = Math.min(MAX_CARS, Math.round(total / 22));
    if (!count) return null;

    const cars = [];
    for (let i = 0; i < count; i++) {
      // Pick a street weighted by length.
      let r = rand() * total;
      let lane = lanes[0];
      for (const l of lanes) {
        r -= l.length;
        if (r <= 0) {
          lane = l;
          break;
        }
      }
      cars.push({ lane, dir: rand() < 0.5 ? 1 : -1, speed: 6 + rand() * 7, t: rand() * lane.length });
    }

    const body = carBodyGeometry();
    const head = new THREE.BoxGeometry(0.06, 0.14, 0.82).translate(1.02, 0.5, 0);
    const tail = new THREE.BoxGeometry(0.06, 0.14, 0.82).translate(-1.02, 0.5, 0);
    const blank = cars.map(() => new THREE.Matrix4());
    const colors = cars.map(() => new THREE.Color(CAR_COLORS[Math.floor(rand() * CAR_COLORS.length)]));

    const meshes = [
      addInstanced(body, carMaterial, blank, { colors, castShadow: true, parent }),
      addInstanced(head, headlightMaterial, blank, { parent }),
      addInstanced(tail, taillightMaterial, blank, { parent }),
    ];
    for (const m of meshes) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; // cars move, so the cached bounds would go stale
    }

    const traffic = { cars, meshes };
    updateTraffic(traffic, 0);
    return traffic;
  }

  function updateTraffic(traffic, delta) {
    const fade = DISTRICT_GAP / 2;
    traffic.cars.forEach((car, i) => {
      const { lane } = car;
      car.t = (car.t + car.speed * delta) % lane.length;
      const along = car.dir > 0 ? car.t : lane.length - car.t;

      // Drive on the right of the direction of travel; shrink away at the
      // ends of the street so cars don't pop in the middle of intersections.
      let x;
      let z;
      let heading;
      const y = lane.elev;
      if (lane.horizontal) {
        x = lane.x1 + along;
        z = lane.z1 + LANE_OFFSET * car.dir;
        heading = car.dir > 0 ? 0 : Math.PI;
      } else {
        x = lane.x1 - LANE_OFFSET * car.dir;
        z = lane.z1 + along;
        heading = car.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
      }
      const edge = Math.min(car.t, lane.length - car.t);
      const s = smooth(THREE.MathUtils.clamp((edge - fade) / 3, 0, 1));

      tmpMatrix.compose(tmpVec.set(x, y, z), tmpQuat.setFromAxisAngle(yAxis, heading), tmpScale.set(s, s, s));
      for (const m of traffic.meshes) m.setMatrixAt(i, tmpMatrix);
    });
    for (const m of traffic.meshes) m.instanceMatrix.needsUpdate = true;
  }

  function buildLabels(districts) {
    const ranked = districts
      .map((d, index) => ({ d, index }))
      .sort((a, b) => b.d.fileCount - a.d.fileCount)
      .slice(0, LABEL_LIMIT);

    return ranked.map(({ d }, priority) => {
      const el = document.createElement('div');
      el.className = 'district-label';
      const name = document.createElement('span');
      name.className = 'district-label__name';
      name.textContent = d.name;
      const count = document.createElement('span');
      count.className = 'district-label__count';
      count.textContent = d.fileCount === 1 ? '1 file' : `${d.fileCount.toLocaleString('en-US')} files`;
      el.append(name, count);

      const obj = new CSS2DObject(el);
      obj.position.set(d.x + d.width / 2, SLAB_HEIGHT + d.maxHeight + 2.5, d.y + d.depth / 2);
      obj.center.set(0.5, 1);
      scene.add(obj);
      return { obj, el, priority, w: 0, h: 0 };
    });
  }

  function fitShadowToCity(center, radius, maxHeight) {
    const dir = new THREE.Vector3(0.55, 1.0, -0.35).normalize();
    const distance = radius * 2 + maxHeight * 2 + 60;
    moon.position.copy(center).addScaledVector(dir, distance);
    moon.target.position.copy(center);
    cityGlow.target.position.copy(center);
    cityGlow.position.copy(center).add(new THREE.Vector3(-1, 0.25, 1));

    const extent = radius * 1.05 + 4;
    const cam = moon.shadow.camera;
    cam.left = -extent;
    cam.right = extent;
    cam.top = extent;
    cam.bottom = -extent;
    cam.near = 1;
    cam.far = distance + radius * 2 + maxHeight + 60;
    cam.updateProjectionMatrix();

    const maxTexture = renderer.capabilities.maxTextureSize || 4096;
    const size = Math.min(extent > 220 ? 4096 : 2048, maxTexture);
    if (moon.shadow.mapSize.x !== size) {
      moon.shadow.mapSize.set(size, size);
      moon.shadow.map?.dispose();
      moon.shadow.map = null;
    }

    // Scale bias with the size of one shadow-map texel: removes acne on big
    // cities without detaching shadows (peter-panning) on small ones.
    const texel = (extent * 2) / size;
    moon.shadow.bias = -0.0003;
    moon.shadow.normalBias = texel * 1.25;
  }

  // --- Camera ---------------------------------------------------------------------

  function currentView() {
    const s = new THREE.Spherical().setFromVector3(tmpVec.copy(camera.position).sub(controls.target));
    return { target: controls.target.clone(), radius: s.radius, polar: s.phi, azimuth: s.theta };
  }

  function cityView() {
    const { bounds, center, downtown, radius } = city;
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    const fitFov = Math.min(vFov, hFov);
    const sphere = Math.hypot(radius, bounds.maxHeight * 0.5);
    // The bounding sphere is generous for a flat city, so tighten it on wide
    // screens; portrait screens need the full sphere or the edges get cut.
    const tightness = camera.aspect >= 1 ? 0.78 : 0.88;
    const distance = (sphere / Math.sin(fitFov / 2)) * tightness;

    // Look across the city towards downtown, so the skyline builds up into
    // the distance instead of the tallest towers blocking the view.
    let azimuth = Math.PI / 4;
    const away = tmpVec.set(center.x - downtown.x, 0, center.z - downtown.z);
    if (away.length() > radius * 0.15) azimuth = Math.atan2(away.x, away.z) + 0.4;

    return {
      target: new THREE.Vector3(
        THREE.MathUtils.lerp(center.x, downtown.x, 0.2),
        bounds.maxHeight * 0.12,
        THREE.MathUtils.lerp(center.z, downtown.z, 0.2)
      ),
      // Narrow portrait screens need to stand further back than the usual
      // zoom-out limit allows, so lift the limit rather than crop the city.
      radius: (controls.maxDistance = Math.max(controls.maxDistance, distance * 1.25), distance),
      polar: THREE.MathUtils.degToRad(54),
      azimuth,
    };
  }

  function buildingView(index) {
    const b = city.buildings[index];
    const now = currentView();
    const size = Math.max(b.height, b.width * 2.5);
    return {
      target: new THREE.Vector3(b.x + b.width / 2, SLAB_HEIGHT + b.height * 0.5, b.y + b.depth / 2),
      radius: THREE.MathUtils.clamp(size * 1.7 + 14, 20, 260),
      polar: THREE.MathUtils.clamp(now.polar, THREE.MathUtils.degToRad(45), THREE.MathUtils.degToRad(66)),
      azimuth: now.azimuth,
    };
  }

  function applyView(view) {
    controls.target.copy(view.target);
    const offset = new THREE.Vector3().setFromSpherical(new THREE.Spherical(view.radius, view.polar, view.azimuth));
    camera.position.copy(view.target).add(offset);
    camera.lookAt(view.target);
  }

  function flyTo(view, duration = FLIGHT_DURATION) {
    if (reducedMotion || duration <= 0) {
      flight = null;
      applyView(view);
      controls.update();
      return;
    }
    flight = { from: currentView(), to: view, start: clock.getElapsedTime(), duration };
  }

  function stepFlight(now) {
    const t = Math.min(1, (now - flight.start) / flight.duration);
    const e = easeInOutCubic(t);
    const { from, to } = flight;
    let dAz = (to.azimuth - from.azimuth) % (Math.PI * 2);
    if (dAz > Math.PI) dAz -= Math.PI * 2;
    if (dAz < -Math.PI) dAz += Math.PI * 2;
    applyView({
      target: from.target.clone().lerp(to.target, e),
      // Interpolate distance in log space so zooms feel even-paced.
      radius: Math.exp(THREE.MathUtils.lerp(Math.log(from.radius), Math.log(to.radius), e)),
      polar: THREE.MathUtils.lerp(from.polar, to.polar, e),
      azimuth: from.azimuth + dAz * e,
    });
    if (t >= 1) flight = null;
  }

  // Buckets buildings into a coarse grid so the camera can cheaply check the
  // few buildings around it each frame.
  function buildCollisionGrid(buildings) {
    const grid = new Map();
    buildings.forEach((b, i) => {
      const x0 = Math.floor((b.x - 1) / COLLISION_CELL);
      const x1 = Math.floor((b.x + b.width + 1) / COLLISION_CELL);
      const z0 = Math.floor((b.y - 1) / COLLISION_CELL);
      const z1 = Math.floor((b.y + b.depth + 1) / COLLISION_CELL);
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const key = `${x},${z}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(i);
        }
      }
    });
    return grid;
  }

  /** Lifts the camera over any building it would otherwise pass through. */
  function resolveCameraCollision() {
    if (!city) return;
    const p = camera.position;
    const list = city.grid.get(`${Math.floor(p.x / COLLISION_CELL)},${Math.floor(p.z / COLLISION_CELL)}`);
    if (!list) return;
    const margin = 0.9;
    for (const i of list) {
      const b = city.buildings[i];
      const top = SLAB_HEIGHT + b.height + 1.2;
      if (p.y < top && p.x > b.x - margin && p.x < b.x + b.width + margin && p.z > b.y - margin && p.z < b.y + b.depth + margin) {
        p.y = top;
      }
    }
  }

  /** Keeps the orbit target over the city so panning can't lose it. */
  function clampTarget() {
    if (!city) return;
    const { bounds } = city;
    const margin = DISTRICT_GAP * 2;
    const t = controls.target;
    const cx = THREE.MathUtils.clamp(t.x, bounds.minX - margin, bounds.maxX + margin);
    const cy = THREE.MathUtils.clamp(t.y, 0, bounds.maxHeight + SLAB_HEIGHT);
    const cz = THREE.MathUtils.clamp(t.z, bounds.minZ - margin, bounds.maxZ + margin);
    if (cx !== t.x || cy !== t.y || cz !== t.z) {
      tmpVec.set(cx - t.x, cy - t.y, cz - t.z);
      t.add(tmpVec);
      camera.position.add(tmpVec);
    }
    // Belt and braces: never let the camera itself dip below street level.
    if (camera.position.y < 1.5) camera.position.y = 1.5;
  }

  /** Near/far planes and fog follow zoom level, so depth precision stays high. */
  function updateDepthAndFog() {
    const distance = camera.position.distanceTo(controls.target);
    const radius = city ? city.radius : 200;
    const near = THREE.MathUtils.clamp(distance / 250, 0.05, 10);
    const far = distance * 4 + radius * 8 + 500;
    if (Math.abs(camera.near - near) > near * 0.05 || Math.abs(camera.far - far) > far * 0.05) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
    scene.fog.near = distance * 0.6 + radius * 0.5;
    scene.fog.far = distance * 1.6 + radius * 3 + 120;
  }

  // --- Picking & highlighting -------------------------------------------------------

  const pointer = { ndc: new THREE.Vector2(), clientX: 0, clientY: 0, dirty: false, down: null, type: 'mouse', inside: false };

  function pick(ndc) {
    if (!city || !interactive) return null;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObject(city.mesh, false);
    return hits.length ? city.instBuilding[hits[0].instanceId] : null;
  }

  function setNdcFromEvent(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.ndc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    pointer.clientX = event.clientX;
    pointer.clientY = event.clientY;
  }

  /** Recolours every tier of building i for its dim/hover/selected state. */
  function paint(i) {
    if (!city || i == null) return;
    tmpColor.fromArray(city.baseColors, i * 3);
    const first = city.buildingInst[i * 2];
    const count = city.buildingInst[i * 2 + 1];
    if (city.dims[first] > 0.5) tmpColor.lerp(DIM_COLOR, 0.8);
    if (i === selected) tmpColor.lerp(WHITE, 0.35);
    else if (i === hovered) tmpColor.lerp(WHITE, 0.22);
    for (let k = first; k < first + count; k++) city.mesh.setColorAt(k, tmpColor);
    city.mesh.instanceColor.needsUpdate = true;
  }

  function placeEdges(edges, i) {
    if (!city || i == null) {
      edges.visible = false;
      return;
    }
    const b = city.buildings[i];
    const pad = 0.12;
    edges.scale.set(b.width + pad, b.height + pad * 0.5, b.depth + pad);
    edges.position.set(b.x + b.width / 2, SLAB_HEIGHT, b.y + b.depth / 2);
    edges.visible = true;
  }

  function setHover(i) {
    if (i === hovered) return;
    const previous = hovered;
    hovered = i;
    paint(previous);
    paint(i);
    placeEdges(hoverEdges, i === selected ? null : i);
    renderer.domElement.style.cursor = i == null ? '' : 'pointer';
  }

  function select(i) {
    if (!city) return;
    const previous = selected;
    selected = i;
    paint(previous);
    paint(i);
    placeEdges(selectEdges, i);
    if (i === hovered) hoverEdges.visible = false;
  }

  /** Dims every building whose index is not in `set`; pass null to clear. */
  function setHighlight(set) {
    if (!city) return;
    const dimAttr = city.mesh.geometry.getAttribute('aDim');
    for (let i = 0; i < city.buildings.length; i++) {
      const value = set && !set.has(i) ? 1 : 0;
      const first = city.buildingInst[i * 2];
      const count = city.buildingInst[i * 2 + 1];
      for (let k = first; k < first + count; k++) city.dims[k] = value;
      paint(i);
    }
    dimAttr.needsUpdate = true;
  }

  const canvas = renderer.domElement;
  canvas.addEventListener('pointermove', (event) => {
    setNdcFromEvent(event);
    pointer.type = event.pointerType;
    pointer.inside = true;
    pointer.dirty = true;
  });
  canvas.addEventListener('pointerleave', () => {
    pointer.inside = false;
    setHover(null);
    onHover?.(null, 0, 0);
  });
  canvas.addEventListener('pointerdown', (event) => {
    pointer.down = { x: event.clientX, y: event.clientY, t: performance.now() };
    if (event.pointerType !== 'mouse') {
      setHover(null);
      onHover?.(null, 0, 0);
    }
  });
  canvas.addEventListener('pointerup', (event) => {
    const down = pointer.down;
    pointer.down = null;
    if (!down || !interactive) return;
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    if (moved > 6 || performance.now() - down.t > 700 || event.button !== 0) return;
    setNdcFromEvent(event);
    const i = pick(pointer.ndc);
    select(i);
    onSelect?.(i);
  });
  canvas.addEventListener('dblclick', (event) => {
    if (!interactive) return;
    setNdcFromEvent(event);
    const i = pick(pointer.ndc);
    if (i != null) flyTo(buildingView(i), 1.2);
  });

  // --- Label decluttering -----------------------------------------------------------
  // Labels are ranked by file count; a label that would overlap a more
  // important one on screen fades out until there's room for it again.
  function declutterLabels(width, height) {
    if (!city?.labels?.length) return;
    const placed = [];
    for (const label of city.labels) {
      tmpVec.copy(label.obj.position).project(camera);
      const offscreen = tmpVec.z > 1 || tmpVec.x < -1.2 || tmpVec.x > 1.2 || tmpVec.y < -1.2 || tmpVec.y > 1.2;
      if (offscreen) {
        label.el.classList.add('is-hidden');
        continue;
      }
      if (!label.w) {
        // Only cache once the renderer has attached the element and it has a
        // real size; caching 0 would make it never count as overlapping.
        const w = label.el.offsetWidth;
        if (!w) continue;
        label.w = w;
        label.h = label.el.offsetHeight;
      }
      const x = ((tmpVec.x + 1) / 2) * width - label.w / 2 - 6;
      const y = ((1 - tmpVec.y) / 2) * height - label.h - 4;
      const w = label.w + 12;
      const h = label.h + 8;
      const overlaps = placed.some((r) => x < r.x + r.w && x + w > r.x && y < r.y + r.h && y + h > r.y);
      label.el.classList.toggle('is-hidden', overlaps);
      if (!overlaps) placed.push({ x, y, w, h });
    }
  }

  // --- Resize -----------------------------------------------------------------------
  let viewWidth = 1;
  let viewHeight = 1;
  function resize() {
    viewWidth = Math.max(1, container.clientWidth);
    viewHeight = Math.max(1, container.clientHeight);
    renderer.setSize(viewWidth, viewHeight);
    composer.setSize(viewWidth, viewHeight);
    labelRenderer.setSize(viewWidth, viewHeight);
    camera.aspect = viewWidth / viewHeight;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(container);
  resize();

  // --- Loop -----------------------------------------------------------------------
  renderer.setAnimationLoop(() => {
    const delta = Math.min(clock.getDelta(), 0.1);
    const now = clock.getElapsedTime();
    frameCount += 1;

    uniforms.uTime.value = now - growStart;
    if (!reducedMotion) waterMaterial.uniforms.uTime.value = now;

    if (flight) stepFlight(now);
    controls.autoRotate = autoRotate && !flight;
    // Close up, keep the view aerial (over the rooftops) so neighbouring
    // towers can't fill the screen; zoomed out, allow a low horizon view.
    // The limit follows zoom continuously, so it never snaps.
    const zoomDistance = camera.position.distanceTo(controls.target);
    controls.maxPolarAngle = THREE.MathUtils.degToRad(
      THREE.MathUtils.lerp(68, 83, THREE.MathUtils.clamp((zoomDistance - 25) / 175, 0, 1))
    );
    controls.update(delta);
    clampTarget();
    resolveCameraCollision();
    updateDepthAndFog();

    if (city) {
      const grown = now - growStart > (city.growSpread || 1) + 0.3 + GROW_DURATION;
      if (grown) {
        city.lateGroup.visible = true;
        if (labelsWanted) labelRenderer.domElement.classList.add('is-ready');
      }
      if (city.traffic && grown && !reducedMotion) updateTraffic(city.traffic, delta);
      if (city.beacons) beaconMaterial.color.copy(now % 1.6 < 0.22 ? beaconOn : beaconOff);
      if (city.sky) city.sky.update(now, reducedMotion ? 0 : delta);
    }

    // Raycasting thousands of instances is the costliest per-frame job, so
    // cap it at ~30 checks a second however fast the mouse moves.
    if (pointer.dirty && pointer.inside && !pointer.down && pointer.type === 'mouse' && now - lastPick > 0.033) {
      pointer.dirty = false;
      lastPick = now;
      const i = pick(pointer.ndc);
      setHover(i);
      onHover?.(i, pointer.clientX, pointer.clientY);
    }

    if (frameCount % 4 === 0) declutterLabels(viewWidth, viewHeight);

    composer.render(delta);
    labelRenderer.render(scene, camera);
  });

  // --- Public API -------------------------------------------------------------------
  return {
    setCity,
    frameCity(animated = true) {
      if (!city) return;
      flyTo(cityView(), animated ? FLIGHT_DURATION : 0);
    },
    focusBuilding(index) {
      if (!city || index == null) return;
      flyTo(buildingView(index), 1.3);
    },
    select(index) {
      select(index);
    },
    setHighlight,
    setInteractive(value) {
      interactive = value;
      if (!value) {
        setHover(null);
        select(null);
      }
    },
    setAutoRotate(value) {
      autoRotate = value;
    },
    isAutoRotating: () => autoRotate,
    setLabelsVisible(value) {
      labelsWanted = value;
      labelRenderer.domElement.classList.toggle('is-off', !value);
    },
    areLabelsVisible: () => labelsWanted,
    screenshot() {
      composer.render(0);
      return renderer.domElement.toDataURL('image/png');
    },
  };
}

// --- Materials ----------------------------------------------------------------------

/**
 * Building material: standard PBR plus two shader patches.
 *  - Vertex: each building rises out of the ground, delayed per building.
 *    Stepped towers are several tier instances; aTier = (start, length) as
 *    fractions of the full height, and the rise scales the whole tower about
 *    its base, so tiers stay stacked while growing instead of each growing
 *    from its own floor.
 *  - Fragment: lit and unlit windows on the side faces, computed in world
 *    space and anti-aliased with fwidth so they never shimmer at a distance
 *    (far away they blend to an average glow instead of aliasing).
 * The shadow depth material gets the same rise, so shadows grow with the
 * buildings instead of appearing at full height.
 */
function createBuildingMaterials(uniforms) {
  const growHeader = /* glsl */ `
    #include <common>
    attribute float aDelay;
    attribute vec2 aTier;
    uniform float uTime;
    float cityGrowAt(float delay) {
      float g = clamp((uTime - delay) / ${GROW_DURATION.toFixed(2)}, 0.0, 1.0);
      return max(1.0 - pow(1.0 - g, 3.0), 0.0001);
    }
    // Local y (0..1 within this tier) after scaling the whole tower by g.
    float cityTierY(float y, float g) {
      return (g * (aTier.x + y * aTier.y) - aTier.x) / aTier.y;
    }
  `;
  const growChunk = /* glsl */ `
    #include <begin_vertex>
    float cityGrow = cityGrowAt(aDelay);
    transformed.y = cityTierY(transformed.y, cityGrow);
  `;

  const material = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.08 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindow = uniforms.uWindow;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `${growHeader}
        attribute float aSeed;
        attribute float aDim;
        varying vec3 vCityPos;
        varying vec3 vCityNormal;
        varying float vSeed;
        varying float vDim;
        varying float vTop;`
      )
      .replace(
        '#include <begin_vertex>',
        `${growChunk}
        vec4 cityWorld = vec4(transformed, 1.0);
        float cityTop = cityTierY(1.0, cityGrow);
        #ifdef USE_INSTANCING
          cityWorld = instanceMatrix * cityWorld;
          cityTop = (instanceMatrix * vec4(0.0, cityTop, 0.0, 1.0)).y;
        #endif
        cityWorld = modelMatrix * cityWorld;
        vCityPos = cityWorld.xyz;
        vCityNormal = normal;
        vSeed = aSeed;
        vDim = aDim;
        vTop = cityTop;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindow;
        varying vec3 vCityPos;
        varying vec3 vCityNormal;
        varying float vSeed;
        varying float vDim;
        varying float vTop;
        float cityHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        if (abs(vCityNormal.y) < 0.5) {
          float u = abs(vCityNormal.x) > 0.5 ? vCityPos.z : vCityPos.x;
          vec2 cell = vec2(u / 0.9, (vCityPos.y - 0.85) / 1.1);
          vec2 id = floor(cell);
          vec2 f = fract(cell);
          vec2 fw = max(fwidth(cell), vec2(1e-4));
          vec2 lo = smoothstep(vec2(0.26, 0.28) - fw, vec2(0.26, 0.28) + fw, f);
          vec2 hi = 1.0 - smoothstep(vec2(0.74, 0.74) - fw, vec2(0.74, 0.74) + fw, f);
          // Keep windows off the ground floor and away from each roof line.
          float rows = step(0.0, cell.y) * step((id.y + 0.8) * 1.1 + 0.85, vTop - 0.2);
          float win = lo.x * hi.x * lo.y * hi.y * rows;

          // Interpolated varyings carry tiny float errors that a hash turns
          // into per-pixel static, so snap seed and face to exact integers.
          float seed = floor(vSeed + 0.5);
          float face = dot(floor(vCityNormal + 0.5), vec3(2.0, 0.0, 5.0));
          float r = cityHash(id + vec2(seed * 1.37 + face, seed * 0.71));
          float lit = step(0.68, r);
          vec3 warm = mix(vec3(1.0, 0.64, 0.30), vec3(1.0, 0.84, 0.58), cityHash(id * 1.31 + seed));
          vec3 cool = vec3(0.55, 0.74, 1.0);
          vec3 tint = mix(warm, cool, step(0.88, cityHash(id + 3.7 + seed)));

          // Far away, cells shrink below a pixel: fade to their average.
          float detail = clamp(1.5 - max(fw.x, fw.y) * 3.0, 0.0, 1.0);
          float coverage = 0.48 * 0.46;
          float avgRows = step(1.5, vCityPos.y) * step(vCityPos.y, vTop - 0.5);
          float glow = mix(coverage * 0.32 * avgRows, win * lit, detail);
          float glass = mix(coverage * 0.68 * avgRows, win * (1.0 - lit), detail);

          diffuseColor.rgb *= 1.0 - glass * 0.6;
          totalEmissiveRadiance += tint * glow * uWindow * (1.0 - vDim * 0.9);
        }`
      );
  };
  material.customProgramCacheKey = () => 'codecity-building-v3';

  const depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', growHeader)
      .replace('#include <begin_vertex>', growChunk);
  };
  depthMaterial.customProgramCacheKey = () => 'codecity-building-depth-v3';

  return { material, depthMaterial };
}

/** Soft radial gradient used for the pools of light under street lamps. */
function createCloudTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rand = mulberry32(7);
  for (let i = 0; i < 26; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = Math.pow(rand(), 0.7) * size * 0.26;
    const x = size / 2 + Math.cos(angle) * dist * 1.2;
    const y = size / 2 + Math.sin(angle) * dist * 0.8;
    const r = size * (0.08 + rand() * 0.12);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.32)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createGlowTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
