// src/houses.js
//
// Suburban houses, modelled here rather than downloaded: walls with real
// window and door openings (recessed glass, frames, sills, muntins,
// shutters), roofs with overhangs, fascia, gutters and ridge caps, porches,
// chimneys and attached garages. They are dressed with CC0 photo textures
// from Poly Haven (polyhaven.com) in assets/houses: brick, lap siding,
// stucco and roof shingles, recoloured per house.
//
// Each variant comes as a detailed `near` geometry (a couple of thousand
// triangles) and a `far` stand-in of a few dozen, which also casts the
// shadows. Model space: base at y = 0, front facing +z, the whole frontage
// (house plus garage) centred on x = 0.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './utils.js';

const STOREY = 1.5;
const PLINTH = 0.22;
const GARAGE_W = 3;
const GARAGE_D = 3.4;

// Surface kinds, stored per vertex in `aPart`.
const WALL = 0;
const ROOF = 1;
const TRIM = 2;
const GLASS = 3;
const DOOR = 4;
const GARAGE = 5;
const BASE = 6;
const BRICK = 7;
const METAL = 8;
const DECK = 9;
const LAMP = 10;

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

/** Collects triangles with normals, texture coordinates in world units, and a part id. */
function createBuilder() {
  const pos = [];
  const nrm = [];
  const uvs = [];
  const parts = [];
  const A = new THREE.Vector3();
  const B = new THREE.Vector3();

  /**
   * A flat convex polygon, turned to face `out`. Texture coordinates run
   * along the face horizontally and up it (or up the slope), in world units,
   * so photo textures keep their real scale on every face.
   */
  function face(pts, out, part) {
    const n = new THREE.Vector3();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      n.x += (p.y - q.y) * (p.z + q.z);
      n.y += (p.z - q.z) * (p.x + q.x);
      n.z += (p.x - q.x) * (p.y + q.y);
    }
    if (n.lengthSq() < 1e-12) return;
    n.normalize();
    if (n.dot(out) < 0) {
      pts = pts.slice().reverse();
      n.negate();
    }
    if (Math.abs(n.y) > 0.95) {
      A.set(1, 0, 0);
      B.set(0, 0, 1);
    } else {
      A.crossVectors(UP, n).normalize();
      B.crossVectors(n, A).normalize();
    }
    for (let i = 1; i < pts.length - 1; i++) {
      for (const p of [pts[0], pts[i], pts[i + 1]]) {
        pos.push(p.x, p.y, p.z);
        nrm.push(n.x, n.y, n.z);
        uvs.push(p.dot(A), p.dot(B));
        parts.push(part);
      }
    }
  }

  /**
   * A box in a face's frame: u along the face (axis U), v up, n out of it
   * (axis N). The back (towards -N) and bottom are left off unless asked.
   */
  function boxF(O, U, N, u0, u1, v0, v1, n0, n1, part, { back = false, bottom = true } = {}) {
    const q = (u, v, n) => O.clone().addScaledVector(U, u).addScaledVector(UP, v).addScaledVector(N, n);
    const negU = U.clone().negate();
    face([q(u0, v0, n1), q(u1, v0, n1), q(u1, v1, n1), q(u0, v1, n1)], N, part);
    face([q(u0, v1, n0), q(u1, v1, n0), q(u1, v1, n1), q(u0, v1, n1)], UP, part);
    if (bottom) face([q(u0, v0, n0), q(u1, v0, n0), q(u1, v0, n1), q(u0, v0, n1)], DOWN, part);
    face([q(u0, v0, n0), q(u0, v1, n0), q(u0, v1, n1), q(u0, v0, n1)], negU, part);
    face([q(u1, v0, n0), q(u1, v1, n0), q(u1, v1, n1), q(u1, v0, n1)], U, part);
    if (back) face([q(u0, v0, n0), q(u1, v0, n0), q(u1, v1, n0), q(u0, v1, n0)], N.clone().negate(), part);
  }
  const X = v3(1, 0, 0);
  const Z = v3(0, 0, 1);
  const ORIGIN = v3(0, 0, 0);
  /** An axis-aligned box in model space (no bottom: nothing sees it). */
  const box = (x0, x1, y0, y1, z0, z1, part) => boxF(ORIGIN, X, Z, x0, x1, y0, y1, z0, z1, part, { back: true, bottom: false });

  /**
   * A slab of thickness `th` whose underside is the convex polygon `pts`:
   * top in `top`, edges (fascia, rake boards) and underside in `edge`.
   */
  function slab(pts, th, top, edge) {
    const lift = pts.map((p) => p.clone().add(v3(0, th, 0)));
    const c = pts.reduce((s, p) => s.add(p), v3(0, 0, 0)).multiplyScalar(1 / pts.length);
    const n = new THREE.Vector3().subVectors(pts[1], pts[0]).cross(new THREE.Vector3().subVectors(pts[2], pts[0]));
    if (n.y < 0) n.negate();
    face(lift, n, top);
    face(pts, n.clone().negate(), edge);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (a.distanceToSquared(b) < 1e-8) continue;
      const mid = a.clone().add(b).multiplyScalar(0.5).sub(c);
      mid.y = 0;
      face([a, b, lift[(i + 1) % pts.length], lift[i]], mid, edge);
    }
  }

  function geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('houseUv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 1));
    return g;
  }
  return { face, boxF, box, slab, geometry };
}

