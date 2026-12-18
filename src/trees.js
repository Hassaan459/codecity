// src/trees.js
//
// Realistic trees from photographs, cheap enough for tens of thousands.
//
// Near the camera a tree is a bark-textured trunk and limbs carrying 50 to
// 90 leaf cards: small quads showing clusters of real leaves (CC0 leaf scans
// from ambientCG arranged on twigs, assets/trees/foliage.webp). The cards'
// normals bend outwards from the crown's centre, so the crown shades as one
// soft volume instead of a pile of flat planes, and leaves deeper inside are
// darker.
//
// Far away the same tree becomes an impostor: three crossed upright cards
// and one level card, each showing a picture of the near tree rendered once
// at load from that card's direction (or from above). A second picture holds
// the near tree's normals, so the far tree takes the moon and lamp light the
// same way the near one does, and the swap between them is hard to see.
//
// Alpha-tested textures shimmer when their mip levels thin the leaves out, so
// every mip level is rebuilt on the CPU to keep the same share of opaque
// texels as the full-size image: distant trees stay full and steady.

import * as THREE from 'three';

const CUTOFF = 0.5; // alpha test

// Tiles of the foliage atlas (2 x 2, each a twig of leaves with its base at
// the bottom edge, except the conifer branch, which grows from the left).
const TILE = { beech: 0, maple: 1, oak: 2, conifer: 3 };

// Broadleaf kinds: crown radii (sideways, up) relative to a width of 1,
// overall height, where the trunk forks, limbs, leaf cards and their size.
const BROADLEAF = [
  { name: 'beech', tile: TILE.beech, height: 2.0, fork: 0.24, crown: [0.5, 0.74], limbs: 5, cards: 135, card: [0.38, 0.52], seed: 11 },
  { name: 'maple', tile: TILE.maple, height: 1.8, fork: 0.22, crown: [0.5, 0.64], limbs: 5, cards: 125, card: [0.4, 0.54], seed: 23 },
  { name: 'oak', tile: TILE.oak, height: 1.6, fork: 0.2, crown: [0.5, 0.56], limbs: 6, cards: 135, card: [0.38, 0.52], seed: 37 },
  { name: 'lime', tile: TILE.beech, height: 2.3, fork: 0.22, crown: [0.45, 0.88], limbs: 5, cards: 135, card: [0.36, 0.5], seed: 41 },
  { name: 'street', tile: TILE.maple, height: 2.1, fork: 0.32, crown: [0.42, 0.66], limbs: 4, cards: 95, card: [0.36, 0.48], seed: 53 },
];
const CONIFER = [
  { name: 'spruce', height: 2.6, tiers: 16, per: 7, base: 0.1, seed: 61 },
  { name: 'fir', height: 2.2, tiers: 14, per: 8, base: 0.08, seed: 79 },
];

// Impostor atlas: one 128-wide column per kind, three side views (128 x 256)
// stacked above a top view (128 x 128).
const COL = 128;
const SIDE_H = 256;
const TOP_H = 128;
// Each picture is framed with this much room to spare, so neighbouring
// pictures never bleed into each other in the smaller mip levels.
const PAD = 0.12;

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Textures -------------------------------------------------------------------

/** Fills transparent texels with their neighbours' colour (alpha untouched). */
function bleed(data, w, h, valid, passes = 4) {
  let ok = valid.slice();
  for (let p = 0; p < passes; p++) {
    const next = ok.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (ok[i]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (!ok[j]) continue;
            r += data[j * 4];
            g += data[j * 4 + 1];
            b += data[j * 4 + 2];
            n++;
          }
        }
        if (n) {
          data[i * 4] = r / n;
          data[i * 4 + 1] = g / n;
          data[i * 4 + 2] = b / n;
          next[i] = 1;
        }
      }
    }
    ok = next;
  }
}

/**
 * A full mip chain for an RGBA image. Colour is averaged by alpha (no dark
 * fringes); with `coverage`, each level's alpha is scaled so the same share
 * of texels passes the alpha test as at full size.
 */
