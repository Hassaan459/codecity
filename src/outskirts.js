/**
 * The land around the city: a river along one side with a bridge across it,
 * and low-rise suburbs (houses, trees, quiet streets) that thin out into the
 * distance. Pure data, seeded per repo, like layout.js; scene.js draws it.
 *
 * Coordinates match layout.js: x across, z (layout y) down, the city's plots
 * spanning bounds.minX..maxX by bounds.minZ..maxZ, with the ring road centred
 * DISTRICT_GAP / 2 outside them.
 */

import { DISTRICT_GAP } from './layout.js';
import { mulberry32, hashString } from './utils.js';

const HALF = DISTRICT_GAP / 2;
const RIVER_SETBACK = 13; // from the plots' edge to the near bank
const RING_SPACING = 30; // between the suburbs' concentric roads
const CROSS_SPACING = 64; // between roads running out from the city
const STREET_CLEAR = 4.6; // houses keep this far from a street's centre line
const HOUSE_CELL = 8.5;
const MAX_HOUSES = 12000;
const MAX_TREES = 3500;
const BRIDGE_WIDTH = 10;
const BRIDGE_DECK = 0.7; // height of the bridge's road surface

/**
 * @returns {{
 *   river: {axis: 'x'|'z', sign: 1|-1, near: number, far: number, samples: Array<{a:number, near:number, far:number}>,
 *           islands: Array<{a:number, c:number, len:number, wid:number, seed:number}>} | null,
 *   bridge: {x1:number, z1:number, x2:number, z2:number, width:number, deck:number, waterFrom:number, waterTo:number} | null,
 *   streets: Array<[number, number, number, number, {lamps:number, dashes:boolean, cars:boolean, elev?:number}]>,
 *   houses: Array<{x:number, z:number, w:number, d:number, h:number, turn:boolean, tone:number, lit:number}>,
 *   trees: Array<{x:number, z:number, s:number}>,
 *   reach: number
 * }}
 */