/**
 * One wall of a volume with its openings cut out. O is the wall's left end
 * (seen from outside) at y = 0, U runs along it; openings are
 * { u0, u1, v0, v1, kind: 'window' | 'door' | 'garage' }.
 */
function wall(b, O, U, len, vA, vB, openings, opts = {}) {
  const N = new THREE.Vector3().crossVectors(U, UP).normalize();
  const p = (u, v) => O.clone().addScaledVector(U, u).setY(v);
  const us = [...new Set([0, len, ...openings.flatMap((o) => [o.u0, o.u1])])].sort((a, c) => a - c);
  const vs = [...new Set([vA, vB, ...openings.flatMap((o) => [o.v0, o.v1])])].sort((a, c) => a - c);
  for (let i = 0; i < us.length - 1; i++) {
    for (let k = 0; k < vs.length - 1; k++) {
      const cu = (us[i] + us[i + 1]) / 2;
      const cv = (vs[k] + vs[k + 1]) / 2;
      if (openings.some((o) => cu > o.u0 && cu < o.u1 && cv > o.v0 && cv < o.v1)) continue;
      b.face([p(us[i], vs[k]), p(us[i + 1], vs[k]), p(us[i + 1], vs[k + 1]), p(us[i], vs[k + 1])], N, WALL);
    }
  }
  const negU = U.clone().negate();
  const cw = 0.075; // frame width
  const ct = 0.03; // how far the frame stands proud of the wall
  for (const o of openings) {
    const window = o.kind === 'window';
    const r = window ? 0.11 : 0.09; // reveal depth
    const inset = (pt) => pt.clone().addScaledVector(N, -r);
    const a = p(o.u0, o.v0);
    const bR = p(o.u1, o.v0);
    const c = p(o.u1, o.v1);
    const d = p(o.u0, o.v1);
    // Reveals (the wall's thickness) and the glass, door or garage door.
    b.face([a, bR, inset(bR), inset(a)], UP, window ? TRIM : BASE);
    b.face([d, c, inset(c), inset(d)], DOWN, WALL);
    b.face([a, d, inset(d), inset(a)], U, WALL);
    b.face([bR, c, inset(c), inset(bR)], negU, WALL);
    b.face([inset(a), inset(bR), inset(c), inset(d)], N, window ? GLASS : o.kind === 'door' ? DOOR : GARAGE);
    // Frame: sides and head, and for windows a bottom rail and a sill.
    const vb = window ? o.v0 - cw : o.v0;
    b.boxF(O, U, N, o.u0 - cw, o.u0, vb, o.v1 + cw, 0, ct, TRIM);
    b.boxF(O, U, N, o.u1, o.u1 + cw, vb, o.v1 + cw, 0, ct, TRIM);
    b.boxF(O, U, N, o.u0, o.u1, o.v1, o.v1 + cw, 0, ct, TRIM);
    if (window) {
      b.boxF(O, U, N, o.u0, o.u1, o.v0 - cw, o.v0, 0, ct, TRIM);
      b.boxF(O, U, N, o.u0 - cw - 0.04, o.u1 + cw + 0.04, o.v0 - cw - 0.05, o.v0 - cw, 0, 0.1, TRIM);
      // Muntins: a cross of glazing bars just in front of the glass.
      const g = (u, v) => p(u, v).addScaledVector(N, -r + 0.03);
      const mu = (o.u0 + o.u1) / 2;
      const mv = o.v0 + (o.v1 - o.v0) * 0.56;
      const bw = 0.016;
      const bars = o.u1 - o.u0 > 0.85 ? [o.u0 + (o.u1 - o.u0) / 3, o.u0 + (2 * (o.u1 - o.u0)) / 3] : [mu];
      for (const x of bars) b.face([g(x - bw, o.v0), g(x + bw, o.v0), g(x + bw, o.v1), g(x - bw, o.v1)], N, TRIM);
      b.face([g(o.u0, mv - bw), g(o.u1, mv - bw), g(o.u1, mv + bw), g(o.u0, mv + bw)], N, TRIM);
      if (opts.shutters) {
        const sw = Math.min(0.3, (o.u1 - o.u0) * 0.48);
        b.boxF(O, U, N, o.u0 - cw - 0.03 - sw, o.u0 - cw - 0.03, o.v0, o.v1, 0, 0.035, DOOR);
        b.boxF(O, U, N, o.u1 + cw + 0.03, o.u1 + cw + 0.03 + sw, o.v0, o.v1, 0, 0.035, DOOR);
      }
    } else if (o.kind === 'door') {
      // A porch light beside the door.
      b.boxF(O, U, N, o.u1 + cw + 0.07, o.u1 + cw + 0.19, o.v0 + 0.82, o.v0 + 1.0, 0, 0.1, LAMP);
    }
  }
}

/** Evenly spaced window centres along a wall of length `len`. */
function slots(len, spacing) {
  const n = Math.max(1, Math.round((len - 0.5) / spacing));
  return Array.from({ length: n }, (_, i) => ((i + 0.5) * len) / n);
}
const win = (u, v0, w = 0.6, h = 0.76) => ({ u0: u - w / 2, u1: u + w / 2, v0, v1: v0 + h, kind: 'window' });

/**
 * A gable roof over [s0, s1] (along the ridge) x [t0, t1] (across it), its
 * eaves at height yE on the wall line. alongX: the ridge runs along x.
 * Returns the ridge height.
 */