function mipChain(data, w, h, { coverage = true, weightBy = null } = {}) {
  const levels = [{ data, width: w, height: h }];
  const count = (d, s) => {
    const hist = new Uint32Array(256);
    for (let i = 3; i < d.length; i += 4) hist[d[i]]++;
    let n = 0;
    const cut = (CUTOFF * 255) / s;
    for (let a = 0; a < 256; a++) if (a >= cut) n += hist[a];
    return n / (d.length / 4);
  };
  const target = coverage ? count(data, 1) : 0;
  let raw = data;
  let rw = w;
  let rh = h;
  let weight = weightBy;
  while (rw > 1 || rh > 1) {
    const nw = Math.max(1, rw >> 1);
    const nh = Math.max(1, rh >> 1);
    const out = new Uint8Array(nw * nh * 4);
    const nextWeight = weight ? new Uint8Array(nw * nh) : null;
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let wsum = 0;
        let pr = 0;
        let pg = 0;
        let pb = 0;
        let n = 0;
        for (let dy = 0; dy < 2; dy++) {
          const yy = Math.min(rh - 1, y * 2 + dy);
          for (let dx = 0; dx < 2; dx++) {
            const xx = Math.min(rw - 1, x * 2 + dx);
            const i = (yy * rw + xx) * 4;
            const wt = weight ? weight[yy * rw + xx] : raw[i + 3];
            r += raw[i] * wt;
            g += raw[i + 1] * wt;
            b += raw[i + 2] * wt;
            wsum += wt;
            pr += raw[i];
            pg += raw[i + 1];
            pb += raw[i + 2];
            a += raw[i + 3];
            n++;
            if (nextWeight) nextWeight[y * nw + x] += wt / 4;
          }
        }
        const o = (y * nw + x) * 4;
        if (wsum > 0) {
          out[o] = r / wsum;
          out[o + 1] = g / wsum;
          out[o + 2] = b / wsum;
        } else {
          out[o] = pr / n;
          out[o + 1] = pg / n;
          out[o + 2] = pb / n;
        }
        out[o + 3] = a / n;
      }
    }
    raw = out;
    rw = nw;
    rh = nh;
    weight = nextWeight;
    let level = out;
    if (coverage && target > 0) {
      // Find the alpha scale that restores the full-size coverage.
      let lo = 1;
      let hi = 8;
      for (let k = 0; k < 16; k++) {
        const mid = (lo + hi) / 2;
        if (count(out, mid) < target) lo = mid;
        else hi = mid;
      }
      const s = (lo + hi) / 2;
      level = out.slice();
      for (let i = 3; i < level.length; i += 4) level[i] = Math.min(255, level[i] * s);
    }
    levels.push({ data: level, width: nw, height: nh });
  }
  return levels;
}

