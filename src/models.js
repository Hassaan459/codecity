// src/models.js
//
// Geometry for the city's small things: vehicles, people, boats, street
// furniture and house parts. Every model is built once and drawn with
// instancing, so each is plain BufferGeometry in its own local frame:
// base at y = 0, centred on the origin, facing +x (vehicles) unless noted.

import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const flat = (g) => (g.index ? g.toNonIndexed() : g);
const merge = (parts) => {
  const geoms = parts.map((g) => {
    const f = flat(g);
    for (const name of Object.keys(f.attributes)) if (!['position', 'normal', 'uv'].includes(name)) f.deleteAttribute(name);
    if (!f.attributes.uv) f.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((f.attributes.position.count) * 2), 2));
    f.clearGroups();
    return f;
  });
  return mergeGeometries(geoms);
};

/** A side profile [[x, y], ...] extruded across the car, rounded at the edges. */
function profile(points, width, bevel = 0.05) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const depth = Math.max(0.01, width - bevel * 2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 4,
  });
  g.translate(0, 0, -depth / 2);
  g.computeVertexNormals();
  return g;
}

function wheels(xs, r, halfTrack, w = 0.2) {
  const parts = [];
  for (const x of xs) {
    for (const z of [-halfTrack, halfTrack]) {
      parts.push(new THREE.CylinderGeometry(r, r, w, 14).rotateX(Math.PI / 2).translate(x, r, z));
      // Hubcap, a touch proud of the tyre.
      parts.push(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w + 0.02, 10).rotateX(Math.PI / 2).translate(x, r, z));
    }
  }
  return merge(parts);
}

function lamps(x, y, halfSpread, w, h) {
  return merge([new THREE.BoxGeometry(0.05, h, w).translate(x, y, halfSpread), new THREE.BoxGeometry(0.05, h, w).translate(x, y, -halfSpread)]);
}

/**
 * Vehicle types. Each has body (painted, takes instance colour), glass,
 * wheels, head- and taillights, and its length for spacing in traffic.
 */
export function createVehicleModels() {
  const sedan = {
    length: 2.25,
    body: merge([
      profile(
        [
          [-1.1, 0.2],
          [-1.12, 0.5],
          [-0.98, 0.6],
          [0.6, 0.62],
          [1.02, 0.52],
          [1.12, 0.38],
          [1.1, 0.2],
        ],
        1.0
      ),
      new THREE.BoxGeometry(0.78, 0.05, 0.8).translate(-0.18, 0.96, 0),
    ]),
    glass: profile(
      [
        [-0.85, 0.58],
        [-0.56, 0.95],
        [0.22, 0.96],
        [0.58, 0.6],
      ],
      0.86,
      0.03
    ),
    wheels: wheels([0.68, -0.68], 0.21, 0.42),
    head: lamps(1.11, 0.42, 0.3, 0.2, 0.09),
    tail: lamps(-1.12, 0.46, 0.32, 0.22, 0.08),
  };
  const suv = {
    length: 2.4,
    body: merge([
      profile(
        [
          [-1.17, 0.26],
          [-1.18, 0.72],
          [0.72, 0.74],
          [1.12, 0.62],
          [1.18, 0.42],
          [1.16, 0.26],
        ],
        1.08
      ),
      new THREE.BoxGeometry(1.5, 0.06, 0.9).translate(-0.3, 1.18, 0),
    ]),
    glass: profile(
      [
        [-1.1, 0.7],
        [-1.06, 1.15],
        [0.36, 1.16],
        [0.72, 0.72],
      ],
      0.96,
      0.03
    ),
    wheels: wheels([0.74, -0.74], 0.26, 0.46, 0.24),
    head: lamps(1.17, 0.52, 0.34, 0.2, 0.1),
    tail: lamps(-1.18, 0.6, 0.36, 0.14, 0.16),
  };
  const van = {
    length: 2.6,
    body: merge([
      profile(
        [
          [-1.28, 0.26],
          [-1.28, 1.36],
          [0.48, 1.38],
          [0.98, 0.9],
          [1.28, 0.72],
          [1.28, 0.26],
        ],
        1.12
      ),
    ]),
    glass: merge([
      // Windscreen and a band of side windows.
      profile(
        [
          [0.5, 1.26],
          [0.92, 0.92],
          [0.99, 0.92],
          [0.55, 1.33],
        ],
        1.02,
        0.02
      ),
      new THREE.BoxGeometry(1.5, 0.34, 1.14).translate(-0.35, 1.08, 0),
    ]),
    wheels: wheels([0.82, -0.86], 0.25, 0.48, 0.24),
    head: lamps(1.27, 0.58, 0.38, 0.22, 0.1),
    tail: lamps(-1.29, 0.6, 0.42, 0.12, 0.24),
  };
  const bus = {
    length: 5.8,
    body: merge([
      profile(
        [
          [-2.8, 0.3],
          [-2.8, 1.75],
          [2.7, 1.75],
          [2.85, 1.55],
          [2.85, 0.3],
        ],
        1.3,
        0.08
      ),
    ]),
    glass: merge([
      new THREE.BoxGeometry(5.1, 0.55, 1.32).translate(-0.15, 1.2, 0),
      new THREE.BoxGeometry(0.04, 0.8, 1.1).translate(2.88, 1.15, 0),
    ]),
    wheels: wheels([1.9, -1.8], 0.3, 0.52, 0.26),
    head: lamps(2.86, 0.55, 0.45, 0.2, 0.12),
    tail: lamps(-2.82, 0.6, 0.48, 0.14, 0.2),
  };
  return { sedan, suv, van, bus };
}