export function planOutskirts(bounds, anchor, seed) {
  const rand = mulberry32(hashString(`${String(seed).toLowerCase()}:outskirts`));
  const { minX, maxX, minZ, maxZ } = bounds;
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const radius = Math.hypot(spanX, spanZ) / 2;
  const reach = Math.min(320, Math.max(80, radius * 0.85)); // how far the suburbs spread

  const streets = [];
  const quiet = { lamps: 52, dashes: false, cars: false };
  const busy = { lamps: 15, dashes: true, cars: true };

  // --- River -------------------------------------------------------------------
  // On one side of the city; that side is picked per repo.
  const side = Math.floor(rand() * 4);
  const axis = side < 2 ? 'x' : 'z';
  const sign = side % 2 === 0 ? -1 : 1;
  const span = Math.max(spanX, spanZ);
  const width = Math.min(120, Math.max(40, span * (0.12 + rand() * 0.1)));
  const edge = axis === 'x' ? (sign > 0 ? maxX : minX) : sign > 0 ? maxZ : minZ;
  const near = edge + sign * (RIVER_SETBACK + rand() * 10); // the closest the near bank ever comes

  // The river meanders: its course swings away from the city (never towards
  // it) and its width swells and narrows, both along smooth seeded curves.
  // How lazy or restless the meander is, and how much the width varies, are
  // themselves seeded, so no two rivers share a shape.
  const swing = Math.min(95, width * (0.5 + rand() * 1.1));
  const wave = (minLen, maxLen) => ({ k: (Math.PI * 2) / (minLen + rand() * (maxLen - minLen)), p: rand() * 6.28 });
  const bends = [wave(240, 560), wave(110, 220), wave(55, 110), wave(30, 55)];
  const bendMix = [0.5, 0.28 + rand() * 0.12, 0.12 + rand() * 0.08, 0.04];
  const bendTotal = bendMix.reduce((s, m) => s + m, 0);
  const swell = [wave(160, 380), wave(60, 120)];
  const swellAmt = 0.15 + rand() * 0.2;
  const offsetAt = (a) => {
    let s = 0;
    bends.forEach((b, i) => (s += bendMix[i] * Math.sin(a * b.k + b.p)));
    return swing * (0.5 + (0.5 * s) / bendTotal); // always 0..swing
  };
  const widthAt = (a) =>
    width * (1 + swellAmt * (0.7 * Math.sin(a * swell[0].k + swell[0].p) + 0.3 * Math.sin(a * swell[1].k + swell[1].p)));
  const nearAt = (a) => near + sign * offsetAt(a);
  const farAt = (a) => nearAt(a) + sign * widthAt(a);
  const far = near + sign * (swing + width * (1 + swellAmt) + 2); // beyond the furthest the far bank reaches

  // Sampled banks for drawing; the river runs off into the fog both ways.
  const riverAlongMin = (axis === 'x' ? minZ : minX) - reach * 20;
  const riverAlongMax = (axis === 'x' ? maxZ : maxX) + reach * 20;
  const samples = [];
  const step = Math.max(4, (riverAlongMax - riverAlongMin) / 3000);
  for (let a = riverAlongMin; a <= riverAlongMax + step; a += step) samples.push({ a, near: nearAt(a), far: farAt(a) });
  // Now and then a wooded island splits the stream where it runs wide, kept
  // clear of the bridge.
  const islands = [];
  const cityMid = axis === 'x' ? (minZ + maxZ) / 2 : (minX + maxX) / 2;
  const bridgeGuess = axis === 'x' ? anchor.z : anchor.x;
  const islandCount = Math.floor(rand() * 3.2);
  for (let i = 0; i < islandCount * 4 && islands.length < islandCount; i++) {
    const a = cityMid + (rand() - 0.5) * (span + reach * 1.6);
    const w = widthAt(a);
    if (w < 52 || Math.abs(a - bridgeGuess) < 70 || islands.some((s) => Math.abs(s.a - a) < 90)) continue;
    islands.push({
      a,
      c: nearAt(a) + sign * w * (0.4 + rand() * 0.2), // centre, across the river
      len: 22 + rand() * 40,
      wid: w * (0.18 + rand() * 0.14),
      seed: rand(),
    });
  }

  const river = { axis, sign, near, far, samples, islands };

  // Distance out from the near bank at that point, positive towards (and
  // past) the far bank; plus the local width.
  const riverT = (x, z) => {
    const a = axis === 'x' ? z : x;
    return { t: ((axis === 'x' ? x : z) - nearAt(a)) * sign, w: widthAt(a) };
  };

  // Along-river helpers: `a` is the coordinate along the river, `t` across.
  const alongMin = (axis === 'x' ? minZ : minX) - reach;
  const alongMax = (axis === 'x' ? maxZ : maxX) + reach;
  const pt = (a, c) => (axis === 'x' ? [c, a] : [a, c]); // (along, across) -> [x, z]
  const seg = (a1, c1, a2, c2, opts) => {
    const [x1, z1] = pt(Math.min(a1, a2), Math.min(c1, c2));
    const [x2, z2] = pt(Math.max(a1, a2), Math.max(c1, c2));
    streets.push([x1, z1, x2, z2, opts]);
  };

  // --- Bridge ------------------------------------------------------------------
  // Crosses from the ring road to a road along the far bank, lined up with
  // downtown so it reads as the city's main way in.
  const farRoad = far + sign * 8;
  const ringLine = edge + sign * HALF;
  const cityAlongMin = axis === 'x' ? minZ : minX;
  const cityAlongMax = axis === 'x' ? maxZ : maxX;
  const downtownAlong = axis === 'x' ? anchor.z : anchor.x;
  const bridgeAt = Math.min(cityAlongMax - 6, Math.max(cityAlongMin + 6, downtownAlong));
  const deckOpts = { ...busy, elev: BRIDGE_DECK };
  const bridgeNear = nearAt(bridgeAt);
  const bridgeFar = farAt(bridgeAt);
  seg(bridgeAt, ringLine, bridgeAt, farRoad, deckOpts);
  const [bx1, bz1] = pt(bridgeAt, Math.min(ringLine, farRoad));
  const [bx2, bz2] = pt(bridgeAt, Math.max(ringLine, farRoad));
  const bridge = {
    x1: bx1,
    z1: bz1,
    x2: bx2,
    z2: bz2,
    width: BRIDGE_WIDTH,
    deck: BRIDGE_DECK,
    waterFrom: Math.min(bridgeNear, bridgeFar),
    waterTo: Math.max(bridgeNear, bridgeFar),
  };

  // Far bank: a lit road along the water, then quieter parallel roads and
  // cross streets.
  seg(alongMin, farRoad, alongMax, farRoad, busy);
  const farDepth = reach * 0.75;
  for (let o = RING_SPACING; o <= farDepth; o += RING_SPACING * (0.7 + rand() * 0.6)) {
    seg(alongMin + o * 0.5, farRoad + sign * o, alongMax - o * 0.5, farRoad + sign * o, quiet);
  }
  for (let a = alongMin + CROSS_SPACING * 0.5; a < alongMax; a += CROSS_SPACING * (0.8 + rand() * 0.4)) {
    seg(a, farRoad, a, farRoad + sign * farDepth, quiet);
  }

  // --- Near-side suburbs ---------------------------------------------------------
  // Concentric rectangles of road around the city (cut off at the river), plus
  // roads running straight out from the ring road on the three dry sides.
  const clipToBank = (x1, z1, x2, z2) => {
    // Trims an axis-aligned segment so it stops short of the near bank.
    const limit = near - sign * 4;
    if (axis === 'x') {
      if (sign > 0) x2 = Math.min(x2, limit);
      else x1 = Math.max(x1, limit);
    } else if (sign > 0) z2 = Math.min(z2, limit);
    else z1 = Math.max(z1, limit);
    return x2 - x1 > 1 || z2 - z1 > 1 ? [x1, z1, x2, z2] : null;
  };
  const pushClipped = (x1, z1, x2, z2, opts) => {
    const s = clipToBank(x1, z1, x2, z2);
    if (s) streets.push([...s, opts]);
  };

  for (let o = HALF + RING_SPACING * (0.8 + rand() * 0.4); o <= reach; o += RING_SPACING * (0.7 + rand() * 0.6)) {
    const x1 = minX - o;
    const x2 = maxX + o;
    const z1 = minZ - o;
    const z2 = maxZ + o;
    const sides = [
      ['z', -1, [x1, z1, x2, z1]],
      ['z', 1, [x1, z2, x2, z2]],
      ['x', -1, [x1, z1, x1, z2]],
      ['x', 1, [x2, z1, x2, z2]],
    ];
    for (const [ax, sg, s] of sides) {
      if (ax === axis && sg === sign) continue; // under the river
      pushClipped(...s, quiet);
    }
  }

  const dry = [
    ['z', -1],
    ['z', 1],
    ['x', -1],
    ['x', 1],
  ].filter(([ax, sg]) => !(ax === axis && sg === sign));
  for (const [ax, sg] of dry) {
    const from = ax === 'x' ? minZ : minX;
    const to = ax === 'x' ? maxZ : maxX;
    const out = ax === 'x' ? (sg > 0 ? maxX : minX) : sg > 0 ? maxZ : minZ;
    const c1 = out + sg * HALF;
    const c2 = out + sg * reach;
    for (let a = from + CROSS_SPACING * 0.4; a < to; a += CROSS_SPACING * (0.8 + rand() * 0.4)) {
      if (ax === 'x') pushClipped(Math.min(c1, c2), a, Math.max(c1, c2), a, quiet);
      else pushClipped(a, Math.min(c1, c2), a, Math.max(c1, c2), quiet);
    }
  }

  // --- Houses and trees ------------------------------------------------------------
  // A jittered grid of lots over the whole area, skipping the city, the river
  // and the streets, getting sparser with distance and patchy (via coarse
  // noise) so the suburbs don't end in a hard line.
  const outside = (x, z) => Math.max(minX - x, x - maxX, minZ - z, z - maxZ, 0);
  const nearStreet = (x, z) => {
    for (const [x1, z1, x2, z2, opts] of streets) {
      const clear = opts.elev ? BRIDGE_WIDTH / 2 + 2.5 : STREET_CLEAR;
      const dx = Math.max(x1 - x, 0, x - x2);
      const dz = Math.max(z1 - z, 0, z - z2);
      if (dx < clear && dz < clear) return true;
    }
    return false;
  };
  const patch = (x, z) => {
    const cx = Math.floor(x / 55);
    const cz = Math.floor(z / 55);
    return mulberry32(hashString(`${cx},${cz}`) ^ 0x9e3779b9)();
  };

  const houses = [];
  const trees = [];
  const ext = reach + 6;
  const xs0 = minX - ext - (axis === 'x' && sign < 0 ? Math.abs(far - edge) : 0);
  const xs1 = maxX + ext + (axis === 'x' && sign > 0 ? Math.abs(far - edge) : 0);
  const zs0 = minZ - ext - (axis === 'z' && sign < 0 ? Math.abs(far - edge) : 0);
  const zs1 = maxZ + ext + (axis === 'z' && sign > 0 ? Math.abs(far - edge) : 0);

  for (let gx = xs0; gx < xs1; gx += HOUSE_CELL) {
    for (let gz = zs0; gz < zs1; gz += HOUSE_CELL) {
      const x = gx + (rand() - 0.5) * 2.2;
      const z = gz + (rand() - 0.5) * 2.2;
      const e = outside(x, z);
      if (e < HALF + 4.5) continue; // the city and its ring road

      const { t, w } = riverT(x, z);
      const onFarSide = t >= w;
      if (t > -4 && t < w + 5) {
        // On or right beside the water: the banks get a scatter of trees.
        if ((t < -1 || t > w + 1) && rand() < 0.45 && !nearStreet(x, z)) trees.push({ x, z, s: 0.8 + rand() * 0.4 });
        continue;
      }
      if (nearStreet(x, z)) continue;

      const d = onFarSide ? t - w : e;
      const fade = 1 - smoothstep(reach * 0.3, onFarSide ? reach * 0.75 : reach, d);
      const p = 0.95 * fade * (0.45 + 0.55 * patch(x, z));
      const roll = rand();
      if (roll < p && houses.length < MAX_HOUSES) {
        const tall = rand() < 0.07;
        houses.push({
          x,
          z,
          w: tall ? 5 + rand() * 1.6 : 3.2 + rand() * 2,
          d: tall ? 4.6 + rand() * 1.4 : 3 + rand() * 1.6,
          h: tall ? 4.2 + rand() * 3 : 1.6 + rand() * 1.5,
          turn: rand() < 0.5,
          tone: rand(),
          lit: rand() < 0.6 ? 1 + (rand() < 0.3 ? 1 : 0) : 0,
          flat: tall,
        });
      } else if (roll < p + 0.22 * fade && trees.length < MAX_TREES) {
        trees.push({ x, z, s: 0.7 + rand() * 0.6 });
      }
    }
  }

  return { river, bridge, streets, houses, trees, reach };
}

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
