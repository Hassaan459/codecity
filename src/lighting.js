// src/lighting.js
//
// Night lighting that scales to thousands of lamps.
//
// Real three.js lights cost every pixel every frame, so a city with 5,000
// street lamps can't have 5,000 PointLights. Lamps never move, though, so
// their light is baked once per city into a top-down "city light map":
//
//  - RGB: the light every lamp, porch light, shop window and lit facade
//    throws on the ground around it: a focused pool under each lamp with a
//    faint skirt round it.
//  - A: how hemmed in a spot is by buildings, for soft ambient occlusion
//    where walls meet the pavement.
//
// The bake draws one small quad per light (and per building footprint)
// into a float target with additive blending, then packs it into a mipmapped
// 8-bit texture (square-root encoded, so faint tails don't band). Every lit
// material reads it with one texture lookup per pixel, whatever the lamp
// count. Nothing in it moves, so it can't shimmer or flicker; mipmaps keep
// distant pools from sparkling as the camera turns.

import * as THREE from 'three';

const RANGE = 4; // the packed texture holds light up to this value
const MARGIN = 18; // empty border round everything baked
const CLIP = 'vec4(((w - uRect.xy) * uRect.zw) * 2.0 - 1.0, 0.0, 1.0)';

const ADD = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendEquationAlpha: THREE.AddEquation,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneFactor,
  depthTest: false,
  depthWrite: false,
};