function gableRoof(b, { s0, s1, t0, t1, yE, k, oe = 0.38, og0 = 0.3, og1 = 0.3, ends = [true, true], th = 0.11 }) {
  const map = (s, t, y, alongX) => (alongX ? v3(s, y, t) : v3(t, y, s));
  const alongX = b.alongX;
  const tc = (t0 + t1) / 2;
  const rise = ((t1 - t0) / 2) * k;
  const ridge = yE + rise;
  const yEdge = yE - oe * k;
  const S0 = s0 - og0;
  const S1 = s1 + og1;
  for (const [tEdge] of [[t1 + oe], [t0 - oe]]) {
    b.slab([map(S0, tEdge, yEdge, alongX), map(S1, tEdge, yEdge, alongX), map(S1, tc, ridge, alongX), map(S0, tc, ridge, alongX)], th, ROOF, TRIM);
    // Gutter along the eave.
    const ta = tEdge > tc ? tEdge : tEdge - 0.1;
    const lo = map(S0, ta, yEdge - 0.12, alongX);
    const hi = map(S1, ta + 0.1, yEdge + 0.02, alongX);
    b.box(Math.min(lo.x, hi.x), Math.max(lo.x, hi.x), lo.y, hi.y, Math.min(lo.z, hi.z), Math.max(lo.z, hi.z), METAL);
  }
  // Ridge cap.
  const r0 = map(S0, tc - 0.09, ridge + th - 0.04, alongX);
  const r1 = map(S1, tc + 0.09, ridge + th + 0.05, alongX);
  b.box(Math.min(r0.x, r1.x), Math.max(r0.x, r1.x), r0.y, r1.y, Math.min(r0.z, r1.z), Math.max(r0.z, r1.z), ROOF);
  // Gable-end walls.
  [s0, s1].forEach((s, i) => {
    if (!ends[i]) return;
    const out = map(i ? 1 : -1, 0, 0, alongX);
    b.face([map(s, t0, yE, alongX), map(s, t1, yE, alongX), map(s, tc, ridge, alongX)], out, WALL);
  });
  return ridge;
}

/** A hip roof over [x0, x1] x [z0, z1] (ridge along the longer side). */
function hipRoof(b, { x0, x1, z0, z1, yE, k, o = 0.38, th = 0.11 }) {
  const X0 = x0 - o;
  const X1 = x1 + o;
  const Z0 = z0 - o;
  const Z1 = z1 + o;
  const yEdge = yE - o * k;
  const alongX = X1 - X0 >= Z1 - Z0;
  const half = (alongX ? Z1 - Z0 : X1 - X0) / 2;
  const ridge = yEdge + half * k;
  const xc = (X0 + X1) / 2;
  const zc = (Z0 + Z1) / 2;
  let polys;
  if (alongX) {
    const ra = Math.min(X0 + half, xc);
    const rb = Math.max(X1 - half, xc);
    const A = v3(ra, ridge, zc);
    const Bp = v3(rb, ridge, zc);
    polys = [
      [v3(X0, yEdge, Z1), v3(X1, yEdge, Z1), Bp, A],
      [v3(X1, yEdge, Z0), v3(X0, yEdge, Z0), A, Bp],
      [v3(X0, yEdge, Z0), v3(X0, yEdge, Z1), A],
      [v3(X1, yEdge, Z1), v3(X1, yEdge, Z0), Bp],
    ];
  } else {
    const ra = Math.min(Z0 + half, zc);
    const rb = Math.max(Z1 - half, zc);
    const A = v3(xc, ridge, ra);
    const Bp = v3(xc, ridge, rb);
    polys = [
      [v3(X1, yEdge, Z1), v3(X1, yEdge, Z0), A, Bp],
      [v3(X0, yEdge, Z0), v3(X0, yEdge, Z1), Bp, A],
      [v3(X0, yEdge, Z1), v3(X1, yEdge, Z1), Bp],
      [v3(X1, yEdge, Z0), v3(X0, yEdge, Z0), A],
    ];
  }
  for (const poly of polys) b.slab(poly, th, ROOF, TRIM);
  // Gutters all round.
  b.box(X0, X1, yEdge - 0.12, yEdge + 0.02, Z1, Z1 + 0.1, METAL);
  b.box(X0, X1, yEdge - 0.12, yEdge + 0.02, Z0 - 0.1, Z0, METAL);
  b.box(X0 - 0.1, X0, yEdge - 0.12, yEdge + 0.02, Z0, Z1, METAL);
  b.box(X1, X1 + 0.1, yEdge - 0.12, yEdge + 0.02, Z0, Z1, METAL);
  return ridge + th;
}

/** Four walls of a box-shaped volume, each with its openings. */
function volumeWalls(b, v, openings, opts) {
  const { x0, x1, z0, z1, yb, yt } = v;
  const sides = [
    ['front', v3(x0, 0, z1), v3(1, 0, 0), x1 - x0],
    ['right', v3(x1, 0, z1), v3(0, 0, -1), z1 - z0],
    ['back', v3(x1, 0, z0), v3(-1, 0, 0), x1 - x0],
    ['left', v3(x0, 0, z0), v3(0, 0, 1), z1 - z0],
  ];
  for (const [name, O, U, len] of sides) {
    if (opts.skip?.includes(name)) continue;
    wall(b, O, U, len, yb, yt, openings[name] || [], opts);
  }
  // Plinth: a concrete base standing a little proud of the walls.
  b.box(x0 - 0.04, x1 + 0.04, 0, yb, z0 - 0.04, z1 + 0.04, BASE);
}

