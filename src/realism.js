/**
 * Realism layer: photo textures on the ground, wet asphalt with puddles,
 * a night-sky reflection map, and street lights reflected in the wet road.
 *
 * Textures are CC0 from Poly Haven (polyhaven.com), in assets/textures.
 */
import * as THREE from 'three';

/**
 * Where the moon hangs: low in the south-east, 6 degrees above the horizon,
 * so it shows between the far hills and the clouds from the usual viewing
 * angles. The sky dome draws it here and the reflection map puts it in the
 * same place, so wet streets and glass mirror the moon you can see. (The
 * moonlight that casts shadows comes from the same compass bearing, but
 * higher, so the shadows stay short and readable.)
 */
export const MOON_DIR = new THREE.Vector3(0.8437, 0, -0.5369).multiplyScalar(Math.cos(THREE.MathUtils.degToRad(6))).setY(Math.sin(THREE.MathUtils.degToRad(6))).normalize();
export const SUN_DIR = new THREE.Vector3(-0.63, 0.67, 0.43).normalize();
const glslVec3 = (v) => `vec3(${v.x.toFixed(5)}, ${v.y.toFixed(5)}, ${v.z.toFixed(5)})`;

// Value noise shared by the wet-road material and the light reflections,
// so reflections are brightest exactly where the puddles are.
const NOISE_GLSL = /* glsl */ `
  float rlHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float rlNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(rlHash(i), rlHash(i + vec2(1.0, 0.0)), f.x),
               mix(rlHash(i + vec2(0.0, 1.0)), rlHash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  // 0 = dry, 1 = standing water. Patchy at two scales.
  float rlPuddle(vec2 xz) {
    float n = rlNoise(xz * 0.045) * 0.65 + rlNoise(xz * 0.21) * 0.35;
    return smoothstep(0.46, 0.62, n);
  }
`;