function dataTexture(levels, colorSpace) {
  const t = new THREE.DataTexture(levels[0].data, levels[0].width, levels[0].height, THREE.RGBAFormat);
  t.mipmaps = levels;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.colorSpace = colorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

async function loadImage(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return createImageBitmap(await res.blob());
}

/** The foliage atlas as two textures: sRGB for drawing, raw for baking. */
async function loadFoliage(url) {
  const img = await loadImage(url);
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = new Uint8Array(ctx.getImageData(0, 0, img.width, img.height).data.buffer);
  const levels = mipChain(data, img.width, img.height);
  return { draw: dataTexture(levels, THREE.SRGBColorSpace), bake: dataTexture(levels, THREE.NoColorSpace) };
}

async function loadBark(url, renderer) {
  const t = await new THREE.TextureLoader().loadAsync(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return t;
}

// --- Geometry ---------------------------------------------------------------------

/** Collects triangles with position, normal, uv and colour (ambient occlusion). */
class Builder {
  constructor() {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.c = [];
  }
  vertex(pos, nrm, u, v, ao) {
    this.p.push(pos.x, pos.y, pos.z);
    this.n.push(nrm.x, nrm.y, nrm.z);
    this.uv.push(u, v);
    this.c.push(ao, ao, ao);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    return g;
  }
}

/** A tapered tube along a polyline (bark), as triangles. */
function tube(b, pts, radii, sides, aoAt) {
  const rings = [];
  let len = 0;
  const ref = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const t = new THREE.Vector3().subVectors(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]).normalize();
    ref.set(0, 0, 1);
    if (Math.abs(t.z) > 0.9) ref.set(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(t, ref).normalize();
    const v = new THREE.Vector3().crossVectors(t, u).normalize();
    if (i > 0) len += pts[i].distanceTo(pts[i - 1]);
    const ring = [];
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const n = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
      ring.push({ pos: pts[i].clone().addScaledVector(n, radii[i]), n, u: s / sides, v: len * 3.2 });
    }
    rings.push(ring);
  }
  for (let i = 0; i < rings.length - 1; i++) {
    for (let s = 0; s < sides; s++) {
      const a = rings[i][s];
      const b2 = rings[i][s + 1];
      const c = rings[i + 1][s];
      const d = rings[i + 1][s + 1];
      for (const q of [a, c, b2, b2, c, d]) b.vertex(q.pos, q.n, q.u, q.v, aoAt(q.pos));
    }
  }
}

/** Atlas rectangle of a tile, image coordinates (0..1, v down) as uv. */
function tileRect(tile) {
  const tx = tile % 2;
  const ty = Math.floor(tile / 2);
  return { u0: tx * 0.5, v0: ty * 0.5, s: 0.5 };
}

/**
 * One leaf card. corner(cx, cy) gives the position of card point (cx, cy)
 * in -0.5..0.5 (cy up = towards the top of the tile image); normalAt and
 * aoAt shade each corner.
 */
function card(b, tile, corner, normalAt, aoAt) {
  const r = tileRect(tile);
  const pts = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ].map(([x, y]) => {
    const pos = corner(x, y);
    return { pos, n: normalAt(pos), u: r.u0 + (x + 0.5) * r.s, v: r.v0 + (0.5 - y) * r.s, ao: aoAt(pos) };
  });
  for (const i of [0, 1, 2, 0, 2, 3]) {
    const q = pts[i];
    b.vertex(q.pos, q.n, q.u, q.v, q.ao);
  }
}

function randomUnit(rand) {
  const z = rand() * 2 - 1;
  const a = rand() * Math.PI * 2;
  const r = Math.sqrt(1 - z * z);
  return new THREE.Vector3(r * Math.cos(a), z, r * Math.sin(a));
}