/**
 * Builds one house variant. spec: { storeys, roof: 'gable'|'hip',
 * garage: -1|0|1, style: 'porch'|'wing', W, D, k (roof pitch), chimney, shutters }
 */
function buildVariant(spec) {
  const { storeys, roof, garage: g, style, W, D, k, chimney, shutters } = spec;
  const near = createBuilder();
  const far = createFar();
  const bx = -g * (GARAGE_W / 2); // body centre: the frontage is centred
  const x0 = bx - W / 2;
  const x1 = bx + W / 2;
  const z0 = -D / 2;
  const z1 = D / 2;
  const yb = PLINTH;
  const yt = yb + storeys * STOREY + 0.1;
  const floors = Array.from({ length: storeys }, (_, i) => yb + i * STOREY);

  // Front wing (a gabled bay stepping forward) on the side away from the garage.
  const wingSide = g ? -g : 1;
  const wingW = Math.min(2.3, W * 0.44);
  const wingD = 1.05;
  const wing =
    style === 'wing'
      ? { x0: wingSide < 0 ? x0 : x1 - wingW, x1: wingSide < 0 ? x0 + wingW : x1, z0: z1 - 0.01, z1: z1 + wingD, yb, yt }
      : null;

  // The front door: beside the wing, or near the middle under a porch.
  let doorX;
  if (wing) {
    const free0 = wingSide < 0 ? wing.x1 : x0;
    const free1 = wingSide < 0 ? x1 : wing.x0;
    // Tucked in beside the wing.
    doorX = THREE.MathUtils.clamp(wingSide < 0 ? free0 + 0.7 : free1 - 0.7, free0 + 0.5, free1 - 0.5);
  } else {
    doorX = bx + (g ? -g : 1) * W * 0.12;
  }

  // --- Body walls ---
  const front = [];
  const back = [];
  const sideL = [];
  const sideR = [];
  const frontSlots = slots(W, 1.35).map((u) => x0 + u);
  const backSlots = slots(W, 1.5).map((u) => x0 + u);
  const sideSlots = slots(D, 1.8);
  floors.forEach((fy, i) => {
    const sill = fy + 0.42;
    for (const x of frontSlots) {
      if (wing && x + 0.4 > wing.x0 && x - 0.4 < wing.x1) continue;
      if (i === 0 && Math.abs(x - doorX) < 0.75) continue;
      front.push(win(x - x0, sill));
    }
    if (i > 0 && !frontSlots.some((x) => Math.abs(x - doorX) < 0.4) && !(wing && doorX + 0.4 > wing.x0 && doorX - 0.4 < wing.x1)) {
      front.push(win(doorX - x0, sill));
    }
    for (const x of backSlots) back.push(win(x1 - x, sill));
    for (const u of sideSlots) {
      if (g !== 1) sideR.push(win(u, sill));
      if (g !== -1) sideL.push(win(u, sill));
    }
  });
  front.push({ u0: doorX - x0 - 0.26, u1: doorX - x0 + 0.26, v0: yb, v1: yb + 1.14, kind: 'door' });
  const body = { x0, x1, z0, z1, yb, yt };
  volumeWalls(near, body, { front, back, left: sideL, right: sideR }, { shutters });
  far.box(x0, x1, 0, yt, z0, z1);

  // --- Body roof ---
  let ridge;
  if (roof === 'hip') {
    ridge = hipRoof(near, { x0, x1, z0, z1, yE: yt, k });
    far.hip(x0, x1, z0, z1, yt, k);
  } else {
    near.alongX = true;
    ridge = gableRoof(near, { s0: x0, s1: x1, t0: z0, t1: z1, yE: yt, k });
    far.gable(x0, x1, z0, z1, yt, k, true);
  }

  // --- Wing ---
  if (wing) {
    const wf = [];
    const wu = (wing.x1 - wing.x0) / 2;
    floors.forEach((fy, i) => wf.push(win(wu, fy + 0.42, i === 0 ? 1.15 : 0.7, 0.8)));
    const ws = [];
    floors.forEach((fy) => ws.push(win(wingD / 2, fy + 0.42, 0.45, 0.76)));
    volumeWalls(near, wing, { front: wf, left: wingSide < 0 ? [] : ws, right: wingSide < 0 ? ws : [] }, { skip: ['back'] });
    near.alongX = false;
    gableRoof(near, { s0: 0, s1: wing.z1, t0: wing.x0, t1: wing.x1, yE: yt, k: Math.min(k * 1.25, 1.2), og0: 0, og1: 0.25, ends: [false, true] });
    far.box(wing.x0, wing.x1, 0, yt, wing.z0, wing.z1);
    far.gable(0, wing.z1, wing.x0, wing.x1, yt, Math.min(k * 1.25, 1.2), false);
  }

  // --- Porch: deck, steps, posts and a shed roof over the door ---
  if (style === 'porch') {
    const pa = Math.max(x0 + 0.1, doorX - 1.2);
    const pb = Math.min(x1 - 0.1, doorX + 1.2);
    const pd = 1.25;
    near.box(pa, pb, 0, yb + 0.04, z1, z1 + pd, DECK);
    near.box(doorX - 0.5, doorX + 0.5, 0, yb * 0.5, z1 + pd, z1 + pd + 0.32, BASE);
    const yHi = Math.min(yb + 1.62, yt - 0.05);
    const yLo = yHi - 0.32;
    for (const px of [pa + 0.08, pb - 0.08]) near.box(px - 0.06, px + 0.06, yb + 0.04, yLo, z1 + pd - 0.2, z1 + pd - 0.08, TRIM);
    near.slab([v3(pa - 0.12, yHi, z1), v3(pb + 0.12, yHi, z1), v3(pb + 0.12, yLo - 0.05, z1 + pd + 0.12), v3(pa - 0.12, yLo - 0.05, z1 + pd + 0.12)], 0.09, ROOF, TRIM);
  } else {
    // A step and a small canopy at the door.
    near.box(doorX - 0.45, doorX + 0.45, 0, yb, z1, z1 + 0.42, BASE);
    near.slab([v3(doorX - 0.45, yb + 1.36, z1), v3(doorX + 0.45, yb + 1.36, z1), v3(doorX + 0.45, yb + 1.24, z1 + 0.45), v3(doorX - 0.45, yb + 1.24, z1 + 0.45)], 0.07, ROOF, TRIM);
  }

  // --- Garage ---
  let garageX = 0;
  if (g) {
    garageX = g * (W / 2);
    const gx0 = garageX - GARAGE_W / 2;
    const gx1 = garageX + GARAGE_W / 2;
    const gz1 = z1;
    const gz0 = z1 - GARAGE_D;
    const gyb = 0.12;
    const gyt = 1.85;
    const garage = { x0: gx0, x1: gx1, z0: gz0, z1: gz1, yb: gyb, yt: gyt };
    const outer = [win(GARAGE_D / 2, gyb + 0.55, 0.55, 0.6)];
    volumeWalls(
      near,
      garage,
      {
        front: [{ u0: GARAGE_W / 2 - 1.15, u1: GARAGE_W / 2 + 1.15, v0: gyb, v1: gyb + 1.38, kind: 'garage' }],
        left: g < 0 ? outer : [],
        right: g > 0 ? outer : [],
      },
      { skip: [g > 0 ? 'left' : 'right'] }
    );
    near.alongX = false;
    gableRoof(near, { s0: gz0, s1: gz1, t0: gx0, t1: gx1, yE: gyt, k: 0.55, oe: 0.3, og0: 0.2, og1: 0.3 });
    far.box(gx0, gx1, 0, gyt, gz0, gz1);
    far.gable(gz0, gz1, gx0, gx1, gyt, 0.55, false);
  }

  // --- Chimney, on the end away from the garage ---
  if (chimney) {
    const side = g ? -g : 1;
    const cx = (side > 0 ? x1 : x0) - side * 0.55;
    const cz = -D * 0.12;
    near.box(cx - 0.24, cx + 0.24, yt - 0.4, ridge + 0.4, cz - 0.24, cz + 0.24, BRICK);
    near.box(cx - 0.3, cx + 0.3, ridge + 0.4, ridge + 0.48, cz - 0.3, cz + 0.3, BASE);
    near.box(cx - 0.08, cx + 0.08, ridge + 0.48, ridge + 0.6, cz - 0.08, cz + 0.08, METAL);
  }

  const nearG = near.geometry();
  nearG.computeBoundingBox();
  return {
    name: `${storeys}-${roof}-${style}-${g}`,
    spec,
    near: nearG,
    far: far.geometry(),
    // The footprint the lot planner works with: walls only, garage included.
    size: { x: W + (g ? GARAGE_W : 0), y: nearG.boundingBox.max.y, z: D },
    doorX,
    garageX,
    frontZ: z1,
  };
}

