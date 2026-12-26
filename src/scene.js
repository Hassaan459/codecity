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
import { DISTRICT_GAP, urbanDensity } from './layout.js';
import { FACADES, planArchitecture } from './architecture.js';
import { planOutskirts, planInfill } from './outskirts.js';
import { buildRoadGraph, laneOffsets } from './roads.js';
import { ROAD_LEVEL, PLOT_SIDEWALK, ringRoad, carriageWidth, parkingWidth, travelCenter, laneWidth, roadElevation, roadSamples, roadJunctions } from './road-profile.js';
import { createTraffic, planSignals, signalState as trafficSignal, STOP_LINE } from './traffic.js';
import { loadCars } from './assets.js';
import { loadRealTrees } from './trees.js';
import { loadHouses } from './houses.js';
import { loadGroundTextures, texturize, createSkyEnvironment, createLightReflections, wetness, MOON_DIR, SUN_DIR } from './realism.js';
import { QUALITY_PRESETS, DEFAULT_QUALITY } from './quality.js';
import { createCityLighting, addGrade } from './lighting.js';
import { createDrivingCourse, createDriver } from './drive.js';
import { createPlayerCar } from './player-car.js';
import {
  createVehicleModels,
  createPersonModel,
  createBoatModel,
  createSignalModel,
  createGableRoof,
  createHipRoof,
  createWaterTower,
  createSpire,
  createStreetLampModel,
} from './models.js';
import { LANGUAGES, mulberry32, hashString, prefersReducedMotion } from './utils.js';

// --- Look ----------------------------------------------------------------------

const SKY_TOP = '#081331';
const SKY_MID = '#18295a';
const HORIZON = '#3a4d7c'; // also the fog colour, so the ground melts into the sky
const GROUND_COLOR = '#294832'; // grass and earth beyond the paved city
const ASPHALT_COLOR = '#3b414d';
const BLOCK_COLOR = '#323c51';
const PARK_COLOR = '#24452f';
const MARKING_COLOR = '#b3a682';
const LAMP_COLOR = '#ffc46b';
const HOVER_EDGE_COLOR = '#ffe2b0';
const SELECT_EDGE_COLOR = '#ffb547';
const DIM_COLOR = new THREE.Color('#1a2132');
const WHITE = new THREE.Color('#ffffff');
const LEDGE_TINT = new THREE.Color('#5d6577');
const BALCONY_TINT = new THREE.Color('#8d939c');
const TREE_COLORS = ['#2b6a43', '#33784b', '#3d8452', '#285d3c', '#4a7f45', '#5d8a3e', '#36704f'];
const CONIFER_COLORS = ['#1f4d36', '#245a3d', '#1b4532', '#2b5e45'];
// Tints for the photo-textured trees: near white, a little cooler, warmer or darker.
const LEAF_TINTS = ['#ffffff', '#eef4e2', '#e2e9d0', '#fbf3dc', '#d9e2cc', '#f3f8ea', '#e6dfc2'];
const CONIFER_TINTS = ['#ffffff', '#e4ebdc', '#d6dfd2', '#eef0e0'];
const CAR_COLORS = ['#d9dee8', '#2a2f3a', '#a3242c', '#2456a0', '#e8e2d4', '#5a606b', '#8a7248', '#1e7a6a', '#c9a227'];

// --- Geometry ------------------------------------------------------------------

const SLAB_HEIGHT = 0.35; // city blocks (pavement and lots) stand this far above the street
const INNER_SLAB_RISE = 0.1; // neighbourhood blocks sit a touch higher still
const PARK_HEIGHT = 0.22;
const DASH_LENGTH = 2.4;
const DASH_GAP = 3.1;
const DASH_WIDTH = 0.12;
const GROW_DURATION = 0.9; // seconds for one building to rise
// The facade shader and the ledge and balcony instances share a floor grid.
const FLOOR0 = 0.95;
const BALCONY_NEAR = 170; // balconies are drawn only this close to the camera
const MAX_BALCONIES = 16000;
const FLIGHT_DURATION = 1.6;
const LABEL_LIMIT = 48;
const COLLISION_CELL = 12;
const MAX_CARS = 1400;
// Detailed models are drawn within this distance of the camera, cheap
// stand-ins beyond it.
const LOD_NEAR = 230;
// Trees swap to their impostors sooner: the pictures hold up well, and leaf
// cards are the costliest thing to draw in bulk.
const TREE_NEAR = 120;
const HOUSE_NEAR = 150;
// Who's on the road, and who's parked: [model name, weight].
const TRAFFIC_MIX = [
  ['sedan', 20], ['hatchback-sports', 10], ['suv', 14], ['suv-luxury', 8], ['sedan-sports', 6], ['taxi', 9],
  ['van', 9], ['delivery', 6], ['truck', 5], ['police', 3], ['ambulance', 2], ['garbage-truck', 2], ['bus', 6],
];
const PARKED_MIX = [
  ['sedan', 26], ['hatchback-sports', 16], ['suv', 18], ['suv-luxury', 12], ['sedan-sports', 8], ['van', 10], ['taxi', 3], ['delivery', 3],
];
const MAX_PEOPLE = 2600;
const SIDEWALK = PLOT_SIDEWALK - 0.02; // pavement round each city block, kerb included
const MAX_TREES = 14000;
const KERB_WIDTH = 0.28; // pale kerbstone edge round each pavement
const WATER_LEVEL = 0.3; // well above the ground plane that runs under the river
const HOUSE_COLORS = ['#8a8898', '#7a8292', '#958676', '#737c8a', '#a09284', '#857c78', '#9c8f7a', '#7d8a86'];
const ROOF_COLORS = ['#4a3f44', '#6a4436', '#3f4a58', '#55504f', '#73503d', '#2f3a33', '#5b3030'];
const LAWN_COLOR = new THREE.Color('#9fb592'); // tints the grass photo texture
const WINDOW_LIT = ['#ffcf8a', '#ffd9a0', '#ffc070', '#fff0d0'].map((c) => new THREE.Color(c).multiplyScalar(1.05));
const WINDOW_DARK = new THREE.Color('#1a2332');
const PEOPLE_COLORS = ['#2b2f3a', '#7a2630', '#2c4e7a', '#d9d4c7', '#3f6b4a', '#8a6a3c', '#5b3d6e', '#b8462e', '#1e1e22', '#6a7280'];
const SKIN_COLORS = ['#f1c9a5', '#d9a27a', '#b07a52', '#7c5034', '#5a3a26'];
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const AWNING_COLORS = ['#8c2a2a', '#2a5c3a', '#24406e', '#7a4a1e', '#5a2a52', '#1f5f63', '#9a7a2a'];
const SIGN_COLORS = ['#ff4fa3', '#4fe6ff', '#ffb347', '#9dff5a', '#ff5a4f', '#c58bff', '#ffffff'].map((c) => new THREE.Color(c).multiplyScalar(1.5));