/** A person about 1.05 tall: clothes (body + legs) and a head, separately coloured. */
export function createPersonModel() {
  const body = merge([
    new THREE.CylinderGeometry(0.12, 0.15, 0.48, 8).translate(0, 0.66, 0),
    new THREE.BoxGeometry(0.11, 0.44, 0.11).translate(0, 0.22, 0.06),
    new THREE.BoxGeometry(0.11, 0.44, 0.11).translate(0, 0.22, -0.06),
    new THREE.CylinderGeometry(0.035, 0.035, 0.4, 5).translate(0, 0.66, 0.17),
    new THREE.CylinderGeometry(0.035, 0.035, 0.4, 5).translate(0, 0.66, -0.17),
  ]);
  const head = new THREE.SphereGeometry(0.1, 10, 8).translate(0, 0.99, 0);
  return { body, head };
}

/** A small motor boat facing +x: hull, cabin, and a white mast light. */
export function createBoatModel() {
  const outline = new THREE.Shape();
  outline.moveTo(-2.6, -0.9);
  outline.lineTo(1.4, -0.9);
  outline.quadraticCurveTo(2.6, -0.7, 3.1, 0);
  outline.quadraticCurveTo(2.6, 0.7, 1.4, 0.9);
  outline.lineTo(-2.6, 0.9);
  outline.lineTo(-2.6, -0.9);
  const hull = new THREE.ExtrudeGeometry(outline, { depth: 0.55, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 2 });
  hull.rotateX(-Math.PI / 2); // outline lies flat, extrusion points up
  const deck = merge([hull, new THREE.BoxGeometry(1.6, 0.55, 1.2).translate(-0.4, 0.85, 0), new THREE.BoxGeometry(0.05, 0.9, 0.05).translate(-0.6, 1.5, 0)]);
  const windows = new THREE.BoxGeometry(1.62, 0.2, 1.22).translate(-0.4, 0.95, 0);
  return { hull: deck, windows };
}

/**
 * A street-corner traffic signal: pole at the origin, an arm along +x of
 * `reach`, and a three-lamp head hanging at its end with lamps on its -z face.
 * Returns the frame and the local offset of each lamp (red, amber, green).
 */
export function createSignalModel(reach) {
  const frame = merge([
    new THREE.CylinderGeometry(0.07, 0.09, 3.6, 8).translate(0, 1.8, 0),
    new THREE.CylinderGeometry(0.16, 0.18, 0.25, 8).translate(0, 0.125, 0),
    new THREE.BoxGeometry(reach, 0.07, 0.07).translate(reach / 2, 3.5, 0),
    new THREE.BoxGeometry(0.28, 0.82, 0.24).translate(reach, 3.05, 0),
    new THREE.BoxGeometry(0.36, 0.05, 0.12).translate(reach, 3.47, -0.1),
  ]);
  const lampsAt = [3.32, 3.05, 2.78].map((y) => new THREE.Vector3(reach, y, -0.125));
  return { frame, lampsAt, lamp: new THREE.CircleGeometry(0.085, 12).rotateY(Math.PI) };
}