/** The far stand-in: boxes and roof prisms, with aRoof = 1 on the roofs. */
function createFar() {
  const parts = [];
  const mark = (g, v) => {
    g = g.index ? g.toNonIndexed() : g;
    g.deleteAttribute('uv');
    g.setAttribute('aRoof', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(v), 1));
    parts.push(g);
  };
  const tris = (list, v) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((p) => [p.x, p.y, p.z]), 3));
    g.computeVertexNormals();
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((list.length * 2)), 2));
    mark(g, v);
  };
  // Triangulate a convex polygon facing `out`.
  const poly = (pts, out, list) => {
    const n = new THREE.Vector3().subVectors(pts[1], pts[0]).cross(new THREE.Vector3().subVectors(pts[2], pts[0]));
    if (n.dot(out) < 0) pts = pts.slice().reverse();
    for (let i = 1; i < pts.length - 1; i++) list.push(pts[0], pts[i], pts[i + 1]);
  };
  return {
    box(x0, x1, y0, y1, z0, z1) {
      mark(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), 0);
    },
    gable(s0, s1, t0, t1, yE, k, alongX) {
      const m = (s, t, y) => (alongX ? v3(s, y, t) : v3(t, y, s));
      const o = 0.3;
      const tc = (t0 + t1) / 2;
      const ridge = yE + ((t1 - t0) / 2) * k;
      const ye = yE - o * k;
      const list = [];
      const S0 = s0 - 0.2;
      const S1 = s1 + 0.2;
      poly([m(S0, t1 + o, ye), m(S1, t1 + o, ye), m(S1, tc, ridge), m(S0, tc, ridge)], m(0, 1, 1), list);
      poly([m(S1, t0 - o, ye), m(S0, t0 - o, ye), m(S0, tc, ridge), m(S1, tc, ridge)], m(0, -1, 1), list);
      tris(list, 1);
      const ends = [];
      poly([m(s0, t0, yE), m(s0, t1, yE), m(s0, tc, ridge)], m(-1, 0, 0), ends);
      poly([m(s1, t0, yE), m(s1, t1, yE), m(s1, tc, ridge)], m(1, 0, 0), ends);
      tris(ends, 0);
    },
    hip(x0, x1, z0, z1, yE, k) {
      const o = 0.3;
      const X0 = x0 - o;
      const X1 = x1 + o;
      const Z0 = z0 - o;
      const Z1 = z1 + o;
      const ye = yE - o * k;
      const half = (Z1 - Z0) / 2;
      const ridge = ye + half * k;
      const zc = (Z0 + Z1) / 2;
      const xc = (X0 + X1) / 2;
      const A = v3(Math.min(X0 + half, xc), ridge, zc);
      const B = v3(Math.max(X1 - half, xc), ridge, zc);
      const list = [];
      poly([v3(X0, ye, Z1), v3(X1, ye, Z1), B, A], v3(0, 1, 1), list);
      poly([v3(X1, ye, Z0), v3(X0, ye, Z0), A, B], v3(0, 1, -1), list);
      poly([v3(X0, ye, Z0), v3(X0, ye, Z1), A], v3(-1, 1, 0), list);
      poly([v3(X1, ye, Z1), v3(X1, ye, Z0), B], v3(1, 1, 0), list);
      tris(list, 1);
    },
    geometry() {
      return mergeGeometries(parts);
    },
  };
}