// Thins things out for the lower graphics presets: keeps a fixed share of
// them, picked by position, so the same ones stay whatever the camera does.
const keepAt = (x, z, share) => share >= 1 || ((Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1 + 1) % 1 < share;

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
  // No antialiasing on the canvas itself: the composer's target already
  // renders with 4x MSAA, so a second multisampled buffer only costs time.
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  // Count all passes in a frame, including bloom and shadows. Three's
  // default reset on every pass reports just the final fullscreen quad.
  renderer.info.autoReset = false;
  let generationMs = 0;
  const maxPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  let pixelRatio = maxPixelRatio;
  renderer.setPixelRatio(pixelRatio);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Shadows come only from things that never move, so the shadow map is
  // drawn when the city is built (and while it grows), not every frame.
  renderer.shadowMap.autoUpdate = false;
  let shadowFrames = 0;
  let localShadow = null;
  // Graphics preset (see quality.js). Densities and the detail distance are
  // read while the city is built; the rest applies at once.
  let qualityName = DEFAULT_QUALITY;
  let quality = QUALITY_PRESETS[DEFAULT_QUALITY];
  let lodScale = 1;
  let lastCity = null; // the last setCity arguments, to rebuild with new densities
  renderer.domElement.className = 'city-canvas';
  container.appendChild(renderer.domElement);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'city-labels';
  container.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(HORIZON, 100, 800);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 5000);
  camera.position.set(160, 120, 160);

  // Post-processing: render in HDR with MSAA (so edges stay crisp), bloom
  // the bright bits (windows, lamps, car lights), then tone map once. 2x
  // MSAA looks nearly as clean as 4x at a fraction of the cost.
  const composerTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 2 });
  const composer = new EffectComposer(renderer, composerTarget);
  composer.setPixelRatio(pixelRatio);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.26, 0.42, 0.83);
  // Glow is soft anyway: work it out at half resolution, a quarter the cost.
  const bloomSetSize = bloom.setSize.bind(bloom);
  bloom.setSize = (w, h) => bloomSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
  composer.addPass(bloom);
  const outputPass = new OutputPass();
  // Filmic grade on the final image (cool shadows, warm lights, vignette),
  // done inside the output pass rather than as a pass of its own.
  const grade = addGrade(outputPass);
  composer.addPass(outputPass);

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
    if (exploration === 'tour') changeExploration('orbit');
    onInteract?.();
  });

  // --- Sky dome -----------------------------------------------------------------
  // A camera-centred dome (rotation only, so it never gets closer) whose colour
  // at the horizon is exactly the fog colour: the fogged ground meets it with
  // no visible seam whatever the camera angle.
  const groundTextures = loadGroundTextures(renderer);
  let daylight = false;
  const dayUniform = { value: 0 };
  const cloudCover = { value: 1 };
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
        uMoonDir: { value: MOON_DIR },
        uSunDir: { value: SUN_DIR },
        uDay: dayUniform,
        uDrift: { value: 0 },
        uCloudCover: cloudCover,
        uNoise: { value: groundTextures.grass.noise },
        uDetail: groundTextures.detail,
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
        uniform vec3 uMoonDir;
        uniform vec3 uSunDir;
        uniform float uDay;
        uniform float uDrift;
        uniform float uDetail;
        uniform float uCloudCover;
        uniform sampler2D uNoise;
        varying vec3 vDir;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float s = 0.0;
          float a = 0.5;
          for (int i = 0; i < 5; i++) {
            s += a * vnoise(p);
            p = p * 2.03 + 7.1;
            a *= 0.5;
          }
          return s;
        }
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
          float hill = (1.0 - smoothstep(ridge - 0.0015, ridge + 0.0015, h)) * smoothstep(-0.004, ridge * 0.7, h);
          c = mix(c, uHorizon * mix(0.55, 0.82, uDay), hill * 0.8);
          vec2 lc = vec2(az * 420.0, h * 900.0);
          float lights = step(0.985, hash(floor(lc))) * (1.0 - smoothstep(0.0, 0.3, length(fract(lc) - 0.5)));
          if (uDay < 0.5) c += vec3(1.0, 0.72, 0.4) * lights * hill * (1.0 - smoothstep(ridge * 0.3, ridge, h)) * 0.55;
          // The moon (realism.js puts it in the same place in the reflection
          // map): a disc with dark maria and craters, dimmer towards its
          // rim, a soft halo and a wide glow. Its size in radians is MOON_R.
          const float MOON_R = 0.034;
          vec3 mRight = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir));
          vec3 mUp = cross(uMoonDir, mRight);
          float mc = dot(d, uMoonDir);
          vec2 mp = vec2(dot(d, mRight), dot(d, mUp)) / MOON_R;
          float mr = mc > 0.0 ? length(mp) : 100.0;
          float aa = max(fwidth(mr), 0.002);
          float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, mr);
          // Intersect the view ray with a high layer of wind-blown vapour.
          // The density field is a seamless, mipmapped map shared with the ground.
          float cover = 0.0;
          float rim = 0.0;
          float cloudDepth = 0.0;
          if (h > 0.005 && uCloudCover > 0.0) {
            vec2 uv = d.xz * vec2(0.047, 0.082) / (0.13 + h) + vec2(uDrift, 0.31);
            vec3 n = texture2D(uNoise, uv).rgb;
            float density = n.r * 0.73 + n.b * 0.27;
            if (uDetail > 0.5) {
              vec2 wisps = uv * 3.7 + vec2(-uDrift, n.g * 0.08);
              density += 0.23 * (texture2D(uNoise, wisps).g - 0.5);
              if (uDetail > 1.5) {
                density += 0.1 * (texture2D(uNoise, wisps * 3.13).b - 0.5);
                vec2 lightDir = mix(uMoonDir.xz, uSunDir.xz, uDay);
                rim = clamp((density - texture2D(uNoise, uv + lightDir * 0.008).r) * 4.0, 0.0, 1.0);
              }
            }
            if (uDay > 0.5) {
              // Billowing sunlit clouds with a thinner, wind-sheared upper layer.
              float upper = texture2D(uNoise, uv * vec2(2.6, 0.85) + vec2(0.33, uDrift * 0.5)).r;
              density = mix(density, upper, 0.16);
              density += (texture2D(uNoise, uv * 0.57 + vec2(0.17, 0.61)).g - 0.5) * 0.17;
              cloudDepth = smoothstep(0.49, 0.77, density);
              cover = smoothstep(0.53, 0.70, density) * smoothstep(0.008, 0.1, h) * uCloudCover;
            } else {
              cover = smoothstep(0.45, 0.69, density) * smoothstep(0.005, 0.085, h) * uCloudCover;
            }
          }
          if (uDay > 0.5) {
            float sun = max(0.0, dot(d, uSunDir));
            c += vec3(0.16, 0.135, 0.095) * pow(sun, 13.0);
            c += vec3(2.1, 1.83, 1.44) * smoothstep(0.99932, 0.99958, sun);
            vec3 cloud = mix(vec3(0.47, 0.58, 0.72), vec3(1.05, 1.08, 1.10), clamp(cloudDepth * 0.74 + rim * 0.8 + sun * 0.1, 0.0, 1.0));
            c = mix(c, cloud, cover * 0.95);
          } else {
            // Stars: two layers of fixed points (no twinkling), jittered off
            // their grid, with a spread of brightness and colour; none behind
            // the hills, in the haze or in the moon's glare.
            float starMask = smoothstep(0.02, 0.22, h) * (1.0 - hill) * smoothstep(1.6, 5.0, mr);
            vec3 stars = vec3(0.0);
            for (int L = 0; L < 2; L++) {
              float scale = L == 0 ? 64.0 : 150.0;
              vec2 cell = vec2(az, asin(clamp(h, -1.0, 1.0))) * scale;
              vec2 id = floor(cell);
              float r1 = hash(id + float(L) * 17.0);
              if (r1 < (L == 0 ? 0.955 : 0.93)) continue;
              vec2 jitter = vec2(hash(id + 3.1), hash(id + 5.7)) * 0.6 + 0.2;
              float dist = length(fract(cell) - jitter);
              float bright = pow(hash(id + 9.3), 4.0) * (L == 0 ? 2.2 : 0.6) + (L == 0 ? 0.35 : 0.12);
              // At least a pixel across, so they don't shimmer as the view turns.
              float size = L == 0 ? 0.07 + 0.025 * bright : 0.13;
              float temp = hash(id + 11.9);
              vec3 tint = temp < 0.25 ? vec3(1.0, 0.82, 0.62) : temp > 0.8 ? vec3(0.72, 0.82, 1.0) : vec3(0.92, 0.94, 1.0);
              stars += tint * bright * (1.0 - smoothstep(0.0, size, dist));
            }
            c += stars * starMask * 0.85;
            // A faint glow band of distant stars across the high sky.
            float bandDist = dot(d, normalize(vec3(0.35, 0.55, 0.76))) * 3.2;
            float band = exp(-bandDist * bandDist);
            c += vec3(0.05, 0.055, 0.08) * band * fbm(vec2(az * 6.0, h * 9.0)) * smoothstep(0.08, 0.5, h);
            // Moon glow first (under the disc), then the disc itself.
            float glow = mc > 0.0 ? pow(mc, 40.0) : 0.0;
            c += vec3(0.065, 0.08, 0.13) * glow * (1.0 - hill * 0.6);
            c += vec3(0.11, 0.12, 0.16) * exp(-max(mr - 1.0, 0.0) * 1.6) * (1.0 - disc);
            if (disc > 0.0) {
              float maria = smoothstep(0.48, 0.66, fbm(mp * 1.7 + vec2(4.2, 1.3)));
              float craters = fbm(mp * 6.5 + 2.0);
              float limb = sqrt(max(0.0, 1.0 - mr * mr));
              vec3 surface = vec3(1.0, 0.96, 0.89) * (1.0 - 0.48 * maria) * (0.86 + 0.28 * craters) * (0.72 + 0.28 * limb);
              c = mix(c, surface * 0.95, disc);
            }
            vec3 cloud = mix(vec3(0.073, 0.077, 0.113), vec3(0.013, 0.023, 0.052), smoothstep(0.04, 0.5, h));
            cloud += vec3(0.078, 0.1, 0.16) * (rim + 0.28) * (0.23 + glow);
            c = mix(c, cloud, cover * (0.82 - 0.56 * disc));
          }
          // Fade the lunar halo into the same fog as the distant ground.
          c = mix(uHorizon, c, smoothstep(0.0, 0.014, h));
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
  // A dim, cool sky fill and a moon: most of what you see at street level
  // comes from the city's own lamps and windows, baked into a light map
  // (lighting.js) that every lit material reads.
  const skyLight = new THREE.HemisphereLight('#9bafdf', '#3b302e', 0.62);
  scene.add(skyLight);

  const moon = new THREE.DirectionalLight('#b9caff', 0.85);
  moon.castShadow = true;
  moon.shadow.camera.layers.enable(1); // shadow-only stand-ins live on layer 1
  moon.shadow.mapSize.set(2048, 2048);
  scene.add(moon, moon.target);

  const cityGlow = new THREE.DirectionalLight('#ffa566', 0.12); // faint warm bounce from the streets
  cityGlow.position.set(-1, 0.25, 1);
  scene.add(cityGlow, cityGlow.target);

  // Street lamps, porch lights, shop windows and lit facades, baked once per
  // city. bakeLights: [x, z, height, reach, r, g, b] each.
  const cityLighting = createCityLighting(renderer);
  let bakeLights = [];
  const LAMP_LIGHT = new THREE.Color('#ffb46a');

  // --- Realism: photo textures and a night-sky reflection map -------------------
  const nightEnv = createSkyEnvironment(renderer);
  let dayEnv;
  const playerCar = createPlayerCar();
  scene.add(playerCar.root);

  // --- Ground -------------------------------------------------------------------
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    texturize(new THREE.MeshStandardMaterial({ color: '#a3b59c', roughness: 0.95, metalness: 0 }), groundTextures.grass, { scale: 5, bump: 0.6, key: 'grass' })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // --- Shared materials -----------------------------------------------------------
  const facadeLoader = new THREE.TextureLoader();
  const stucco = facadeLoader.load('assets/houses/stucco_color.jpg');
  stucco.colorSpace = THREE.SRGBColorSpace;
  stucco.wrapS = stucco.wrapT = THREE.RepeatWrapping;
  stucco.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const uniforms = { uTime: { value: 100 }, uWindow: { value: 1.2 }, uDay: dayUniform,
    uFacade: { value: stucco }, uRoof: { value: groundTextures.pavement.map }, uGrain: { value: groundTextures.pavement.surface } };
  const { material: buildingMaterial, depthMaterial: buildingDepthMaterial } = createBuildingMaterials(uniforms);
  // Towers reflect the night sky (strongest on their glass, which is smoother).
  buildingMaterial.envMap = nightEnv;
  buildingMaterial.envMapIntensity = 0.89;
  const blockMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#989591', roughness: 0.92 }), groundTextures.pavement, { scale: 2.4, bump: 0.45, key: 'building-lot' });
  const parkMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#9db098', roughness: 1 }), groundTextures.grass, { scale: 5, bump: 0.6, key: 'park' });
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
  const propMaterial = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.3 });
  const kerbMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#c8c5b9', roughness: 0.85 }), groundTextures.pavement, { scale: 1.4, bump: 0.3, key: 'kerb' });
  const stoneMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#9b9a91', roughness: 0.85 }), groundTextures.pavement, { scale: 2.3, bump: 0.45, key: 'stone' });
  const wallMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#a5a39a', roughness: 0.9, side: THREE.DoubleSide }), groundTextures.pavement, { scale: 2.8, bump: 0.25, key: 'embankment' });
  const fountainMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#7fd8ff').multiplyScalar(1.5) });
  // Water: deep blue looking down, reflecting the sky's horizon glow at
  // grazing angles (so far off it meets the haze instead of a dark band), with
  // slow ripples catching a little moonlight.
  const waterMaterial = new THREE.ShaderMaterial({
    fog: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color('#132638') },
        uSky: { value: new THREE.Color(HORIZON) },
        uMoonDir: { value: MOON_DIR },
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
      uniform vec3 uMoonDir;
      uniform float uDay;
      uniform sampler2D uNoise;
      uniform float uDetail;
      varying vec3 vWorld;
      void main() {
        vec3 view = normalize(cameraPosition - vWorld);
        float t = uTime * 0.6;
        vec2 p = vWorld.xz;
        float ripple = sin(p.x * 0.31 + t) * sin(p.y * 0.27 - t * 0.8)
          + 0.5 * sin(p.x * 0.83 - p.y * 0.61 + t * 1.7);
        // Fade the ripples with distance so they never alias into noise.
        float detail = 1.0 - smoothstep(60.0, 260.0, length(cameraPosition - vWorld));
        vec2 waves = texture2D(uNoise, p * vec2(0.017, 0.049) + t * vec2(0.008, -0.018)).rg - 0.5;
        if (uDetail > 0.5) {
          waves += 0.5 * (texture2D(uNoise, p.yx * vec2(0.085, 0.024) + t * 0.011).gb - 0.5);
        }
        vec3 n = normalize(vec3(waves.x * (0.18 + 0.15 * detail), 1.0, waves.y * (0.27 + 0.19 * detail) + ripple * 0.045 * detail));
        vec3 reflected = reflect(-view, n);
        float fres = pow(1.0 - clamp(dot(n, view), 0.0, 1.0), 3.0);
        vec3 c = mix(uDeep, uSky * 0.9, clamp(fres + 0.045 + waves.y * mix(0.21, 0.1, uDay), 0.0, 1.0));
        float moon = max(0.0, dot(reflected, uMoonDir));
        vec3 lightTint = mix(vec3(0.6, 0.71, 0.94), vec3(1.0, 0.88, 0.68), uDay);
        c += lightTint * (pow(moon, 92.0) * mix(0.12, 0.4, uDay) + pow(moon, 510.0) * mix(0.75, 1.7, uDay));
        c += vec3(0.41, 0.52, 0.73) * smoothstep(0.15, 0.46, waves.x + 0.12 * ripple) * (0.018 + 0.05 * detail);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  // UniformsUtils.merge clones texture uniforms. Bind the live map after the
  // merge so the water sees the same asynchronous load as the ground.
  waterMaterial.uniforms.uNoise = { value: groundTextures.grass.noise };
  waterMaterial.uniforms.uDetail = groundTextures.detail;
  waterMaterial.uniforms.uDay = dayUniform;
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
  const houseWindowMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const shopNames = ['CAFE', 'MARKET', 'BOOKS', 'BAKERY', 'PHARMACY', 'STUDIO', 'GROCERY', 'DINER'];
  const signCanvas = document.createElement('canvas');
  signCanvas.width = 1024;
  signCanvas.height = 256;
  const signContext = signCanvas.getContext('2d');
  shopNames.forEach((name, i) => {
    const x = i % 4 * 256, y = Math.floor(i / 4) * 128;
    signContext.fillStyle = ['#203a3b', '#293446', '#543e36', '#3c4340'][i % 4];
    signContext.fillRect(x, y, 256, 128);
    signContext.strokeStyle = '#d8d3c2';
    signContext.lineWidth = 3;
    signContext.strokeRect(x + 7, y + 7, 242, 114);
    signContext.fillStyle = '#f7f3df';
    signContext.font = 'bold 37px sans-serif';
    signContext.textAlign = 'center';
    signContext.textBaseline = 'middle';
    signContext.fillText(name, x + 128, y + 64, 225);
  });
  const shopAtlas = new THREE.CanvasTexture(signCanvas);
  shopAtlas.colorSpace = THREE.SRGBColorSpace;
  shopAtlas.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const shopSignMaterial = new THREE.MeshStandardMaterial({ map: shopAtlas, emissiveMap: shopAtlas, emissive: '#ffffff', emissiveIntensity: 0.8, roughness: 0.65 });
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
  const carGlassMaterial = new THREE.MeshStandardMaterial({ color: '#1c2638', roughness: 0.12, metalness: 0.7, envMap: nightEnv });
  // Wet night asphalt: photo texture, damp sheen, mirror-like puddles.
  const wetRoad = { scale: 2.4, wet: 1, bump: 0.7, envMap: nightEnv, key: 'road' };
  const asphaltMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#8b91a0', roughness: 0.9 }), groundTextures.asphalt, wetRoad);
  const roadMaterial = texturize(
    new THREE.MeshStandardMaterial({ color: '#8b91a0', roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    groundTextures.asphalt,
    wetRoad
  );
  const sidewalkMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#8d929c', roughness: 0.9 }), groundTextures.pavement, { scale: 2.1, wet: 0.32, envMap: nightEnv, key: 'pavement' });
  const zebraMaterial = new THREE.MeshBasicMaterial({ color: '#b9b6ad', polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  // Arterials' double centre line.
  const centreLineMaterial = new THREE.MeshBasicMaterial({ color: '#c99a32', polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const signalLampMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide });
  const clothMaterial = new THREE.MeshStandardMaterial({ roughness: 0.85 });
  const lawnMaterial = texturize(new THREE.MeshStandardMaterial({ roughness: 1 }), groundTextures.grass, { scale: 5, bump: 0.6, key: 'lawn' });
  const brickMaterial = new THREE.MeshStandardMaterial({ color: '#6d4a40', roughness: 0.9 });
  const porchMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd79a').multiplyScalar(1.5) });
  const trimMaterial = new THREE.MeshStandardMaterial({ color: '#d8d4c8', roughness: 0.7 });
  const garageDoorMaterial = new THREE.MeshStandardMaterial({ color: '#b9b3a5', roughness: 0.6 });
  const poolWaterMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#38d4ff').multiplyScalar(1.4) });
  const boatMaterial = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.2 });
  const vehicles = createVehicleModels();
  const people = createPersonModel();
  // Downloaded models (Kenney's CC0 kits) load in the background; until
  // they arrive, or if they can't, the built-in models stand in.
  const assets = { cars: null, carMaterial: null, houses: null, trees: null };
  const assetsReady = Promise.all([
    loadCars('assets/cars')
      .then((r) => {
        if (!r) return;
        // Glossy paint that reflects the night sky.
        r.material.envMap = nightEnv;
        r.material.roughness = Math.min(r.material.roughness, 0.35);
        Object.assign(assets, { cars: r.models, carMaterial: r.material });
      })
      .catch(() => {}),
    loadHouses('assets/houses', renderer, nightEnv, dayUniform)
      .then((r) => Object.assign(assets, { houses: r.houses, houseMaterial: r.material, houseFarMaterial: r.farMaterial }))
      .catch(() => {}),
    loadRealTrees('assets/trees', renderer)
      .then((r) => r && (assets.trees = r))
      .catch((e) => console.warn('trees: using the built-in models', e)),
  ]);
  const farCarMaterials = {};
  // Level-of-detail sets of the current city, re-sorted as the camera moves.
  let currentLods = [];
  let balconyDirty = false; // a balcony colour changed: re-sort the LOD sets now
  const tyreMaterial = new THREE.MeshStandardMaterial({ color: '#16171b', roughness: 0.9 });
  const binMaterial = new THREE.MeshStandardMaterial({ color: '#2d4a3c', roughness: 0.6, metalness: 0.3 });
  const hydrantMaterial = new THREE.MeshStandardMaterial({ color: '#c23a2b', roughness: 0.5, metalness: 0.2 });
  const parapetMaterial = new THREE.MeshStandardMaterial({ roughness: 0.75 });
  const pathMaterial = texturize(new THREE.MeshStandardMaterial({ color: '#8f8c84', roughness: 0.95 }), groundTextures.pavement, { scale: 2.5, wet: 0.3, envMap: nightEnv, key: 'path' });
  // Islands get the water's own depth offset, so the water (pulled towards
  // the camera to beat the ground under it) can't swallow them at low angles.
  const islandOffset = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  const sandMaterial = new THREE.MeshStandardMaterial({ color: '#6f6656', roughness: 1, ...islandOffset });
  const islandGrassMaterial = new THREE.MeshStandardMaterial({ color: PARK_COLOR, roughness: 1, ...islandOffset });
  const woodMaterial = new THREE.MeshStandardMaterial({ color: '#6b4a32', roughness: 0.85 });
  const antennaMaterial = new THREE.MeshStandardMaterial({ color: '#59606e', roughness: 0.5, metalness: 0.6 });
  const beaconMaterial = new THREE.MeshBasicMaterial({ color: '#ff2a2a' });
  const beaconOn = new THREE.Color('#ff2a2a').multiplyScalar(1.3);
  const beaconOff = new THREE.Color('#ff2a2a').multiplyScalar(0.55);
  const carMaterial = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.5 });
  const headlightMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff2d6').multiplyScalar(1.8) });
  const taillightMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff2a1a').multiplyScalar(1.5) });

  // Unit box with its base at y = 0: instances only need scale + translate.
  const unitBox = () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  // A balcony, 1 wide and 1 deep (+z faces out from the wall): a slab and a
  // railing round its three open sides. Base at y = 0.
  const balconyGeometry = mergeGeometries([
    new THREE.BoxGeometry(1, 0.07, 1).translate(0, 0.035, 0),
    new THREE.BoxGeometry(1, 0.34, 0.06).translate(0, 0.24, 0.47),
    new THREE.BoxGeometry(0.05, 0.34, 0.94).translate(0.475, 0.24, -0.03),
    new THREE.BoxGeometry(0.05, 0.34, 0.94).translate(-0.475, 0.24, -0.03),
    new THREE.BoxGeometry(1, 0.03, 0.08).translate(0, 0.42, 0.47),
  ]);
  const edgesGeometry = new THREE.EdgesGeometry(unitBox());
  const hoverEdges = new THREE.LineSegments(edgesGeometry, new THREE.LineBasicMaterial({ color: HOVER_EDGE_COLOR }));
  const selectEdges = new THREE.LineSegments(edgesGeometry, new THREE.LineBasicMaterial({ color: SELECT_EDGE_COLOR }));
  hoverEdges.visible = false;
  selectEdges.visible = false;
  hoverEdges.matrixAutoUpdate = false; // placed directly by placeMatrix
  selectEdges.matrixAutoUpdate = false;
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
  const trafficPitch = new THREE.Matrix4();
  const tmpColor = new THREE.Color();
  const tmpVec = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();

  // --- Building the city ------------------------------------------------------------

  function clearCity() {
    showConnections();
    clearFolderLabel();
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
    const started = performance.now();
    lastCity = { layout, interactive: isInteractive, seed };
    clearCity();
    currentLods = [];
    interactive = isInteractive;
    renderer.domElement.style.cursor = '';

    const { buildings, districts, cityBlocks = [], parks, pockets = [], trees: seamTrees = [], streets, bounds, anchor } = layout;
    // A cached version of the layout module can outlive a site update.
    if (buildings.length && buildings[0].architecture == null) {
      planArchitecture(buildings, districts, seed.toLowerCase());
    }
    bakeLights = [];
    const rand = mulberry32(hashString(seed));
    const center = new THREE.Vector3((bounds.minX + bounds.maxX) / 2, 0, (bounds.minZ + bounds.maxZ) / 2);
    const downtown = new THREE.Vector3(anchor.x, 0, anchor.z);
    const urban = urbanDensity(buildings.length);
    const ringWidth = ringRoad(urban).width;
    const spanX = bounds.maxX - bounds.minX + ringWidth * 2;
    const spanZ = bounds.maxZ - bounds.minZ + ringWidth * 2;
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

    const outskirts = planOutskirts(bounds, anchor, seed, urban);
    const infill = layout.infill ?? planInfill([...parks, ...pockets], streets, urban, seed);
    const publicParks = infill.parks.filter(p => p.level == null);
    const courtyards = infill.parks.filter(p => p.level != null);
    outskirts.houses.push(...infill.houses);
    outskirts.trees.push(...infill.trees);
    if (outskirts.terrain) buildTerrain(outskirts.terrain);
    // One road network for the whole map: city streets (whose ends may be
    // extended to meet the street beyond) and the suburbs' roads.
    const roads = buildRoadGraph(
      [...streets.map(([x1, z1, x2, z2, o]) => ({ x1, z1, x2, z2, ...o, reach: o.reach ?? (o.kind === 'arterial' ? 8 : 90) })), ...outskirts.streets, ...infill.streets],
      { blockers: [...publicParks, ...(layout.roadBlocks ?? cityBlocks), ...infill.blockers], connectedOnly: true }
    );
    const signals = planSignals(roads, rand);
    const core = { minX: bounds.minX - ringWidth, maxX: bounds.maxX + ringWidth, minZ: bounds.minZ - ringWidth, maxZ: bounds.maxZ + ringWidth };

    const trees = createTreeBatch();
    const parked = createParkedCars();
    buildPlots(cityBlocks);
    buildLots(publicParks, downtown, radius, rand, trees, lateGroup, parked);
    buildCourtyards(courtyards, rand, trees);
    for (const t of seamTrees) trees.add(t.x, 0, t.z, t.s, rand);
    const { lampPoints } = buildStreets(roads, core, rand, parked, publicParks, layout.roadBlocks ?? cityBlocks);
    fillGaps(core, cityBlocks, publicParks, roads.edges, outskirts.houses, trees, rand);
    const riverGlints = buildRiver(outskirts, lampPoints, rand, trees, roads);
    const lampGlints = createLightReflections(lampPoints);
    if (lampGlints) cityGroup.add(lampGlints);
    const glints = [lampGlints, riverGlints].filter(Boolean);
    for (const g of glints) g.visible = quality.streaks;
    const boats = buildBoats(outskirts, rand, lateGroup);
    buildHouses(outskirts.houses, trees, outskirts.trees, rand, parked);
    trees.flush();
    parked.flush(lateGroup);
    const towers = buildBuildings(buildings, downtown, radius, rand, lateGroup);

    const beacons = buildRooftops(buildings, rand, lateGroup);
    buildStorefronts(buildings, rand, lateGroup);
    const trafficGroup = new THREE.Group();
    const peopleGroup = new THREE.Group();
    lateGroup.add(trafficGroup, peopleGroup);
    const traffic = buildTraffic(roads, signals, rand, trafficGroup);
    const people = buildPedestrians(cityBlocks, rand, peopleGroup);
    const sky = buildSkyTraffic(center, downtown, radius, bounds.maxHeight, outskirts.reach, rand);

    const labels = buildLabels(districts, buildings, towers.centers);
    bakeCityLight(buildings, outskirts.houses);

    city = {
      lods: currentLods,
      buildings,
      bounds,
      center,
      downtown,
      radius,
      urban,
      labels,
      lateGroup,
      beacons: beacons || !!outskirts.bridge,
      traffic,
      trafficGroup,
      signals,
      people,
      peopleGroup,
      boats,
      sky,
      glints,
      ...towers,
    };
    city.grid = buildCollisionGrid(buildings, towers.centers);
    city.roads = roads.edges;
    changeExploration('orbit');
    applyEffects();

    fitShadowToCity(center, radius, bounds.maxHeight);
    shadowFrames = 3;
    controls.maxDistance = Math.max(radius * 3.2, 120);

    growStart = animate && !reducedMotion ? clock.getElapsedTime() + 0.15 : -100;
    labelRenderer.domElement.classList.remove('is-ready');
    generationMs = performance.now() - started;
  }

  /**
   * Bakes the city's light map (see lighting.js): the lamps gathered while
   * building, plus a footprint per tower and house for soft occlusion at
   * their base and the glow of their lit windows, and a porch light on
   * most houses.
   */
  function bakeCityLight(buildings, houses) {
    const footprints = [];
    for (const b of buildings) {
      const glow = 0.05 * Math.min(1, 0.35 + b.height / 25);
      footprints.push([b.x + b.width / 2, b.y + b.depth / 2, b.width / 2, b.depth / 2, b.heading || 0, glow, glow * 0.78, glow * 0.52]);
    }
    for (const h of houses) {
      const flat = h.kind === 'apartment';
      const glow = flat ? 0.04 : 0.015;
      footprints.push([h.x, h.z, (h.w + (h.garage ? 3 : 0)) / 2, h.d / 2, h.heading, glow, glow * 0.78, glow * 0.52]);
      if (!flat && keepAt(h.x, h.z, 0.7)) {
        const lz = h.d / 2 + 0.8; // over the front door
        bakeLights.push([h.x + lz * Math.sin(h.heading), h.z + lz * Math.cos(h.heading), 2.2, 7, 0.45, 0.33, 0.19]);
      }
    }
    cityLighting.bake({ lights: bakeLights, footprints });
    cityLighting.patchTree(scene);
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

  /**
   * Places a unit shape: centre (x, z) at height y, scaled (w, h, d), turned
   * `heading` about the vertical.
   */
  function placeMatrix(x, y, z, w, h, d, heading = 0, out = new THREE.Matrix4()) {
    const c = Math.cos(heading);
    const n = Math.sin(heading);
    out.set(
      c * w, 0, n * d, x,
      0, h, 0, y,
      -n * w, 0, c * d, z,
      0, 0, 0, 1
    );
    return out;
  }
  const boxMatrix = (x, y, z, w, h, d) => placeMatrix(x, y, z, w, h, d);
  /**
   * World [x, z] of the point (lx, lz) measured from the centre of a layout
   * rect {x, y, width, depth, heading?} in its own (possibly turned) frame.
   */
  const fromRect = (r, lx, lz) => {
    const a = r.heading || 0;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    return [r.x + r.width / 2 + lx * c + lz * sn, r.y + r.depth / 2 - lx * sn + lz * c];
  };

  /**
   * Boxes {x, z, w, d, y0, y1} (x, z the min corner) merged into one mesh:
   * thousands of plots, paths and decks cost a single draw call.
   */
  function addSlabs(rects, material, { castShadow = false, receiveShadow = true, parent = cityGroup } = {}) {
    rects = rects.filter((r) => r.w > 0.01 && r.d > 0.01);
    if (!rects.length) return null;
    const pos = [];
    const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (const r of rects) {
      // Corners, turned about the centre when the box has a heading.
      const cx = r.x + r.w / 2;
      const cz = r.z + r.d / 2;
      const c = Math.cos(r.heading || 0);
      const sn = Math.sin(r.heading || 0);
      const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
        const lx = (u * r.w) / 2;
        const lz = (v * r.d) / 2;
        return [cx + lx * c + lz * sn, cz - lx * sn + lz * c];
      });
      const [p00, p10, p11, p01] = ring;
      // Top, wound to face up; then the sides, walking the perimeter so
      // every face points outwards.
      quad([p00[0], r.y1, p00[1]], [p01[0], r.y1, p01[1]], [p11[0], r.y1, p11[1]], [p10[0], r.y1, p10[1]]);
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % 4];
        quad([a[0], r.y0, a[1]], [a[0], r.y1, a[1]], [b[0], r.y1, b[1]], [b[0], r.y0, b[1]]);
      });
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    parent.add(mesh);
    return mesh;
  }

  /**
   * A closed outline [[x, z], ...] raised into a low prism from y0 to y1
   * (islands, sandbanks).
   */
  function addPrism(outline, y0, y1, material) {
    let area = 0;
    outline.forEach(([x1, z1], i) => {
      const [x2, z2] = outline[(i + 1) % outline.length];
      area += x1 * z2 - x2 * z1;
    });
    const ring = area < 0 ? [...outline].reverse() : outline;
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const cz = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const pos = [];
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      pos.push(cx, y1, cz, b[0], y1, b[1], a[0], y1, a[1]);
      pos.push(a[0], y0, a[1], a[0], y1, a[1], b[0], y1, b[1], a[0], y0, a[1], b[0], y1, b[1], b[0], y0, b[1]);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    cityGroup.add(mesh);
    return mesh;
  }

  /** The countryside mesh meets the shared flat urban ground below street level. */
  function buildTerrain({ x0, z0, nx, nz, stepX, stepZ, elevations }) {
    const positions = new Float32Array(elevations.length * 3);
    const indices = [];
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const k = j * (nx + 1) + i;
        positions.set([x0 + i * stepX, elevations[k], z0 + j * stepZ], k * 3);
        if (i === nx || j === nz) continue;
        const b = k + nx + 1;
        if (Math.max(elevations[k], elevations[k + 1], elevations[b], elevations[b + 1]) > 0) {
          indices.push(k, b, k + 1, k + 1, b, b + 1);
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, ground.material);
    mesh.receiveShadow = true;
    cityGroup.add(mesh);
  }

  /** Groves and meadows fill unused ground between developed districts. */
  function fillGaps(core, cityBlocks, parks, edges, houses, trees, rand) {
    const C = 3;
    const nx = Math.ceil((core.maxX - core.minX) / C);
    const nz = Math.ceil((core.maxZ - core.minZ) / C);
    if (nx <= 0 || nz <= 0 || nx * nz > 3e6) return;
    const used = new Uint8Array(nx * nz);
    const mark = (x0, z0, x1, z1) => {
      if (!(Number.isFinite(x0) && Number.isFinite(z0) && x1 >= x0 && z1 >= z0)) return;
      const i0 = Math.max(0, Math.floor((x0 - core.minX) / C));
      const i1 = Math.min(nx - 1, Math.floor((x1 - core.minX) / C));
      const j0 = Math.max(0, Math.floor((z0 - core.minZ) / C));
      const j1 = Math.min(nz - 1, Math.floor((z1 - core.minZ) / C));
      if (i0 > i1 || j0 > j1) return;
      for (let j = j0; j <= j1; j++) used.fill(1, j * nx + i0, j * nx + i1 + 1);
    };
    const pad = SIDEWALK + 1.5;
    for (const b of cityBlocks) mark(b.x - pad, b.y - pad, b.x + b.width + pad, b.y + b.depth + pad);
    for (const p of parks) mark(p.x - 1, p.y - 1, p.x + p.width + 1, p.y + p.depth + 1);
    for (const h of houses) {
      const r = Math.hypot(h.lotW, h.lotD) / 2 + 1.5;
      mark(h.x - r, h.z - r, h.x + r, h.z + r);
    }
    for (const e of edges) {
      const half = e.width / 2 + 2.5;
      for (let t = 0; t <= e.len; t += 1.5) {
        const x = e.x1 + e.dx * t;
        const z = e.z1 + e.dz * t;
        mark(x - half, z - half, x + half, z + half);
      }
    }
    // Groves: a coarse hash decides where trees cluster and where it's meadow.
    const grove = (i, j) => {
      const h = Math.sin(Math.floor(i / 4) * 127.1 + Math.floor(j / 4) * 311.7) * 43758.5453;
      return h - Math.floor(h);
    };
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        if (used[j * nx + i]) continue;
        const chance = 0.12 + grove(i, j) * 0.7;
        if (rand() > chance) continue;
        const x = core.minX + (i + 0.15 + rand() * 0.7) * C;
        const z = core.minZ + (j + 0.15 + rand() * 0.7) * C;
        trees.add(x, 0, z, 0.6 + rand() * 0.6, rand);
      }
    }
  }

  function buildPlots(cityBlocks) {
    const around = (b, pad, y1) => ({ x: b.x - pad, z: b.y - pad, w: b.width + pad * 2, d: b.depth + pad * 2, y0: 0, y1, heading: b.heading });
    addSlabs(cityBlocks.map((b) => around(b, SIDEWALK, SLAB_HEIGHT * 0.8)), kerbMaterial);
    addSlabs(cityBlocks.map((b) => around(b, SIDEWALK - KERB_WIDTH, SLAB_HEIGHT)), sidewalkMaterial);
    addSlabs(cityBlocks.map((b) => around(b, 0.05, SLAB_HEIGHT + 0.02)), blockMaterial);
  }

  /**
   * Collects trees from several builders into a few instanced meshes: broad
   * leafy trees with lumpy, many-lobed crowns, and some tiered conifers.
   */
  /**
   * Instances drawn in detail near the camera and as cheap stand-ins further
   * away. variants: [{ near: parts, far: parts }], parts: [{ geometry,
   * material, tint?, shadow?, shadowGeometry? }]. Each item is a matrix (and a colour, used
   * by tinted parts). Re-sorted a few times a second while the camera moves.
   */
  function createLod(variants, nearDist = LOD_NEAR, thin = null) {
    const items = variants.map(() => ({ mats: [], colors: [] }));
    const lod = {
      sets: [],
      last: { x: Infinity, y: Infinity, z: Infinity, t: -Infinity },
      add(v, matrix, color = null) {
        items[v].mats.push(matrix);
        items[v].colors.push(color);
      },
      flush(parent = cityGroup) {
        const share = thin ? quality[thin] : 1;
        lod.sets = variants.map((variant, v) => {
          let { mats, colors } = items[v];
          if (share < 1) {
            const keep = mats.map((m) => keepAt(m.elements[12], m.elements[14], share));
            mats = mats.filter((_, i) => keep[i]);
            colors = colors.filter((_, i) => keep[i]);
          }
          const n = mats.length;
          if (!n) return null;
          const xs = new Float32Array(n);
          const zs = new Float32Array(n);
          mats.forEach((m, i) => {
            xs[i] = m.elements[12];
            zs[i] = m.elements[14];
          });
          const make = (parts) =>
            parts.map((p) => {
              const mesh = new THREE.InstancedMesh(p.geometry, p.material, n);
              if (p.tint) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
              mesh.castShadow = false; // the shadow proxy below casts instead
              mesh.receiveShadow = !!p.receive;
              mesh.frustumCulled = false;
              mesh.count = 0;
              parent.add(mesh);
              return mesh;
            });
          // Shadow proxy: every item, simple shape, seen only by the moon's
          // shadow camera (layer 1). It never changes, so near/far swaps
          // don't need the shadow map redrawn.
          const caster = variant.far.find((p) => p.shadow) || variant.near.find((p) => p.shadow);
          if (caster) {
            const proxy = new THREE.InstancedMesh(caster.shadowGeometry || caster.geometry, caster.material, n);
            mats.forEach((m, i) => proxy.setMatrixAt(i, m));
            proxy.castShadow = true;
            proxy.frustumCulled = false;
            proxy.layers.set(1);
            parent.add(proxy);
          }
          return { mats, colors, xs, zs, n, near: make(variant.near), far: make(variant.far) };
        });
        currentLods.push(lod);
      },
      update(cam, now, force = false) {
        const { last } = lod;
        if (!force) {
          if (now - last.t < 0.2) return;
          if (Math.hypot(cam.x - last.x, cam.y - last.y, cam.z - last.z) < nearDist * lodScale * 0.05) return;
        }
        Object.assign(last, { x: cam.x, y: cam.y, z: cam.z, t: now });
        const near = nearDist * lodScale;
        const reach = near * near - cam.y * cam.y;
        for (const set of lod.sets) {
          if (!set) continue;
          let nn = 0;
          let nf = 0;
          for (let i = 0; i < set.n; i++) {
            const dx = set.xs[i] - cam.x;
            const dz = set.zs[i] - cam.z;
            const near = dx * dx + dz * dz < reach;
            const idx = near ? nn++ : nf++;
            for (const m of near ? set.near : set.far) {
              m.instanceMatrix.array.set(set.mats[i].elements, idx * 16);
              if (m.instanceColor && set.colors[i]) set.colors[i].toArray(m.instanceColor.array, idx * 3);
            }
          }
          for (const [list, count] of [[set.near, nn], [set.far, nf]]) {
            for (const m of list) {
              m.count = count;
              m.instanceMatrix.needsUpdate = true;
              if (m.instanceColor) m.instanceColor.needsUpdate = true;
            }
          }
        }
      },
    };
    return lod;
  }

  function createTreeBatch() {
    if (assets.trees) return createModelTreeBatch(assets.trees);
    const trunks = [];
    const crowns = [];
    const colors = [];
    const firs = [];
    const firColors = [];
    return {
      add(x, y, z, s, rand) {
        const turn = rand() * Math.PI * 2;
        if (rand() < 0.24) {
          const k = s * (0.85 + rand() * 0.35);
          trunks.push(placeMatrix(x, y, z, k, 0.7 * k, k));
          firs.push(placeMatrix(x, y + 0.45 * k, z, k, k * (1 + rand() * 0.3), k, turn));
          firColors.push(new THREE.Color(CONIFER_COLORS[Math.floor(rand() * CONIFER_COLORS.length)]));
          return;
        }
        trunks.push(placeMatrix(x, y, z, s, 1.1 * s, s));
        crowns.push(placeMatrix(x, y + 1.75 * s, z, 1.0 * s, (1.0 + rand() * 0.25) * s, 1.0 * s, turn));
        colors.push(new THREE.Color(TREE_COLORS[Math.floor(rand() * TREE_COLORS.length)]).offsetHSL(0, 0, (rand() - 0.5) * 0.05));
      },
      flush() {
        const keep = (m) => keepAt(m.elements[12], m.elements[14], quality.trees);
        const thin = (mats, cols) => {
          const k = mats.map(keep);
          return [mats.filter((_, i) => k[i]), cols && cols.filter((_, i) => k[i])];
        };
        const [crownMats, crownColors] = thin(crowns, colors);
        const [firMats, firCols] = thin(firs, firColors);
        addInstanced(new THREE.CylinderGeometry(0.1, 0.17, 1, 6).translate(0, 0.5, 0), trunkMaterial, trunks.filter(keep), { castShadow: true });
        addInstanced(createCrownGeometry(), crownMaterial, crownMats, { colors: crownColors, castShadow: true, receiveShadow: true });
        addInstanced(createFirGeometry(), crownMaterial, firMats, { colors: firCols, castShadow: true, receiveShadow: true });
      },
    };
  }
  /**
   * Photo-textured trees (trees.js): leaf cards near the camera, baked
   * impostors further out. The tint is kept close to white so the photos'
   * own greens show; it only nudges each tree's shade and warmth.
   */
  function createModelTreeBatch(models) {
    const broad = [];
    const conifers = [];
    models.forEach((m, i) => (m.conifer ? conifers : broad).push(i));
    const lod = createLod(
      models.map((m) => ({ near: m.near, far: m.far })),
      TREE_NEAR,
      'trees'
    );
    return {
      add(x, y, z, s, rand) {
        const conifer = rand() < 0.26 && conifers.length;
        const pool = conifer ? conifers : broad.length ? broad : conifers;
        const v = pool[Math.floor(rand() * pool.length)];
        const k = s * (1.9 + rand() * 0.6);
        const tints = conifer ? CONIFER_TINTS : LEAF_TINTS;
        const color = new THREE.Color(tints[Math.floor(rand() * tints.length)]);
        color.multiplyScalar(0.9 + rand() * 0.18);
        lod.add(v, placeMatrix(x, y, z, k, k * (0.9 + rand() * 0.25), k, rand() * Math.PI * 2), color);
      },
      flush() {
        lod.flush(cityGroup);
      },
    };
  }

  /**
   * Leftover lots: one plaza with a fountain near downtown, some parking
   * lots, and parks with trees for the rest.
   */
  function buildLots(parks, downtown, radius, rand, trees, lateParent, parkedCars) {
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
      } else if (small >= 15 && area <= 1600 && rand() < 0.4) {
        lot.kind = 'parking';
      } else {
        lot.kind = 'park';
      }
    }

    const slab = (p) => ({ x: p.x + inset, z: p.y + inset, w: p.width - inset * 2, d: p.depth - inset * 2, y0: 0, y1: PARK_HEIGHT });
    const byKind = (kind) => lots.filter((p) => p.kind === kind);
    addSlabs(byKind('park').map(slab), parkMaterial);
    addSlabs(byKind('plaza').map(slab), sidewalkMaterial);
    addSlabs(byKind('parking').map(slab), asphaltMaterial);

    // Parks: a footpath or two with benches and low lamps, and a loose
    // scatter of trees that keeps off the paths.
    const parkLots = byKind('park');
    const totalArea = parkLots.reduce((s, p) => s + p.width * p.depth, 0);
    const density = Math.min(1 / 13, MAX_TREES / Math.max(totalArea, 1));
    const paths = [];
    const benches = [];
    const bollards = [];
    const PATH = 1.7;
    for (const p of parkLots) {
      const margin = inset + 1.3;
      const lotPaths = [];
      const x0 = p.x + inset;
      const z0 = p.y + inset;
      const w = p.width - inset * 2;
      const d = p.depth - inset * 2;
      if (w >= 12 && d >= 12) {
        // One path along the lot's length, and a crossing one on big lots.
        const along = w >= d;
        const cut = 0.3 + rand() * 0.4;
        lotPaths.push(along ? { x: x0, z: z0 + d * cut - PATH / 2, w, d: PATH, along: true } : { x: x0 + w * cut - PATH / 2, z: z0, w: PATH, d, along: false });
        if (Math.min(w, d) >= 22 && rand() < 0.7) {
          const cut2 = 0.25 + rand() * 0.5;
          lotPaths.push(along ? { x: x0 + w * cut2 - PATH / 2, z: z0, w: PATH, d, along: false } : { x: x0, z: z0 + d * cut2 - PATH / 2, w, d: PATH, along: true });
        }
      }
      for (const path of lotPaths) {
        paths.push({ x: path.x, z: path.z, w: path.w, d: path.d, y0: PARK_HEIGHT - 0.05, y1: PARK_HEIGHT + 0.03 });
        const length = path.along ? path.w : path.d;
        for (let t = 4 + rand() * 3; t < length - 3; t += 7 + rand() * 4) {
          const side = rand() < 0.5 ? -1 : 1;
          const off = side * (PATH / 2 + 0.55);
          const [bx, bz] = path.along ? [path.x + t, path.z + PATH / 2 + off] : [path.x + PATH / 2 + off, path.z + t];
          if (rand() < 0.6) benches.push(placeMatrix(bx, PARK_HEIGHT, bz, 1, 1, 1, path.along ? 0 : Math.PI / 2));
          else {
            bollards.push(placeMatrix(bx, PARK_HEIGHT, bz, 1, 1, 1));
            bakeLights.push([bx, bz, 1.4, 6, LAMP_LIGHT.r * 0.55, LAMP_LIGHT.g * 0.55, LAMP_LIGHT.b * 0.55]);
          }
        }
      }
      const offPath = (x, z) => lotPaths.every((q) => x < q.x - 1.2 || x > q.x + q.w + 1.2 || z < q.z - 1.2 || z > q.z + q.d + 1.2);
      const count = Math.round(p.width * p.depth * density);
      for (let i = 0; i < count; i++) {
        const x = p.x + margin + rand() * (p.width - margin * 2);
        const z = p.y + margin + rand() * (p.depth - margin * 2);
        if (offPath(x, z)) {
          // Lower trees near the perimeter to keep sight lines into the park.
          const inset = Math.min(x - p.x, p.x + p.width - x, z - p.y, p.y + p.depth - z);
          trees.add(x, PARK_HEIGHT, z, 0.52 + Math.min(1, inset / 6) * (0.26 + rand() * 0.8), rand);
        }
      }
    }
    addSlabs(paths, pathMaterial);
    addInstanced(mergeGeometries([
      new THREE.BoxGeometry(1.3, 0.075, 0.43).translate(0, 0.41, 0),
      new THREE.BoxGeometry(1.3, 0.32, 0.06).translate(0, 0.66, -0.18),
    ]), woodMaterial, benches, { castShadow: true, parent: lateParent });
    addInstanced(mergeGeometries([
      new THREE.BoxGeometry(0.08, 0.41, 0.34).translate(-0.52, 0.205, 0),
      new THREE.BoxGeometry(0.08, 0.41, 0.34).translate(0.52, 0.205, 0),
    ]), poleMaterial, benches, { parent: lateParent });
    addInstanced(new THREE.CylinderGeometry(0.05, 0.07, 1.3, 6).translate(0, 0.65, 0), poleMaterial, bollards, { parent: lateParent });
    addInstanced(new THREE.SphereGeometry(0.16, 10, 8).translate(0, 1.38, 0), lampMaterial, bollards, { parent: lateParent });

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
      const single = usableShort < pair;
      const pairs = single ? 1 : Math.floor((usableShort + AISLE) / (pair + AISLE));
      const usedShort = single ? BAY_DEPTH + AISLE : pairs * pair + (pairs - 1) * AISLE;
      let c = margin + (usableShort - usedShort) / 2;
      const bays = Math.floor((long - margin * 2) / BAY);
      const start = (long - bays * BAY) / 2;
      const toWorld = (a, b) => (alongX ? [p.x + a, p.y + b] : [p.x + b, p.y + a]);

      for (let k = 0; k < pairs; k++) {
        for (const rowStart of single ? [c] : [c, c + BAY_DEPTH + AISLE]) {
          for (let i = 0; i <= bays; i++) {
            const [x, z] = toWorld(start + i * BAY, rowStart + BAY_DEPTH / 2);
            stripes.push(alongX ? boxMatrix(x, PARK_HEIGHT + 0.06, z, 0.14, 1, BAY_DEPTH * 0.9) : boxMatrix(x, PARK_HEIGHT + 0.06, z, BAY_DEPTH * 0.9, 1, 0.14));
            if (i === bays || rand() > 0.68) continue;
            const [px, pz] = toWorld(start + (i + 0.5) * BAY, rowStart + BAY_DEPTH / 2);
            const heading = (alongX ? Math.PI / 2 : 0) + (rand() < 0.5 ? Math.PI : 0) + (rand() - 0.5) * 0.08;
            parkedCars.add(px, PARK_HEIGHT, pz, heading, rand);
          }
        }
        c += pair + AISLE;
      }
    }
    addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), markingMaterial, stripes);
  }

  /**
   * The river along one side: water, stone embankments, reflections of the
   * lamps along the banks, and a suspension bridge across it.
   */
  function buildRiver({ river, bridge }, lampPoints, rand, trees, roads) {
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

    // A narrow, continuous promenade follows the landward side of each
    // bank. Build it from the sampled river itself so no grass breaks the path.
    const bankPaths = [];
    const bankRails = [];
    const bridgeAlong = bridge ? (axis === 'x' ? bridge.z1 : bridge.x1) : Infinity;
    for (const key of ['near', 'far']) {
      const land = Math.sign(samples[0][key] - samples[0][key === 'near' ? 'far' : 'near']);
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1], b = samples[i];
        if (Math.abs((a.a + b.a) / 2 - bridgeAlong) > 900 && bridge) continue;
        // Leave the bridge approach unobstructed.
        if (Math.min(Math.abs(a.a - bridgeAlong), Math.abs(b.a - bridgeAlong)) < (bridge?.width || 0) / 2 + 3) continue;
        const [x1, z1] = at(a[key] + land * 1.85, a.a);
        const [x2, z2] = at(b[key] + land * 1.85, b.a);
        const len = Math.hypot(x2 - x1, z2 - z1);
        const rot = Math.atan2(z1 - z2, x2 - x1);
        bankPaths.push(placeMatrix((x1 + x2) / 2, 0, (z1 + z2) / 2, len + 0.18, 0.22, 1.65, rot));
        if (i % 2 === 0) {
          const [rx, rz] = at(b[key] + land * 0.85, b.a);
          bankRails.push(placeMatrix(rx, 0.22, rz, 1, 1, 1, rot));
        }
      }
    }
    addInstanced(unitBox(), sidewalkMaterial, bankPaths, { receiveShadow: true });
    addInstanced(new THREE.CylinderGeometry(0.035, 0.06, 0.7, 8).translate(0, 0.35, 0), poleMaterial, bankRails);
    // Stone coping piers articulate the waterline along both banks.
    const coping = [];
    for (let i = 0; i < samples.length; i += 3) {
      const s = samples[i];
      if (bridge && Math.abs(s.a - (axis === 'x' ? bridge.z1 : bridge.x1)) < bridge.width / 2 + 1) continue;
      for (const c of [s.near, s.far]) {
        const [x, z] = at(c, s.a);
        coping.push(boxMatrix(x, 0, z, 1.32, 0.82, 1.32));
      }
    }
    addInstanced(unitBox(), kerbMaterial, coping);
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
        if (i > 0 && (!bridge || Math.abs((samples[i-1].a+smp.a)/2-bridgeAlong) > bridge.width/2+step/2)) {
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
    for (const p of lampPoints) {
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
      streaks.push(boxMatrix(x, WATER_LEVEL + 0.15, z, w, 1, d));
    }
    const glints = addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), reflectionMaterial, streaks);

    // Islands: a sandy rim around a grassy, wooded hump.
    for (const isl of river.islands || []) {
      const islandRand = mulberry32(Math.floor(isl.seed * 1e9));
      const lumps = [islandRand() * 6.28, islandRand() * 6.28];
      const outline = (grow) => {
        const pts = [];
        for (let i = 0; i < 40; i++) {
          const t = (i / 40) * Math.PI * 2;
          const r = 1 + 0.12 * Math.sin(t * 2 + lumps[0]) + 0.07 * Math.sin(t * 5 + lumps[1]);
          pts.push(at(isl.c + Math.sin(t) * (isl.wid / 2) * r * grow, isl.a + Math.cos(t) * (isl.len / 2) * r * grow));
        }
        return pts;
      };
      addPrism(outline(1), 0, WATER_LEVEL + 0.45, sandMaterial);
      addPrism(outline(0.8), 0, WATER_LEVEL + 0.8, islandGrassMaterial);
      const count = Math.round((isl.len * isl.wid) / 22);
      for (let i = 0; i < count; i++) {
        const ang = islandRand() * Math.PI * 2;
        const rr = Math.sqrt(islandRand()) * 0.62;
        const [x, z] = at(isl.c + Math.sin(ang) * (isl.wid / 2) * rr, isl.a + Math.cos(ang) * (isl.len / 2) * rr);
        trees.add(x, WATER_LEVEL + 0.8, z, 0.7 + islandRand() * 0.6, islandRand);
      }
    }

    if (!bridge) return glints;
    const lo = bridge.waterFrom;
    const hi = bridge.waterTo;
    const width = hi - lo;
    const alongCentre = axis === 'x' ? (bridge.z1 + bridge.z2) / 2 : (bridge.x1 + bridge.x2) / 2;

    const horizontal = axis === 'x';
    const bx = (bridge.x1 + bridge.x2) / 2;
    const bz = (bridge.z1 + bridge.z2) / 2;
    // Extrude the same piecewise-linear profile used by the road and vehicles.
    const ribbon = (from, to, offset, width, lower, upper, material) => {
      const positions = [], indices = [];
      for (const t of roadSamples(bridge, from, to)) {
        const y = roadElevation(bridge,t);
        for (const [o,h] of [[-width/2,lower],[-width/2,upper],[width/2,upper],[width/2,lower]]) {
          const side = offset + o;
          positions.push(bridge.x1 + bridge.dx*t - bridge.dz*side,y+h,bridge.z1 + bridge.dz*t + bridge.dx*side);
        }
        const k = positions.length / 3 - 4;
        if (k > 0) for (let j=0;j<4;j++) {
          const next=(j+1)%4;
          indices.push(k-4+j,k+next,k+j,k-4+j,k-4+next,k+next);
        }
      }
      const last=positions.length/3-4;
      indices.push(0,1,2,0,2,3,last,last+2,last+1,last,last+3,last+2);
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const mesh=new THREE.Mesh(geo,material);
      mesh.castShadow=true;
      mesh.receiveShadow=true;
      cityGroup.add(mesh);
    };
    const crossing = roads.edges.find(e => e.profile === bridge.profile);
    const junctions = roadJunctions(roads.edges);
    const start = crossing ? junctions.clearance(crossing, crossing.a) : 4;
    const end = crossing ? bridge.len-junctions.clearance(crossing, crossing.b) : bridge.len-4;
    ribbon(bridge.riseStart,bridge.fallEnd,0,bridge.width,-0.48,-0.02,bridgeMaterial);
    for (const side of [-1,1]) {
      ribbon(start,end,side*(bridge.width/2-bridge.sidewalk/2),bridge.sidewalk,-0.02,0.16,sidewalkMaterial);
      ribbon(bridge.riseStart+0.5,bridge.fallEnd-0.5,side*(bridge.width/2-0.12),0.24,0.16,0.7,stoneMaterial);
    }

    // Inset running lights follow both rails over the water.
    const reflectors = [];
    for (let c = lo + 2; c < hi; c += 5) {
      for (const side of [-1, 1]) {
        const [x, z] = at(c, alongCentre + side * (bridge.width / 2 - 0.15));
        const [w, d] = size(0.48, 0.2);
        reflectors.push(boxMatrix(x, bridge.deck + 0.7, z, w, 0.09, d));
      }
    }
    addInstanced(unitBox(), lampMaterial, reflectors);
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
    return glints;
  }

  /** Gaps inside districts become small raised gardens with a few trees. */
  function buildCourtyards(pockets, rand, trees) {
    const inset = 0.35;
    const lots = pockets.filter((p) => p.width > inset * 2 + 1.5 && p.depth > inset * 2 + 1.5);
    const top = (p) => SLAB_HEIGHT + INNER_SLAB_RISE * (p.level + 1) + 0.06;
    addSlabs(
      lots.map((p) => ({ x: p.x + inset, z: p.y + inset, w: p.width - inset * 2, d: p.depth - inset * 2, y0: 0, y1: top(p), heading: p.heading })),
      parkMaterial
    );
    for (const p of lots) {
      // Squares are airier than the little gardens between buildings.
      const count = Math.min(220, Math.max(1, Math.round((p.width * p.depth) / (p.square ? 26 : 11))));
      const margin = inset + 0.9;
      for (let i = 0; i < count; i++) {
        const lx = (rand() - 0.5) * Math.max(0, p.width - margin * 2);
        const lz = (rand() - 0.5) * Math.max(0, p.depth - margin * 2);
        const [x, z] = fromRect(p, lx, lz);
        trees.add(x, top(p), z, 0.55 + rand() * 0.45, rand);
      }
    }
  }

  /**
   * Suburban homes, each on its own lot facing the street: lawn, house with
   * framed windows (some lit), front door and porch light, gable or hip roof,
   * often a garage with a driveway (and a car on it), back-garden fence and
   * the odd pool. Low apartment blocks get flat roofs and rows of windows.
   */
  function buildHouses(houses, trees, outskirtsTrees, rand, parked) {
    for (const t of outskirtsTrees) trees.add(t.x, t.y ?? 0, t.z, t.s, rand);
    if (!houses.length) return;
    const P = {
      lawn: [], lawnC: [], walls: [], wallC: [], gable: [], gableC: [], hip: [], hipC: [], flat: [],
      chimney: [], door: [], porch: [], frame: [], win: [], winC: [], garageDoor: [],
      drive: [], fence: [], fenceC: [], pool: [], deck: [],
    };
    // Modelled houses (src/houses.js), detailed near the camera.
    const houseModels = assets.houses;
    const houseLod = houseModels
      ? createLod(
          houseModels.map((m) => ({
            near: [{ geometry: m.near, material: assets.houseMaterial, shadow: true, receive: true }],
            far: [{ geometry: m.far, material: assets.houseFarMaterial, shadow: true }],
          })),
          // Window frames stand only a few cm proud of the walls: keep the
          // detail close enough that depth precision never makes it flicker.
          HOUSE_NEAR
        )
      : null;
    for (const h of houses) {
      const c = Math.cos(h.heading);
      const n = Math.sin(h.heading);
      // Local (lx, lz) to world; local +z faces the street.
      const at = (lx, lz) => [h.x + lx * c + lz * n, h.z - lx * n + lz * c];
      const put = (list, lx, y, lz, w, hh, d, turn = 0) => {
        const [x, z] = at(lx, lz);
        list.push(placeMatrix(x, y, z, w, hh, d, h.heading + turn));
      };
      let front = h.d / 2;
      const backDepth = h.lotD - h.d - h.setback;
      const lotMid = (front + h.setback - (front + backDepth)) / 2;
      const g = h.garage;
      const bodyX = g ? -g * 1.5 : 0;
      let gx = g * (h.w / 2);
      let doorX = null;

      // One shade for every lawn: lots on a bend overlap a little, and two
      // different greens at the same height flicker against each other.
      put(P.lawn, 0, 0, lotMid, h.lotW, 0.16, h.lotD);
      P.lawnC.push(LAWN_COLOR);
      const wallColor = new THREE.Color(HOUSE_COLORS[Math.floor(h.tone * HOUSE_COLORS.length)]);
      const roofColor = new THREE.Color(ROOF_COLORS[Math.floor(h.roofTone * ROOF_COLORS.length)]);

      // A modelled house where there is one (apartment blocks stay
      // built-in): one matching the plot's storeys, roof and garage side,
      // scaled to fit it.
      const modelled = houseLod && h.kind === 'house';
      if (modelled) {
        const storeys = h.h > 3 ? 2 : 1;
        const fits = houseModels.map((m, i) => [m, i]).filter(([m]) => m.spec.storeys === storeys && m.spec.roof === h.roof && m.spec.garage === g);
        const pool = fits.length ? fits : houseModels.map((m, i) => [m, i]);
        const [m, v] = pool[Math.floor(h.seed * pool.length)];
        const span = h.w + (g ? 3 : 0);
        const fitX = (span + 0.4) / m.size.x;
        const fitZ = (h.d + 0.6) / m.size.z;
        const sc = Math.min(fitX, fitZ) * (0.96 + rand() * 0.06);
        // A little extra width (never depth) where the plot is wider.
        const sx = sc * Math.min(1.12, Math.max(1, fitX / fitZ));
        const [x, z] = at(0, 0);
        houseLod.add(v, placeMatrix(x, 0.1, z, sx, sc, sc, h.heading));
        front = m.frontZ * sc;
        gx = m.garageX * sx;
        doorX = m.doorX * sx;
      }

      if (!modelled) {
      put(P.walls, bodyX, 0, 0, h.w, h.h, h.d);
      P.wallC.push(wallColor);
      if (h.roof === 'flat') {
        put(P.flat, bodyX, h.h, 0, h.w + 0.2, 0.25, h.d + 0.2);
      } else {
        const roofH = Math.min(h.w, h.d) * (h.roof === 'hip' ? 0.36 : 0.42);
        put(h.roof === 'hip' ? P.hip : P.gable, bodyX, h.h - 0.02, 0, h.w + 0.5, roofH, h.d + 0.55);
        (h.roof === 'hip' ? P.hipC : P.gableC).push(roofColor);
        if (rand() < 0.4) put(P.chimney, bodyX + h.w * 0.28 * (rand() < 0.5 ? -1 : 1), h.h, -h.d * 0.12, 0.42, roofH * 0.85 + 0.5, 0.42);
      }
      }

      // Garage, its door, and a driveway to the street (with a car, often).
      if (g) {
        if (!modelled) {
          put(P.walls, gx, 0, front - 1.7, 3, 1.75, 3.4);
          P.wallC.push(wallColor);
          put(P.gable, gx, 1.73, front - 1.7, 3.4, 0.75, 3.7);
          P.gableC.push(roofColor);
          put(P.garageDoor, gx, 0.05, front + 0.02, 2.3, 1.35, 0.06);
        }
        put(P.drive, gx, 0, front + h.setback / 2 + 0.7, 2.6, 0.26, h.setback + 1.6);
        if (h.car) {
          const [x, z] = at(gx, front + h.setback * 0.55);
          parked.add(x, 0.26, z, h.heading - Math.PI / 2 + (rand() < 0.5 ? Math.PI : 0), rand);
        }
      }
      // Front door, step and porch light; path to the pavement.
      doorX ??= bodyX + (g ? -g : rand() < 0.5 ? -1 : 1) * h.w * 0.18;
      const pathLength = Math.max(0.4, h.d / 2 + h.setback + 0.32 - front);
      put(P.drive, doorX, 0, front + pathLength / 2, 0.8, 0.24, pathLength);
      if (h.setback > 2.5 && h.lit > 0.55) {
        const side = g ? -g : Math.sign(doorX) || 1;
        const postX = doorX + side * 0.67;
        if (Math.abs(postX) < h.lotW / 2 - 0.3) {
          put(P.frame, postX, 0.16, front + h.setback - 0.55, 0.13, 0.5, 0.13);
          put(P.porch, postX, 0.66, front + h.setback - 0.55, 0.16, 0.12, 0.16);
        }
      }
      if (!modelled) {
      put(P.door, doorX, 0.12, front + 0.03, 0.58, 1.05, 0.06);
      put(P.drive, doorX, 0, front + 0.45, 1.1, 0.34, 0.8);
      if (h.lit > 0.25) put(P.porch, doorX + 0.5, 1.15, front + 0.06, 0.12, 0.16, 0.08);

      // Windows on every face, storey by storey, some warmly lit.
      const storeys = Math.max(1, Math.floor(h.h / 1.5));
      const litChance = 0.25 + h.lit * 0.5;
      const addWindow = (lx, y, lz, alongX) => {
        const [fw, fd] = alongX ? [0.78, 0.05] : [0.05, 0.78];
        put(P.frame, lx, y - 0.04, lz, fw, 0.76, fd);
        const [ww, wd] = alongX ? [0.62, 0.07] : [0.07, 0.62];
        put(P.win, lx, y, lz, ww, 0.6, wd);
        P.winC.push(rand() < litChance ? WINDOW_LIT[Math.floor(rand() * WINDOW_LIT.length)] : WINDOW_DARK);
      };
      for (let k = 0; k < storeys; k++) {
        const y = 0.55 + k * 1.5;
        const across = Math.max(1, Math.round(h.w / 1.6));
        for (let i = 0; i < across; i++) {
          const lx = bodyX - h.w / 2 + (h.w * (i + 0.5)) / across;
          if (k > 0 || Math.abs(lx - doorX) > 0.7) addWindow(lx, y, front + 0.01, true);
          addWindow(lx, y, -front - 0.01, true);
        }
        for (const side of [-1, 1]) {
          if (g && side === g) continue; // the garage covers that side
          addWindow(bodyX + side * (h.w / 2 + 0.01), y, 0, false);
        }
      }
      }

      // Back garden: fence, pool and deck.
      const backZ = -(front + backDepth);
      if (h.fence) {
        const fc = new THREE.Color(rand() < 0.5 ? '#c9c2b2' : '#6e5440');
        put(P.fence, 0, 0, backZ + 0.05, h.lotW, 0.75, 0.08);
        put(P.fence, -h.lotW / 2 + 0.05, 0, (backZ - front) / 2, 0.08, 0.75, backDepth + 0.1);
        put(P.fence, h.lotW / 2 - 0.05, 0, (backZ - front) / 2, 0.08, 0.75, backDepth + 0.1);
        P.fenceC.push(fc, fc, fc);
      }
      if (h.pool && backDepth > 4.5) {
        const pz = -front - 1 - Math.min(backDepth - 2, 3.2) / 2 - 0.3;
        put(P.deck, bodyX, 0, pz, 4.4, 0.26, 3.1);
        put(P.pool, bodyX, 0.1, pz, 3.4, 0.26, 2.1);
      }
    }

    houseLod?.flush(cityGroup);
    const late = { castShadow: true, receiveShadow: true };
    addInstanced(unitBox(), lawnMaterial, P.lawn, { colors: P.lawnC, receiveShadow: true });
    addInstanced(unitBox(), houseMaterial, P.walls, { colors: P.wallC, ...late });
    const gableG = createGableRoof();
    const hipG = createHipRoof();
    addInstanced(gableG, roofMaterial, P.gable, { colors: P.gableC, ...late });
    addInstanced(hipG, roofMaterial, P.hip, { colors: P.hipC, ...late });
    addInstanced(unitBox(), parapetMaterial, P.flat, { colors: P.flat.map(() => new THREE.Color('#5d6370')), ...late });
    addInstanced(unitBox(), brickMaterial, P.chimney, { castShadow: true });
    addInstanced(unitBox(), woodMaterial, P.door);
    addInstanced(unitBox(), porchMaterial, P.porch);
    addInstanced(unitBox(), trimMaterial, P.frame);
    addInstanced(unitBox(), houseWindowMaterial, P.win, { colors: P.winC });
    addInstanced(unitBox(), garageDoorMaterial, P.garageDoor);
    addInstanced(unitBox(), sidewalkMaterial, P.drive, { receiveShadow: true });
    addInstanced(unitBox(), houseMaterial, P.fence, { colors: P.fenceC, castShadow: true });
    addInstanced(unitBox(), poolWaterMaterial, P.pool);
    addInstanced(unitBox(), sidewalkMaterial, P.deck, { receiveShadow: true });
  }

  /** Boats cruising the river with their lights on, well clear of the bridge. */
  function buildBoats({ river, bridge }, rand, parent) {
    if (!river) return null;
    const { axis, samples } = river;
    const a0 = samples[0].a;
    const stepA = samples[1].a - a0;
    const mid = (a) => {
      const f = THREE.MathUtils.clamp((a - a0) / stepA, 0, samples.length - 1.001);
      const i = Math.floor(f);
      const t = f - i;
      const s0 = samples[i];
      const s1 = samples[i + 1];
      return { near: s0.near + (s1.near - s0.near) * t, far: s0.far + (s1.far - s0.far) * t };
    };
    const bridgeAt = bridge ? (axis === 'x' ? (bridge.z1 + bridge.z2) / 2 : (bridge.x1 + bridge.x2) / 2) : 0;
    const count = 3 + Math.floor(rand() * 4);
    const boats = [];
    for (let i = 0; i < count; i++) {
      const side = rand() < 0.5 ? -1 : 1;
      const from = bridgeAt + side * 30;
      const to = bridgeAt + side * (260 + rand() * 300);
      boats.push({ from: Math.min(from, to), to: Math.max(from, to), a: 0, lane: 0.3 + rand() * 0.4, v: (3 + rand() * 3) * (rand() < 0.5 ? 1 : -1), phase: rand() * 10 });
      const b = boats[boats.length - 1];
      // Keep opposing traffic on separate sides of the channel.
      b.lane = (b.v > 0 ? 0.28 : 0.72) + (b.lane - 0.5) * 0.35;
      b.a = b.from + rand() * (b.to - b.from);
    }
    const channel = (a, lane) => {
      const banks = mid(a);
      let c = banks.near + (banks.far - banks.near) * lane;
      for (const island of river.islands || []) {
        const distance = Math.abs(a - island.a);
        const half = island.len * 0.62 + 3;
        if (distance >= half + 18) continue;
        const bank = lane < 0.5 ? banks.near : banks.far;
        const rim = island.c + Math.sign(bank - island.c) * island.wid * 0.62;
        const weight = 1 - THREE.MathUtils.smoothstep(distance, half, half + 18);
        c = THREE.MathUtils.lerp(c, (bank + rim) / 2, weight);
      }
      return c;
    };
    const model = createBoatModel();
    const blank = boats.map(() => new THREE.Matrix4());
    const roll = new THREE.Quaternion();
    const forward = new THREE.Vector3(1, 0, 0);
    const hulls = addInstanced(model.hull, boatMaterial, blank, { colors: boats.map(() => new THREE.Color(rand() < 0.6 ? '#e8e6df' : '#2d3a52')), parent });
    const lights = addInstanced(model.windows, houseWindowMaterial, blank, { colors: boats.map(() => WINDOW_LIT[0]), parent });
    for (const m of [hulls, lights]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
    }
    function update(delta, now) {
      boats.forEach((b, i) => {
        b.a += b.v * delta;
        if (b.a > b.to) b.a = b.from;
        if (b.a < b.from) b.a = b.to;
        const c = channel(b.a, b.lane);
        const c2 = channel(b.a + Math.sign(b.v) * 4, b.lane);
        const [x, z] = axis === 'x' ? [c, b.a] : [b.a, c];
        const [x2, z2] = axis === 'x' ? [c2, b.a + Math.sign(b.v) * 4] : [b.a + Math.sign(b.v) * 4, c2];
        // Slip in and out of view at the ends of the run.
        const edge = Math.min(b.a - b.from, b.to - b.a);
        const sc = smooth(THREE.MathUtils.clamp(edge / 12, 0, 1));
        tmpMatrix.compose(
          tmpVec.set(x, WATER_LEVEL - 0.25 + Math.sin(now * 1.3 + b.phase) * 0.05, z),
          tmpQuat.setFromAxisAngle(Y_AXIS, Math.atan2(-(z2 - z), x2 - x))
            .multiply(roll.setFromAxisAngle(forward, 0.043 * Math.sin(now * 1.6 + b.phase))),
          tmpScale.set(sc, sc, sc)
        );
        hulls.setMatrixAt(i, tmpMatrix);
        lights.setMatrixAt(i, tmpMatrix);
      });
      hulls.instanceMatrix.needsUpdate = true;
      lights.instanceMatrix.needsUpdate = true;
    }
    update(0, 0);
    return { update };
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
        new THREE.CylinderGeometry(0.07, 0.07, 0.28, 6).translate(0, 0.65, 0),
      ]),
      heliMaterial
    );
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(5, 0.05, 0.18), heliMaterial);
    rotor.position.y = 0.8;
    heli.add(rotor);
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 1, 1, 28, 1, true).translate(0, -0.5, 0), searchlightMaterial);
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), searchPoolMaterial);
    group.add(heli, cone, pool);
    const heliState = { angle: rand() * Math.PI * 2, speed: 11 / orbit };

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
        pos.y += plane.t * 0.026;
        const pulse = (now + plane.phase) % 1.6;
        const strobe = pulse < 0.08 || (pulse > 0.2 && pulse < 0.28);
        setLight(i * 3, pos, strobe ? white : off);
        setLight(i * 3 + 1, pos.clone().sub(wing), red);
        setLight(i * 3 + 2, pos.clone().add(wing), green);
      });

      heliState.angle += heliState.speed * delta;
      const a = heliState.angle;
      pos.set(downtown.x + Math.cos(a) * orbit, heliAltitude + Math.sin(now * 0.5) * 1.5, downtown.z + Math.sin(a) * orbit);
      heli.position.copy(pos);
      // Bank inward, with the nose tangent to the orbit.
      heli.rotation.set(-Math.atan(11 * 11 / (orbit * 9.81)), -a - Math.PI / 2, -0.045, 'YXZ');
      rotor.rotation.y = now * 23;
      setLight(planeCount * 3, pos.clone().add(new THREE.Vector3(0, -0.7, 0)), (now * 1.25) % 1 < 0.12 ? red : off);
      setLight(planeCount * 3 + 1, pos.clone().add(new THREE.Vector3(0, 0.8, 0)), off);

      // The searchlight sweeps ahead of the helicopter, inside its circle.
      const sweep = a + 0.7 + Math.sin(now * 0.37) * 0.35;
      target.set(downtown.x + Math.cos(sweep) * orbit * 0.55, 0, downtown.z + Math.sin(sweep) * orbit * 0.55);
      const beam = target.clone().sub(pos);
      const beamLength = beam.length();
      const spread = Math.min(12, beamLength * 0.115);
      cone.position.copy(pos);
      cone.quaternion.setFromUnitVectors(up, beam.normalize().negate());
      cone.scale.set(spread, beamLength, spread);
      pool.position.set(target.x, 0.12, target.z);
      pool.scale.set(spread * 2.6, 1, spread * 2.6);

      geometry.attributes.position.needsUpdate = true;
      geometry.attributes.color.needsUpdate = true;

    }
    update(0, 0);
    return { update, group, cone, pool };
  }

  /**
   * Dresses the road network. Outside the paved city core every road gets
   * an asphalt surface (plus pavements along suburban streets and turning
   * circles at cul-de-sacs); everywhere: markings by the kind of road
   * (arterials: double centre line and lane lines; avenues and suburban
   * roads: a dashed centre line; local streets: none), traffic lights with a
   * zebra crossing and stop line on each approach at signalled junctions,
   * and street lamps whose arms reach out over the road. Returns the lamp
   * positions.
   */
  function buildStreets(roads, core, rand, parked, lots = [], blocks = []) {
    const { nodes, edges } = roads;
    const inCore = (x, z) => x > core.minX + 2 && x < core.maxX - 2 && z > core.minZ + 2 && z < core.maxZ - 2;
    const headingOf = (ux, uz) => Math.atan2(-uz, ux);
    const junctions = roadJunctions(edges);
    const clearAt = junctions.clearance;

    // All asphalt stops at the shared approach cut. Junction polygons and the
    // vehicle collision course use these very same vertices.
    const surface = [], roadUV = [], walks = [], pavements = [], kerbs = [];
    const quad = (list, ax, az, bx, bz, half, y, yEnd = y) => {
      const nx = -(bz - az), nz = bx - ax;
      const l = Math.hypot(nx, nz) || 1;
      const ox = nx / l * half, oz = nz / l * half;
      list.push(ax - ox, y, az - oz, bx + ox, yEnd, bz + oz, bx - ox, yEnd, bz - oz,
        ax - ox, y, az - oz, ax + ox, y, az + oz, bx + ox, yEnd, bz + oz);
    };
    const roadStrip = (list, e, start, end, off, half, lift = 0) => {
      if (end - start < 0.001) return;
      const samples = roadSamples(e, start, end);
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1], b = samples[i];
        const ax = e.x1 + e.dx * a - e.dz * off, az = e.z1 + e.dz * a + e.dx * off;
        const bx = e.x1 + e.dx * b - e.dz * off, bz = e.z1 + e.dz * b + e.dx * off;
        quad(list, ax, az, bx, bz, half, roadElevation(e,a) + lift, roadElevation(e,b) + lift);
        if (list === surface) roadUV.push(-1,a/e.len,1,b/e.len,-1,b/e.len,-1,a/e.len,1,a/e.len,1,b/e.len);
      }
    };
    for (const e of edges) {
      const ca = junctions.trim(e, e.a), cb = junctions.trim(e, e.b);
      roadStrip(surface, e, ca, e.len - cb, 0, carriageWidth(e) / 2);
      if (e.profile) continue; // bridge pavements follow the same profile in buildRiver
      const walk = e.sidewalk || e.outsideWalk;
      const from = clearAt(e, e.a), to = e.len - clearAt(e, e.b);
      if (!walk || to - from < 0.12) continue;
      for (const side of [-1, 1]) {
        const offset = side * (carriageWidth(e) / 2 + walk / 2);
        const x = e.x1 - e.dz * offset;
        const z = e.z1 + e.dx * offset;
        const intervals = [];
        // Existing plot pavements already occupy these stretches. Fill their
        // gaps without placing coincident faces along the same kerb.
        if (e.sidewalk) for (const block of blocks) {
          const pad = SIDEWALK;
          if (Math.abs(e.dz) < 0.0001 && z >= block.y-pad && z <= block.y+block.depth+pad) {
            const a=(block.x-pad-x)/e.dx, b=(block.x+block.width+pad-x)/e.dx;
            intervals.push([Math.min(a,b),Math.max(a,b)]);
          } else if (Math.abs(e.dx) < 0.0001 && x >= block.x-pad && x <= block.x+block.width+pad) {
            const a=(block.y-pad-z)/e.dz, b=(block.y+block.depth+pad-z)/e.dz;
            intervals.push([Math.min(a,b),Math.max(a,b)]);
          }
        }
        const addPavement = (a,b) => {
          if (b-a < 0.12) return;
          const mid=(a+b)/2;
          pavements.push(placeMatrix(x+e.dx*mid,0,z+e.dz*mid,b-a,SLAB_HEIGHT-0.025,walk,headingOf(e.dx,e.dz)));
          const kerb=side*(carriageWidth(e)/2+0.055);
          kerbs.push(placeMatrix(e.x1+e.dx*mid-e.dz*kerb,ROAD_LEVEL,e.z1+e.dz*mid+e.dx*kerb,
            b-a,SLAB_HEIGHT-ROAD_LEVEL-0.012,0.09,headingOf(e.dx,e.dz)));
        };
        intervals.sort((a,b)=>a[0]-b[0]);
        let cursor=from;
        for (const [a,b] of intervals) {
          if (b<=cursor || a>=to) continue;
          addPavement(cursor,Math.min(a,to));
          cursor=Math.max(cursor,b);
        }
        addPavement(cursor,to);
      }
    }
    for (const [id, points] of junctions.polygons) {
      const n = nodes[id];
      for (let j = 0; j < points.length; j++) {
        const a = points[j], b = points[(j + 1) % points.length];
        surface.push(n.x, ROAD_LEVEL, n.z, a[0], ROAD_LEVEL, a[1], b[0], ROAD_LEVEL, b[1]);
      }
    }
    addInstanced(unitBox(), sidewalkMaterial, pavements, { receiveShadow: true });
    addInstanced(unitBox(), kerbMaterial, kerbs, { receiveShadow: true });
    const toMesh = (list, material) => {
      if (!list.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(list, 3));
      if (list === surface) {
        // Junction polygons follow all strips. Zero UVs leave them unworn.
        const uv = new Float32Array(list.length / 3 * 2);
        uv.set(roadUV);
        g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      }
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, material);
      m.receiveShadow = true;
      cityGroup.add(m);
    };
    toMesh(surface, roadMaterial);
    // Enclosed access lanes stay useful as pedestrian promenades, separate
    // from the road graph and with an uninterrupted paved surface.
    for (const e of roads.walkways || []) quad(walks, e.x1, e.z1, e.x2, e.z2, Math.max(0.8, e.width / 2 - SIDEWALK), SLAB_HEIGHT - 0.025);
    toMesh(walks, sidewalkMaterial);

    // Zebra crossings: one across each approach to a signalled junction,
    // just outside the junction, with the stop line behind it. A crossing
    // is left out where it would reach another junction, overlap another
    // crossing or touch a park or parking lot (or the street is too short).
    const ZEBRA_FROM = 0.5; // gap between the junction and the crossing
    const ZEBRA_DEPTH = 2.1;
    const zebras = [];
    const stopBars = [];
    const zebraBoxes = [];
    const markedFrom = new Map(); // `${edge}:${node}` -> where lines may start
    const boxOf = (cx, cz, ux, uz, along, across) => {
      const hx = Math.abs(ux) * along + Math.abs(uz) * across;
      const hz = Math.abs(uz) * along + Math.abs(ux) * across;
      return { x0: cx - hx, x1: cx + hx, z0: cz - hz, z1: cz + hz };
    };
    const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;
    const junctionBoxes = [];
    nodes.forEach((n, ni) => {
      if (n.edges.length > 2) junctionBoxes.push({ ni, x0: n.x - n.width / 2, x1: n.x + n.width / 2, z0: n.z - n.width / 2, z1: n.z + n.width / 2 });
    });
    const lotBoxes = lots.map((p) => ({ x0: p.x, x1: p.x + p.width, z0: p.y, z1: p.y + p.depth }));
    nodes.forEach((n, ni) => {
      if (n.edges.length < 3 || n.edges.some(ei => edges[ei].elev)) return;
      if (!(n.signal >= 0) && (!inCore(n.x, n.z) || !n.edges.some(ei => edges[ei].kind === 'avenue'))) return;
      for (const ei of n.edges) {
        const e = edges[ei];
        const toward = e.b === ni ? 1 : -1;
        const ux = e.dx * toward;
        const uz = e.dz * toward;
        const cl = clearAt(e, ni);
        const other = toward > 0 ? e.a : e.b;
        // Room for both ends' crossings and stop lines, and a gap between.
        if (e.len < cl + clearAt(e, other) + (STOP_LINE + 1.5) * 2) continue;
        const mid = cl + ZEBRA_FROM + ZEBRA_DEPTH / 2;
        const cx = n.x - ux * mid;
        const cz = n.z - uz * mid;
        const kerbToKerb = carriageWidth(e);
        const box = boxOf(cx, cz, ux, uz, ZEBRA_DEPTH / 2 + 0.3, kerbToKerb / 2);
        if (zebraBoxes.some((z) => overlaps(z, box))) continue;
        if (junctionBoxes.some((j) => j.ni !== ni && overlaps(j, box))) continue;
        if (lotBoxes.some((l) => overlaps(l, box))) continue;
        zebraBoxes.push(box);
        markedFrom.set(`${ei}:${ni}`, cl + STOP_LINE + 0.8);
        const rx = -uz;
        const rz = ux;
        const stripes = Math.max(3, Math.floor((kerbToKerb - 0.6) / 0.95));
        for (let k = 0; k < stripes; k++) {
          const across = (k - (stripes - 1) / 2) * 0.95;
          zebras.push(placeMatrix(cx + rx * across, ROAD_LEVEL + 0.012, cz + rz * across, ZEBRA_DEPTH, 1, 0.48, headingOf(ux, uz)));
        }
        // Stop line across the lanes coming in (the right-hand half).
        const bar = cl + STOP_LINE - 0.25;
        const half = laneWidth(e) * e.lanes;
        stopBars.push(placeMatrix(n.x - ux * bar + rx * laneOffsets(e, toward)[0], ROAD_LEVEL + 0.012, n.z - uz * bar + rz * laneOffsets(e, toward)[0], 0.4, 1, half - 0.2, headingOf(ux, uz)));
      }
    });

    // Lines along each road, from past one junction's crossing to the next.
    const dashes = [];
    const laneDashes = [];
    const centreLines = [];
    const edgeLines = [];
    const profileMarkings = [];
    const LINE_WIDTH = 0.11;
    const dashRun = (list, e, ca, cb, offset) => {
      const usable = e.len - ca - cb;
      if (usable <= DASH_LENGTH) return;
      const stepLen = DASH_LENGTH + DASH_GAP;
      const count = Math.floor((usable + DASH_GAP) / stepLen);
      const start = ca + (usable - (count * stepLen - DASH_GAP)) / 2;
      const h = headingOf(e.dx, e.dz);
      const y = ROAD_LEVEL + 0.012;
      for (let i = 0; i < count; i++) {
        const t = start + i * stepLen + DASH_LENGTH / 2;
        if (e.profile) { roadStrip(profileMarkings, e, t - DASH_LENGTH / 2, t + DASH_LENGTH / 2, offset, DASH_WIDTH / 2, 0.012); continue; }
        list.push(placeMatrix(e.x1 + e.dx * t - e.dz * offset, y, e.z1 + e.dz * t + e.dx * offset, DASH_LENGTH, 1, offset ? DASH_WIDTH * 0.75 : DASH_WIDTH, h));
      }
    };
    edges.forEach((e, ei) => {
      if (!e.dashes && !(e.kind === 'local' && e.len > 40)) return;
      // Lines run on through a node where the road merely continues.
      const from = (node) => {
        const n = nodes[node];
        const other = n.edges.length === 2 ? edges[n.edges.find(index => index !== ei)] : null;
        const straight = other && Math.abs(e.dx * other.dx + e.dz * other.dz) > 0.995 && Math.abs(e.width - other.width) < 0.2;
        return markedFrom.get(`${ei}:${node}`) ?? (straight ? 0 : clearAt(e, node) + 1);
      };
      const ca = from(e.a);
      const cb = from(e.b);
      if ((e.lanes === 2 || e.kind === 'collector' || e.kind === 'avenue') && e.len - ca - cb > 3) {
        const t = (ca + e.len - cb) / 2;
        for (const side of [-1, 1]) {
          const o = side * (carriageWidth(e) / 2 - 0.12) - (side > 0 ? parkingWidth(e) : 0);
          if (e.profile) { roadStrip(profileMarkings,e,ca,e.len-cb,o,LINE_WIDTH/2,0.012); continue; }
          edgeLines.push(placeMatrix(e.x1 + e.dx * t - e.dz * o, ROAD_LEVEL + 0.012, e.z1 + e.dz * t + e.dx * o, e.len - ca - cb, 1, LINE_WIDTH, headingOf(e.dx, e.dz)));
        }
      }
      if (e.lanes === 2 && !e.elev) {
        // Double centre line, and dashed lines between each side's lanes.
        const usable = e.len - ca - cb;
        if (usable > 1) {
          const t = ca + usable / 2;
          for (const side of [-1, 1]) {
            const o = side * 0.17;
            centreLines.push(placeMatrix(e.x1 + e.dx * t - e.dz * o, ROAD_LEVEL + 0.012, e.z1 + e.dz * t + e.dx * o, usable, 1, LINE_WIDTH, headingOf(e.dx, e.dz)));
          }
        }
        const [inner, outer] = laneOffsets(e);
        for (const side of [-1, 1]) dashRun(laneDashes, e, ca, cb, (side * (inner + outer)) / 2);
      } else {
        dashRun(dashes, e, ca, cb, travelCenter(e));
      }
    });

    // Traffic lights: a pole on the near right corner of every approach, at
    // the stop line, its arm out over the lane, the lamps facing oncoming
    // traffic.
    const lampModel = createStreetLampModel();
    const signalHeads = [];
    const signalGroups = new Map();
    nodes.forEach((n, ni) => {
      if (!(n.signal >= 0)) return;
      for (const ei of n.edges) {
        const e = edges[ei];
        const toward = e.b === ni ? 1 : -1;
        const ux = e.dx * toward;
        const uz = e.dz * toward;
        const rx = -uz;
        const rz = ux;
        const cl = clearAt(e, ni);
        const back = markedFrom.has(`${ei}:${ni}`) ? STOP_LINE : 0.6;
        const off = laneOffsets(e,toward)[0];
        const kerb = carriageWidth(e) / 2 + 0.35;
        const reach = Math.max(0.9, Math.round((kerb - off) * 2) / 2);
        if (!signalGroups.has(reach)) signalGroups.set(reach, { model: createSignalModel(reach), frames: [], heads: [] });
        const group = signalGroups.get(reach);
        const px = n.x - ux * (cl + back) + rx * kerb;
        const pz = n.z - uz * (cl + back) + rz * kerb;
        const heading = Math.atan2(ux, uz);
        const frame = placeMatrix(px, SLAB_HEIGHT * 0.8, pz, 1, 1, 1, heading);
        group.frames.push(frame);
        const head = { signal: n.signal, ux, uz, lamps: [] };
        for (const at of group.model.lampsAt) {
          head.lamps.push(new THREE.Matrix4().makeTranslation(at.x, at.y, at.z).premultiply(frame));
        }
        group.heads.push(head);
        signalHeads.push(head);
      }
    });
    addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), markingMaterial, [...dashes, ...edgeLines]);
    addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), centreLineMaterial, centreLines);
    addInstanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), zebraMaterial, [...zebras, ...stopBars, ...laneDashes]);
    toMesh(profileMarkings, markingMaterial);
    const signalLamps = [];
    for (const group of signalGroups.values()) {
      addInstanced(group.model.frame, poleMaterial, group.frames, { castShadow: true });
      const mats = group.heads.flatMap((h) => h.lamps);
      const mesh = addInstanced(group.model.lamp, signalLampMaterial, mats, { colors: mats.map(() => new THREE.Color(0, 0, 0)) });
      if (mesh) signalLamps.push({ mesh, heads: group.heads });
    }
    signalState.lamps = signalLamps;
    signalState.last = -1;

    // Street lamps: staggered down both sides, arms reaching over the road.
    const lamps = [];
    const furniture = { bins: [], hydrants: [], benches: [], stops: [], signs: [], terminals: [] };
    const lampPoints = [];
    for (const e of edges) {
      if (!e.lamps) continue;
      const city = inCore((e.x1 + e.x2) / 2, (e.z1 + e.z2) / 2);
      const ca = clearAt(e, e.a) + 2;
      const cb = clearAt(e, e.b) + 2;
      const usable = e.len - ca - cb;
      if (usable < 2) continue;
      const count = Math.max(1, Math.floor(usable / e.lamps));
      const off = carriageWidth(e) / 2 + (e.sidewalk || e.outsideWalk || 0.8) * 0.55;
      const lift = city ? SLAB_HEIGHT * 0.8 : 0;
      for (let i = 0; i <= count; i++) {
        if (!city && i % 2 === 1) continue; // suburban streets: one side only
        const t = ca + (usable * i) / count;
        const side = i % 2 === 0 ? 1 : -1;
        const rx = -e.dz * side;
        const rz = e.dx * side;
        const lx = e.x1 + e.dx * t + rx * off;
        const lz = e.z1 + e.dz * t + rz * off;
        lamps.push(placeMatrix(lx, e.profile ? roadElevation(e,t) + 0.16 : lift, lz, 1, 1, 1, headingOf(-rx, -rz)));
        lampPoints.push({ x: lx - rx * 1.15, z: lz - rz * 1.15 });
        // Lamps on bridges stay out of the bake: it would light the ground
        // under the deck rather than the deck.
        if (!e.elev) bakeLights.push([lx - rx * 1.15, lz - rz * 1.15, 3.4 + lift, 14, LAMP_LIGHT.r * 2.6, LAMP_LIGHT.g * 2.6, LAMP_LIGHT.b * 2.6]);
        // Street furniture on city pavements, half way to the next lamp.
        if (city && !e.elev && i < count && usable / count >= 5) {
          for (const frac of [0.33, 0.66]) {
            if (rand() > 0.8) continue;
            const t2 = t + (usable / count) * frac;
            const fx = e.x1 + e.dx * t2 + rx * off;
            const fz = e.z1 + e.dz * t2 + rz * off;
            const kind = rand();
            // Keep the shelter roof clear of signals and neighbouring furniture.
            if (kind > 0.73 && e.kind !== 'local' && usable / count >= 10 && frac === 0.33 &&
                furniture.stops.every(m => Math.hypot(m.elements[12] - fx, m.elements[14] - fz) > 45)) {
              furniture.stops.push(placeMatrix(fx, SLAB_HEIGHT, fz, 1, 1, 1, headingOf(-rx, -rz)));
              bakeLights.push([fx, fz, 2.1, 4, 0.7, 1.1, 1.5]);
              continue;
            }
            const list = kind < 0.35 ? furniture.bins : kind < 0.55 ? furniture.hydrants : furniture.benches;
            list.push(placeMatrix(fx, SLAB_HEIGHT, fz, 1, 1, 1, headingOf(-rx, -rz)));
          }
        }
      }
    }
    // Wayfinding at unsignalled approaches and barrier posts at genuine
    // street ends, in the pavement strip and away from the running lanes.
    nodes.forEach((n, ni) => {
      if (!inCore(n.x, n.z) || n.signal >= 0) return;
      for (const ei of n.edges) {
        const e = edges[ei];
        if (e.elev || e.len < 7) continue;
        const dir = e.a === ni ? 1 : -1;
        const ux = e.dx * dir, uz = e.dz * dir;
        if (n.edges.length === 1) {
          const t = 0.35;
          const cx = n.x + ux * t, cz = n.z + uz * t;
          for (const side of [-1, 1]) {
            const offset = side * (e.width / 2 - SIDEWALK * 0.55);
            furniture.terminals.push(placeMatrix(cx - uz * offset, 0.1, cz + ux * offset, 1, 1, 1, headingOf(ux, uz)));
          }
        } else if (n.edges.length >= 3 && markedFrom.has(`${ei}:${ni}`)) {
          const t = clearAt(e, ni) + STOP_LINE + 1.8;
          if (e.len < t + clearAt(e, e.a === ni ? e.b : e.a)) continue;
          const off = e.width / 2 - SIDEWALK * 0.55;
          furniture.signs.push(placeMatrix(n.x + ux * t + uz * off, SLAB_HEIGHT, n.z + uz * t - ux * off, 1, 1, 1, headingOf(ux, uz)));
        }
      }
    });
    addInstanced(lampModel.pole, poleMaterial, lamps, { castShadow: true });
    addInstanced(new THREE.CylinderGeometry(0.035, 0.045, 1.65, 8).translate(0, 0.825, 0), poleMaterial, furniture.signs, { castShadow: true });
    addInstanced(new THREE.BoxGeometry(0.065, 0.42, 0.42).translate(0, 1.58, 0), propMaterial, furniture.signs,
      { colors: furniture.signs.map(() => new THREE.Color('#28629a')) });
    // White pedestrian pictogram, in shallow relief on the approaching face.
    addInstanced(mergeGeometries([
      new THREE.SphereGeometry(0.036, 8, 6).translate(0.039, 1.70, 0),
      new THREE.BoxGeometry(0.015, 0.11, 0.045).translate(0.042, 1.61, 0),
      new THREE.BoxGeometry(0.015, 0.15, 0.026).rotateX(0.5).translate(0.042, 1.51, -0.038),
      new THREE.BoxGeometry(0.015, 0.15, 0.026).rotateX(-0.5).translate(0.042, 1.51, 0.038),
      new THREE.BoxGeometry(0.015, 0.025, 0.14).rotateX(0.3).translate(0.042, 1.63, 0),
    ]), zebraMaterial, furniture.signs);
    addInstanced(new THREE.CylinderGeometry(0.065, 0.085, 0.67, 8).translate(0, 0.335, 0), poleMaterial, furniture.terminals);
    addInstanced(new THREE.CylinderGeometry(0.068, 0.068, 0.10, 8).translate(0, 0.56, 0), zebraMaterial, furniture.terminals);

    // Cars parked along the kerbs of city streets, nose to tail with gaps,
    // facing the way the traffic on their side runs on avenues. Narrow
    // streets and arterials keep their running lanes unobstructed.
    edges.forEach((e, ei) => {
      if (e.elev || !parkingWidth(e)) return;
      if (!inCore((e.x1 + e.x2) / 2, (e.z1 + e.z2) / 2)) return;
      const off = carriageWidth(e) / 2 - parkingWidth(e) / 2;
      const ca = (markedFrom.get(`${ei}:${e.a}`) ?? clearAt(e, e.a)) + 4.5;
      const cb = (markedFrom.get(`${ei}:${e.b}`) ?? clearAt(e, e.b)) + 4.5;
      const usable = e.len - ca - cb;
      if (usable < 6) return;
      const slots = Math.floor(usable / 6.2);
      const sides = [1];
      for (const side of sides) {
        const rx = -e.dz * side;
        const rz = e.dx * side;
        const heading = side > 0 ? headingOf(e.dx, e.dz) : headingOf(-e.dx, -e.dz);
        for (let k = 0; k < slots; k++) {
          if (rand() > 0.5) continue;
          const t = ca + 3.1 + k * 6.2 + (rand() - 0.5) * 0.6;
          const x = e.x1 + e.dx * t + rx * off;
          const z = e.z1 + e.dz * t + rz * off;
          if (furniture.stops.some(m => Math.hypot(x - m.elements[12], z - m.elements[14]) < 5)) continue;
          parked.add(x, 0.1, z, heading, rand);
        }
      }
    });
    // Bins, hydrants and benches (benches face the street).
    addInstanced(
      mergeGeometries([new THREE.CylinderGeometry(0.2, 0.17, 0.6, 10).translate(0, 0.3, 0), new THREE.CylinderGeometry(0.22, 0.22, 0.05, 10).translate(0, 0.62, 0)]),
      binMaterial,
      furniture.bins
    );
    addInstanced(
      mergeGeometries([
        new THREE.CylinderGeometry(0.11, 0.13, 0.5, 8).translate(0, 0.25, 0),
        new THREE.SphereGeometry(0.11, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.5, 0),
        new THREE.CylinderGeometry(0.05, 0.05, 0.34, 6).rotateX(Math.PI / 2).translate(0, 0.33, 0),
      ]),
      hydrantMaterial,
      furniture.hydrants
    );
    addInstanced(
      mergeGeometries([
        new THREE.BoxGeometry(0.42, 0.06, 1.4).translate(0, 0.42, 0),
        new THREE.BoxGeometry(0.06, 0.38, 1.4).translate(-0.2, 0.68, 0),
        new THREE.BoxGeometry(0.36, 0.4, 0.06).translate(0, 0.2, -0.62),
        new THREE.BoxGeometry(0.36, 0.4, 0.06).translate(0, 0.2, 0.62),
      ]),
      woodMaterial,
      [...furniture.benches, ...furniture.stops],
      { castShadow: true }
    );
    // A shallow canopy, route flag, timetable panel and illuminated edge.
    if (furniture.stops.length) {
      const part = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      addInstanced(mergeGeometries([
        part(1.18, 0.1, 2.85, 0, 2.04, 0),
        part(0.07, 2, 0.07, -0.39, 1, -1.18),
        part(0.07, 2, 0.07, -0.39, 1, 1.18),
        part(0.08, 1.14, 0.62, -0.39, 1.22, 0.9),
        part(0.07, 2.6, 0.07, 0.35, 1.3, -1.25),
        // Bus pictogram on both sides of the luminous stop flag.
        part(0.14, 0.2, 0.38, 0.35, 2.51, -1.25),
        ...[-1.37, -1.13].map(z => new THREE.CylinderGeometry(0.042, 0.042, 0.14, 10)
          .rotateZ(Math.PI / 2).translate(0.35, 2.41, z)),
        ...[0, 1, 2, 3].map(i => part(0.13, 0.024, 0.33 - 0.035 * i, -0.39, 1.5 - i * 0.12, 0.9)),
      ]), poleMaterial, furniture.stops, { castShadow: true });
      addInstanced(mergeGeometries([
        part(0.06, 0.06, 2.8, 0.58, 1.99, 0),
        part(0.11, 0.93, 0.47, -0.39, 1.22, 0.9),
        part(0.12, 0.39, 0.56, 0.35, 2.49, -1.25),
        ...[-1.36, -1.25, -1.14].map(z => part(0.15, 0.08, 0.085, 0.35, 2.54, z)),
      ]), houseWindowMaterial, furniture.stops, { colors: furniture.stops.map(() => new THREE.Color('#83d8ff')) });
    }
    addInstanced(lampModel.head, lampMaterial, lamps);
    return { lampPoints };
  }

  // Traffic-light lamp state, refreshed a few times a second.
  const signalState = { lamps: [], last: -1 };
  const SIGNAL_ON = {
    red: new THREE.Color('#ff2b1c').multiplyScalar(2.4),
    amber: new THREE.Color('#ffb020').multiplyScalar(2.4),
    green: new THREE.Color('#2bff7a').multiplyScalar(2),
  };
  const SIGNAL_OFF = [new THREE.Color('#3a0f0c'), new THREE.Color('#3a2a0c'), new THREE.Color('#0c3a1d')];
  function updateSignals(now) {
    if (!city?.signals?.length || now - signalState.last < 0.08) return;
    signalState.last = now;
    const { signals } = city;
    const stateOf = trafficSignal;
    for (const { mesh, heads } of signalState.lamps) {
      let k = 0;
      for (const head of heads) {
        const state = stateOf(signals[head.signal], head.ux, head.uz, now);
        const order = ['red', 'amber', 'green'];
        for (let i = 0; i < 3; i++) mesh.setColorAt(k++, order[i] === state ? SIGNAL_ON[state] : SIGNAL_OFF[i]);
      }
      mesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * One instance per tower tier (stepped towers have 2 or 3), all in a single
   * InstancedMesh. `instBuilding` maps an instance back to its building and
   * `buildingInst` gives each building's [first instance, count].
   */
  function buildBuildings(buildings, downtown, radius, rand, lateParent) {
    const tierCount = buildings.reduce((n, b) => n + (b.tiers ? b.tiers.length : 1), 0);
    const geometry = unitBox();
    const delays = new Float32Array(tierCount);
    const seeds = new Float32Array(tierCount);
    const tierAttr = new Float32Array(tierCount * 2);
    const dims = new Float32Array(tierCount);
    const baseColors = new Float32Array(buildings.length * 3);
    const instBuilding = new Int32Array(tierCount);
    const buildingInst = new Int32Array(buildings.length * 2);
    const centers = new Float32Array(buildings.length * 3); // centre x, z and a footprint radius
    const ledges = [];
    const ledgeColors = [];
    const ledgeOf = new Int32Array(buildings.length * 2); // [first rim, count] per building
    const balconyColors = new Array(buildings.length).fill(null);
    const balconyBase = new Array(buildings.length).fill(null);
    const balconyPlans = [];
    const balconies = createLod([{ near: [{ geometry: balconyGeometry, material: parapetMaterial, tint: true }], far: [] }], BALCONY_NEAR);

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
      const kind = b.architecture;
      const seed = Math.floor(rand() * 97) * FACADES.length + kind;

      centers[i * 3] = cx;
      centers[i * 3 + 1] = cz;
      centers[i * 3 + 2] = Math.hypot(b.width, b.depth) * 0.62;

      tmpColor.copy(langColors[b.lang] || langColors.other);
      tmpColor.offsetHSL(0, 0, (rand() - 0.5) * 0.05);
      tmpColor.toArray(baseColors, i * 3);

      const tiers = b.tiers || [[0, 1, 1]];
      buildingInst[i * 2] = k;
      buildingInst[i * 2 + 1] = tiers.length;
      ledgeOf[i * 2] = ledges.length;
      const style = FACADES[kind];
      const heading = b.heading || 0;
      const stone = new THREE.Color(tmpColor).lerp(LEDGE_TINT, kind === 7 ? 0.25 : 0.52);
      const ledge = (y, h, w, d, lip) => {
        ledges.push(placeMatrix(cx, y, cz, w + lip, h, d + lip, heading));
        ledgeColors.push(stone);
        ledgeOf[i * 2 + 1] += 1;
      };
      for (const [start, len, scale] of tiers) {
        const w = b.width * scale;
        const d = b.depth * scale;
        const y0 = SLAB_HEIGHT + b.height * start;
        const y1 = SLAB_HEIGHT + b.height * (start + len);
        placeMatrix(cx, y0, cz, w, y1 - y0, d, heading, tmpMatrix);
        mesh.setMatrixAt(k, tmpMatrix);
        if (b.height > 2.2) {
          // A parapet rim at each roof line, a touch wider than the tier.
          const lip = Math.min(0.22, 0.04 * Math.min(w, d) + 0.06);
          ledge(y1 - 0.06, 0.32, w, d, lip);
          // A projecting cornice just under it on masonry-style towers.
          if (![1, 4].includes(kind) && y1 - y0 > 3) ledge(y1 - 0.42, 0.12, w, d, lip + 0.14);
          // Belt courses every few floors, on the floor lines.
          if ((kind === 0 || kind === 2 || kind === 5) && y1 - y0 > 5) {
            const every = 3 + (seed % 3);
            for (let f = every; FLOOR0 + f * style.row < y1 - 1.2; f += every) {
              const y = FLOOR0 + f * style.row;
              if (y > y0 + 0.5) ledge(y - 0.04, 0.07, w, d, 0.16);
            }
          }
          // Shopfront cornice over the ground floor.
          if (start === 0) ledge(FLOOR0 - 0.08, 0.09, w, d, 0.2);
        }
        if (start === 0 && kind === 2) addBalconies(b, i, w, d, y0, y1, style, cx, cz, heading);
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

    // Hollow rim: four thin walls around the edge of a unit square.
    const rim = mergeGeometries([
      new THREE.BoxGeometry(0.05, 1, 1).translate(0.475, 0.5, 0),
      new THREE.BoxGeometry(0.05, 1, 1).translate(-0.475, 0.5, 0),
      new THREE.BoxGeometry(0.9, 1, 0.05).translate(0, 0.5, 0.475),
      new THREE.BoxGeometry(0.9, 1, 0.05).translate(0, 0.5, -0.475),
    ]);
    const rims = addInstanced(rim, parapetMaterial, ledges, { colors: ledgeColors, castShadow: true, receiveShadow: true, parent: lateParent });
    // Within a budget, so a huge repo's balconies don't swamp the frame:
    // whole buildings at a time, in a stable shuffled order.
    let budget = MAX_BALCONIES;
    for (const plan of balconyPlans.sort((a, b) => a.order - b.order)) {
      if (plan.mats.length > budget) continue;
      budget -= plan.mats.length;
      balconyColors[plan.i] = plan.color;
      balconyBase[plan.i] = plan.color.clone();
      for (const m of plan.mats) balconies.add(0, m, plan.color);
    }
    balconies.flush(lateParent);

    return {
      mesh, baseColors, dims, instBuilding, buildingInst, centers, rims, rimColors: ledgeColors, ledgeOf, growSpread: spread,
      balconyColors, balconyBase,
    };

    /**
     * Balconies on residential towers: a slab and railing under some window
     * columns, floor after floor, on every face. Each building's balconies
     * share one colour object so dimming can recolour them together.
     */
    function addBalconies(b, i, w, d, y0, y1, style, cx, cz, heading) {
      const h = hashString(`balcony${i}`);
      if (y1 - y0 < 4 || h % 10 < 3) return;
      const color = new THREE.Color(baseColors[i * 3], baseColors[i * 3 + 1], baseColors[i * 3 + 2]).lerp(BALCONY_TINT, 0.72);
      const mats = [];
      balconyPlans.push({ i, color, mats, order: (h >> 8) % 1000 });
      const pattern = (h >> 4) % 3; // every column, every other one, or paired
      const faces = [
        [w, d / 2, heading],
        [w, -d / 2, heading + Math.PI],
        [d, w / 2, heading + Math.PI / 2],
        [d, -w / 2, heading - Math.PI / 2],
      ];
      faces.forEach(([width, out, turn], face) => {
        const cols = Math.max(1, Math.round(width / style.col));
        const cw = width / cols;
        for (let c = 0; c < cols; c++) {
          if (pattern === 1 && (c + face) % 2) continue;
          if (pattern === 2 && c % 3 === 1) continue;
          // The shader counts columns from the tower's local -x (or -z)
          // end on both opposite faces, so the same offset fits both.
          const along = (c + 0.5) * cw - width / 2;
          const off = out + Math.sign(out) * 0.17;
          const [x, z] = face < 2 ? fromRect(b, along, off) : fromRect(b, off, along);
          for (let f = 1; FLOOR0 + (f + 1) * style.row <= y1 - 0.15; f++) {
            mats.push(placeMatrix(x, FLOOR0 + f * style.row - 0.02, z, cw * 0.84, 1, 0.34, turn));
          }
        }
      });
    }
  }

  /** Water tanks, AC units, and antennas with aircraft beacons on the tallest. */
  function buildRooftops(buildings, rand, parent) {
    const tanks = [];
    const spires = [];
    const boxes = [];
    const antennas = [];
    const beacons = [];
    const bulkheads = [];
    const roofFans = [];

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

      if (withAntenna.has(i) || b.architecture === 7) {
        if (b.architecture === 7 || (b.height > 24 && rw > 2.4 && rand() < 0.6)) {
          // A stepped crown and spire on the very tallest.
          const h = Math.min(16, 4 + b.height * 0.22);
          spires.push(placeMatrix(cx, roof, cz, rw * 0.9, h, rd * 0.9, b.heading || 0));
          beacons.push(boxMatrix(cx, roof + h, cz, 1, 1, 1));
        } else {
          const h = Math.min(9, 2 + b.height * 0.16);
          antennas.push(boxMatrix(cx, roof, cz, 1, h, 1));
          beacons.push(boxMatrix(cx, roof + h, cz, 1, 1, 1));
        }
        return;
      }
      if (rw < 2 || rd < 2) return;

      const occupied = [];
      const place = (w, d) => {
        if (w + 0.5 > rw || d + 0.5 > rd) return null;
        for (let attempt = 0; attempt < 8; attempt++) {
          const x = (rand() - 0.5) * (rw - w - 0.5);
          const z = (rand() - 0.5) * (rd - d - 0.5);
          if (occupied.some(p => Math.abs(p.x - x) < (p.w + w) / 2 + 0.16 && Math.abs(p.z - z) < (p.d + d) / 2 + 0.16)) continue;
          occupied.push({ x, z, w, d });
          return fromRect(b, x, z);
        }
        return null;
      };
      if (rw > 2.8 && rd > 2.8 && rand() < 0.7) {
        // Stair and lift housing: a small boxy penthouse with its own rim.
        const w = Math.min(2.4, rw * (0.25 + rand() * 0.15));
        const d = Math.min(2.2, rd * (0.22 + rand() * 0.15));
        const h = 0.7 + rand() * 0.5;
        const at = place(w, d);
        if (at) {
          const [x, z] = at;
          bulkheads.push(placeMatrix(x, roof, z, w, h, d, b.heading || 0));
          bulkheads.push(placeMatrix(x, roof + h, z, w + 0.08, 0.07, d + 0.08, b.heading || 0));
        }
      }
      if ((b.architecture === 2 || b.architecture === 5) && rand() < 0.55) {
        // Water towers on legs, like on old city roofs.
        const r = Math.min(rw, rd) * (0.2 + rand() * 0.1);
        const at = place(r, r);
        if (at) tanks.push(placeMatrix(at[0], roof, at[1], r, r * 1.5, r, b.heading || 0));
      }
      const units = Math.floor(rand() * (rw * rd > 16 ? 5 : 3));
      for (let u = 0; u < units; u++) {
        const w = 0.45 + rand() * 0.45;
        const d = 0.4 + rand() * 0.4;
        const at = place(w, d);
        if (!at) continue;
        const [x, z] = at;
        const h = 0.3 + rand() * 0.2;
        boxes.push(placeMatrix(x, roof, z, w, h, d, b.heading || 0));
        if (roofFans.length < 1800 && w > 0.58 && keepAt(x, z, 0.65)) {
          const dia = Math.min(w, d) * 0.7;
          roofFans.push(placeMatrix(x, roof + h + 0.012, z, dia, 1, dia, b.heading || 0));
        }
      }
    });

    const tankColor = new THREE.Color('#4b4038');
    const boxColor = new THREE.Color('#4a5160');
    addInstanced(createSpire(), parapetMaterial, spires, { colors: spires.map(() => new THREE.Color('#8f97a8')), castShadow: true, parent });
    addInstanced(createWaterTower(), propMaterial, tanks, {
      colors: tanks.map(() => tankColor),
      castShadow: true,
      parent,
    });
    addInstanced(unitBox(), propMaterial, boxes, { colors: boxes.map(() => boxColor), castShadow: true, parent });
    const fanGrille = mergeGeometries([
      new THREE.CircleGeometry(0.5, 12).rotateX(-Math.PI / 2),
      ...[-0.3, -0.15, 0, 0.15, 0.3].map(z => new THREE.BoxGeometry(0.8 - Math.abs(z), 0.035, 0.035).translate(0, 0.025, z)),
    ]);
    addInstanced(fanGrille, poleMaterial, roofFans, { parent });
    addInstanced(unitBox(), parapetMaterial, bulkheads, { colors: bulkheads.map(() => new THREE.Color('#545b68')), castShadow: true, parent });
    addInstanced(new THREE.CylinderGeometry(0.05, 0.09, 1, 5).translate(0, 0.5, 0), antennaMaterial, antennas, { parent });
    addInstanced(new THREE.SphereGeometry(0.2, 8, 6), beaconMaterial, beacons, { parent });
    return beacons.length > 0;
  }

  /**
   * Street-level life on low and mid-rise buildings that face a street: a
   * coloured awning over the shopfront and a glowing sign above it.
   */
  function buildStorefronts(buildings, rand, parent) {
    const awnings = [];
    const awningC = [];
    const signs = [];
    const signC = [];
    const lettered = [];
    for (const b of buildings) {
      if (!b.front || b.height > 30 || b.width < 2.2 || b.architecture === 4) continue;
      if (b.architecture !== 6 && rand() > 0.35) continue;
      // In the building's own frame: the face is at +-depth/2, +1 towards +z.
      const out = b.front;
      const face = (out * b.depth) / 2;
      const heading = b.heading || 0;
      const w = b.width * (0.55 + rand() * 0.3);
      const [ax, az] = fromRect(b, 0, face + out * 0.36);
      awnings.push(placeMatrix(ax, SLAB_HEIGHT + 0.95, az, w, 0.1, 0.72, heading));
      awningC.push(new THREE.Color(AWNING_COLORS[Math.floor(rand() * AWNING_COLORS.length)]));
      // The lit shop window throws warm light across the pavement.
      const [lx, lz] = fromRect(b, 0, face + out * 0.9);
      bakeLights.push([lx, lz, 1.3, 6, 0.42, 0.31, 0.19]);
      if (b.height > 2.4) {
        const [sx, sz] = fromRect(b, (rand() - 0.5) * (b.width - w) * 0.5, face + out * 0.05);
        const matrix = placeMatrix(sx, SLAB_HEIGHT + 1.2, sz, w * (0.56 + rand() * 0.28), 0.30, 0.08, heading);
        signs.push(matrix);
        const sc = SIGN_COLORS[Math.floor(rand() * SIGN_COLORS.length)];
        signC.push(new THREE.Color('#353b40').lerp(sc, 0.12));
        const panel = new THREE.PlaneGeometry(1, 1);
        if (out < 0) panel.rotateY(Math.PI);
        panel.translate(0, 0.5, out * 0.512).applyMatrix4(matrix);
        const uv = panel.getAttribute('uv');
        const tile = hashString(b.path) % shopNames.length;
        for (let k = 0; k < uv.count; k++) {
          uv.setXY(k, (tile % 4 + 0.025 + uv.getX(k) * 0.95) / 4, (1 - Math.floor(tile / 4) + 0.03 + uv.getY(k) * 0.94) / 2);
        }
        lettered.push(panel);
        const [gx, gz] = fromRect(b, 0, face + out * 0.7);
        bakeLights.push([gx, gz, 1.4, 4, sc.r * 0.045, sc.g * 0.045, sc.b * 0.045]);
      }
    }
    addInstanced(unitBox(), clothMaterial, awnings, { colors: awningC, castShadow: true, parent });
    addInstanced(unitBox(), propMaterial, signs, { colors: signC, parent });
    if (lettered.length) {
      const geometry = mergeGeometries(lettered);
      for (const face of lettered) face.dispose();
      const mesh = new THREE.Mesh(geometry, shopSignMaterial);
      mesh.receiveShadow = true;
      parent.add(mesh);
    }
  }

  /**
   * Vehicles driving the road network (traffic.js does the driving): saloons,
   * SUVs, vans and the odd bus, each type one set of instanced parts.
   */
  /**
   * A vehicle as instanced parts: a detailed model when loaded, else the
   * built-in one (tinted body, glass, tyres). Names: CAR_MODEL_NAMES or the
   * built-in sedan / suv / van / bus.
   */
  function vehicleKind(name) {
    const m = assets.cars?.[name];
    if (m) {
      farCarMaterials[name] ||= new THREE.MeshStandardMaterial({ color: m.farColor, roughness: 0.5, metalness: 0.2 });
      return {
        length: m.length,
        near: [{ geometry: m.near, material: assets.carMaterial, shadow: true }],
        far: [{ geometry: m.far, material: farCarMaterials[name] }],
        head: m.head,
        tail: m.tail,
      };
    }
    const v = vehicles[name];
    if (!v) return null;
    return {
      length: v.length,
      near: [
        { geometry: v.body, material: carMaterial, tint: true, shadow: true },
        { geometry: v.glass, material: carGlassMaterial },
        { geometry: v.wheels, material: tyreMaterial },
      ],
      far: [{ geometry: v.body, material: carMaterial, tint: true }],
      head: v.head,
      tail: v.tail,
    };
  }

  /** The traffic or parking mix that can be drawn right now: [[name, weight]]. */
  function vehicleMix(mix, fallback) {
    const ready = mix.filter(([name]) => assets.cars?.[name] || name === 'bus');
    return ready.length > 2 ? ready : fallback;
  }

  function buildTraffic(roads, signals, rand, parent) {
    const total = roads.edges.reduce((s, e) => s + (e.cars ? e.len : 0), 0);
    const count = Math.min(MAX_CARS, Math.round(total / 12));
    const mix = vehicleMix(TRAFFIC_MIX, [['sedan', 56], ['suv', 24], ['van', 14], ['bus', 6]]);
    const kinds = mix.map(([name]) => name);
    const sim = createTraffic(roads, signals, rand, {
      count,
      types: mix.map(([name, weight]) => ({ length: vehicleKind(name).length, weight })),
    });
    if (!sim) return null;

    const perType = kinds.map(() => []);
    sim.cars.forEach((car, i) => {
      car.slot = perType[car.type].length;
      perType[car.type].push(i);
    });
    // Each type: detailed parts for cars near the camera, a cheap stand-in
    // for the rest (re-sorted every frame), and lights for all.
    const sets = kinds.map((k, t) => {
      const model = vehicleKind(k);
      const n = perType[t].length;
      if (!n) return null;
      const colors = perType[t].map(() => (k === 'bus' ? new THREE.Color(rand() < 0.5 ? '#c8372d' : '#2f6fb3') : carColor(rand)));
      const make = (parts, count = 0) =>
        parts.map((p) => {
          const m = new THREE.InstancedMesh(p.geometry, p.material, n);
          if (p.tint) m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
          m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          m.castShadow = false; // moving: no shadow, so the shadow map can stay still
          m.frustumCulled = false; // cars move, so cached bounds would go stale
          m.count = count;
          parent.add(m);
          return m;
        });
      return {
        colors,
        n,
        near: make(model.near),
        far: make(model.far),
        lights: make([{ geometry: model.head, material: headlightMaterial }, { geometry: model.tail, material: taillightMaterial }], n),
      };
    });

    const counts = sets.map(() => [0, 0]);
    function update(delta, now) {
      sim.step(delta, now);
      const cam = camera.position;
      const nearDist = LOD_NEAR * lodScale;
      const reach = nearDist * nearDist - cam.y * cam.y;
      for (const c of counts) c[0] = c[1] = 0;
      for (const car of sim.cars) {
        const set = sets[car.type];
        const c = counts[car.type];
        tmpMatrix.makeRotationY(car.heading);
        if (car.pitch) tmpMatrix.multiply(trafficPitch.makeRotationZ(car.pitch));
        tmpMatrix.setPosition(car.x, car.y + 0.05, car.z);
        const dx = car.x - cam.x;
        const dz = car.z - cam.z;
        const near = dx * dx + dz * dz < reach;
        const idx = near ? c[0]++ : c[1]++;
        for (const m of near ? set.near : set.far) {
          tmpMatrix.toArray(m.instanceMatrix.array, idx * 16);
          if (m.instanceColor) set.colors[car.slot].toArray(m.instanceColor.array, idx * 3);
        }
        for (const m of set.lights) tmpMatrix.toArray(m.instanceMatrix.array, car.slot * 16);
      }
      sets.forEach((set, t) => {
        if (!set) return;
        const flag = (m, count) => {
          m.count = count;
          m.instanceMatrix.needsUpdate = true;
          if (m.instanceColor) m.instanceColor.needsUpdate = true;
        };
        for (const m of set.near) flag(m, counts[t][0]);
        for (const m of set.far) flag(m, counts[t][1]);
        for (const m of set.lights) flag(m, set.n);
      });
    }
    update(0, 0);
    return { sim, update };
  }

  /** A car colour: mostly greys, whites and blacks, some colours, a few taxis. */
  function carColor(rand) {
    const r = rand();
    if (r < 0.07) return new THREE.Color('#f2c230');
    return new THREE.Color(CAR_COLORS[Math.floor(rand() * CAR_COLORS.length)]);
  }

  /** Parked cars from several builders, flushed into instanced meshes per type. */
  function createParkedCars() {
    const mix = vehicleMix(PARKED_MIX, [['sedan', 60], ['suv', 28], ['van', 12]]);
    const totalWeight = mix.reduce((sum, [, w]) => sum + w, 0);
    const lod = createLod(mix.map(([name]) => vehicleKind(name)), LOD_NEAR, 'parked');
    return {
      add(x, y, z, heading, rand) {
        let r = rand() * totalWeight;
        let v = mix.length - 1;
        for (let i = 0; i < mix.length; i++) {
          if ((r -= mix[i][1]) < 0) {
            v = i;
            break;
          }
        }
        lod.add(v, placeMatrix(x, y, z, 1, 1, 1, heading), carColor(rand));
      },
      flush(parent) {
        lod.flush(parent);
      },
    };
  }

  /**
   * People strolling round the pavements of city blocks, in all sorts of
   * clothes; each walks a lap of its block.
   */
  function buildPedestrians(cityBlocks, rand, parent) {
    let walkers = [];
    for (const b of cityBlocks) {
      // Walk near the inner edge, leaving the kerb clear for street furniture.
      const w = b.width + 0.66;
      const d = b.depth + 0.66;
      const lap = 2 * (w + d);
      const n = Math.min(12, Math.floor(lap / 14 + rand() * 2));
      for (let i = 0; i < n && walkers.length < MAX_PEOPLE; i++) {
        walkers.push({ block: b, w, d, lap, p: (i + rand() * 0.6) * lap / n, v: (0.7 + rand() * 0.6) * (rand() < 0.5 ? 1 : -1) });
      }
    }
    if (quality.people < 1) walkers = walkers.filter((p, i) => keepAt(i, 0.5, quality.people));
    if (!walkers.length) return null;
    const blank = walkers.map(() => new THREE.Matrix4());
    const clothes = walkers.map(() => new THREE.Color(PEOPLE_COLORS[Math.floor(rand() * PEOPLE_COLORS.length)]));
    const skin = walkers.map(() => new THREE.Color(SKIN_COLORS[Math.floor(rand() * SKIN_COLORS.length)]));
    const bodies = addInstanced(people.body, clothMaterial, blank, { colors: clothes, parent });
    const heads = addInstanced(people.head, clothMaterial, blank, { colors: skin, parent });
    for (const m of [bodies, heads]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
    }
    function update(delta) {
      walkers.forEach((p, i) => {
        p.p = (((p.p + p.v * delta) % p.lap) + p.lap) % p.lap;
        // Position on the lap: along the top, down the right, back along the
        // bottom, up the left.
        let x;
        let z;
        let ux;
        let uz;
        const { w, d } = p;
        let q = p.p;
        if (q < w) [x, z, ux, uz] = [-w / 2 + q, -d / 2, 1, 0];
        else if ((q -= w) < d) [x, z, ux, uz] = [w / 2, -d / 2 + q, 0, 1];
        else if ((q -= d) < w) [x, z, ux, uz] = [w / 2 - q, d / 2, -1, 0];
        else [x, z, ux, uz] = [-w / 2, d / 2 - (q - w), 0, -1];
        const sgn = Math.sign(p.v);
        const stride = p.p * Math.PI * 2;
        const offset = sgn * 0.14 + 0.018 * Math.sin(stride);
        const [wx, wz] = fromRect(p.block, x - uz * offset, z + ux * offset);
        const heading = Math.atan2(-uz * sgn, ux * sgn) + (p.block.heading || 0);
        tmpMatrix.makeRotationY(heading + 0.065 * Math.sin(stride))
          .setPosition(wx, SLAB_HEIGHT + 0.024 * Math.sin(stride) ** 2, wz);
        bodies.setMatrixAt(i, tmpMatrix);
        heads.setMatrixAt(i, tmpMatrix);
      });
      bodies.instanceMatrix.needsUpdate = true;
      heads.instanceMatrix.needsUpdate = true;
    }
    update(0);
    return { update };
  }

  function buildLabels(districts, buildings, centers) {
    const groups = new Map();
    buildings.forEach((building, i) => {
      const parts = building.path.split('/');
      const district = districts[building.district]?.name;
      for (let depth = 1; depth < Math.min(parts.length, 6); depth++) {
        const name = parts.slice(0, depth).join('/');
        if (!district || !name.startsWith(district + '/')) continue;
        if (!groups.has(name)) groups.set(name, { name, district, x: 0, y: 0, width: 0, depth: 0, fileCount: 0, maxHeight: 0, nested: true });
        const group = groups.get(name);
        group.fileCount++;
        group.x += centers[i * 3];
        group.y += centers[i * 3 + 1];
        group.maxHeight = Math.max(group.maxHeight, building.height);
      }
    });
    const byDistrict = new Map();
    for (const group of groups.values()) {
      if (group.fileCount < 3) continue;
      if (!byDistrict.has(group.district)) byDistrict.set(group.district, []);
      byDistrict.get(group.district).push(group);
    }
    const nested = [...byDistrict.values()].flatMap(entries =>
      entries.sort((a, b) => b.fileCount - a.fileCount || a.name.length - b.name.length).slice(0, 18));
    for (const group of nested) {
      group.x /= group.fileCount;
      group.y /= group.fileCount;
    }
    const ranked = [...districts].sort((a, b) => b.fileCount - a.fileCount).slice(0, LABEL_LIMIT);
    return [...ranked, ...nested].map(makeCityLabel);
  }

  function makeCityLabel(d) {
      const el = document.createElement('div');
      el.className = d.nested ? 'district-label district-label--nested is-hidden' : 'district-label';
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
      return { obj, el, name: d.name, nested: d.nested, w: 0, h: 0 };
  }

  function clearFolderLabel() {
    if (!city?.folderLabel) return;
    city.folderLabel.obj.removeFromParent();
    city.folderLabel.el.remove();
    city.folderLabel = null;
  }

  function fitShadowToCity(center, radius, maxHeight) {
    localShadow = null;
    const dir = daylight ? SUN_DIR : new THREE.Vector3(0.55, 1.0, -0.35).normalize();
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
    const wanted = typeof quality.shadows === 'number' && quality.shadows > 0 ? quality.shadows : extent > 220 ? 4096 : 2048;
    const size = Math.min(wanted, maxTexture);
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
    const tightness = camera.aspect >= 1 ? 0.78 - city.urban * 0.06 : 0.88 + city.urban * 0.12;
    const distance = (sphere / Math.sin(fitFov / 2)) * tightness;

    // Look across the city towards downtown, so the skyline builds up into
    // the distance instead of the tallest towers blocking the view.
    let azimuth = Math.PI / 4;
    const away = tmpVec.set(center.x - downtown.x, 0, center.z - downtown.z);
    if (away.length() > radius * 0.15) azimuth = Math.atan2(away.x, away.z) + 0.4;

    const downtownBias = camera.aspect >= 1 ? 0.2 : 0.2 * (1 - city.urban * 0.75);
    return {
      target: new THREE.Vector3(
        THREE.MathUtils.lerp(center.x, downtown.x, downtownBias),
        bounds.maxHeight * 0.12,
        THREE.MathUtils.lerp(center.z, downtown.z, downtownBias)
      ),
      // Narrow portrait screens need to stand further back than the usual
      // zoom-out limit allows, so lift the limit rather than crop the city.
      radius: (controls.maxDistance = Math.max(controls.maxDistance, distance * 1.25), distance),
      polar: THREE.MathUtils.degToRad(54 + city.urban * 5),
      azimuth,
    };
  }

  function buildingView(index) {
    const b = city.buildings[index];
    const now = currentView();
    const size = Math.max(b.height, b.width * 2.5);
    return {
      target: new THREE.Vector3(city.centers[index * 3], SLAB_HEIGHT + b.height * 0.5, city.centers[index * 3 + 1]),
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
  function buildCollisionGrid(buildings, centers) {
    const grid = new Map();
    buildings.forEach((b, i) => {
      const cx = centers[i * 3];
      const cz = centers[i * 3 + 1];
      const r = centers[i * 3 + 2] + 1;
      const x0 = Math.floor((cx - r) / COLLISION_CELL);
      const x1 = Math.floor((cx + r) / COLLISION_CELL);
      const z0 = Math.floor((cz - r) / COLLISION_CELL);
      const z1 = Math.floor((cz + r) / COLLISION_CELL);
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
      const r = city.centers[i * 3 + 2] + margin;
      if (p.y < top && Math.abs(p.x - city.centers[i * 3]) < r && Math.abs(p.z - city.centers[i * 3 + 1]) < r) {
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
    const urban = city?.urban ?? 0;
    scene.fog.near = daylight ? distance * 0.85 + radius * (0.48 - urban * 0.18) : distance * 0.65 + radius * (0.32 - urban * 0.12);
    scene.fog.far = effects.atmosphere === false ? far * 2 : daylight
      ? distance * 1.9 + radius * (3.9 - urban * 1.8) + 180
      : distance * 1.48 + radius * (2.6 - urban * 1.0) + 105;
  }

  // --- Exploration ---------------------------------------------------------------
  let exploration = 'orbit';
  let modeChanged;
  let tourStart;
  let tourView;
  let driver = null;
  let chaseYaw = 0;
  let chaseArm = 5.3;
  let updateSpeed;
  let speedReading = '';
  const drivingKeys = { w: 'forward', arrowup: 'forward', s: 'back', arrowdown: 'back',
    a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right', ' ': 'handbrake' };
  const heldKeys = new Set();
  const driveControls = new Map();
  const drivingInput = { forward: false, back: false, left: false, right: false, handbrake: false };
  const driveView = () => exploration === 'drive';

  function isSolid(x, y, z) {
    const nearby = city.grid.get(`${Math.floor(x / COLLISION_CELL)},${Math.floor(z / COLLISION_CELL)}`) || [];
    return nearby.some(i => {
      const building = city.buildings[i];
      // The collision grid uses a generous radius for broad-phase lookups.
      // Test the actual footprint here so wide towers don't block clear lanes.
      const dx = x - city.centers[i * 3];
      const dz = z - city.centers[i * 3 + 1];
      const heading = building.heading || 0;
      const c = Math.cos(heading), s = Math.sin(heading);
      return y < SLAB_HEIGHT + building.height + 0.5 &&
        Math.abs(dx * c - dz * s) < building.width / 2 + 0.35 &&
        Math.abs(dx * s + dz * c) < building.depth / 2 + 0.35;
    });
  }

  function changeExploration(mode) {
    if (!city || !['orbit', 'drive', 'tour'].includes(mode)) return false;
    if (mode === 'tour' && reducedMotion) return false;
    const previous = exploration;
    if (mode === 'drive') {
      city.drivingCourse ||= createDrivingCourse(city.roads, isSolid);
      const spawn = city.drivingCourse.spawnNear(city.downtown.x, city.downtown.z, city.urban * 18);
      if (!spawn) return false;
      driver = createDriver(city.drivingCourse, spawn);
    } else {
      driver = null;
    }
    exploration = mode;
    heldKeys.clear();
    driveControls.clear();
    flight = null;
    controls.enabled = mode === 'orbit';
    playerCar.root.visible = driveView();
    labelRenderer.domElement.classList.toggle('is-off', !labelsWanted || driveView());
    if (mode === 'orbit' && previous !== 'orbit') flyTo(cityView(), 0);
    if (driveView()) {
      pointer.down = null;
      setHover(null);
      onHover?.(null, 0, 0);
      resetDriver();
    }
    if (mode === 'tour') {
      tourStart = clock.getElapsedTime();
      tourView = currentView();
    }
    modeChanged?.(mode);
    return true;
  }

  function exploreFrame(delta, now) {
    if (exploration === 'tour') {
      const overview = cityView();
      const time = now - tourStart;
      const blend = easeInOutCubic(Math.min(1, time / 3));
      overview.azimuth = tourView.azimuth + time * 0.09;
      overview.polar = THREE.MathUtils.lerp(tourView.polar, 0.94 + 0.12 * Math.sin(time * 0.22), blend);
      overview.radius = THREE.MathUtils.lerp(tourView.radius, overview.radius * (0.92 + 0.08 * Math.cos(time * 0.2)), blend);
      overview.target.lerp(tourView.target, 1 - blend);
      applyView(overview);
      resolveCameraCollision();
      return;
    }
    if (driveView()) driveFrame(delta);
  }

  function resetDriver() {
    if (!driver) return;
    heldKeys.clear();
    driveControls.clear();
    driver.reset();
    driveFrame(0, true);
  }

  function driveFrame(delta, snap = false) {
    for (const action of Object.keys(drivingInput)) drivingInput[action] = false;
    for (const pressed of heldKeys) drivingInput[drivingKeys[pressed]] = true;
    for (const action of driveControls.values()) drivingInput[action] = true;
    const pose = driver.update(delta, drivingInput);
    playerCar.update(pose, drivingInput.back || drivingInput.handbrake);
    const speed = Math.round(pose.speed * 3.6);
    const reading = `${speed}|${pose.reversing}`;
    if (speedReading !== reading || snap) {
      speedReading = reading;
      updateSpeed?.(speed, pose.reversing);
    }

    // Damp rotation independently of speed and shorten the arm near walls.
    // Avoid positional lag so the car stays centred when braking.
    const angle = pose.yaw - chaseYaw;
    chaseYaw = snap || reducedMotion ? pose.yaw :
      chaseYaw + Math.atan2(Math.sin(angle), Math.cos(angle)) * (1 - Math.exp(-8.5 * delta));
    const sin = Math.sin(chaseYaw), cos = Math.cos(chaseYaw);
    let length = 5.25 + Math.min(1.2, pose.speed * 0.05);
    const height = 2.76 + Math.min(0.38, pose.speed * 0.02);
    for (let d = 1.85; d <= length; d += 0.28) {
      if (!isSolid(pose.x - sin * d, pose.y + height, pose.z - cos * d)) continue;
      length = Math.max(1.6, d - 0.38);
      break;
    }
    chaseArm = snap || length < chaseArm ? length :
      THREE.MathUtils.lerp(chaseArm, length, 1 - Math.exp(-5.5 * delta));
    camera.position.set(pose.x - sin * chaseArm, pose.y + height, pose.z - cos * chaseArm);
    controls.target.set(pose.x + sin * 2.6, pose.y + 1.04, pose.z + cos * 2.6);
    camera.lookAt(controls.target);
  }

  let effects = {};

  function applyEffects() {
    cloudCover.value = effects.clouds === false ? 0 : 1;
    bloom.enabled = !daylight && effects.bloom !== false && quality.bloom;
    wetness.value = effects.reflections !== false && quality.wet ? (daylight ? 0.12 : 1) : 0;
    const environment = daylight ? dayEnv : nightEnv;
    scene.traverse(object => {
      if (object.material?.envMap === nightEnv || (dayEnv && object.material?.envMap === dayEnv)) {
        object.material.envMap = environment;
      }
    });
    if (!city) return;
    city.trafficGroup.visible = effects.traffic !== false;
    city.peopleGroup.visible = effects.people !== false;
    if (city.sky) {
      city.sky.group.visible = effects.atmosphere !== false;
      city.sky.cone.visible = city.sky.pool.visible = !daylight;
    }
    for (const g of city.glints) g.visible = !daylight && effects.reflections !== false && quality.streaks;
  }

  function setDaylight(enabled) {
    if (daylight === enabled) return;
    if (enabled && !dayEnv) dayEnv = createSkyEnvironment(renderer, true);
    daylight = enabled;
    dayUniform.value = enabled ? 1 : 0;
    const colors = sky.material.uniforms;
    colors.uTop.value.set(enabled ? '#326eb5' : SKY_TOP);
    colors.uMid.value.set(enabled ? '#76afd9' : SKY_MID);
    colors.uHorizon.value.set(enabled ? '#bbd5e6' : HORIZON);
    scene.fog.color.copy(colors.uHorizon.value);
    waterMaterial.uniforms.uSky.value.copy(colors.uHorizon.value);
    waterMaterial.uniforms.uDeep.value.set(enabled ? '#28545a' : '#132638');
    waterMaterial.uniforms.uMoonDir.value.copy(enabled ? SUN_DIR : MOON_DIR);
    skyLight.color.set(enabled ? '#d9ecff' : '#9bafdf');
    skyLight.groundColor.set(enabled ? '#a19c84' : '#3b302e');
    skyLight.intensity = enabled ? 1.28 : 0.62;
    moon.color.set(enabled ? '#fff0cf' : '#b9caff');
    moon.intensity = enabled ? 2.85 : 0.85;
    cityGlow.intensity = enabled ? 0.04 : 0.12;
    cityLighting.uniforms.uCityLightGain.value.x = enabled ? 0.025 : 8.4;
    cityLighting.uniforms.uCityLightGain.value.y = enabled ? 0.62 : 0.86;
    uniforms.uWindow.value = enabled ? 0.035 : 1.2;
    lampMaterial.color.set(enabled ? '#c9c9c2' : LAMP_COLOR).multiplyScalar(enabled ? 0.9 : 1.7);
    porchMaterial.color.set('#ffd79a').multiplyScalar(enabled ? 0.43 : 1.5);
    houseWindowMaterial.color.set(enabled ? '#a4a8ac' : '#ffffff');
    shopSignMaterial.emissiveIntensity = enabled ? 0 : 0.8;
    grade.uGrade.value = enabled ? 0.05 : 1;
    renderer.toneMappingExposure = enabled ? 0.98 : 1.08;
    grade.uVignette.value = enabled ? 0.045 : 0.19;
    markingMaterial.color.set(enabled ? '#e8e5dc' : MARKING_COLOR);
    zebraMaterial.color.set(enabled ? '#e7e6df' : '#b9b6ad');
    if (city) fitShadowToCity(city.center, city.radius, city.bounds.maxHeight);
    shadowFrames = 3;
    applyEffects();
  }

  function showConnections(source, targets = []) {
    if (!city) return;
    if (city.connections) {
      cityGroup.remove(city.connections);
      city.connections.geometry.dispose();
      city.connections.material.dispose();
      city.connections = null;
    }
    if (!city.buildings[source] || !targets.length) return;
    const roof = i => new THREE.Vector3(city.centers[i * 3],
      city.buildings[i].height + SLAB_HEIGHT + 0.75, city.centers[i * 3 + 1]);
    const from = roof(source);
    const points = [];
    for (const i of targets.slice(0, 40)) {
      if (!city.buildings[i] || source === i) continue;
      const to = roof(i);
      const mid = from.clone().lerp(to, 0.5);
      mid.y = Math.max(from.y, to.y) + Math.min(35, from.distanceTo(to) * 0.27);
      const arc = new THREE.QuadraticBezierCurve3(from, mid, to).getPoints(24);
      for (let k = 1; k < arc.length; k++) points.push(arc[k - 1], arc[k]);
    }
    city.connections = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points),
      new THREE.LineBasicMaterial({ color: new THREE.Color(0.35, 1.9, 2.8), transparent: true, opacity: 0.85 }));
    cityGroup.add(city.connections);
  }


  window.addEventListener('keydown', event => {
    if (!driveView() || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    const key = event.key.toLowerCase();
    if (key === 'r') {
      event.preventDefault();
      if (!event.repeat) resetDriver();
      return;
    }
    if (!Object.hasOwn(drivingKeys, key) || (key === ' ' && event.target.closest?.('button, a'))) return;
    heldKeys.add(key);
    event.preventDefault();
  });
  window.addEventListener('keyup', event => heldKeys.delete(event.key.toLowerCase()));
  function clearDriveInput() {
    heldKeys.clear();
    driveControls.clear();
  }
  window.addEventListener('blur', clearDriveInput);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearDriveInput();
  });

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

    // Roof rims follow their building into and out of the dimmed state.
    if (city.rims) {
      const dim = city.dims[first] > 0.5;
      const r0 = city.ledgeOf[i * 2];
      for (let r = r0; r < r0 + city.ledgeOf[i * 2 + 1]; r++) {
        tmpColor.copy(city.rimColors[r]);
        if (dim) tmpColor.lerp(DIM_COLOR, 0.8);
        city.rims.setColorAt(r, tmpColor);
      }
      city.rims.instanceColor.needsUpdate = true;
    }
    // Balconies too (they're redrawn from these colours on the next sort).
    const balcony = city.balconyColors?.[i];
    if (balcony) {
      balcony.copy(city.balconyBase[i]);
      if (city.dims[first] > 0.5) balcony.lerp(DIM_COLOR, 0.8);
      balconyDirty = true;
    }
  }

  function placeEdges(edges, i) {
    if (!city || i == null) {
      edges.visible = false;
      return;
    }
    const b = city.buildings[i];
    const pad = 0.12;
    placeMatrix(b.x + b.width / 2, SLAB_HEIGHT, b.y + b.depth / 2, b.width + pad, b.height + pad * 0.5, b.depth + pad, b.heading || 0, edges.matrix);
    edges.matrixWorldNeedsUpdate = true;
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
    if (driveView()) return;
    pointer.down = { x: event.clientX, y: event.clientY, t: performance.now() };
    if (event.pointerType !== 'mouse') {
      setHover(null);
      onHover?.(null, 0, 0);
    }
  });
  canvas.addEventListener('pointerup', (event) => {
    if (driveView()) return;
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
    if (!interactive || driveView()) return;
    setNdcFromEvent(event);
    const i = pick(pointer.ndc);
    if (i != null) flyTo(buildingView(i), 1.2);
  });

  // --- Label decluttering -----------------------------------------------------------
  // Labels are ranked by file count; a label that would overlap a more
  // important one on screen fades out until there's room for it again.
  const labelObstacles = ['repo-panel', 'legend', 'file-card', 'view-tools', 'repo-form', 'graphics-panel', 'explore-tools', 'city-tools']
    .map(id => document.getElementById(id));
  function declutterLabels(width, height) {
    if (!city?.labels?.length) return;
    if (!labelsWanted) return;
    const placed = [];
    for (const element of labelObstacles) {
      if (!element || element.hidden) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height) placed.push({ x: rect.left - 3, y: rect.top - 3, w: rect.width + 6, h: rect.height + 6 });
    }
    const folder = city.folderLabel;
    const labels = folder ? [folder, ...city.labels.filter(label => label.name !== folder.name)] : city.labels;
    for (const label of labels) {
      if (label !== folder && label.nested && camera.position.distanceToSquared(label.obj.position) > 225 * 225) {
        label.el.classList.add('is-hidden');
        continue;
      }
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
    grade.uAspect.value = camera.aspect;
  }
  new ResizeObserver(resize).observe(container);
  resize();

  // --- Loop -----------------------------------------------------------------------
  // Adaptive quality: a ladder from cheapest to best. If frames run slow,
  // step down (edge smoothing off first, then fewer pixels); with plenty of
  // headroom, step back up, but not into a level that was too slow lately.
  const ladder = [0.7, 0.85, 1, 1.25, 1.5]
    .filter((r) => r < maxPixelRatio - 0.01)
    .map((ratio) => ({ ratio, samples: 0 }))
    .concat([{ ratio: maxPixelRatio, samples: 0 }, { ratio: maxPixelRatio, samples: 2 }]);
  let level = ladder.length - 1;
  const failedAt = ladder.map(() => -Infinity);
  const perf = { time: 0, frames: 0, fast: 0 };
  function applyQuality() {
    const { ratio, samples } = ladder[level];
    groundTextures.detail.value = Math.min(level, quality.ground);
    setRenderScale(ratio, samples);
  }
  function setRenderScale(ratio, wantSamples) {
    const samples = Math.min(wantSamples, renderer.capabilities.maxSamples || 4);
    for (const target of [composer.renderTarget1, composer.renderTarget2]) {
      if (target.samples !== samples) {
        target.samples = samples;
        target.dispose();
      }
    }
    if (ratio !== pixelRatio) {
      pixelRatio = ratio;
      renderer.setPixelRatio(pixelRatio);
      composer.setPixelRatio(pixelRatio);
      resize();
    }
  }
  function adaptQuality(raw, now) {
    if (!quality.auto) return; // a fixed preset: the user chose
    if (raw > 0.25) {
      perf.time = 0; // tab was hidden or the page stalled: don't count it
      perf.frames = 0;
      return;
    }
    perf.time += raw;
    perf.frames += 1;
    if (perf.time < 2) return;
    const avg = perf.time / perf.frames;
    perf.time = 0;
    perf.frames = 0;
    if (avg > 1 / 45 && level > 0) {
      failedAt[level] = now;
      level -= 1;
      perf.fast = 0;
      applyQuality();
    } else if (avg < 1 / 57 && level < ladder.length - 1) {
      perf.fast += 1;
      if (perf.fast >= 3 && now - failedAt[level + 1] > 60) {
        level += 1;
        perf.fast = 0;
        applyQuality();
      }
    } else {
      perf.fast = 0;
    }
  }

  /**
   * Switches graphics preset (a key of QUALITY_PRESETS). Rebuilds the city
   * when the share of trees, people or parked cars changes. Returns true if
   * it rebuilt, so the caller can restore its highlight and selection.
   */
  function setQuality(name) {
    const next = QUALITY_PRESETS[name];
    if (!next) return false;
    const prev = quality;
    qualityName = name;
    quality = next;

    // Resolution and edge smoothing.
    perf.time = perf.frames = perf.fast = 0;
    if (next.auto) {
      failedAt.fill(-Infinity);
      level = ladder.length - 1;
      applyQuality();
    } else {
      groundTextures.detail.value = next.ground;
      setRenderScale(Math.min(next.ratio, window.devicePixelRatio || 1), next.msaa);
    }

    // Shadows: switching the moon's shadow changes every lit material's
    // shader, which three.js recompiles on its own.
    const shadows = next.shadows !== 0;
    renderer.shadowMap.enabled = shadows;
    moon.castShadow = shadows;
    if (city) fitShadowToCity(city.center, city.radius, city.bounds.maxHeight);
    shadowFrames = 3;

    applyEffects();

    lodScale = next.lodNear / LOD_NEAR;
    balconyDirty = true; // re-sort near and far models now

    const rebuild = lastCity && (prev.trees !== next.trees || prev.people !== next.people || prev.parked !== next.parked);
    if (rebuild) {
      const { layout, interactive: wasInteractive, seed } = lastCity;
      setCity(layout, { interactive: wasInteractive, animate: false, seed });
    }
    return !!rebuild;
  }

  renderer.setAnimationLoop(() => {
    const rawDelta = clock.getDelta();
    const delta = Math.min(rawDelta, 0.1);
    const now = clock.getElapsedTime();
    frameCount += 1;

    uniforms.uTime.value = now - growStart;
    if (!reducedMotion) {
      waterMaterial.uniforms.uTime.value = now;
      sky.material.uniforms.uDrift.value = (now * 0.00046) % 100;
    }

    if (city && exploration !== 'orbit') exploreFrame(delta, now);
    else {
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
    }
    updateDepthAndFog();

    if (city && renderer.shadowMap.enabled && daylight) {
      // The overview uses a whole-city map. On the street, focus its texels
      // on a broad, snapped region around the camera so large cities retain
      // building and curb shadows. Refresh only after meaningful movement.
      const nearView = driveView() || camera.position.distanceTo(controls.target) < 54;
      if (nearView && city.radius > 130) {
        const x = Math.round(camera.position.x / 32) * 32;
        const z = Math.round(camera.position.z / 32) * 32;
        if (!localShadow || localShadow.x !== x || localShadow.z !== z) {
          const target = new THREE.Vector3(x, 0, z);
          fitShadowToCity(target, 118, city.bounds.maxHeight);
          localShadow = target;
          shadowFrames = 1;
        }
      } else if (localShadow) {
        fitShadowToCity(city.center, city.radius, city.bounds.maxHeight);
        shadowFrames = 1;
      }
    }

    if (city) {
      for (const lod of city.lods) lod.update(camera.position, now, balconyDirty);
      balconyDirty = false;
      const grown = now - growStart > (city.growSpread || 1) + 0.3 + GROW_DURATION;
      // Redraw shadows while the city grows, and twice more once it's done.
      if (!grown) shadowFrames = 2;
      if (shadowFrames > 0) {
        renderer.shadowMap.needsUpdate = true;
        if (grown) shadowFrames -= 1;
      }
      if (grown) {
        city.lateGroup.visible = true;
        if (labelsWanted) labelRenderer.domElement.classList.add('is-ready');
      }
      updateSignals(now);
      if (grown && !reducedMotion) {
        if (effects.traffic !== false) city.traffic?.update(delta, now);
        if (effects.people !== false) city.people?.update(delta);
        city.boats?.update(delta, now);
      }
      // A slow, soft glow rather than a flash: hundreds of beacons blinking
      // together made the whole skyline strobe.
      if (city.beacons) beaconMaterial.color.lerpColors(beaconOff, beaconOn, 0.5 + 0.5 * Math.sin(now * 1.2));
      if (city.sky && effects.atmosphere !== false) city.sky.update(now, reducedMotion ? 0 : delta);
    }

    // Raycasting thousands of instances is the costliest per-frame job, so
    // cap it at ~30 checks a second however fast the mouse moves.
    if (!driveView() && pointer.dirty && pointer.inside && !pointer.down && pointer.type === 'mouse' && now - lastPick > 0.033) {
      pointer.dirty = false;
      lastPick = now;
      const i = pick(pointer.ndc);
      setHover(i);
      onHover?.(i, pointer.clientX, pointer.clientY);
    }

    if (!driveView() && frameCount % 4 === 0) declutterLabels(viewWidth, viewHeight);
    // Models that load late bring their own materials: let them see the light map.
    if (frameCount % 120 === 0) cityLighting.patchTree(scene);

    // Frames that redraw the shadow map are slow by design: don't judge
    // the machine by them.
    if (renderer.shadowMap.needsUpdate) adaptQuality(1, now);
    else adaptQuality(rawDelta, now);

    renderer.info.reset();
    composer.render(delta);
    labelRenderer.render(scene, camera);
  });

  // --- Public API -------------------------------------------------------------------
  return {
    setCity,
    setQuality,
    /** The current pixel ratio as a share of the screen's (1 = full sharpness). */
    resolutionShare() {
      return pixelRatio / (window.devicePixelRatio || 1);
    },
    /** Resolves once the detailed models have loaded (or failed to). */
    ready: assetsReady,
    // Point the camera somewhere by hand (used for screenshots and debugging).
    look(x, y, z, radius, polarDeg, azimuthDeg) {
      flyTo({ target: new THREE.Vector3(x, y, z), radius, polar: THREE.MathUtils.degToRad(polarDeg), azimuth: THREE.MathUtils.degToRad(azimuthDeg) }, 0);
    },
    // Draw calls, triangles and level-of-detail item counts, for tuning.
    stats() {
      return {
        generationMs,
        frames: frameCount,
        ...renderer.info.memory,
        calls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        preset: qualityName,
        quality: quality.auto ? `${level + 1}/${ladder.length}` : 'fixed',
        pixelRatio,
        samples: composer.renderTarget1.samples,
        shadows: renderer.shadowMap.enabled ? moon.shadow.mapSize.x : 0,
        bloom: bloom.enabled,
        wet: wetness.value,
        ground: groundTextures.detail.value,
        glints: city ? city.glints.map((g) => g.visible) : [],
        lodItems: currentLods.map((l) => l.sets.reduce((n, set) => n + (set ? set.n : 0), 0)),
      };
    },
    setExploration: changeExploration,
    onExplorationChange(callback) { modeChanged = callback; },
    explorationMode: () => exploration,
    driveControl(source, action, pressed) {
      if (pressed && driveView()) driveControls.set(source, action);
      else driveControls.delete(source);
    },
    resetDriver,
    onDriveSpeed(callback) { updateSpeed = callback; },
    frameCity(animated = true) {
      if (!city) return;
      clearFolderLabel();
      if (exploration !== 'orbit') changeExploration('orbit');
      flyTo(cityView(), animated ? FLIGHT_DURATION : 0);
    },
    focusFiles(indices, name) {
      if (!city || !indices.length) return;
      if (exploration !== 'orbit') changeExploration('orbit');
      const area = new THREE.Box3();
      for (const index of indices) {
        const b = city.buildings[index];
        const x = city.centers[index * 3], z = city.centers[index * 3 + 1];
        const r = city.centers[index * 3 + 2];
        area.expandByPoint(tmpVec.set(x - r, 0, z - r));
        area.expandByPoint(tmpVec.set(x + r, b.height, z + r));
      }
      const target = area.getCenter(new THREE.Vector3());
      const extent = area.getSize(new THREE.Vector3());
      clearFolderLabel();
      city.folderLabel = makeCityLabel({ name, x: target.x, y: target.z, width: 0, depth: 0,
        maxHeight: area.max.y, fileCount: indices.length, nested: true });
      const aperture = Math.min(1, camera.aspect) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const distance = Math.max(22, extent.length() * 0.57 / aperture);
      flyTo({ target, radius: Math.min(distance, controls.maxDistance), polar: 0.89, azimuth: currentView().azimuth });
    },
    focusBuilding(index) {
      if (!city || index == null) return;
      if (exploration !== 'orbit') changeExploration('orbit');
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
      labelRenderer.domElement.classList.toggle('is-off', !value || driveView());
    },
    areLabelsVisible: () => labelsWanted,
    showConnections,
    setEffects(value) { effects = value; applyEffects(); },
    setDaylight,
    viewLink() {
      const v = currentView();
      return [...v.target, v.radius, v.polar, v.azimuth].map(n => n.toFixed(3)).join(',');
    },
    restoreView(raw) {
      if (!city || !raw || raw.length > 140) return false;
      const values = raw.split(',');
      const free = values[0] === 'f';
      if (free) values.shift();
      const coords = values.map(Number);
      if (coords.length !== (free ? 5 : 6) || values.some(v => !v.trim()) ||
          coords.some(v => !Number.isFinite(v) || Math.abs(v) > 100000)) return false;
      const [x, y, z, a, b, c] = coords;
      if (free) {
        // Older links stored a free camera. Preserve the location and
        // heading in Orbit now that Free flight is no longer a mode.
        changeExploration('orbit');
        const { bounds } = city;
        const margin = DISTRICT_GAP * 2;
        const pitch = THREE.MathUtils.clamp(b, -1.42, -0.14);
        const target = new THREE.Vector3(
          THREE.MathUtils.clamp(x + Math.sin(a) * 9, bounds.minX - margin, bounds.maxX + margin),
          THREE.MathUtils.clamp(y + Math.sin(pitch) * 9, 0, bounds.maxHeight + SLAB_HEIGHT),
          THREE.MathUtils.clamp(z + Math.cos(a) * 9, bounds.minZ - margin, bounds.maxZ + margin)
        );
        flyTo({ target, radius: 9, polar: Math.PI / 2 + pitch, azimuth: a + Math.PI }, 0);
      } else {
        changeExploration('orbit');
        flyTo({ target: new THREE.Vector3(x,y,z), radius: THREE.MathUtils.clamp(a, 6, controls.maxDistance),
          polar: THREE.MathUtils.clamp(b, 0.02, 1.44), azimuth: c }, 0);
      }
      return true;
    },
    captureStream() { return renderer.domElement.captureStream?.(30); },
    screenshot({ highRes = false, brand = '' } = {}) {
      const source = renderer.domElement;
      const previousRatio = pixelRatio;
      try {
        if (highRes) {
          const limit = Math.min(3840, renderer.capabilities.maxTextureSize);
          const ratio = Math.min(2.5, limit / Math.max(viewWidth, viewHeight));
          renderer.setPixelRatio(ratio);
          composer.setPixelRatio(ratio);
        }
        composer.render(0);
        if (!brand) return source.toDataURL('image/png');
        const output = document.createElement('canvas');
        output.width = source.width;
        output.height = source.height;
        const ctx = output.getContext('2d');
        ctx.drawImage(source, 0, 0);
        const size = Math.max(13, output.width * 0.018);
        const inset = size * 0.85;
        ctx.font = `600 ${size}px system-ui`;
        const caption = `CodeCity  ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Â ÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â‚¬Å¾Ã‚Â¢ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€¦Ã‚Â¡ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¬ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â¦ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¡ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Â ÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢ÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã…Â¡Ãƒâ€šÃ‚Â¬ÃƒÆ’Ã¢â‚¬Â¦Ãƒâ€šÃ‚Â¡ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€¦Ã‚Â¡ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã…Â¡ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â·  ${brand}`;
        const width = Math.min(ctx.measureText(caption).width + inset * 2, output.width - inset * 2);
        ctx.fillStyle = '#101827e8';
        ctx.fillRect(inset, output.height - inset - size * 2, width, size * 2);
        ctx.fillStyle = '#fff';
        ctx.fillText(caption, inset * 2, output.height - inset - size * 0.63, width - 2 * inset);
        return output.toDataURL('image/png');
      } finally {
        if (highRes) {
          renderer.setPixelRatio(previousRatio);
          composer.setPixelRatio(previousRatio);
        }
      }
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
 *  - Fragment: facades on the side faces, laid out from FACADES in world
 *    space. Up close, windows are set back behind the wall by parallax, with
 *    lit sills and dark heads in the reveal, frames and mullions in the
 *    glass plane, rooms behind lit glass (interior mapping), and floor-line
 *    and pilaster relief through the normal. The relief fades out as cells
 *    shrink, and far away windows blend to an average glow, all anti-aliased
 *    with fwidth so nothing shimmers at a distance. Real 3D ledges, cornices
 *    and balconies are separate instanced meshes placed from the same table.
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

  const material = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.05 });
  const glslVec = (a) => `vec${a.length}(${a.map((v) => v.toFixed(3)).join(', ')})`;
  // Style table from FACADES, so the shader and the placed ledges agree.
  const styleTable = FACADES.map(
    (f, i) => `if (style == ${i}) { size = ${glslVec([f.col, f.row])}; open = ${glslVec(f.open)}; }`
  ).join('\n          else ');
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindow = uniforms.uWindow;
    shader.uniforms.uDay = uniforms.uDay;
    shader.uniforms.uFacade = uniforms.uFacade;
    shader.uniforms.uRoof = uniforms.uRoof;
    shader.uniforms.uGrain = uniforms.uGrain;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `${growHeader}
        attribute float aSeed;
        attribute float aDim;
        varying vec3 vCityPos;
        varying vec3 vCityNormal;
        varying vec3 vCityN;
        varying vec3 vCityT;
        varying float vSeed;
        varying float vDim;
        varying float vTop;
        varying vec2 vFace;`
      )
      .replace(
        '#include <begin_vertex>',
        `${growChunk}
        vec4 cityWorld = vec4(transformed, 1.0);
        float cityTop = cityTierY(1.0, cityGrow);
        bool cityXFace = abs(normal.x) > 0.5;
        mat3 cityBasis = mat3(modelMatrix);
        #ifdef USE_INSTANCING
          cityWorld = instanceMatrix * cityWorld;
          cityTop = (instanceMatrix * vec4(0.0, cityTop, 0.0, 1.0)).y;
          cityBasis = cityBasis * mat3(instanceMatrix);
        #endif
        cityWorld = modelMatrix * cityWorld;
        vCityPos = cityWorld.xyz;
        vCityNormal = normal;
        // World normal and the face's horizontal tangent (the direction its
        // window columns are counted in): the facade relief is built on them.
        vCityN = cityBasis * normal;
        vCityT = cityBasis * (cityXFace ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0));
        vSeed = aSeed;
        vDim = aDim;
        vTop = cityTop;
        // Position across this face (0..1) and the face's width in world
        // units, so windows can be fitted to each face exactly.
        float cityAlong = cityXFace ? transformed.z : transformed.x;
        float cityWidth = 1.0;
        #ifdef USE_INSTANCING
          cityWidth = cityXFace ? length(instanceMatrix[2].xyz) : length(instanceMatrix[0].xyz);
        #endif
        vFace = vec2(cityAlong + 0.5, cityWidth);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindow;
        uniform float uTime;
        uniform float uDay;
        uniform sampler2D uFacade;
        uniform sampler2D uRoof;
        uniform sampler2D uGrain;
        varying vec3 vCityPos;
        varying vec3 vCityNormal;
        varying vec3 vCityN;
        varying vec3 vCityT;
        varying float vSeed;
        varying float vDim;
        varying float vTop;
        varying vec2 vFace;
        float cityHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        // Soft-edged inside test for a rectangle r = (x0, y0, x1, y1).
        float cityBox(vec2 p, vec4 r, vec2 fw) {
          vec2 lo = smoothstep(r.xy - fw, r.xy + fw, p);
          vec2 hi = 1.0 - smoothstep(r.zw - fw, r.zw + fw, p);
          return lo.x * lo.y * hi.x * hi.y;
        }
        // A room behind a window, by interior mapping: the view ray enters
        // at p (cell units, 0..1 across and up) and travels d (cell units
        // per unit of depth, depth 0..1). Returns how brightly the surface it
        // hits is lit: ceiling brightest, then back wall, side walls, floor.
        float cityRoom(vec2 p, vec3 d, float h) {
          d.x = d.x >= 0.0 ? max(d.x, 1e-4) : min(d.x, -1e-4);
          d.y = d.y >= 0.0 ? max(d.y, 1e-4) : min(d.y, -1e-4);
          float tx = (step(0.0, d.x) - p.x) / d.x;
          float ty = (step(0.0, d.y) - p.y) / d.y;
          float tz = 1.0 / max(d.z, 1e-3);
          float t = min(min(tx, ty), tz);
          vec3 hit = vec3(p, 0.0) + d * t;
          float tone;
          if (t == tz) {
            // Back wall, with a dark shape of furniture along the bottom.
            float desk = step(hit.y, 0.22 + 0.18 * h) * step(abs(hit.x - 0.3 - 0.4 * h), 0.25);
            tone = mix(0.8, 0.35, desk);
          } else if (t == ty) {
            tone = d.y > 0.0 ? 1.25 - 0.9 * length(hit.xz - vec2(0.5, 0.45)) : 0.42;
          } else {
            tone = 0.62;
          }
          return tone * mix(1.0, 0.72, clamp(hit.z, 0.0, 1.0));
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Interpolated varyings carry tiny float errors that a hash turns
        // into per-pixel static, so snap the seed to an exact integer.
        float seed = floor(vSeed + 0.5);
        float dimK = 1.0 - vDim * 0.9;
        vec3 cityShadeN = normalize(vCityN); // world-space normal after relief
        float cityGloss = 0.0; // how much of the pixel is smooth glass
        vec3 cityGlow = vec3(0.0);
        bool cityIsWall = false;
        // A soft darkening towards the street, like light bouncing less there.
        diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(0.35, 4.0, vCityPos.y));
        if (vCityNormal.y > 0.5) {
          // Roofs: gravel grey with a hint of the building's colour, and a
          // little blotchiness so they don't read as flat paint.
          float grit = cityHash(floor(vCityPos.xz * 1.7)) * 0.5 + cityHash(floor(vCityPos.xz * 0.6) + 3.1) * 0.5;
          vec3 roofTint = diffuseColor.rgb;
          vec3 roofPhoto = texture2D(uRoof, vCityPos.xz / 3.4).rgb;
          float roofLum = dot(roofPhoto, vec3(0.2126, 0.7152, 0.0722));
          diffuseColor.rgb = mix(roofTint, vec3(0.11, 0.115, 0.12), 0.74) * (0.77 + 0.30 * grit) * clamp(roofLum / 0.23, 0.65, 1.45);
          cityGlow += roofTint * 0.052 * dimK;
        } else if (abs(vCityNormal.y) < 0.5) {
          cityIsWall = true;
          int style = int(mod(seed, ${FACADES.length.toFixed(1)}));
          vec2 size = vec2(1.0);
          vec4 open = vec4(0.0);
          ${styleTable}

          vec3 N = cityShadeN;
          vec3 T = normalize(vCityT);
          vec3 V = normalize(cameraPosition - vCityPos);
          // View direction in the face's frame: x along T, y up, z out.
          vec3 vt = vec3(dot(V, T), V.y, max(dot(V, N), 0.15));

          // Walls: the building's colour, toned towards concrete so it reads
          // as a material, with faint panel-to-panel variation up close.
          float lum = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
          // Muted limestone, concrete, brushed metal and clay keep the language hue legible.
          vec3 finish = vec3(0.36, 0.34, 0.30);
          if (style == 1 || style == 7) finish = vec3(0.19, 0.25, 0.29);
          else if (style == 2) finish = vec3(0.43, 0.39, 0.32);
          else if (style == 4) finish = vec3(0.26, 0.29, 0.30);
          else if (style == 5) finish = vec3(0.30, 0.16, 0.11);
          float faded = mix(0.18, 0.49, uDay);
          vec3 wall = mix(diffuseColor.rgb, finish * dimK, faded);
          wall = mix(wall, vec3(lum) * vec3(1.02, 0.98, 0.93), 0.1);

          float cols = max(1.0, floor(vFace.y / size.x + 0.5));
          vec2 cellSize = vec2(vFace.y / cols, size.y);
          vec2 cell = vec2(vFace.x * cols, (vCityPos.y - ${FLOOR0.toFixed(2)}) / size.y);
          vec2 id = floor(cell);
          vec2 f = fract(cell);
          vec2 fw = max(fwidth(cell), vec2(1e-4));
          // detail: windows resolve (else fade to their average); relief:
          // close enough for depth, frames and mullions to be worth drawing.
          float detail = 1.0 - smoothstep(0.26, 0.94, max(fw.x, fw.y));
          float relief = clamp(1.6 - max(fw.x, fw.y) * 14.0, 0.0, 1.0);
          float panel = cityHash(floor(vec2(vFace.x * vFace.y / 2.7, vCityPos.y / 3.3)) + seed);
          wall *= 1.0 + (panel - 0.5) * 0.12 * detail;
          wall *= mix(0.83, 1.18, cityHash(vec2(seed, 13.5)));
          vec2 facadeUv = vec2(vFace.x * vFace.y, vCityPos.y) / 1.75;
          vec3 facadePhoto = texture2D(uFacade, facadeUv + vec2(seed * 0.073, seed * 0.031)).rgb;
          float facadeLum = dot(facadePhoto, vec3(0.2126, 0.7152, 0.0722));
          wall *= mix(1.0, clamp(facadeLum / 0.419, 0.65, 1.38), style == 1 ? 0.24 : 0.7);
          float weather = smoothstep(0.68, 0.96, cityHash(vec2(id.x + seed, 4.3)));
          wall *= 1.0 - weather * 0.11 * (1.0 - smoothstep(0.0, 0.4, f.y)) * detail;
          if (style == 5) {
            // Running bond with recessed pale mortar, fading below pixel size.
            vec2 brick = vec2(vFace.x * vFace.y, vCityPos.y) * vec2(3.6, 8.0);
            brick.x += 0.5 * mod(floor(brick.y), 2.0);
            vec2 edge = abs(fract(brick) - 0.5);
            float joint = smoothstep(0.425, 0.497, max(edge.x, edge.y));
            vec3 clay = mix(wall, vec3(0.37, 0.114, 0.064), 0.39);
            wall = clay * (1.0 + relief * (0.28 * (cityHash(floor(brick)) - 0.5) + 0.43 * joint));
          } else if (style == 4) {
            wall *= 1.0 + relief * 0.15 * sin(vFace.x * vFace.y * 39.0);
          }

          // Keep windows off the ground floor and away from each roof line.
          float rows = step(0.0, cell.y) * step((id.y + 1.0) * size.y + ${FLOOR0.toFixed(2)}, vTop - 0.15);
          float inOpen = cityBox(f, open, fw) * rows;

          // Recessed glass: where the view ray meets the glass, set back
          // 0.12 behind the wall (parallax). Inside the opening but off the
          // glass, the ray hits the reveal: sill, head or jambs.
          vec2 shift = clamp(-vt.xy / vt.z * 0.12 / cellSize, -0.35, 0.35) * relief;
          vec2 g = f + shift;
          float onGlass = cityBox(g, open, fw);
          float reveal = inOpen * (1.0 - onGlass);
          vec3 revealN = g.y < open.y ? vec3(0.0, 1.0, 0.0) : g.y > open.w ? vec3(0.0, -1.0, 0.0) : g.x < open.x ? T : -T;
          float revealTone = revealN.y > 0.5 ? 0.9 : revealN.y < -0.5 ? 0.42 : 0.62;

          // Frames and mullions sit in the glass plane.
          vec2 frameW = 0.045 / cellSize;
          float pane = cityBox(g, open + vec4(frameW, -frameW), fw);
          float spanX = (open.z - open.x) * cellSize.x;
          float mullions = floor(spanX / 0.8);
          float bars = 0.0;
          if (mullions >= 1.0) {
            float u = (g.x - open.x) / (open.z - open.x) * (mullions + 1.0);
            float dist = abs(fract(u + 0.5) - 0.5) / (mullions + 1.0) * spanX;
            bars = 1.0 - smoothstep(0.025, 0.025 + fw.x * cellSize.x, dist);
          }
          if (style == 0 || style == 3) {
            // A transom: the top light of office windows.
            float ty = open.y + (open.w - open.y) * 0.76;
            bars = max(bars, 1.0 - smoothstep(0.02, 0.02 + fw.y * cellSize.y, abs(g.y - ty) * cellSize.y));
          }
          pane *= 1.0 - bars * relief;
          float frame = inOpen * onGlass * (1.0 - pane);
          pane *= inOpen;
          vec3 frameColor = style == 2 ? vec3(0.55, 0.55, 0.53) : style == 0 ? vec3(0.1, 0.09, 0.08) : vec3(0.07, 0.075, 0.085);

          // Which rooms are lit: whole floors tend to go together.
          float face = dot(floor(N + 0.5), vec3(2.0, 0.0, 5.0));
          float r = cityHash(id + vec2(seed * 1.37 + face, seed * 0.71));
          float floorLit = cityHash(vec2(id.y * 0.37 + face, seed * 1.9));
          float occupancy = mix(0.16, 0.48, cityHash(vec2(seed, 29.4)));
          if (style == 4) occupancy *= 0.55;
          if (style == 7) occupancy += 0.15;
          float lit = step(1.0 - occupancy - (floorLit - 0.5) * 0.42, r);
          vec3 warm = mix(vec3(1.0, 0.64, 0.3), vec3(1.0, 0.86, 0.62), cityHash(id * 1.31 + seed));
          vec3 tint = mix(warm, vec3(0.6, 0.78, 1.0), step(0.86, cityHash(id + 3.7 + seed)));
          float paneGain = style == 1 || style == 7 ? 0.64 : 1.0;

          // The lit room behind the glass, 1.4 deep, with blinds part way
          // down in about half of them.
          vec3 dir = vec3(-vt.x / cellSize.x, -vt.y / cellSize.y, vt.z / 1.4);
          float roomTone = mix(0.85, cityRoom(g, dir, cityHash(id + seed * 0.53)), relief);
          float blindDrop = step(0.5, cityHash(id + seed * 0.37 + 11.0)) * (0.15 + 0.6 * cityHash(id * 1.7 + seed + 2.3));
          float blind = step(open.w - (open.w - open.y) * blindDrop, g.y);
          float roomGlow = mix(roomTone, 0.3, blind);

          // Far away, cells shrink below a pixel: fade to their average.
          float coverage = (open.z - open.x) * (open.w - open.y);
          float avgRows = step(1.5, vCityPos.y) * step(vCityPos.y, vTop - 0.5);
          float glowNear = pane * lit * roomGlow;
          // At altitude glass covers only part of a floor, and most rooms are
          // dark. Preserve a hint of lit floors without turning walls white.
          float distant = coverage * occupancy * 0.17 * avgRows;
          float glow = mix(distant, glowNear, detail) * paneGain;

          // Floor lines: a slab edge on every floor (not on curtain walls),
          // lit along its top and shadowed under it; pilasters between the
          // columns of office towers.
          vec3 bumped = N;
          if (style != 1) {
            float band = (1.0 - smoothstep(0.07, 0.07 + fw.y, f.y)) * rows;
            float top = smoothstep(0.035, 0.07, f.y) * band;
            float under = smoothstep(0.93, 1.0, f.y) * step(0.0, cell.y);
            wall *= 1.0 + band * 0.12 * detail - under * 0.18 * relief;
            bumped += vec3(0.0, 1.0, 0.0) * (top - (band - top)) * 0.9 * relief;
          }
          if (style == 0 || style == 7) {
            float edge = min(f.x, 1.0 - f.x) * cellSize.x;
            float pil = 1.0 - smoothstep(0.05, 0.05 + fw.x * cellSize.x, edge);
            bumped += T * sign(0.5 - f.x) * pil * 0.7 * relief;
          }
          vec2 micro = texture2D(uGrain, facadeUv * 1.25).rg * 2.0 - 1.0;
          bumped += (T * micro.x + vec3(0.0, 1.0, 0.0) * micro.y) * 0.24 * relief * (1.0 - inOpen);
          bumped = normalize(mix(bumped, revealN, reveal * relief));

          // Dark glass for unlit rooms; it gets its shine from the sky
          // reflection (roughness and metalness below).
          vec3 glassColor = vec3(0.014, 0.018, 0.026) * (0.7 + 0.6 * cityHash(id * 0.71 + seed + 5.0));
          float grazing = 1.0 - vt.z;
          grazing = grazing * grazing * grazing;
          glassColor += vec3(0.06, 0.105, 0.18) * grazing;
          float reflectionHeight = reflect(-V, N).y;
          vec3 dayGlass = mix(vec3(0.035, 0.045, 0.049), vec3(0.14, 0.27, 0.42), smoothstep(-0.24, 0.30, reflectionHeight));
          dayGlass *= mix(0.7, 1.15, r);
          dayGlass = mix(dayGlass, vec3(0.28, 0.27, 0.23), blind * 0.62);
          glassColor = mix(glassColor, dayGlass, uDay);
          vec3 nearColor = mix(wall, wall * revealTone, reveal);
          nearColor = mix(nearColor, frameColor, frame);
          nearColor = mix(nearColor, glassColor, pane);
          vec3 farColor = mix(wall, glassColor, coverage * 0.6 * avgRows);
          diffuseColor.rgb = mix(farColor, nearColor, detail);
          cityGloss = mix(coverage * 0.6 * avgRows, pane, detail);
          cityShadeN = normalize(mix(N, bumped, detail));

          vec3 skyGlint = vec3(0.018, 0.038, 0.08) * (0.33 + grazing + 0.5 * smoothstep(0.0, 40.0, vCityPos.y));
          cityGlow += skyGlint * cityGloss * (1.0 - lit * detail) * dimK;
          cityGlow += mix(wall * 1.6, tint, 0.33 + 0.67 * detail) * glow * 1.2 * dimK;
          cityGlow += wall * dimK * mix(0.115, 0.028, detail);

          // The ground floor: a darker stone base, and on most blocks a lit
          // shopfront of recessed plate glass, with a door in some bays.
          float bays = max(1.0, floor(vFace.y / 1.6 + 0.5));
          vec2 bayCell = vec2(vFace.x * bays, (vCityPos.y - 0.35) / 0.6);
          vec2 bfw = max(fwidth(bayCell), vec2(1e-4));
          if (vCityPos.y < ${FLOOR0.toFixed(2)}) {
            diffuseColor.rgb = mix(wall, vec3(lum * 0.55 + 0.03), 0.55);
            cityShadeN = N;
            cityGloss = 0.0;
            if (style == 4) {
              float shutter = step(abs(vFace.x - 0.5), 0.31);
              diffuseColor.rgb *= 1.0 - shutter * (0.35 + 0.13 * relief * sin(bayCell.y * 39.0));
            } else if (style == 6 || cityHash(vec2(seed, 7.3)) > 0.35) {
              vec2 bf = fract(bayCell);
              vec2 baySize = vec2(vFace.y / bays, 0.6);
              float bayRelief = clamp(1.6 - max(bfw.x, bfw.y) * 14.0, 0.0, 1.0);
              vec2 bshift = clamp(-vt.xy / vt.z * 0.1 / baySize, -0.3, 0.3) * bayRelief;
              vec2 bg = bf + bshift;
              float door = 1.0 - step(0.5, abs(floor(bayCell.x) - floor(bays * 0.5)));
              vec4 shopOpen = vec4(0.07, door > 0.5 ? 0.02 : 0.13, 0.93, 0.86);
              float bayOpen = cityBox(bf, shopOpen, bfw);
              float bayGlass = cityBox(bg, shopOpen + vec4(0.03, 0.03, -0.03, -0.03), bfw) * bayOpen;
              float bayReveal = bayOpen * (1.0 - cityBox(bg, shopOpen, bfw));
              vec3 shop = mix(vec3(1.0, 0.78, 0.5), vec3(0.75, 0.9, 1.0), step(0.75, cityHash(vec2(seed, face))));
              float shopTone = mix(0.85, cityRoom(bg, vec3(-vt.x / baySize.x, -vt.y / baySize.y, vt.z / 1.6), 0.4), bayRelief);
              float bdetail = clamp(1.5 - max(bfw.x, bfw.y) * 3.0, 0.0, 1.0);
              diffuseColor.rgb = mix(diffuseColor.rgb, frameColor, bayOpen * bdetail);
              diffuseColor.rgb = mix(diffuseColor.rgb, glassColor, bayGlass * bdetail);
              diffuseColor.rgb *= 1.0 - bayReveal * 0.4 * bdetail;
              cityGloss = bayGlass * bdetail;
              float band = smoothstep(0.42, 0.46, vCityPos.y) * (1.0 - smoothstep(0.84, 0.88, vCityPos.y));
              cityGlow += shop * mix(0.5 * band, bayGlass * shopTone * (door > 0.5 ? 0.7 : 1.0), bdetail) * 0.9 * dimK;
            }
          }
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.05, cityGloss);`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, mix(0.0, 0.27, uDay), cityGloss);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (cityIsWall) normal = normalize((viewMatrix * vec4(cityShadeN, 0.0)).xyz);`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += cityGlow * min(1.0, uWindow / 1.2);`
      );
  };
  material.customProgramCacheKey = () => 'codecity-building-v11';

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