// One shared, seamless RGB noise field. The surface maps pack normal XY
// and roughness into RGB, so each layer needs only one extra lookup.
export function loadGroundTextures(renderer) {
  const loader = new THREE.TextureLoader();
  const anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  function load(name, color = true) {
    const t = loader.load(`assets/textures/${name}.webp`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = anisotropy;
    return t;
  }
  const noise = load('variation', false);
  const detail = { value: 2 };
  const set = (name) => ({
    name, noise, detail, map: load(name), surface: load(name + '_surface', false),
  });
  return {
    detail,
    grass: { ...set('grass'), dry: load('dry'), dirt: load('dirt') },
    asphalt: { ...set('asphalt'), cracks: load('cracks') },
    pavement: set('pavement'),
  };
}

/**
 * Gives a ground material a photo texture mapped from above in world space
 * (so it lines up across every slab and strip), its bumps on upward faces,
 * and optionally wet patches: darker, glossy, mirror-like puddles.
 * opts: { scale (world units per tile), wet (0..1), bump (0..1), envMap }
 */
// Scales every wet surface at once: 1 = wet night streets, 0 = dry (the
// graphics settings switch it off on Low).
export const wetness = { value: 1 };

export function texturize(material, set, { scale = 4, wet = 0, bump = 1, envMap = null, key = 'ground' } = {}) {
  if (envMap) {
    material.envMap = envMap;
    material.envMapIntensity = 1;
  }
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uGroundMap: { value: set.map },
      uSurface: { value: set.surface },
      uVariation: { value: set.noise },
      uDetail: set.detail,
      uDry: { value: set.dry },
      uDirt: { value: set.dirt },
      uCracks: { value: set.cracks },
      uGroundScale: { value: scale },
      uGroundWet: { value: wet },
      uWetScale: wetness,
      uGroundBump: { value: bump },
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGroundWorld;\nvarying float vGroundUp; varying vec2 vRoad;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 groundWorld = vec4(transformed, 1.0);
        vec3 groundN = objectNormal;
        #ifdef USE_INSTANCING
          groundWorld = instanceMatrix * groundWorld;
          groundN = mat3(instanceMatrix) * groundN;
        #endif
        vRoad = uv;
        vGroundWorld = (modelMatrix * groundWorld).xyz;
        vGroundUp = normalize(mat3(modelMatrix) * groundN).y;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vGroundWorld;
        varying float vGroundUp;
        varying vec2 vRoad;
        uniform sampler2D uGroundMap;
        #define GROUND_${set.name.toUpperCase()}
        uniform sampler2D uSurface;
        uniform sampler2D uVariation;
        uniform float uDetail;
        uniform sampler2D uDry;
        uniform sampler2D uDirt;
        uniform sampler2D uCracks;
        uniform float uGroundScale;
        uniform float uGroundWet;
        uniform float uWetScale;
        uniform float uGroundBump;
        ${NOISE_GLSL}`
      )
      .replace(
        '#include <map_fragment>',
        `vec2 p = vGroundWorld.xz;
        // On vertical kerb and retaining-wall faces, project along the wall.
        if (abs(vGroundUp) < 0.5) p = vec2(vGroundWorld.x + vGroundWorld.z, vGroundWorld.y);
        vec2 groundUv = p / uGroundScale;
        float distToEye = distance(cameraPosition, vGroundWorld);
        float closeUp = 1.0 - smoothstep(16.0, 72.0, distToEye);
        // Continuous coordinates keep mip selection stable while the camera moves.
        vec3 broad = texture2D(uVariation, p / 151.0).rgb;
        // Break up the noise tile itself in aerial views.
        if (uDetail > 0.5) {
          vec3 region = texture2D(uVariation, mat2(0.6, -0.8, 0.8, 0.6) * p / 497.0).rgb;
          broad = 0.5 + (broad - 0.5) * 0.71 + (region - 0.5) * 0.64;
        }
        vec3 spots = texture2D(uVariation, vec2(p.y, -p.x) / 19.7).rgb;
        vec3 field = mix(broad, spots, 0.38);
        vec3 groundTex = texture2D(uGroundMap, groundUv).rgb;
        vec3 surface = vec3(0.5, 0.5, 0.65);
        // Rotate the second projection and rotate its normals back. Pavement
        // shifts by one slab so the staggered joints stay aligned.
        #ifdef GROUND_PAVEMENT
          mat2 turn = mat2(1.0);
          vec2 altUv = groundUv + vec2(1.0 / 3.0, 0.0);
        #else
          mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
          vec2 altUv = turn * groundUv + 0.37;
        #endif
        float blendTile = smoothstep(0.34, 0.66, spots.b);
        groundTex = mix(groundTex, texture2D(uGroundMap, altUv).rgb, blendTile);
        if (uDetail > 0.5) {
          surface = texture2D(uSurface, groundUv).rgb;
          vec3 alt = texture2D(uSurface, altUv).rgb;
          alt.xy = (alt.xy - 0.5) * turn + 0.5;
          surface = mix(surface, alt, blendTile);
        }
        float stain = 0.0;
        #ifdef GROUND_GRASS
          float dry = smoothstep(0.46, 0.68, field.r);
          float bare = smoothstep(0.61, 0.75, mix(field.g, spots.r, 0.3) + dry * 0.06);
          vec3 straw = groundTex * vec3(1.35, 1.1, 0.85);
          vec3 soil = groundTex * vec3(0.62, 0.53, 0.72);
          if (uDetail > 0.5) {
            straw = texture2D(uDry, altUv * 1.43).rgb * vec3(0.51, 0.52, 0.38);
            soil = texture2D(uDirt, groundUv * 1.77).rgb;
          }
          groundTex = mix(groundTex * vec3(0.69, 1.32, 0.84), straw, dry);
          groundTex = mix(groundTex, soil, bare);
          stain = smoothstep(0.52, 0.76, field.b);
          groundTex *= mix(1.0, 0.54, stain);
          // At city scale the small photo tiles resolve to their mean. Blend
          // into broad meadows and soil patches instead of a repeated mosaic.
          vec3 landscape = texture2D(uVariation, p / 1270.0).rgb;
          float meadow = smoothstep(0.28, 0.75, landscape.r);
          vec3 distantGrass = mix(vec3(0.12, 0.16, 0.055), vec3(0.21, 0.28, 0.105), meadow);
          groundTex = mix(groundTex, distantGrass, smoothstep(180.0, 1200.0, distToEye) * 0.7);
        #elif defined(GROUND_ASPHALT)
          // Signed cross-road coordinate and distance along each strip.
          float edge = smoothstep(0.77, 0.98, abs(vRoad.x) + (spots.r - 0.5) * 0.19);
          edge *= smoothstep(0.37, 0.62, spots.g) * smoothstep(0.0, 0.16, min(vRoad.y, 1.0 - vRoad.y));
          float repair = smoothstep(0.60, 0.65, field.g);
          stain = smoothstep(0.70, 0.82, spots.r) * smoothstep(0.38, 0.6, broad.b);
          groundTex *= 0.66;
          if (uDetail > 0.5) {
            vec3 cracked = texture2D(uCracks, altUv * 0.71).rgb;
            if (uDetail > 1.5) {
              cracked = mix(cracked, texture2D(uCracks, groundUv.yx * 0.83).rgb, blendTile);
            }
            groundTex = mix(groundTex, cracked * 0.72, smoothstep(0.51, 0.72, field.r) * (1.0 - repair) * 0.64);
          }
          groundTex *= mix(1.0, 0.78, repair) * mix(1.0, 0.58, stain);
          groundTex *= mix(vec3(1.0), vec3(1.17, 1.11, 1.04), edge);
        #else
          stain = smoothstep(0.55, 0.73, field.g);
          groundTex *= mix(vec3(1.0), vec3(0.58, 0.53, 0.46), stain);
          groundTex *= 1.0 + 0.32 * smoothstep(0.56, 0.72, spots.r);
        #endif
        if (uDetail > 1.5) {
          // A second, fine grain layer. Fade its contrast before minification.
          float grain = texture2D(uSurface, altUv * 3.83).r - 0.5;
          groundTex *= 1.0 + clamp(grain * 2.6, -0.48, 0.48) * closeUp;
        }
        groundTex *= mix(0.68, 1.32, smoothstep(0.22, 0.78, broad.r));
        float groundWet = 0.0;
        if (uGroundWet * uWetScale > 0.0)
          groundWet = rlPuddle(p) * uGroundWet * uWetScale * step(0.5, vGroundUp);
        diffuseColor.rgb *= groundTex * mix(1.0, 0.45, groundWet);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness * mix(0.75, 1.15, surface.b);
        roughnessFactor *= 1.0 - 0.24 * stain;
        // Damp everywhere it's wet at all, mirror-smooth in the puddles.
        roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.55, uGroundWet * uWetScale * step(0.5, vGroundUp));
        roughnessFactor = mix(roughnessFactor, 0.05, groundWet);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec2 slope = (surface.xy * 2.0 - 1.0) * closeUp;
          vec3 worldBump = vec3(slope.x, sqrt(max(0.01, 1.0 - dot(slope, slope))), slope.y);
          vec3 viewBump = normalize((viewMatrix * vec4(worldBump, 0.0)).xyz);
          // Bumps on upward faces only; water fills the bumps in puddles.
          normal = normalize(mix(normal, viewBump, uGroundBump * step(0.5, vGroundUp) * (1.0 - groundWet)));
        }`
      );
  };
  material.customProgramCacheKey = () => `codecity-${set.name}-${key}-v3`;
  material.needsUpdate = true;
  return material;
}

/**
 * Bake a reflection map for the selected sky. Glass, roads and vehicle
 * paint can share the same environment texture.
 */
export function createSkyEnvironment(renderer, daylight = false) {
  const envScene = new THREE.Scene();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(10, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      defines: daylight ? { DAYLIGHT: 1 } : {},
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          #ifdef DAYLIGHT
          vec3 c = mix(vec3(0.66, 0.78, 0.91), vec3(0.095, 0.29, 0.65), smoothstep(0.0, 0.87, h));
          c = mix(c, vec3(0.24, 0.26, 0.23), smoothstep(0.0, 0.45, -h));
          float sun = max(dot(d, ${glslVec3(SUN_DIR)}), 0.0);
          c += vec3(2.0, 1.82, 1.51) * smoothstep(0.9991, 0.9995, sun);
          c += vec3(0.2, 0.17, 0.11) * pow(sun, 14.0);
          // Broad reflected cloud banks, consistent with the blue daylight dome.
          float cloud = sin(d.x * 15.0 + d.z * 6.0) * sin(d.z * 12.0 - d.x * 4.0);
          c = mix(c, vec3(0.85, 0.9, 0.95), smoothstep(0.35, 0.85, cloud) * smoothstep(0.05, 0.4, h) * 0.47);
          #else
          vec3 top = vec3(0.012, 0.018, 0.045);
          vec3 mid = vec3(0.04, 0.055, 0.11);
          vec3 glow = vec3(0.32, 0.2, 0.12);
          vec3 c = mix(mid, top, smoothstep(0.05, 0.7, h));
          c = mix(c, glow, (1.0 - smoothstep(0.0, 0.25, abs(h))) * 0.9);
          // Below the horizon: the lit city itself, dim and warm.
          c = mix(c, vec3(0.12, 0.08, 0.05), 1.0 - smoothstep(-0.15, 0.0, h));
          // The moon, low in the south-east (MOON_DIR), with its halo.
          vec3 moonDir = ${glslVec3(MOON_DIR)};
          float mc = dot(d, moonDir);
          c += vec3(1.25, 1.22, 1.15) * smoothstep(0.99932, 0.99950, mc);
          c += vec3(0.1, 0.1, 0.13) * pow(max(mc, 0.0), 60.0) + vec3(0.05, 0.055, 0.08) * pow(max(mc, 0.0), 8.0);
          #endif
          gl_FragColor = vec4(c, 1.0);
        }`,
    })
  );
  envScene.add(dome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(envScene, 0).texture;
  pmrem.dispose();
  dome.geometry.dispose();
  dome.material.dispose();
  return env;
}