/** A gable roof: unit footprint, ridge along x, 1 tall, base at y = 0. */
export function createGableRoof() {
  const shape = new THREE.Shape([new THREE.Vector2(-0.5, 0), new THREE.Vector2(0.5, 0), new THREE.Vector2(0, 1)]);
  const g = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  g.translate(0, 0, -0.5);
  g.rotateY(Math.PI / 2); // triangle across z, ridge along x
  g.computeVertexNormals();
  return g;
}

/** A hip roof: unit footprint, a short ridge along x, 1 tall. */
export function createHipRoof() {
  const r = 0.22; // half the ridge length
  const p = [
    [-0.5, 0, -0.5],
    [0.5, 0, -0.5],
    [0.5, 0, 0.5],
    [-0.5, 0, 0.5],
    [-r, 1, 0],
    [r, 1, 0],
  ];
  const tris = [
    [0, 4, 5],
    [0, 5, 1],
    [1, 5, 2],
    [2, 5, 4],
    [2, 4, 3],
    [3, 4, 0],
  ];
  const pos = [];
  for (const t of tris) for (const i of t) pos.push(...p[i]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** A rooftop water tower: tank on four legs with a conical cap, 1 tall. */
export function createWaterTower() {
  const legs = [];
  for (const [x, z] of [
    [0.32, 0.32],
    [-0.32, 0.32],
    [0.32, -0.32],
    [-0.32, -0.32],
  ]) {
    legs.push(new THREE.CylinderGeometry(0.03, 0.03, 0.35, 5).translate(x, 0.175, z));
  }
  return merge([
    ...legs,
    new THREE.CylinderGeometry(0.42, 0.42, 0.5, 14).translate(0, 0.6, 0),
    new THREE.ConeGeometry(0.46, 0.22, 14).translate(0, 0.96, 0),
  ]);
}

/** A tapering spire with a set-back crown, for the tallest towers; 1 tall. */
export function createSpire() {
  return merge([
    new THREE.BoxGeometry(0.62, 0.12, 0.62).translate(0, 0.06, 0),
    new THREE.BoxGeometry(0.42, 0.12, 0.42).translate(0, 0.18, 0),
    new THREE.CylinderGeometry(0.02, 0.1, 0.76, 8).translate(0, 0.62, 0),
  ]);
}

/** A street lamp: base, pole, and an arm reaching along +x to the lamp head. */
export function createStreetLampModel() {
  return {
    pole: merge([
      new THREE.CylinderGeometry(0.2, 0.24, 0.35, 8).translate(0, 0.175, 0),
      new THREE.CylinderGeometry(0.07, 0.11, 3.5, 8).translate(0, 1.75, 0),
      new THREE.BoxGeometry(1.25, 0.08, 0.08).translate(0.58, 3.42, 0),
    ]),
    head: new THREE.BoxGeometry(0.62, 0.13, 0.32).translate(1.15, 3.4, 0),
    headAt: new THREE.Vector3(1.15, 0, 0),
  };
}

// --- Detailed car models (Kenney Car Kit, CC0) ------------------------------------

/** Models in assets/cars (Kenney Car Kit 3.1, CC0: see assets/cars/License.txt). */
export const CAR_MODEL_NAMES = [
  'sedan', 'sedan-sports', 'hatchback-sports', 'suv', 'suv-luxury', 'taxi',
  'van', 'police', 'ambulance', 'delivery', 'truck', 'garbage-truck',
];
const SEDAN_LENGTH = 2.35; // the whole set is scaled so the sedan is this long

/**
 * Loads the detailed cars. Each becomes one merged geometry (body, wheels and
 * all, sharing the kit's colour-map texture), facing +x with its base at
 * y = 0, plus small boxes for head and tail lights that glow at night.
 * Resolves to { name: { length, width, parts: [{ geometry, material }], head, tail } };
 * models that fail to load are left out.
 */
export async function loadCarModels(base) {
  const loader = new GLTFLoader();
  const loaded = await Promise.all(
    CAR_MODEL_NAMES.map((name) =>
      loader
        .loadAsync(`${base}/${name}.glb`)
        .then((gltf) => [name, gltf])
        .catch(() => null)
    )
  );
  const raw = {};
  let material = null;
  for (const entry of loaded) {
    if (!entry) continue;
    const [name, gltf] = entry;
    gltf.scene.updateMatrixWorld(true);
    const parts = [];
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      material ||= o.material;
      const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
      for (const key of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(key)) g.deleteAttribute(key);
      parts.push(g.index ? g.toNonIndexed() : g);
    });
    if (!parts.length) continue;
    // The kit faces +z; the city's vehicles face +x.
    raw[name] = mergeGeometries(parts).rotateY(Math.PI / 2);
  }
  if (!raw.sedan || !material) return {};
  raw.sedan.computeBoundingBox();
  const sb = raw.sedan.boundingBox;
  const scale = SEDAN_LENGTH / (sb.max.x - sb.min.x);

  // Crisp colour-map texture, and paint that catches the street lights.
  material = material.clone();
  if (material.map) {
    material.map.magFilter = THREE.NearestFilter;
    material.map.colorSpace = THREE.SRGBColorSpace;
  }
  material.roughness = 0.45;
  material.metalness = 0.25;

  const out = {};
  for (const [name, geometry] of Object.entries(raw)) {
    geometry.scale(scale, scale, scale);
    geometry.computeBoundingBox();
    const b = geometry.boundingBox;
    geometry.translate(-(b.max.x + b.min.x) / 2, -b.min.y, -(b.max.z + b.min.z) / 2);
    const length = b.max.x - b.min.x;
    const width = b.max.z - b.min.z;
    const height = b.max.y - b.min.y;
    const lamp = (x, size) =>
      mergeGeometries(
        [-1, 1].map((side) =>
          new THREE.BoxGeometry(0.06, size, 0.2).translate(x, Math.min(0.55, height * 0.32), side * width * 0.32)
        )
      );
    out[name] = {
      length,
      width,
      parts: [{ geometry, material }],
      head: lamp(length / 2 + 0.01, 0.12),
      tail: lamp(-length / 2 - 0.01, 0.1),
    };
  }
  return out;
}