function buildBroadleaf(kind) {
  const rand = mulberry(kind.seed);
  const H = kind.height;
  const [rx, ry] = kind.crown;
  const forkY = H * kind.fork;
  const centre = new THREE.Vector3(0, H - ry, 0);
  const bark = new Builder();
  const leaves = new Builder();

  // How deep inside the crown a point is (0 centre, 1 surface).
  const depth = (p) => Math.hypot(p.x / rx, (p.y - centre.y) / ry, p.z / rx);
  const barkAo = (p) => (p.y < forkY ? 0.7 + 0.3 * Math.min(1, p.y / forkY) : 0.65);
  const leafAo = (p) => {
    const d = Math.min(1, depth(p));
    const up = (p.y - centre.y) / ry;
    return THREE.MathUtils.clamp(0.42 + 0.5 * d * d + 0.18 * up, 0.36, 1);
  };
  const outward = (p) =>
    new THREE.Vector3(p.x / (rx * rx), (p.y - centre.y) / (ry * ry) + 0.4, p.z / (rx * rx)).normalize();

  // Trunk with a little lean and a flared foot.
  const lean = new THREE.Vector3((rand() - 0.5) * 0.06, 0, (rand() - 0.5) * 0.06);
  const fork = new THREE.Vector3(0, forkY, 0).add(lean);
  const r0 = 0.055;
  tube(
    bark,
    [new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0, 0.06, 0), fork.clone().multiplyScalar(0.5), fork],
    [r0 * 1.7, r0 * 1.15, r0 * 0.95, r0 * 0.8],
    7,
    barkAo
  );
  // Limbs from the fork out towards the crown's shell, each with two
  // shoots, and a leader to the top.
  const tips = [];
  const leader = new THREE.Vector3(lean.x * 2, H - ry * 0.35, lean.z * 2);
  tube(bark, [fork, fork.clone().lerp(leader, 0.5), leader], [r0 * 0.7, r0 * 0.45, r0 * 0.15], 5, barkAo);
  tips.push(leader);
  for (let i = 0; i < kind.limbs; i++) {
    const a = (i / kind.limbs) * Math.PI * 2 + rand() * 0.8;
    const up = -0.15 + rand() * 0.75;
    const end = new THREE.Vector3(Math.cos(a) * rx * 0.72, centre.y + up * ry * 0.6, Math.sin(a) * rx * 0.72);
    const mid = fork.clone().lerp(end, 0.45);
    mid.y += 0.08 + rand() * 0.06;
    tube(bark, [fork, mid, end], [r0 * 0.62, r0 * 0.42, r0 * 0.14], 5, barkAo);
    tips.push(end);
    for (const side of [-1, 1]) {
      const b2 = a + side * (0.5 + rand() * 0.4);
      const tip = new THREE.Vector3(Math.cos(b2) * rx * 0.8, mid.y + (0.15 + rand() * 0.35) * ry, Math.sin(b2) * rx * 0.8);
      tube(bark, [mid, mid.clone().lerp(tip, 0.5).add(new THREE.Vector3(0, 0.04, 0)), tip], [r0 * 0.3, r0 * 0.2, r0 * 0.08], 4, barkAo);
      tips.push(tip);
    }
  }

  // Leaf cards: mostly in the crown's outer shell, near the limb ends,
  // a few further in so you can't see through the middle.
  const [s0, s1] = kind.card;
  for (let i = 0; i < kind.cards; i++) {
    let p;
    if (i % 3 === 0) {
      const tip = tips[Math.floor(rand() * tips.length)];
      p = tip.clone().addScaledVector(randomUnit(rand), 0.12 + rand() * 0.1);
    } else {
      const d = randomUnit(rand);
      d.y = d.y * 0.85 + 0.12;
      d.normalize();
      const f = 0.3 + 0.68 * Math.sqrt(rand());
      p = new THREE.Vector3(d.x * rx * f, centre.y + d.y * ry * f, d.z * rx * f);
    }
    if (p.y < forkY + 0.12) p.y = forkY + 0.12 + rand() * 0.1;
    const size = s0 + rand() * (s1 - s0);
    const out = outward(p);
    // The twig at the bottom of the card points back into the crown.
    const up = out.clone().addScaledVector(randomUnit(rand), 0.7).add(new THREE.Vector3(0, 0.35, 0)).normalize();
    const side = new THREE.Vector3().crossVectors(up, randomUnit(rand)).normalize();
    const centreOfCard = p.clone().addScaledVector(up, size * 0.3);
    card(
      leaves,
      kind.tile,
      (x, y) => centreOfCard.clone().addScaledVector(side, x * size).addScaledVector(up, y * size),
      outward,
      leafAo
    );
  }
  return { bark: bark.geometry(), leaves: leaves.geometry(), crownY: centre.y };
}