/**
 * Street lights reflected in the wet road: a soft warm streak under each
 * lamp, stretched towards the camera the way reflections smear on wet
 * asphalt, brighter where the puddles are. points: [{x, z}], lamp heads.
 */
export function createLightReflections(points, { y = 0.2, lampHeight = 4.5 } = {}) {
  if (!points.length) return null;
  const geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    uniforms: { uColor: { value: new THREE.Color('#ffb062') }, uLampHeight: { value: lampHeight } },
    vertexShader: /* glsl */ `
      uniform float uLampHeight;
      varying vec2 vUv;
      varying vec3 vWorld;
      varying float vStrength;
      void main() {
        vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec2 toCam = cameraPosition.xz - base.xz;
        float dist = max(length(toCam), 0.001);
        vec2 dir = toCam / dist;
        vec2 side = vec2(-dir.y, dir.x);
        float camH = max(cameraPosition.y - base.y, 0.5);
        // Where the mirror image of the lamp lands, between lamp and camera.
        float centre = dist * uLampHeight / (uLampHeight + camH);
        // Grazing views smear the reflection into a long streak.
        float elev = camH / sqrt(camH * camH + dist * dist);
        float len = clamp(2.6 / max(elev, 0.08), 3.0, 26.0);
        float width = 2.2;
        vec2 p = base.xz + dir * (centre + position.z * len) + side * position.x * width;
        vWorld = vec3(p.x, base.y, p.y);
        vUv = vec2(position.x, position.z);
        vStrength = mix(1.0, 0.35, smoothstep(0.35, 0.95, elev));
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying vec2 vUv;
      varying vec3 vWorld;
      varying float vStrength;
      ${NOISE_GLSL}
      void main() {
        float puddle = rlPuddle(vWorld.xz);
        float across = exp(-vUv.x * vUv.x * (18.0 + 24.0 * puddle));
        float along = exp(-vUv.y * vUv.y * 10.0);
        float edge = 1.0 - smoothstep(0.32, 0.5, max(abs(vUv.x), abs(vUv.y)));
        float grain = mix(0.52, 1.0, rlNoise(vWorld.xz * 3.4));
        float a = across * along * (0.18 + 0.82 * puddle) * vStrength * edge;
        gl_FragColor = vec4(uColor * a * (1.5 * grain + puddle * 0.28), 1.0);
      }`,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, points.length);
  const m = new THREE.Matrix4();
  points.forEach((pt, i) => mesh.setMatrixAt(i, m.makeTranslation(pt.x, y, pt.z)));
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return mesh;
}