/** Every combination the lot planner can ask for, with seeded proportions. */
export function buildHouseVariants() {
  const rand = mulberry32(20261218);
  const out = [];
  for (const storeys of [1, 2]) {
    for (const roof of ['gable', 'hip']) {
      for (const garage of [0, -1, 1]) {
        for (const style of ['porch', 'wing']) {
          out.push(
            buildVariant({
              storeys,
              roof,
              garage,
              style,
              W: 4.7 + rand() * 1.2,
              D: 3.9 + rand() * 0.7,
              k: roof === 'hip' ? 0.5 + rand() * 0.15 : 0.6 + rand() * 0.25,
              chimney: rand() < 0.55,
              shutters: rand() < 0.4,
            })
          );
        }
      }
    }
  }
  return out;
}

// --- Materials --------------------------------------------------------------------

// Shared by the near and far materials, so a house keeps its colours at any
// distance. Colours are linear albedo. The finish (lap siding, brick or
// stucco), its colour, the roof and the trim are picked per house from a
// hash of its position.
const HOUSE_GLSL = /* glsl */ `
  varying vec2 vHouseId;
  varying vec3 vHouseWorld;
  varying vec3 vHouseLocal;
  float houseHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  // 0 lap siding, 1 brick, 2 stucco.
  float houseFinish(vec2 id, float y) {
    float h = houseHash(id + 5.3);
    float f = h < 0.42 ? 0.0 : h < 0.72 ? 1.0 : 2.0;
    // Some brick houses have siding on the upper storey.
    if (f == 1.0 && houseHash(id + 6.1) < 0.45 && y > ${(PLINTH + STOREY + 0.06).toFixed(2)}) f = 0.0;
    return f;
  }
  vec3 housePaint(float h) {
    return h < 0.2 ? vec3(0.62, 0.62, 0.6) : h < 0.32 ? vec3(0.6, 0.53, 0.4) : h < 0.44 ? vec3(0.37, 0.39, 0.41)
      : h < 0.54 ? vec3(0.29, 0.35, 0.27) : h < 0.64 ? vec3(0.2, 0.27, 0.36) : h < 0.73 ? vec3(0.6, 0.49, 0.26)
      : h < 0.82 ? vec3(0.36, 0.3, 0.24) : h < 0.9 ? vec3(0.4, 0.49, 0.58) : vec3(0.1, 0.11, 0.12);
  }
  vec3 houseBrick(float h) {
    return h < 0.35 ? vec3(0.17, 0.085, 0.06) : h < 0.6 ? vec3(0.13, 0.08, 0.06) : h < 0.8 ? vec3(0.24, 0.15, 0.09) : vec3(0.1, 0.07, 0.06);
  }
  vec3 houseStucco(float h) {
    return h < 0.3 ? vec3(0.62, 0.6, 0.55) : h < 0.5 ? vec3(0.5, 0.42, 0.3) : h < 0.7 ? vec3(0.6, 0.43, 0.31) : h < 0.85 ? vec3(0.4, 0.4, 0.38) : vec3(0.42, 0.46, 0.36);
  }
  vec3 houseWallTint(vec2 id, float finish) {
    float h = houseHash(id + 3.7);
    return finish < 0.5 ? housePaint(h) : finish < 1.5 ? houseBrick(h) : houseStucco(h);
  }
  vec3 houseRoof(float h) {
    return h < 0.22 ? vec3(0.05, 0.05, 0.055) : h < 0.4 ? vec3(0.1, 0.1, 0.105) : h < 0.55 ? vec3(0.12, 0.08, 0.055)
      : h < 0.68 ? vec3(0.2, 0.17, 0.13) : h < 0.8 ? vec3(0.22, 0.09, 0.05) : h < 0.9 ? vec3(0.07, 0.085, 0.11) : vec3(0.14, 0.12, 0.1);
  }
  vec3 houseTrim(float h) {
    return h < 0.62 ? vec3(0.75, 0.75, 0.72) : h < 0.86 ? vec3(0.64, 0.6, 0.5) : vec3(0.05, 0.05, 0.05);
  }
  vec3 houseDoor(float h) {
    return h < 0.2 ? vec3(0.3, 0.04, 0.03) : h < 0.38 ? vec3(0.03, 0.05, 0.12) : h < 0.54 ? vec3(0.05, 0.15, 0.08)
      : h < 0.7 ? vec3(0.02, 0.02, 0.02) : h < 0.86 ? vec3(0.2, 0.1, 0.05) : vec3(0.5, 0.5, 0.48);
  }`;