function buildConifer(kind) {
  const rand = mulberry(kind.seed);
  const H = kind.height;
  const bark = new Builder();
  const leaves = new Builder();
  const radiusAt = (y) => {
    const t = THREE.MathUtils.clamp((y - H * kind.base) / (H * (1 - kind.base)), 0, 1);
    return 0.5 * Math.pow(1 - t, 0.95) + 0.03;
  };
  const ao = (p) => {
    const r = Math.hypot(p.x, p.z);
    const R = radiusAt(p.y);
    const low = THREE.MathUtils.clamp(p.y / (H * 0.6), 0, 1);
    return THREE.MathUtils.clamp(0.42 + 0.45 * Math.min(1, r / R) + 0.13 * low, 0.38, 1);
  };
  const normalAt = (p) => new THREE.Vector3(p.x, 0, p.z).normalize().multiplyScalar(0.85).add(new THREE.Vector3(0, 0.55, 0)).normalize();
  const r0 = 0.045;
  tube(bark, [new THREE.Vector3(0, -0.02, 0), new THREE.Vector3(0, 0.05, 0), new THREE.Vector3(0, H * 0.5, 0), new THREE.Vector3(0, H * 0.97, 0)], [r0 * 1.6, r0 * 1.1, r0 * 0.7, r0 * 0.1], 6, () => 0.7);
  const golden = Math.PI * (3 - Math.sqrt(5));
  let k = 0;
  for (let j = 0; j < kind.tiers; j++) {
    const t = j / (kind.tiers - 1);
    const y = H * (kind.base + (0.92 - kind.base) * t);
    const R = radiusAt(y) * (1.05 + rand() * 0.1);
    const per = Math.max(3, Math.round(kind.per * (1 - t * 0.5)));
    for (let i = 0; i < per; i++, k++) {
      const a = k * golden + rand() * 0.3;
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const droop = 0.15 + rand() * 0.2 + (1 - t) * 0.15;
      const along = dir.clone().multiplyScalar(Math.cos(droop)).add(new THREE.Vector3(0, -Math.sin(droop), 0));
      // Roll the card about the branch: some lie flat, some stand up.
      const roll = (i % 2 ? 0.35 : 1.05) + (rand() - 0.5) * 0.3;
      const flat = new THREE.Vector3().crossVectors(along, new THREE.Vector3(0, 1, 0)).normalize();
      const width = flat.clone().applyAxisAngle(along, roll);
      if (width.y < 0) width.negate();
      const L = R * 1.08;
      const base = new THREE.Vector3(0, y + 0.02, 0);
      // The branch runs along the tile's width from its left edge, so card
      // x (-0.5..0.5) maps to 0..L along the branch.
      card(
        leaves,
        TILE.conifer,
        (x, yy) => base.clone().addScaledVector(along, (x + 0.5) * L).addScaledVector(width, yy * L * 0.9),
        normalAt,
        ao
      );
    }
  }
  // A leading shoot: two crossed upright cards at the very top.
  for (const a of [0, Math.PI / 2]) {
    const d = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const L = H * 0.16;
    const base = new THREE.Vector3(0, H * 0.84, 0);
    card(
      leaves,
      TILE.conifer,
      (x, yy) => base.clone().add(new THREE.Vector3(0, (x + 0.5) * L, 0)).addScaledVector(d, yy * L * 0.55),
      normalAt,
      () => 0.95
    );
  }
  return { bark: bark.geometry(), leaves: leaves.geometry(), crownY: H * 0.32 };
}

/** Scales a kind to a width of 1 (like the old models), base at y = 0. */
function normalise(parts) {
  const box = new THREE.Box3();
  for (const g of [parts.bark, parts.leaves]) {
    g.computeBoundingBox();
    box.union(g.boundingBox);
  }
  const s = 1 / Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
  for (const g of [parts.bark, parts.leaves]) g.scale(s, s, s);
  let maxR = 0;
  let maxY = 0;
  for (const g of [parts.bark, parts.leaves]) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      maxR = Math.max(maxR, Math.hypot(p.getX(i), p.getZ(i)));
      maxY = Math.max(maxY, p.getY(i));
    }
  }
  return { ...parts, crownY: parts.crownY * s, radius: maxR * 1.02, height: maxY * 1.02 };
}

// --- Impostors ---------------------------------------------------------------------