/**
 * A leafy crown: a few overlapping lobes, each pushed in and out by a smooth
 * function of position (so shared corners move together and never crack).
 * Roughly 2 wide and centred on the origin.
 */
function createCrownGeometry() {
  const lobes = [
    [0, 0, 0, 0.95],
    [0.5, 0.22, 0.26, 0.66],
    [-0.46, 0.12, -0.3, 0.7],
    [0.04, 0.52, -0.08, 0.62],
    [-0.2, -0.1, 0.45, 0.55],
  ];
  const parts = lobes.map(([x, y, z, r]) => {
    const g = new THREE.IcosahedronGeometry(r, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const vx = p.getX(i);
      const vy = p.getY(i);
      const vz = p.getZ(i);
      const bump = 1 + 0.13 * Math.sin(vx * 5.1 + vy * 2.7 + x * 3) * Math.cos(vz * 4.3 - vy * 1.9 + z * 5);
      p.setXYZ(i, x + vx * bump, y + vy * bump * 0.92, z + vz * bump);
    }
    return g;
  });
  const merged = mergeGeometries(parts);
  merged.computeVertexNormals();
  return merged;
}

/** A conifer: three stacked cones, base at y = 0, about 2.4 tall. */
function createFirGeometry() {
  return mergeGeometries([
    new THREE.ConeGeometry(0.95, 1.3, 8).translate(0, 0.65, 0),
    new THREE.ConeGeometry(0.72, 1.15, 8).translate(0, 1.3, 0),
    new THREE.ConeGeometry(0.46, 1.0, 8).translate(0, 1.95, 0),
  ]);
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