// --- Clouds ---------------------------------------------------------------------

/**
 * A cumulus cloud about 1 unit long: a cluster of lumpy puffs, biggest in
 * the middle, with a flat base like real fair-weather clouds. Vertex colours
 * shade it darker underneath and brighter on top. `rand` makes each shape.
 */
export function createCloudGeometry(rand) {
  const puffs = [];
  const count = 7 + Math.floor(rand() * 6);
  for (let i = 0; i < count; i++) {
    const t = (i / (count - 1)) * 2 - 1; // -1..1 along the cloud
    const r = (0.17 + rand() * 0.08) * (1 - 0.45 * t * t);
    const g = new THREE.IcosahedronGeometry(r, 2);
    const pos = g.attributes.position;
    // Lumpy surface: push each vertex in or out a little.
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v);
      const y = pos.getY(v);
      const z = pos.getZ(v);
      const n = 1 + 0.12 * Math.sin(x * 31 + i) * Math.sin(y * 27 + z * 23);
      pos.setXYZ(v, x * n, y * n, z * n);
    }
    g.translate(t * 0.5 + (rand() - 0.5) * 0.08, r * 0.55 + rand() * 0.06, (rand() - 0.5) * 0.22);
    puffs.push(g);
  }
  // A few smaller puffs on top for a billowing crown.
  for (let i = 0; i < 3; i++) {
    const r = 0.1 + rand() * 0.06;
    const g = new THREE.IcosahedronGeometry(r, 2).translate((rand() - 0.5) * 0.5, 0.26 + rand() * 0.08, (rand() - 0.5) * 0.15);
    puffs.push(g);
  }
  // Weld each puff's vertices so it shades smoothly rather than faceted.
  const cloud = mergeGeometries(puffs.map((g) => {
    for (const name of Object.keys(g.attributes)) if (name !== 'position') g.deleteAttribute(name);
    return mergeVertices(g);
  }));
  // Flat base: nothing below y = 0.04.
  const pos = cloud.attributes.position;
  for (let v = 0; v < pos.count; v++) if (pos.getY(v) < 0.04) pos.setY(v, 0.04 + (pos.getY(v) - 0.04) * 0.08);
  cloud.computeVertexNormals();
  cloud.computeBoundingBox();
  const top = cloud.boundingBox.max.y;
  const colors = new Float32Array(pos.count * 3);
  const shadow = new THREE.Color('#323b55');
  const lit = new THREE.Color('#a7b0c8');
  const c = new THREE.Color();
  for (let v = 0; v < pos.count; v++) {
    c.copy(shadow).lerp(lit, Math.min(1, Math.max(0, pos.getY(v) / top)) ** 0.8);
    c.toArray(colors, v * 3);
  }
  cloud.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return cloud;
}