const BAKE_VERTEX = /* glsl */ `
  attribute vec3 color;
  varying vec2 vUv;
  varying vec3 vNormalObj;
  varying vec3 vAo;
  void main() {
    vUv = uv;
    vNormalObj = normal;
    vAo = color;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const BAKE_FRAGMENT = /* glsl */ `
  uniform sampler2D map;
  uniform float uMode;    // 0 albedo, 1 normal
  uniform float uLeaf;    // 1 for leaf cards, 0 for bark
  uniform vec2 uRepeat;
  varying vec2 vUv;
  varying vec3 vNormalObj;
  varying vec3 vAo;
  void main() {
    vec4 t = texture2D(map, vUv * uRepeat);
    if (uLeaf > 0.5 && t.a < ${CUTOFF.toFixed(2)}) discard;
    if (uMode < 0.5) {
      // The texture is read raw (sRGB values); occlusion is applied in the
      // same space so the stored picture matches the near tree's shading.
      gl_FragColor = vec4(t.rgb * pow(vAo, vec3(1.0 / 2.2)), 1.0);
    } else {
      gl_FragColor = vec4(normalize(vNormalObj) * 0.5 + 0.5, uLeaf);
    }
  }`;

/**
 * Renders every kind from three sides and from above into one atlas, plus a
 * matching atlas of normals (alpha = leaf mask), and builds each kind's far
 * cards. Returns { albedo, normals, cards: [geometry] }.
 */
function bakeImpostors(renderer, kinds, foliageRaw, barkRaw) {
  const W = kinds.length * COL;
  const Hpx = SIDE_H * 3 + TOP_H;
  const rt = new THREE.WebGLRenderTarget(W, Hpx, { depthBuffer: true });
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera();
  const mats = (leaf, map, repeat) =>
    [0, 1].map(
      (mode) =>
        new THREE.ShaderMaterial({
          uniforms: { map: { value: map }, uMode: { value: mode }, uLeaf: { value: leaf }, uRepeat: { value: repeat } },
          vertexShader: BAKE_VERTEX,
          fragmentShader: BAKE_FRAGMENT,
          side: THREE.DoubleSide,
        })
    );
  const leafMats = mats(1, foliageRaw, new THREE.Vector2(1, 1));
  const barkMats = barkRaw.map((t) => mats(0, t, new THREE.Vector2(1, 1)));

  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevClear = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevShadow = renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate = false;
  renderer.autoClear = false;
  renderer.setClearColor(0x000000, 0);

  const views = [];
  const pixels = [];
  for (let mode = 0; mode < 2; mode++) {
    renderer.setRenderTarget(rt);
    rt.viewport.set(0, 0, W, Hpx);
    rt.scissorTest = false;
    renderer.setRenderTarget(rt);
    renderer.clear(true, true, true);
    kinds.forEach((k, ki) => {
      scene.clear();
      scene.add(new THREE.Mesh(k.bark, barkMats[k.conifer ? 1 : 0][mode]), new THREE.Mesh(k.leaves, leafMats[mode]));
      const R = k.radius;
      const H = k.height;
      for (let v = 0; v < 4; v++) {
        const x0 = ki * COL;
        const top = v === 3;
        const y0 = top ? SIDE_H * 3 : v * SIDE_H;
        const h = top ? TOP_H : SIDE_H;
        const RW = R * (1 + PAD);
        if (top) {
          cam.left = -RW;
          cam.right = RW;
          cam.top = RW;
          cam.bottom = -RW;
          cam.position.set(0, H + 5, 0);
          cam.up.set(0, 0, -1);
          cam.lookAt(0, 0, 0);
        } else {
          const a = (v * Math.PI) / 3;
          cam.left = -RW;
          cam.right = RW;
          cam.top = H / 2 + H * PAD;
          cam.bottom = -H / 2 - H * PAD;
          cam.position.set(Math.sin(a) * 10, H / 2, Math.cos(a) * 10);
          cam.up.set(0, 1, 0);
          cam.lookAt(0, H / 2, 0);
        }
        cam.near = 0.1;
        cam.far = 30;
        cam.updateProjectionMatrix();
        rt.viewport.set(x0, y0, COL, h);
        rt.scissor.set(x0, y0, COL, h);
        rt.scissorTest = true;
        renderer.setRenderTarget(rt);
        renderer.render(scene, cam);
        if (mode === 0) views.push({ ki, v, x0, y0, h });
      }
    });
    const buf = new Uint8Array(W * Hpx * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, W, Hpx, buf);
    pixels.push(buf);
  }

  renderer.setRenderTarget(prevTarget);
  renderer.autoClear = prevAutoClear;
  renderer.setClearColor(prevClear, prevAlpha);
  renderer.shadowMap.autoUpdate = prevShadow;
  rt.dispose();
  [...leafMats, ...barkMats.flat()].forEach((m) => m.dispose());

  // Colour and normals both bleed out from the opaque texels.
  const [albedo, normals] = pixels;
  const valid = new Uint8Array(W * Hpx);
  for (let i = 0; i < valid.length; i++) valid[i] = albedo[i * 4 + 3] > 0 ? 1 : 0;
  bleed(albedo, W, Hpx, valid, 3);
  bleed(normals, W, Hpx, valid, 3);
  const albedoTex = dataTexture(mipChain(albedo, W, Hpx), THREE.SRGBColorSpace);
  const normalTex = dataTexture(mipChain(normals, W, Hpx, { coverage: false, weightBy: valid.map((v) => v * 255) }), THREE.NoColorSpace);

  // Far cards: three upright, 60 degrees apart, and one level card through
  // the crown, each mapped to its own picture.
  const cards = kinds.map((k, ki) => {
    const R = k.radius * (1 + PAD);
    const H = k.height;
    const y0 = -H * PAD;
    const y1 = H * (1 + PAD);
    const pos = [];
    const nrm = [];
    const uv = [];
    const quad = (corners, uvs, n) => {
      for (const i of [0, 1, 2, 0, 2, 3]) {
        pos.push(...corners[i].toArray());
        nrm.push(n.x, n.y, n.z);
        uv.push(...uvs[i]);
      }
    };
    const u0 = (ki * COL) / W;
    const u1 = ((ki + 1) * COL) / W;
    for (let v = 0; v < 3; v++) {
      const a = (v * Math.PI) / 3;
      const right = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
      const n = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
      const vb = (v * SIDE_H) / Hpx;
      const vt = ((v + 1) * SIDE_H) / Hpx;
      quad(
        [right.clone().multiplyScalar(-R).setY(y0), right.clone().multiplyScalar(R).setY(y0), right.clone().multiplyScalar(R).setY(y1), right.clone().multiplyScalar(-R).setY(y1)],
        [[u0, vb], [u1, vb], [u1, vt], [u0, vt]],
        n
      );
    }
    // The upright cards alone cast the shadow: the level one would put the
    // whole lower crown in its own shade.
    const shadow = new THREE.BufferGeometry();
    shadow.setAttribute('position', new THREE.Float32BufferAttribute(pos.slice(), 3));
    shadow.setAttribute('normal', new THREE.Float32BufferAttribute(nrm.slice(), 3));
    shadow.setAttribute('uv', new THREE.Float32BufferAttribute(uv.slice(), 2));
    const y = k.crownY;
    const vb = (SIDE_H * 3) / Hpx;
    const vt = 1;
    // Screen up in the top view is -z.
    quad(
      [new THREE.Vector3(-R, y, R), new THREE.Vector3(R, y, R), new THREE.Vector3(R, y, -R), new THREE.Vector3(-R, y, -R)],
      [[u0, vb], [u1, vb], [u1, vt], [u0, vt]],
      new THREE.Vector3(0, 1, 0)
    );
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return { geometry: g, shadow };
  });
  return { albedo: albedoTex, normals: normalTex, cards };
}

// --- Materials ---------------------------------------------------------------------

/**
 * Leaf cards: photo texture, alpha-tested (no sorting, so no popping),
 * shaded by the bent normals on both faces (no flip on the back face).
 */
function createLeafMaterial(map) {
  const m = new THREE.MeshStandardMaterial({
    map,
    alphaTest: CUTOFF,
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.82,
    metalness: 0,
  });
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
      vec3 normal = normalize( vNormal );
      vec3 nonPerturbedNormal = normal;`
    );
  };
  m.customProgramCacheKey = () => 'codecity-leaf-v1';
  return m;
}

