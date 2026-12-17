// src/assets.js
//
// Downloaded models, all CC0 by Kenney (licences in each assets/ folder):
//   assets/cars    Car Kit 3.1
//   assets/houses  City Kit (Suburban) 2.0
//   assets/trees   Nature Kit 2.1
//
// Every model is merged into one geometry in the city's conventions (base at
// y = 0, centred, vehicles facing +x, houses facing +z) and comes with a
// cheap stand-in of a few dozen triangles for drawing far away, so the city
// can hold thousands of them and stay smooth.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const loader = new GLTFLoader();

export const CAR_MODEL_NAMES = [
  'sedan', 'sedan-sports', 'hatchback-sports', 'suv', 'suv-luxury', 'taxi',
  'van', 'police', 'ambulance', 'delivery', 'truck', 'garbage-truck',
];
export const HOUSE_MODEL_NAMES = 'abcdefghijklmnopqrstu'.split('').map((c) => `building-type-${c}`);
export const TREE_MODEL_NAMES = [
  'tree_default', 'tree_oak', 'tree_detailed', 'tree_fat', 'tree_plateau', 'tree_default_dark', 'tree_oak_dark', 'tree_simple',
  'tree_pineRoundA', 'tree_pineDefaultA', 'tree_pineTallA', 'tree_cone', 'tree_tall',
];
const SEDAN_LENGTH = 2.35; // the car set is scaled so the sedan is this long

/** Loads a glTF and merges its meshes (in model space) into one geometry. */
async function loadMerged(url, { keep = ['position', 'normal', 'uv'], perMesh } = {}) {
  const gltf = await loader.loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  let material = null;
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    material ||= o.material;
    let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    if (g.index) g = g.toNonIndexed();
    if (perMesh) perMesh(g, o.material);
    for (const key of Object.keys(g.attributes)) if (!keep.includes(key)) g.deleteAttribute(key);
    parts.push(g);
  });
  return { geometry: mergeGeometries(parts), material };
}

const boxPart = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z).toNonIndexed();

/** Average colour of the texture under a geometry's faces, weighted by area. */
function averageTextureColor(geometry, image) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, image.width, image.height).data;
  const pos = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  const sum = [0, 0, 0];
  let total = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    // Only the upper body counts (no tyres, no underside).
    if ((a.y + b.y + c.y) / 3 < 0.35) continue;
    const area = b.clone().sub(a).cross(c.clone().sub(a)).length();
    const u = (uv.getX(i) + uv.getX(i + 1) + uv.getX(i + 2)) / 3;
    const v = (uv.getY(i) + uv.getY(i + 1) + uv.getY(i + 2)) / 3;
    const px = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)));
    const py = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
    const k = (py * image.width + px) * 4;
    for (let j = 0; j < 3; j++) sum[j] += data[k + j] * area;
    total += area;
  }
  if (!total) return new THREE.Color('#777777');
  return new THREE.Color().setRGB(sum[0] / total / 255, sum[1] / total / 255, sum[2] / total / 255, THREE.SRGBColorSpace);
}

/**
 * Cars: { name: { length, width, near: geometry, far: geometry, farColor, head, tail } },
 * sharing `material` (the kit's colour-map texture).
 */
export async function loadCars(base) {
  const loaded = await Promise.all(CAR_MODEL_NAMES.map((n) => loadMerged(`${base}/${n}.glb`).then((m) => [n, m]).catch(() => null)));
  const raw = Object.fromEntries(loaded.filter(Boolean));
  if (!raw.sedan) return null;
  for (const m of Object.values(raw)) m.geometry.rotateY(Math.PI / 2); // the kit faces +z
  raw.sedan.geometry.computeBoundingBox();
  const sb = raw.sedan.geometry.boundingBox;
  const scale = SEDAN_LENGTH / (sb.max.x - sb.min.x);
  const material = raw.sedan.material.clone();
  if (material.map) {
    material.map.magFilter = THREE.NearestFilter;
    material.map.colorSpace = THREE.SRGBColorSpace;
  }
  material.roughness = 0.45;
  material.metalness = 0.25;

  const out = {};
  for (const [name, { geometry }] of Object.entries(raw)) {
    geometry.scale(scale, scale, scale);
    geometry.computeBoundingBox();
    const b = geometry.boundingBox;
    geometry.translate(-(b.max.x + b.min.x) / 2, -b.min.y, -(b.max.z + b.min.z) / 2);
    const length = b.max.x - b.min.x;
    const width = b.max.z - b.min.z;
    const height = b.max.y - b.min.y;
    const lamp = (x, size) =>
      mergeGeometries([-1, 1].map((side) => new THREE.BoxGeometry(0.06, size, 0.2).translate(x, Math.min(0.55, height * 0.32), side * width * 0.32)));
    // Far away: a body and a cabin, in the model's average paint colour.
    const far = mergeGeometries([
      boxPart(length * 0.98, height * 0.45, width * 0.95, 0, height * 0.12, 0),
      boxPart(length * 0.55, height * 0.38, width * 0.85, -length * 0.06, height * 0.57, 0),
    ]);
    out[name] = {
      length,
      width,
      near: geometry,
      far,
      farColor: material.map?.image ? averageTextureColor(geometry, material.map.image) : new THREE.Color('#888888'),
      head: lamp(length / 2 + 0.01, 0.12),
      tail: lamp(-length / 2 - 0.01, 0.1),
    };
  }
  return { models: out, material };
}