export function createCityLighting(renderer) {
  // Shared by every patched material: setting .value reaches them all.
  const uniforms = {
    uCityLightMap: { value: null },
    uCityLightRect: { value: new THREE.Vector4(0, 0, 1, 1) }, // min x, min z, 1/width, 1/depth
    // x: light gain, y: ambient occlusion strength, z: 1 when a map is baked
    uCityLightGain: { value: new THREE.Vector3(8.4, 0.86, 0) },
  };
  let packed = null;

  const quad = new THREE.PlaneGeometry(2, 2); // -1..1 in x and y

  // One quad per light: aLight = (x, z, height, reach), aColor = colour x strength.
  const lightMaterial = new THREE.ShaderMaterial({
    ...ADD,
    uniforms: { uRect: { value: new THREE.Vector4() } },
    vertexShader: /* glsl */ `
      uniform vec4 uRect;
      attribute vec4 aLight;
      attribute vec3 aColor;
      varying vec2 vOff;
      varying float vHeight;
      varying float vReach;
      varying vec3 vColor;
      void main() {
        vOff = position.xy * aLight.w;
        vHeight = aLight.z;
        vReach = aLight.w;
        vColor = aColor;
        vec2 w = aLight.xy + vOff;
        gl_Position = ${CLIP};
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vOff;
      varying float vHeight;
      varying float vReach;
      varying vec3 vColor;
      void main() {
        float d2 = dot(vOff, vOff);
        float h2 = vHeight * vHeight;
        // c = cos of the angle from straight down. Lamps are cut-off
        // fittings: a bright pool about as wide as the lamp is high (c^6),
        // and a faint skirt (c^2) so the road between pools isn't black.
        float c2 = h2 / (d2 + h2);
        float e = 0.77 * c2 * c2 * c2 + 0.23 * c2;
        e *= 1.0 - smoothstep(0.55, 1.0, sqrt(d2) / vReach); // no hard edge at the quad
        gl_FragColor = vec4(vColor * e, 0.0);
      }`,
  });

  // One quad per footprint: aRect = (centre x, centre z, half width, half
  // depth), aTurn = heading, aGlow = light spilling from its windows.
  const footprintMaterial = new THREE.ShaderMaterial({
    ...ADD,
    uniforms: { uRect: { value: new THREE.Vector4() }, uReach: { value: 7 } },
    vertexShader: /* glsl */ `
      uniform vec4 uRect;
      uniform float uReach;
      attribute vec4 aRect;
      attribute float aTurn;
      attribute vec3 aGlow;
      varying vec2 vLocal;
      varying vec2 vHalf;
      varying vec3 vGlow;
      void main() {
        vHalf = aRect.zw;
        vGlow = aGlow;
        vLocal = position.xy * (aRect.zw + uReach);
        float c = cos(aTurn);
        float s = sin(aTurn);
        // Same frame as scene.js placeMatrix: local x -> (c, -s), local z -> (s, c).
        vec2 w = aRect.xy + vec2(vLocal.x * c + vLocal.y * s, -vLocal.x * s + vLocal.y * c);
        gl_Position = ${CLIP};
      }`,
    fragmentShader: /* glsl */ `
      uniform float uReach;
      varying vec2 vLocal;
      varying vec2 vHalf;
      varying vec3 vGlow;
      void main() {
        vec2 q = abs(vLocal) - vHalf;
        float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); // outside the walls
        float contact = 1.0 - smoothstep(0.0, 0.88, dist);
        float occ = mix(1.0 - smoothstep(0.0, 3.6, dist), contact, 0.55);
        float spill = 1.0 - smoothstep(0.0, uReach, dist);
        gl_FragColor = vec4(vGlow * spill * spill * step(0.0, dist), occ);
      }`,
  });

  // Float accumulation -> 8-bit, square-root encoded, mipmapped.
  const packMaterial = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { tSource: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tSource;
      varying vec2 vUv;
      void main() {
        vec4 s = texture2D(tSource, vUv);
        gl_FragColor = vec4(sqrt(clamp(s.rgb / ${RANGE.toFixed(1)}, 0.0, 1.0)), clamp(s.a, 0.0, 1.0));
      }`,
  });

  const camera = new THREE.Camera(); // unused: the shaders place quads in clip space

  /**
   * Bakes the map for a city.
   * @param {{ lights: number[][], footprints: number[][] }} input
   *   lights: [x, z, height, reach, r, g, b]; footprints: [cx, cz, halfW, halfD, heading, r, g, b]
   */
  function bake({ lights, footprints }) {
    if (!lights.length && !footprints.length) {
      uniforms.uCityLightGain.value.z = 0;
      return;
    }
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const [x, z, , r] of lights) {
      minX = Math.min(minX, x - r);
      maxX = Math.max(maxX, x + r);
      minZ = Math.min(minZ, z - r);
      maxZ = Math.max(maxZ, z + r);
    }
    for (const [x, z, hw, hd] of footprints) {
      const r = Math.hypot(hw, hd) + 8;
      minX = Math.min(minX, x - r);
      maxX = Math.max(maxX, x + r);
      minZ = Math.min(minZ, z - r);
      maxZ = Math.max(maxZ, z + r);
    }
    minX -= MARGIN;
    minZ -= MARGIN;
    maxX += MARGIN;
    maxZ += MARGIN;
    const width = maxX - minX;
    const depth = maxZ - minZ;

    // About 0.6 units a texel (pools are several units wide, so that's
    // plenty), up to 3072 on a side: ~50 MB with mipmaps at most, and 2048
    // (~22 MB) on GPUs with small texture limits, which are usually phones.
    const maxSide = (renderer.capabilities.maxTextureSize || 0) >= 8192 ? 3072 : 2048;
    const texel = Math.max(0.6, Math.max(width, depth) / maxSide);
    const w = Math.max(64, Math.ceil(width / texel));
    const h = Math.max(64, Math.ceil(depth / texel));
    const rect = new THREE.Vector4(minX, minZ, 1 / width, 1 / depth);

    const accum = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false });
    if (packed) packed.dispose();
    packed = new THREE.WebGLRenderTarget(w, h, {
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });

    const bakeScene = new THREE.Scene();
    const meshes = [];
    const instanced = (material, count, attrs) => {
      const g = new THREE.InstancedBufferGeometry();
      // Copies, not the shared quad's: disposing this geometry after the bake
      // frees its GL buffers, which would break the next bake.
      g.setIndex(quad.index.clone());
      g.setAttribute('position', quad.getAttribute('position').clone());
      for (const [name, size, data] of attrs) g.setAttribute(name, new THREE.InstancedBufferAttribute(data, size));
      g.instanceCount = count;
      const m = new THREE.Mesh(g, material);
      m.frustumCulled = false;
      bakeScene.add(m);
      meshes.push(m);
    };
    if (lights.length) {
      const L = new Float32Array(lights.length * 4);
      const C = new Float32Array(lights.length * 3);
      lights.forEach((l, i) => {
        L.set(l.slice(0, 4), i * 4);
        C.set(l.slice(4, 7), i * 3);
      });
      instanced(lightMaterial, lights.length, [['aLight', 4, L], ['aColor', 3, C]]);
    }
    if (footprints.length) {
      const R = new Float32Array(footprints.length * 4);
      const T = new Float32Array(footprints.length);
      const G = new Float32Array(footprints.length * 3);
      footprints.forEach((f, i) => {
        R.set(f.slice(0, 4), i * 4);
        T[i] = f[4];
        G.set(f.slice(5, 8), i * 3);
      });
      instanced(footprintMaterial, footprints.length, [['aRect', 4, R], ['aTurn', 1, T], ['aGlow', 3, G]]);
    }
    lightMaterial.uniforms.uRect.value.copy(rect);
    footprintMaterial.uniforms.uRect.value.copy(rect);

    const prevTarget = renderer.getRenderTarget();
    const prevClear = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(accum);
    renderer.render(bakeScene, camera);

    packMaterial.uniforms.tSource.value = accum.texture;
    const packScene = new THREE.Scene();
    const packQuad = new THREE.Mesh(quad, packMaterial);
    packQuad.frustumCulled = false;
    packScene.add(packQuad);
    renderer.setRenderTarget(packed);
    renderer.render(packScene, camera);

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClear, prevAlpha);
    renderer.autoClear = prevAutoClear;
    accum.dispose();
    for (const m of meshes) m.geometry.dispose();

    uniforms.uCityLightMap.value = packed.texture;
    uniforms.uCityLightRect.value.copy(rect);
    uniforms.uCityLightGain.value.z = 1;
  }

  // --- Material patch ----------------------------------------------------------
  const patched = new WeakSet();
  const VERTEX = /* glsl */ `
    {
      vec4 clWorld = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        clWorld = instanceMatrix * clWorld;
      #endif
      vCityLightWorld = (modelMatrix * clWorld).xyz;
    }
    #include <fog_vertex>`;
  const FRAGMENT_PARS = /* glsl */ `
    uniform sampler2D uCityLightMap;
    uniform vec4 uCityLightRect;
    uniform vec3 uCityLightGain;
    varying vec3 vCityLightWorld;
  `;
  const FRAGMENT = /* glsl */ `
    #include <lights_fragment_end>
    if (uCityLightGain.z > 0.5) {
      vec2 clUv = (vCityLightWorld.xz - uCityLightRect.xy) * uCityLightRect.zw;
      vec4 clS = texture2D(uCityLightMap, clUv);
      float clY = vCityLightWorld.y;
      // Lamps shine down: full on the ground, half on walls, little on
      // undersides, and none far above the lamps.
      float clUp = inverseTransformDirection(normal, viewMatrix).y;
      float clFace = clUp >= 0.0 ? mix(0.4, 1.0, clUp) : mix(0.4, 0.1, -clUp);
      float clHigh = 1.0 - smoothstep(1.5, 6.5, clY);
      vec3 clLight = clS.rgb * clS.rgb * (${RANGE.toFixed(1)} * uCityLightGain.x) * clFace * clHigh;
      // Occlusion fades up the walls from the pavement (blocks stand 0.35 up).
      float clOcc = clS.a * exp(-max(clY - 0.35, 0.0) * 0.68);
      float clAo = 1.0 - uCityLightGain.y * clOcc;
      reflectedLight.indirectDiffuse *= clAo;
      reflectedLight.directDiffuse *= mix(1.0, clAo, 0.75);
      reflectedLight.directDiffuse += clLight * BRDF_Lambert(material.diffuseColor) * mix(1.0, clAo, 0.6);
    }`;

  /** Lets a lit material (standard, Lambert or Phong) receive the baked light. */
  function patch(material) {
    if (!material || patched.has(material)) return;
    if (!(material.isMeshStandardMaterial || material.isMeshLambertMaterial || material.isMeshPhongMaterial)) return;
    patched.add(material);
    const before = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = function (shader, r) {
      before.call(this, shader, r);
      // Only patch shaders that still have both hooks.
      if (!shader.vertexShader.includes('#include <fog_vertex>') || !shader.fragmentShader.includes('#include <lights_fragment_end>')) return;
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = `varying vec3 vCityLightWorld;\n${shader.vertexShader.replace('#include <fog_vertex>', VERTEX)}`;
      shader.fragmentShader = FRAGMENT_PARS + shader.fragmentShader.replace('#include <lights_fragment_end>', FRAGMENT);
    };
    material.customProgramCacheKey = () => `${key}|citylight-v1`;
    material.needsUpdate = true;
  }

  /** Patches every lit material under root (cheap to repeat: done ones are skipped). */
  function patchTree(root) {
    root.traverse((obj) => {
      if (!obj.material) return;
      if (Array.isArray(obj.material)) obj.material.forEach(patch);
      else patch(obj.material);
    });
  }

  return { uniforms, bake, patch, patchTree };
}

/**
 * Filmic grade, folded into three's OutputPass (so it costs no extra
 * full-screen pass): after tone mapping and sRGB, cool shadows, warm
 * highlights, a gentle S-curve, a soft vignette and a fixed dither (fixed in
 * screen space, so it never crawls or flickers). Returns its uniforms.
 */
export function addGrade(outputPass) {
  const material = outputPass.material;
  const uniforms = { uAspect: { value: 1 }, uVignette: { value: 0.19 }, uGrade: { value: 1 } };
  Object.assign(material.uniforms, uniforms);
  const pars = /* glsl */ `
    uniform float uAspect;
    uniform float uVignette;
    uniform float uGrade;
    float gradeHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  `;
  const grade = /* glsl */ `
    {
      vec3 c = gl_FragColor.rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // Split tone: shadows lean blue-teal, highlights lean amber.
      float hi = smoothstep(0.08, 0.7, l);
      c *= mix(vec3(0.93, 0.98, 1.055), vec3(1.035, 1.0, 0.94), hi);
      c += vec3(0.0, 0.004, 0.014) * (1.0 - hi); // a cool lift so blacks aren't dead
      // Gentle S-curve for contrast, and a touch more saturation in the lights.
      vec3 s = clamp(c, 0.0, 1.0);
      c = mix(c, s * s * (3.0 - 2.0 * s), 0.14);
      float g = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(g), c, 1.0 + 0.08 * hi);
      vec3 over = max(c - 0.86, 0.0);
      c = min(c, 0.86) + over / (1.0 + 6.0 * over);
      c = mix(gl_FragColor.rgb, c, uGrade);
      // Vignette.
      vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
      c *= 1.0 - uVignette * smoothstep(0.35, 1.05, length(q));
      c += (gradeHash(gl_FragCoord.xy) - 0.5) / 255.0;
      gl_FragColor.rgb = max(c, 0.0);
    }
  `;
  const src = material.fragmentShader;
  const end = src.lastIndexOf('}');
  if (!src.includes('varying vec2 vUv;') || end < 0) return uniforms; // not the shader we know: leave it be
  material.fragmentShader = src.slice(0, end).replace('varying vec2 vUv;', `varying vec2 vUv;\n${pars}`) + grade + src.slice(end);
  material.needsUpdate = true;
  return uniforms;
}