/** Far cards: the baked picture, lit with the baked normals; tint on leaves only. */
function createImpostorMaterial(albedo, normals) {
  const m = new THREE.MeshStandardMaterial({ map: albedo, alphaTest: CUTOFF, side: THREE.DoubleSide, roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uImpNormal = { value: normals };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying mat3 vImpBasis;')
      .replace(
        '#include <defaultnormal_vertex>',
        `#include <defaultnormal_vertex>
        mat4 impM = modelViewMatrix;
        #ifdef USE_INSTANCING
          impM = modelViewMatrix * instanceMatrix;
        #endif
        vImpBasis = mat3(normalize(impM[0].xyz), normalize(impM[1].xyz), normalize(impM[2].xyz));`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uImpNormal;\nvarying mat3 vImpBasis;')
      .replace(
        '#include <color_fragment>',
        `vec4 impN = texture2D(uImpNormal, vMapUv);
        #ifdef USE_COLOR
          diffuseColor.rgb *= mix(vec3(1.0), vColor, impN.a);
        #endif`
      )
      .replace(
        '#include <normal_fragment_begin>',
        `float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
        vec3 normal = normalize(vImpBasis * (impN.xyz * 2.0 - 1.0));
        vec3 nonPerturbedNormal = normal;`
      );
  };
  m.customProgramCacheKey = () => 'codecity-impostor-v1';
  return m;
}

/**
 * Loads the textures, builds every kind and bakes the impostors.
 * Returns [{ name, conifer, height, near: parts, far: parts }] where parts
 * follow createLod's shape ({ geometry, material, tint, shadow, receive }).
 */
export async function loadRealTrees(base, renderer) {
  const [foliage, ...barks] = await Promise.all([
    loadFoliage(`${base}/foliage.webp`),
    loadBark(`${base}/bark.jpg`, renderer),
    loadBark(`${base}/bark_pine.jpg`, renderer),
  ]);
  const barkRaw = barks.map((t) => {
    const r = t.clone();
    r.colorSpace = THREE.NoColorSpace;
    r.needsUpdate = true;
    return r;
  });

  const kinds = [
    ...BROADLEAF.map((k) => ({ name: k.name, conifer: false, ...normalise(buildBroadleaf(k)) })),
    ...CONIFER.map((k) => ({ name: k.name, conifer: true, ...normalise(buildConifer(k)) })),
  ];
  const imp = bakeImpostors(renderer, kinds, foliage.bake, barkRaw);
  foliage.bake.dispose();
  barkRaw.forEach((t) => t.dispose());

  const leafMaterial = createLeafMaterial(foliage.draw);
  const barkMaterials = barks.map((map) => new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.95, metalness: 0 }));
  const farMaterial = createImpostorMaterial(imp.albedo, imp.normals);

  return kinds.map((k, i) => ({
      name: k.name,
      conifer: k.conifer,
      height: k.height,
      near: [
        { geometry: k.bark, material: barkMaterials[k.conifer ? 1 : 0], receive: true },
        { geometry: k.leaves, material: leafMaterial, tint: true, receive: true },
      ],
      far: [{ geometry: imp.cards[i].geometry, shadowGeometry: imp.cards[i].shadow, material: farMaterial, tint: true, shadow: true, receive: true }],
  }));
}