/**
 * Houses: [{ name, near, far, size: {x, y, z} }], facing +z, plus the shared
 * textured `material`. The far stand-in is walls plus a pitched roof, with
 * an `aRoof` attribute (1 on the roof) so one shader can colour both.
 */
export async function loadHouses(base) {
  const loaded = await Promise.all(HOUSE_MODEL_NAMES.map((n) => loadMerged(`${base}/${n}.glb`).then((m) => [n, m]).catch(() => null)));
  const ok = loaded.filter(Boolean);
  if (!ok.length) return null;
  const material = ok[0][1].material.clone();
  if (material.map) {
    material.map.magFilter = THREE.NearestFilter;
    material.map.colorSpace = THREE.SRGBColorSpace;
  }
  const houses = ok.map(([name, { geometry }]) => {
    geometry.computeBoundingBox();
    const b = geometry.boundingBox;
    geometry.translate(-(b.max.x + b.min.x) / 2, -b.min.y, -(b.max.z + b.min.z) / 2);
    const size = { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z };
    const wallH = size.y * 0.58;
    const walls = boxPart(size.x * 0.9, wallH, size.z * 0.9, 0, 0, 0);
    // A gable roof: two sloping quads and two end triangles.
    const rh = size.y - wallH;
    const hx = size.x * 0.48;
    const hz = size.z * 0.5;
    const y0 = wallH;
    const roofPos = [
      -hx, y0, hz, hx, y0, hz, hx, y0 + rh, 0, -hx, y0, hz, hx, y0 + rh, 0, -hx, y0 + rh, 0,
      hx, y0, -hz, -hx, y0, -hz, -hx, y0 + rh, 0, hx, y0, -hz, -hx, y0 + rh, 0, hx, y0 + rh, 0,
      hx, y0, hz, hx, y0, -hz, hx, y0 + rh, 0, -hx, y0, -hz, -hx, y0, hz, -hx, y0 + rh, 0,
    ];
    const roof = new THREE.BufferGeometry();
    roof.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3));
    roof.computeVertexNormals();
    roof.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((roofPos.length / 3) * 2), 2));
    const mark = (g, v) => g.setAttribute('aRoof', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(v), 1));
    mark(walls, 0);
    mark(roof, 1);
    return { name, near: geometry, far: mergeGeometries([walls, roof]), size };
  });
  return { houses, material };
}

/**
 * Trees: [{ name, near, far, conifer }], about 1 unit wide, base at y = 0.
 * Vertex colours carry the bark; an `aLeaf` attribute (1 on foliage) lets
 * the instance colour tint only the leaves.
 */
export async function loadTrees(base) {
  const loaded = await Promise.all(
    TREE_MODEL_NAMES.map((n) =>
      loadMerged(`${base}/${n}.glb`, {
        keep: ['position', 'normal', 'color', 'aLeaf'],
        perMesh(g, material) {
          const leaf = /leaf/i.test(material.name) ? 1 : 0;
          const c = leaf ? new THREE.Color(1, 1, 1) : new THREE.Color('#4a3424');
          const colors = new Float32Array(g.attributes.position.count * 3);
          for (let i = 0; i < g.attributes.position.count; i++) c.toArray(colors, i * 3);
          g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
          g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(leaf), 1));
        },
      })
        .then((m) => [n, m])
        .catch(() => null)
    )
  );
  const ok = loaded.filter(Boolean);
  if (!ok.length) return null;
  return ok.map(([name, { geometry }]) => {
    geometry.computeBoundingBox();
    const b = geometry.boundingBox;
    const width = Math.max(b.max.x - b.min.x, b.max.z - b.min.z);
    const s = 1 / width;
    geometry.translate(-(b.max.x + b.min.x) / 2, -b.min.y, -(b.max.z + b.min.z) / 2).scale(s, s, s);
    const height = (b.max.y - b.min.y) * s;
    const conifer = /pine|cone|tall/.test(name);
    // Far away: a trunk and one low-poly crown.
    const trunk = new THREE.CylinderGeometry(0.05, 0.07, height * 0.35, 5).translate(0, height * 0.175, 0).toNonIndexed();
    const crown = conifer
      ? new THREE.ConeGeometry(0.42, height * 0.75, 6).translate(0, height * 0.62, 0).toNonIndexed()
      : new THREE.IcosahedronGeometry(0.46, 0).scale(1, (height * 0.6) / 0.92, 1).translate(0, height * 0.62, 0);
    const paint = (g, color, leaf) => {
      const n = g.attributes.position.count;
      const colors = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) color.toArray(colors, i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(new Float32Array(n).fill(leaf), 1));
      g.deleteAttribute('uv');
      return g;
    };
    const far = mergeGeometries([paint(trunk, new THREE.Color('#4a3424'), 0), paint(crown, new THREE.Color(1, 1, 1), 1)]);
    return { name, near: geometry, far, conifer, height };
  });
}