const HOUSE_VERTEX = /* glsl */ `
  #ifdef USE_INSTANCING
    vHouseId = floor(instanceMatrix[3].xz * 4.0 + 0.5) * 0.25;
    vHouseWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  #else
    vHouseId = vec2(0.0);
    vHouseWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  #endif
  vHouseLocal = transformed;`;

// Average linear colour of each photo texture, so a texture adds detail
// without shifting the house's colour (and near matches far).
const TEX_AVG = { brick: [0.15, 0.095, 0.078], siding: 0.052, stucco: 0.419, roof: 0.248 };

function createNearMaterial(tex, envMap, day) {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, envMap, envMapIntensity: 0.9 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHouseDay = day;
    for (const [name, t] of Object.entries(tex)) shader.uniforms[`uH_${name}`] = { value: t };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\n${HOUSE_GLSL}\nattribute vec2 houseUv;\nattribute float aPart;\nvarying vec2 vHouseUv;\nvarying float vHousePart;`
      )
      .replace('#include <project_vertex>', `#include <project_vertex>\n${HOUSE_VERTEX}\nvHouseUv = houseUv;\nvHousePart = aPart;`);
    const samplers = Object.keys(tex)
      .map((n) => `uniform sampler2D uH_${n};`)
      .join('\n');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${HOUSE_GLSL}
        ${samplers}
        uniform float uHouseDay;
        varying vec2 vHouseUv;
        varying float vHousePart;
        float houseLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float hPart = floor(vHousePart + 0.5);
        float hFinish = houseFinish(vHouseId, vHouseLocal.y);
        // Texture scales: world units per tile.
        vec2 hUv = vHouseUv;
        vec2 hDx = dFdx(hUv);
        vec2 hDy = dFdy(hUv);
        vec3 hAlb = vec3(0.5);
        float hRough = 0.85;
        vec3 hMapN = vec3(0.0, 0.0, 1.0);
        float hBump = 0.0;
        float hEmit = 0.0;
        vec3 hEmitColor = vec3(1.0, 0.62, 0.3);
        float hHome = step(0.3, houseHash(vHouseId + 9.1));
        if (hPart < 0.5) {
          if (hFinish < 0.5) {
            vec2 s = hUv / 1.15;
            vec3 t = textureGrad(uH_siding_color, s, hDx / 1.15, hDy / 1.15).rgb;
            hAlb = houseWallTint(vHouseId, hFinish) * mix(1.0, houseLum(t) / ${TEX_AVG.siding}, 0.5);
            hMapN = textureGrad(uH_siding_normal, s, hDx / 1.15, hDy / 1.15).xyz * 2.0 - 1.0;
            hBump = 1.0;
            hRough = 0.8;
          } else if (hFinish < 1.5) {
            vec2 s = hUv / 0.62;
            vec3 t = textureGrad(uH_brick_color, s, hDx / 0.62, hDy / 0.62).rgb;
            hAlb = t / vec3(${TEX_AVG.brick.join(', ')}) * houseWallTint(vHouseId, hFinish);
            hMapN = textureGrad(uH_brick_normal, s, hDx / 0.62, hDy / 0.62).xyz * 2.0 - 1.0;
            hBump = 1.0;
            hRough = 0.92;
          } else {
            vec2 s = hUv / 2.2;
            vec3 t = textureGrad(uH_stucco_color, s, hDx / 2.2, hDy / 2.2).rgb;
            hAlb = houseWallTint(vHouseId, hFinish) * mix(1.0, houseLum(t) / ${TEX_AVG.stucco}, 0.7);
            hMapN = textureGrad(uH_stucco_normal, s, hDx / 2.2, hDy / 2.2).xyz * 2.0 - 1.0;
            hBump = 0.7;
            hRough = 0.95;
          }
        } else if (hPart < 1.5) {
          vec2 s = hUv / 1.9;
          vec3 t = textureGrad(uH_roof_color, s, hDx / 1.9, hDy / 1.9).rgb;
          hAlb = houseRoof(houseHash(vHouseId)) * mix(1.0, houseLum(t) / ${TEX_AVG.roof}, 0.9);
          hMapN = textureGrad(uH_roof_normal, s, hDx / 1.9, hDy / 1.9).xyz * 2.0 - 1.0;
          hBump = 1.0;
          hRough = 0.88;
        } else if (hPart < 2.5) {
          hAlb = houseTrim(houseHash(vHouseId + 1.3));
          hRough = 0.6;
        } else if (hPart < 3.5) {
          // Glass: dark and glossy, mirroring the night sky; some rooms lit.
          vec2 room = floor(vHouseWorld.xz * 0.7) + floor(vHouseWorld.y * 0.6) * 7.0;
          float lit = hHome * step(0.42, houseHash(room + vHouseId));
          float shade = houseHash(room + vHouseId + 2.0);
          hAlb = mix(vec3(0.012, 0.014, 0.018), vec3(0.045, 0.075, 0.11), uHouseDay);
          hRough = 0.06;
          hEmit = lit * (0.7 + 0.5 * shade);
          hEmitColor = mix(vec3(1.0, 0.58, 0.26), vec3(1.0, 0.78, 0.5), step(0.7, shade));
        } else if (hPart < 4.5) {
          hAlb = houseDoor(houseHash(vHouseId + 4.4));
          hRough = 0.45;
        } else if (hPart < 5.5) {
          // Sectional garage door: panels with grooves between them.
          float groove = smoothstep(0.03, 0.0, abs(fract(vHouseLocal.y / 0.345) - 0.5) - 0.44);
          hAlb = houseTrim(houseHash(vHouseId + 1.3)) * (1.0 - 0.55 * groove) * 0.9;
          hRough = 0.5;
        } else if (hPart < 6.5) {
          vec3 t = textureGrad(uH_stucco_color, hUv / 1.4, hDx / 1.4, hDy / 1.4).rgb;
          hAlb = vec3(0.24, 0.235, 0.22) * houseLum(t) / ${TEX_AVG.stucco};
          hRough = 0.95;
        } else if (hPart < 7.5) {
          vec2 s = hUv / 0.62;
          hAlb = textureGrad(uH_brick_color, s, hDx / 0.62, hDy / 0.62).rgb * 0.9;
          hMapN = textureGrad(uH_brick_normal, s, hDx / 0.62, hDy / 0.62).xyz * 2.0 - 1.0;
          hBump = 1.0;
          hRough = 0.92;
        } else if (hPart < 8.5) {
          hAlb = houseTrim(houseHash(vHouseId + 1.3)) * 0.55;
          hRough = 0.4;
        } else if (hPart < 9.5) {
          vec3 t = textureGrad(uH_siding_color, hUv / 1.15, hDx / 1.15, hDy / 1.15).rgb;
          hAlb = t * 1.6;
          hRough = 0.75;
        } else {
          hAlb = vec3(0.9, 0.85, 0.7);
          hEmit = step(0.25, houseHash(vHouseId + 2.2)) * 2.2;
          hEmitColor = vec3(1.0, 0.72, 0.4);
        }
        // Surface relief fades out with distance so it never shimmers.
        hBump *= 1.0 - smoothstep(35.0, 110.0, length(vViewPosition));
        diffuseColor.rgb = hAlb;`
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = hRough;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (hBump > 0.0) {
          // Tangent frame from screen-space derivatives (no tangents needed).
          vec3 q0 = dFdx(-vViewPosition);
          vec3 q1 = dFdy(-vViewPosition);
          vec3 q1p = cross(q1, normal);
          vec3 q0p = cross(normal, q0);
          vec3 T = q1p * hDx.x + q0p * hDy.x;
          vec3 B = q1p * hDx.y + q0p * hDy.y;
          float det = max(dot(T, T), dot(B, B));
          float sc = det == 0.0 ? 0.0 : inversesqrt(det);
          vec3 mapN = hMapN;
          mapN.xy *= hBump;
          normal = normalize(mat3(T * sc, B * sc, normal) * mapN);
        }`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += hEmitColor * hEmit * mix(1.0, 0.018, uHouseDay);`
      );
  };
  material.customProgramCacheKey = () => 'codecity-house-v2';
  return material;
}

/** Far-away houses: the same wall, roof colours and a few lit windows. */
function createFarMaterial(day) {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHouseDay = day;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${HOUSE_GLSL}\nattribute float aRoof;\nvarying float vRoof;`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${HOUSE_VERTEX}\nvRoof = aRoof;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HOUSE_GLSL}\nuniform float uHouseDay;\nvarying float vRoof;`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 farWall = houseWallTint(vHouseId, houseFinish(vHouseId, vHouseLocal.y));
        diffuseColor.rgb = mix(farWall, houseRoof(houseHash(vHouseId)), vRoof);
        float along = vHouseWorld.x + vHouseWorld.z;
        float wx = fract(along * 0.55);
        float wy = fract(vHouseWorld.y * 0.62);
        float pane = step(0.3, wx) * step(wx, 0.7) * step(0.35, wy) * step(wy, 0.75) * (1.0 - vRoof) * step(0.5, vHouseLocal.y);
        vec2 room = floor(vec2(along * 0.55, vHouseWorld.y * 0.62));
        float farLit = pane * step(0.3, houseHash(vHouseId + 9.1)) * step(0.45, houseHash(room + vHouseId));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03, 0.035, 0.045), pane * (1.0 - farLit * (1.0 - uHouseDay)));`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(1.0, 0.65, 0.35) * farLit * (1.0 - uHouseDay);`
      );
  };
  material.customProgramCacheKey = () => 'codecity-house-far-v2';
  return material;
}

/**
 * Loads the photo textures and builds every variant. Resolves to
 * { houses, material, farMaterial } once the textures are in, so no house
 * is ever drawn untextured.
 */
export async function loadHouses(base, renderer, envMap, day) {
  const loader = new THREE.TextureLoader();
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const names = ['brick', 'siding', 'stucco', 'roof'];
  const entries = await Promise.all(
    names.flatMap((n) =>
      ['color', 'normal'].map(async (kind) => {
        const t = await loader.loadAsync(`${base}/${n}_${kind}.jpg`);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = anisotropy;
        if (kind === 'color') t.colorSpace = THREE.SRGBColorSpace;
        return [`${n}_${kind}`, t];
      })
    )
  );
  const tex = Object.fromEntries(entries);
  return { houses: buildHouseVariants(), material: createNearMaterial(tex, envMap, day), farMaterial: createFarMaterial(day) };
}
