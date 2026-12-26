/**
 * The land around the city: a river along one side with a bridge across it,
 * and suburbs laid out like real subdivisions: winding collector roads,
 * residential streets and cul-de-sacs, houses facing their streets, and
 * woods in between. Pure data, seeded per repo, like layout.js; scene.js draws it.
 *
 * Coordinates match layout.js: x across, z (layout y) down, the city's plots
 * spanning bounds.minX..maxX by bounds.minZ..maxZ, with the ring road centred
 * DISTRICT_GAP / 2 outside them.
 */

import { DISTRICT_GAP } from './layout.js';
import { mulberry32, hashString } from './utils.js';

const HALF = DISTRICT_GAP / 2;
const RIVER_SETBACK = DISTRICT_GAP + 4; // from the plots' edge to the near bank
const MAX_TREES = 6000;
const BRIDGE_WIDTH = 9.2;
const BRIDGE_DECK = 0.7; // height of the bridge's road surface

/**
 * @returns {{
 *   river: {axis: 'x'|'z', sign: 1|-1, near: number, far: number, samples: Array<{a:number, near:number, far:number}>,
 *           islands: Array<{a:number, c:number, len:number, wid:number, seed:number}>} | null,
 *   bridge: {x1:number, z1:number, x2:number, z2:number, width:number, deck:number, waterFrom:number, waterTo:number} | null,
 *   streets: Array<{x1, z1, x2, z2, width, kind, lamps, dashes, elev?, reach?}>,
 *   houses: Array<{x, z, heading, w, d, h, kind, roof, tone, roofTone, garage, setback,
 *                  lotW, lotD, fence, pool, car, lit, seed}>,
 *     heading turns the house so its local +z faces the street.
 *   trees: Array<{x:number, z:number, s:number}>,
 *   culs: Array<{x, z, ux, uz}>  cul-de-sac ends and the way the street ran into them,
 *   reach: number
 * }}
 */
export function planOutskirts(bounds, anchor, seed, urban = 0) {
  const rand = mulberry32(hashString(`${String(seed).toLowerCase()}:outskirts`));
  const { minX, maxX, minZ, maxZ } = bounds;
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const radius = Math.hypot(spanX, spanZ) / 2;
  const reach = Math.min(320, Math.max(80, radius * 0.85)) * (1 - urban * 0.48); // how far the suburbs spread

  const streets = [];
  const busy = { width: DISTRICT_GAP, lamps: 15, dashes: true, kind: 'arterial' };

  // --- River -------------------------------------------------------------------
  // On one side of the city; that side is picked per repo.
  const side = Math.floor(rand() * 4);
  const axis = side < 2 ? 'x' : 'z';
  const sign = side % 2 === 0 ? -1 : 1;
  const span = Math.max(spanX, spanZ);
  const width = Math.min(120 - urban * 42, Math.max(40, span * (0.12 + rand() * 0.1)));
  const edge = axis === 'x' ? (sign > 0 ? maxX : minX) : sign > 0 ? maxZ : minZ;
  const near = edge + sign * (RIVER_SETBACK + rand() * 10); // the closest the near bank ever comes

  // The river meanders: its course swings away from the city (never towards
  // it) and its width swells and narrows, both along smooth seeded curves.
  // How lazy or restless the meander is, and how much the width varies, are
  // themselves seeded, so no two rivers share a shape.
  const swing = Math.min(95 - urban * 32, width * (0.5 + rand() * 1.1));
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
    streets.push({ x1, z1, x2, z2, ...opts });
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
  const deckOpts = { ...busy, width: BRIDGE_WIDTH, elev: BRIDGE_DECK };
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

  // Far bank: a lit road along the water.
  seg(alongMin, farRoad, alongMax, farRoad, busy);

  // --- Suburbs ---------------------------------------------------------------------
  // Laid out the way real subdivisions are: collector roads wind out from
  // the city, residential streets branch off them (some looping on, most
  // ending in a cul-de-sac), and every house sits on a lot facing its street.
  // Pockets of woodland fill what's left.
  const outside = (x, z) => Math.max(minX - x, x - maxX, minZ - z, z - maxZ, 0);
  const wet = (x, z, margin) => {
    const { t, w } = riverT(x, z);
    return t > -margin && t < w + margin;
  };
  const farSide = (x, z) => riverT(x, z).t >= riverT(x, z).w;
  const limit = (x, z) => (farSide(x, z) ? riverT(x, z).t - riverT(x, z).w : outside(x, z));

  const roads = []; // every suburb road piece, for spacing checks
  const addRoad = (x1, z1, x2, z2, opts) => {
    const r = { x1, z1, x2, z2, ...opts };
    roads.push(r);
    streets.push(r);
    return r;
  };
  // The ring road and the far-bank road count as roads to keep clear of.
  const ringPts = [
    [minX - HALF, minZ - HALF],
    [maxX + HALF, minZ - HALF],
    [maxX + HALF, maxZ + HALF],
    [minX - HALF, maxZ + HALF],
  ];
  ringPts.forEach((p, i) => {
    const q = ringPts[(i + 1) % 4];
    roads.push({ x1: p[0], z1: p[1], x2: q[0], z2: q[1], width: DISTRICT_GAP, ring: true });
  });
  roads.push({ ...streets[streets.length - 1], ring: true });

  // A road piece is buildable if it stays dry, clear of the city, and at
  // least `gap` from every other road except the one it grows from.
  const pieceOk = (x1, z1, x2, z2, gap, chain, parentChain, first) => {
    for (let k = 1; k <= 4; k++) {
      const x = x1 + ((x2 - x1) * k) / 4;
      const z = z1 + ((z2 - z1) * k) / 4;
      if (wet(x, z, 7) || outside(x, z) < HALF + 2 || limit(x, z) > reach * 1.05) return false;
    }
    const probe = { x1, z1, x2, z2 };
    for (const r of roads) {
      // Its own earlier pieces don't count; the road it branches off only
      // needs a little room (none at the junction itself).
      if (r.chain === chain || (first && distToSeg(x1, z1, r) < 1)) continue;
      const need = r.chain !== undefined && r.chain === parentChain ? (first ? 0 : 12) : gap;
      if (need && segDist(probe, r) < need) return false;
    }
    return true;
  };
  let chains = 0;

  const collector = { width: 8.8, lamps: 26, dashes: true, kind: 'collector', reach: 0 };
  const local = { width: 6.4, lamps: 34, dashes: false, kind: 'local', reach: 0 };
  const culs = []; // cul-de-sac ends {x, z, ux, uz}

  /** Grows a winding road from (x, z) heading `dir`, in straight pieces. */
  const grow = (x, z, dir, opts, { pieces, len, wander, gap, maxTurn = 0.6, baseDir = dir, parentChain }) => {
    const made = [];
    const chain = chains++;
    for (let i = 0; i < pieces; i++) {
      const l = len[0] + rand() * (len[1] - len[0]);
      let d = dir + (rand() - 0.5) * 2 * wander;
      d = baseDir + Math.max(-maxTurn, Math.min(maxTurn, d - baseDir));
      const nx = x + Math.cos(d) * l;
      const nz = z + Math.sin(d) * l;
      if (!pieceOk(x, z, nx, nz, gap, chain, parentChain, i === 0)) {
        // Try a shorter piece before giving up.
        const sx = x + Math.cos(d) * l * 0.5;
        const sz = z + Math.sin(d) * l * 0.5;
        if (l * 0.5 > 10 && pieceOk(x, z, sx, sz, gap, chain, parentChain, i === 0)) made.push(addRoad(x, z, sx, sz, { ...opts, chain }));
        break;
      }
      made.push(addRoad(x, z, nx, nz, { ...opts, chain }));
      x = nx;
      z = nz;
      dir = d;
    }
    return made;
  };

  // Collectors: out from the ring road (and the far-bank road) at seeded
  // intervals, plus one off each corner, wandering as they go.
  const collectors = [];
  const dry = [
    ['z', -1],
    ['z', 1],
    ['x', -1],
    ['x', 1],
  ].filter(([ax, sg]) => !(ax === axis && sg === sign));
  for (const [ax, sg] of dry) {
    const from = ax === 'x' ? minZ : minX;
    const to = ax === 'x' ? maxZ : maxX;
    const line = (ax === 'x' ? (sg > 0 ? maxX : minX) : sg > 0 ? maxZ : minZ) + sg * HALF;
    const out = ax === 'x' ? (sg > 0 ? 0 : Math.PI) : sg > 0 ? Math.PI / 2 : -Math.PI / 2;
    for (let a = from + 30 + rand() * 40; a < to - 20; a += 90 + rand() * 70) {
      const [x, z] = ax === 'x' ? [line, a] : [a, line];
      collectors.push(...grow(x, z, out, collector, { pieces: 12, len: [26, 42], wander: 0.22, gap: 30, maxTurn: 0.55 }));
    }
  }
  ringPts.forEach(([x, z]) => {
    const dir = Math.atan2(z - (minZ + maxZ) / 2, x - (minX + maxX) / 2);
    collectors.push(...grow(x, z, dir, collector, { pieces: 12, len: [26, 42], wander: 0.2, gap: 30, maxTurn: 0.5 }));
  });
  {
    const out = axis === 'x' ? (sign > 0 ? 0 : Math.PI) : sign > 0 ? Math.PI / 2 : -Math.PI / 2;
    for (let a = alongMin + 40 + rand() * 40; a < alongMax - 30; a += 85 + rand() * 70) {
      const [x, z] = pt(a, farRoad);
      collectors.push(...grow(x, z, out, collector, { pieces: 9, len: [26, 40], wander: 0.22, gap: 30, maxTurn: 0.55 }));
    }
  }

  // Connectors: now and then a road links two neighbouring collectors part
  // way out, closing off neighbourhoods the way real suburbs are.
  {
    const verts = collectors.map((r) => ({ x: r.x2, z: r.z2, chain: r.chain }));
    for (const v of verts) {
      if (rand() < 0.45) continue;
      let best = null;
      let bestD = Infinity;
      for (const w of verts) {
        if (w.chain === v.chain) continue;
        const d = Math.hypot(w.x - v.x, w.z - v.z);
        if (d > 45 && d < 150 && d < bestD) {
          best = w;
          bestD = d;
        }
      }
      if (!best) continue;
      // Two pieces with a slight kink in the middle.
      const mx = (v.x + best.x) / 2 + (rand() - 0.5) * bestD * 0.25;
      const mz = (v.z + best.z) / 2 + (rand() - 0.5) * bestD * 0.25;
      const chain = chains++;
      const okA = pieceOk(v.x, v.z, mx, mz, 22, chain, v.chain, true);
      if (!okA) continue;
      const a = addRoad(v.x, v.z, mx, mz, { ...collector, chain });
      // Checked from the far end, so the collector it joins there is allowed.
      if (pieceOk(best.x, best.z, mx, mz, 22, chain, best.chain, true)) {
        collectors.push(a, addRoad(mx, mz, best.x, best.z, { ...collector, chain }));
      } else {
        roads.splice(roads.indexOf(a), 1);
        streets.splice(streets.indexOf(a), 1);
      }
    }
  }

  // Residential streets branch off collectors (and off each other), winding
  // a little and mostly ending in a cul-de-sac.
  const branchFrom = (roadsList, depth) => {
    const out = [];
    for (const r of roadsList) {
      const L = Math.hypot(r.x2 - r.x1, r.z2 - r.z1);
      const dir = Math.atan2(r.z2 - r.z1, r.x2 - r.x1);
      for (let t = 14 + rand() * 12; t < L - 12; t += 30 + rand() * 22) {
        for (const side of [-1, 1]) {
          if (rand() < (depth ? 0.45 : 0.18)) continue;
          const x = r.x1 + Math.cos(dir) * t;
          const z = r.z1 + Math.sin(dir) * t;
          const d = dir + side * (Math.PI / 2 + (rand() - 0.5) * 0.5);
          const made = grow(x, z, d, local, { pieces: 2 + Math.floor(rand() * 3), len: [18, 32], wander: 0.45, gap: 21, maxTurn: 0.9, parentChain: r.chain });
          if (!made.length) continue;
          const total = made.reduce((sum, m) => sum + Math.hypot(m.x2 - m.x1, m.z2 - m.z1), 0);
          if (total < 16) {
            // Too stubby to be a street: drop it.
            for (const m of made) {
              roads.splice(roads.indexOf(m), 1);
              streets.splice(streets.indexOf(m), 1);
            }
            continue;
          }
          const last = made[made.length - 1];
          const ll = Math.hypot(last.x2 - last.x1, last.z2 - last.z1);
          culs.push({ x: last.x2, z: last.z2, ux: (last.x2 - last.x1) / ll, uz: (last.z2 - last.z1) / ll });
          out.push(...made);
        }
      }
    }
    return out;
  };
  const locals = branchFrom(collectors, 0);
  locals.push(...branchFrom(locals.filter(() => rand() < 0.5), 1));

  // --- Houses ------------------------------------------------------------------------
  // Lots line both sides of every suburb road (and the outer side of the
  // ring road), each house turned to face its street, set back behind a
  // front yard; cul-de-sac ends get a fan of lots round the turning circle.
  const houses = [];
  const trees = [];
  const lotGrid = new Map();
  const LOT_CELL = 16;
  const lotKey = (x, z) => `${Math.floor(x / LOT_CELL)},${Math.floor(z / LOT_CELL)}`;
  const lotFree = (x, z, r) => {
    const cx = Math.floor(x / LOT_CELL);
    const cz = Math.floor(z / LOT_CELL);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let k = cz - 1; k <= cz + 1; k++) {
        for (const o of lotGrid.get(`${i},${k}`) || []) if (Math.hypot(o.x - x, o.z - z) < (o.r + r) * 0.92) return false;
      }
    }
    return true;
  };
  const claim = (x, z, r) => {
    const key = lotKey(x, z);
    if (!lotGrid.has(key)) lotGrid.set(key, []);
    lotGrid.get(key).push({ x, z, r });
  };
  // Roads bucketed by area, so lots and trees only test the ones nearby.
  const ROAD_CELL = 32;
  let roadHash = null;
  const clearOfRoads = (x, z, r) => {
    if (!roadHash) {
      roadHash = new Map();
      for (const q of roads) {
        const pad = q.width / 2 + 8;
        for (let i = Math.floor((Math.min(q.x1, q.x2) - pad) / ROAD_CELL); i <= Math.floor((Math.max(q.x1, q.x2) + pad) / ROAD_CELL); i++) {
          for (let k = Math.floor((Math.min(q.z1, q.z2) - pad) / ROAD_CELL); k <= Math.floor((Math.max(q.z1, q.z2) + pad) / ROAD_CELL); k++) {
            const key = `${i},${k}`;
            if (!roadHash.has(key)) roadHash.set(key, []);
            roadHash.get(key).push(q);
          }
        }
      }
    }
    for (const q of roadHash.get(`${Math.floor(x / ROAD_CELL)},${Math.floor(z / ROAD_CELL)}`) || []) {
      if (distToSeg(x, z, q) < q.width / 2 + r) return false;
    }
    return true;
  };

  const tryHouse = (x, z, fx, fz, roadW) => {
    // (fx, fz): unit vector from the house towards its street.
    const apartment = rand() < 0.05 + urban * 0.32 && limit(x, z) < reach * (0.35 + urban * 0.15);
    const w = apartment ? 7 + rand() * 3 : 4.2 + rand() * 1.8;
    const d = apartment ? 5.5 + rand() * 2 : 3.6 + rand() * 1.3;
    const garage = apartment || rand() < 0.3 ? 0 : rand() < 0.5 ? -1 : 1;
    const lotW = w + (garage ? 3.2 : 0) + 2.2;
    const setback = 3.2 + rand() * 1.8;
    const lotD = d + setback + 5 + rand() * 4;
    // House centre: back from the road edge by sidewalk + front yard.
    const back = roadW / 2 + 1.4 + setback + d / 2;
    const hx = x - fx * back;
    const hz = z - fz * back;
    const r = Math.max(lotW, d + 4) / 2;
    if (outside(hx, hz) < HALF + 6 || wet(hx, hz, 6) || limit(hx, hz) > reach * 1.08) return false;
    if (!lotFree(hx, hz, r) || !clearOfRoads(hx, hz, d / 2 + 1.5)) return false;
    claim(hx, hz, r);
    const twoStorey = !apartment && rand() < 0.32;
    houses.push({
      x: hx,
      z: hz,
      heading: Math.atan2(fx, fz), // local +z faces the street
      w,
      d,
      h: apartment ? 4.5 + rand() * (3 + urban * 4) : twoStorey ? 3.3 + rand() * 0.5 : 1.9 + rand() * 0.5,
      kind: apartment ? 'apartment' : 'house',
      roof: apartment ? 'flat' : rand() < 0.3 ? 'hip' : 'gable',
      tone: rand(),
      roofTone: rand(),
      garage,
      setback,
      lotW,
      lotD,
      fence: !apartment && rand() < 0.55,
      pool: !apartment && rand() < 0.14,
      car: rand() < 0.5,
      lit: rand(),
      seed: rand(),
    });
    // A tree or two in the back garden, and now and then one out front.
    const bx = hx - fx * (d / 2 + 2.5);
    const bz = hz - fz * (d / 2 + 2.5);
    if (rand() < 0.75) trees.push({ x: bx + (rand() - 0.5) * lotW * 0.8, z: bz + (rand() - 0.5) * 2, s: 0.75 + rand() * 0.5 });
    if (rand() < 0.35) trees.push({ x: bx + (rand() - 0.5) * lotW * 0.8, z: bz - fz * 2, s: 0.7 + rand() * 0.5 });
    if (rand() < 0.4) {
      const sx = hx + fx * (d / 2 + setback * 0.6) + -fz * (lotW / 2 - 1);
      const sz = hz + fz * (d / 2 + setback * 0.6) + fx * (lotW / 2 - 1);
      trees.push({ x: sx, z: sz, s: 0.6 + rand() * 0.35 });
    }
    return true;
  };

  const ringSides = roads.filter((r) => r.ring).slice(0, 4);
  const farBankRoad = roads.filter((r) => r.ring)[4];
  const frontage = [
    ...locals,
    ...collectors,
    ...ringSides.filter((r, i) => {
      // Skip the side of the ring road the river runs along.
      const sideAx = i % 2 === 0 ? 'z' : 'x';
      const sideSg = i === 0 || i === 3 ? -1 : 1;
      return !(sideAx === axis && sideSg === sign);
    }),
    farBankRoad,
  ];
  for (const r of frontage) {
    const L = Math.hypot(r.x2 - r.x1, r.z2 - r.z1);
    const ux = (r.x2 - r.x1) / L;
    const uz = (r.z2 - r.z1) / L;
    for (const side of [-1, 1]) {
      // Normal pointing away from the road on this side; houses face back.
      const nx = -uz * side;
      const nz = ux * side;
      for (let t = 7 + rand() * 3; t < L - 6; t += 9 + rand() * 3) {
        const x = r.x1 + ux * t;
        const z = r.z1 + uz * t;
        if (r.ring && outside(x + nx * 10, z + nz * 10) < HALF) continue; // the city side
        tryHouse(x, z, -nx, -nz, r.width);
      }
    }
  }
  for (const c of culs) {
    // A turning circle, with lots fanned round its end.
    for (const ang of [-1.2, -0.45, 0.45, 1.2, 0]) {
      if (ang === 0 && rand() < 0.4) continue;
      const a = Math.atan2(c.uz, c.ux) + ang;
      const x = c.x + Math.cos(a) * 3.5;
      const z = c.z + Math.sin(a) * 3.5;
      tryHouse(x, z, -Math.cos(a), -Math.sin(a), 9);
    }
  }

  // --- Woods -----------------------------------------------------------------------------
  // Trees fill the ground between neighbourhoods, gathered into patches.
  const patch = (x, z) => {
    const cx = Math.floor(x / 45);
    const cz = Math.floor(z / 45);
    return mulberry32(hashString(`${cx},${cz}`) ^ 0x9e3779b9)();
  };
  const ext = reach * 1.25 + 20;
  const area = (spanX + ext * 2) * (spanZ + ext * 2) + Math.abs(far - edge) * (spanX + spanZ);
  const attempts = Math.min(60000, area / 14);
  const xs0 = minX - ext - (axis === 'x' && sign < 0 ? Math.abs(far - edge) : 0);
  const xs1 = maxX + ext + (axis === 'x' && sign > 0 ? Math.abs(far - edge) : 0);
  const zs0 = minZ - ext - (axis === 'z' && sign < 0 ? Math.abs(far - edge) : 0);
  const zs1 = maxZ + ext + (axis === 'z' && sign > 0 ? Math.abs(far - edge) : 0);
  for (let i = 0; i < attempts && trees.length < MAX_TREES; i++) {
    const x = xs0 + rand() * (xs1 - xs0);
    const z = zs0 + rand() * (zs1 - zs0);
    if (outside(x, z) < HALF + 5) continue;
    const { t, w } = riverT(x, z);
    if (t > -2 && t < w + 2) continue;
    const bank = t > -9 && t < w + 9;
    const p = patch(x, z);
    const keep = bank ? 0.55 : p > 0.42 ? (p - 0.42) * 1.6 : 0.04;
    if (rand() > keep) continue;
    if (!lotFree(x, z, 1.2) || !clearOfRoads(x, z, 2.2)) continue;
    trees.push({ x, z, s: 0.75 + rand() * 0.6 });
  }

    // A low-poly landscape starts beyond the developed land. Leave the river
  // corridor and the entire road/lot/woodland envelope level for accessibility.
  // The hills have their own seed so changing the landscape cannot move lots.
  let terrain = null;
  if (urban > 0) {
    const terrainRand = mulberry32(hashString(`${String(seed).toLowerCase()}:terrain`));
    const margin = 680 + urban * 320;
    const x0 = xs0 - margin, z0 = zs0 - margin;
    const nx = Math.min(240, Math.ceil((xs1 - xs0 + margin * 2) / 30));
    const nz = Math.min(240, Math.ceil((zs1 - zs0 + margin * 2) / 30));
    const stepX = (xs1 - xs0 + margin * 2) / nx;
    const stepZ = (zs1 - zs0 + margin * 2) / nz;
    const phase = Array.from({ length: 4 }, () => terrainRand() * Math.PI * 2);
    const smooth = (v) => { const t = Math.max(0, Math.min(1, v)); return t * t * (3 - 2 * t); };
    const elevations = [];
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const x = x0 + i * stepX, z = z0 + j * stepZ;
        const dist = Math.max(xs0 - x, x - xs1, zs0 - z, z - zs1, 0);
        const { t, w } = riverT(x, z);
        const bankDistance = Math.max(-t, t - w, 0);
        const foothill = smooth((dist - 20) / 160);
        const waterClearance = smooth((bankDistance - 55) / 120);
        const fade = 1 - smooth((dist - margin * 0.75) / (margin * 0.25));
        const rolling = 0.5 + 0.19 * Math.sin(x / 145 + z / 235 + phase[0])
          + 0.17 * Math.sin(x / 83 - z / 107 + phase[1])
          + 0.12 * Math.sin(x / 330 + z / 125 + phase[2]);
        const height = urban * foothill * waterClearance * fade * (22 + 150 * rolling ** 2);
        elevations.push(height - 0.08);
        // Cluster sparse woodland on the slopes, with the trunks seated at
        // their mesh vertices. Existing garden trees and lots stay level.
        if (height > 5 && trees.length < MAX_TREES + 1400 && patch(x, z) > 0.54 && terrainRand() < 0.62) {
          trees.push({ x, z, y: height - 0.08, s: 1.3 + terrainRand() * 0.8 });
        }
      }
    }
    terrain = { x0, z0, nx, nz, stepX, stepZ, elevations };
  }
  return { river, bridge, streets, houses, trees, culs, reach, terrain };
}

/** Shortest distance between two segments. */
function segDist(a, b) {
  if (segCross(a, b)) return 0;
  return Math.min(
    distToSeg(a.x1, a.z1, b),
    distToSeg(a.x2, a.z2, b),
    distToSeg(b.x1, b.z1, a),
    distToSeg(b.x2, b.z2, a)
  );
}

function segCross(a, b) {
  const d1 = orient(b.x1, b.z1, b.x2, b.z2, a.x1, a.z1);
  const d2 = orient(b.x1, b.z1, b.x2, b.z2, a.x2, a.z2);
  const d3 = orient(a.x1, a.z1, a.x2, a.z2, b.x1, b.z1);
  const d4 = orient(a.x1, a.z1, a.x2, a.z2, b.x2, b.z2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

const orient = (ax, az, bx, bz, cx, cz) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);

function distToSeg(px, pz, s) {
  const rx = s.x2 - s.x1;
  const rz = s.z2 - s.z1;
  const l2 = rx * rx + rz * rz || 1;
  const t = Math.min(1, Math.max(0, ((px - s.x1) * rx + (pz - s.z1) * rz) / l2));
  return Math.hypot(s.x1 + rx * t - px, s.z1 + rz * t - pz);
}

/** Connect large, vacant city parcels to existing streets with small residential
 * neighbourhoods. The remaining parcel strips keep their original park use.
 * Every new street has two existing road connections and stays inside the lot.
 */
export function planInfill(parks, streets, urban, seed) {
  const rand = mulberry32(hashString(`${String(seed).toLowerCase()}:infill`));
  const remaining = [], roads = [], houses = [], trees = [], blockers = [];
  const existing = streets.map(([x1, z1, x2, z2, opts]) => ({ x1, z1, x2, z2, ...opts }));
  const halfBand = 23;
  for (const p of parks) {
    if (!urban || p.level === 0 || p.width * p.depth < 5000 / urban || Math.min(p.width, p.depth) < 58) {
      remaining.push(p);
      continue;
    }
    // Find two streets on opposite sides of the parcel whose frontages overlap.
    let best = null;
    for (const alongX of [true, false]) {
      const a0 = alongX ? p.x : p.y;
      const a1 = a0 + (alongX ? p.width : p.depth);
      const c0 = alongX ? p.y : p.x;
      const c1 = c0 + (alongX ? p.depth : p.width);
      const parallel = streets.map(([x1, z1, x2, z2, opts]) => ({
        a: alongX ? x1 : z1,
        end: alongX ? x2 : z2,
        lo: Math.min(alongX ? z1 : x1, alongX ? z2 : x2),
        hi: Math.max(alongX ? z1 : x1, alongX ? z2 : x2),
        width: opts.width,
      })).filter(r => Math.abs(r.a - r.end) < 0.01);
      const left = parallel.filter(r => r.a <= a0 && a0 - r.a <= r.width / 2 + 4);
      const right = parallel.filter(r => r.a >= a1 && r.a - a1 <= r.width / 2 + 4);
      for (const l of left) {
        for (const r of right) {
          const lo = Math.max(c0 + halfBand + 6, l.lo + 8, r.lo + 8);
          const hi = Math.min(c1 - halfBand - 6, l.hi - 8, r.hi - 8);
          if (hi < lo) continue;
          const count = Math.max(1, Math.min(4, Math.floor((hi - lo + 2 * halfBand) / 80)));
          const score = (a1 - a0) * count;
          if (!best || score > best.score) best = { alongX, a0, a1, c0, c1, l, r, lo, hi, count, score };
        }
      }
    }
    if (!best) {
      remaining.push(p);
      continue;
    }
    const { alongX, a0, a1, c0, c1, l, r, lo, hi, count } = best;
    const point = (a, c) => alongX ? [a, c] : [c, a];
    const parkStrip = (from, to) => {
      if (to - from < 1) return;
      remaining.push(alongX ? { ...p, x: a0, y: from, width: a1 - a0, depth: to - from }
        : { ...p, x: from, y: a0, width: to - from, depth: a1 - a0 });
    };
    let from = c0;
    for (let i = 0; i < count; i++) {
      const c = count === 1 ? (lo + hi) / 2 : lo + (hi - lo) * i / (count - 1);
      if (c - halfBand < from) continue;
      parkStrip(from, c - halfBand);
      from = c + halfBand;
      const [x1, z1] = point(l.a, c), [x2, z2] = point(r.a, c);
      roads.push({ x1, z1, x2, z2, width: 7.2, kind: 'local', lamps: 24, dashes: false, reach: 0 });
      for (const side of [-1, 1]) {
        for (let a = a0 + 10; a < a1 - 10; a += 12) {
          const apartment = rand() < 0.65;
          const w = apartment ? 7 + rand() * 1.6 : 5 + rand();
          const d = 5 + rand() * 1.7;
          const setback = 3.5 + rand();
          const [x, z] = point(a, c + side * (3.6 + 1.4 + setback + d / 2));
          const [tx, tz] = point(a, c + side * 19);
          // A pre-existing access road can cross the parcel. Leave its frontage clear.
          if (existing.some(r => distToSeg(x, z, r) < r.width / 2 + Math.max(w, d) / 2 + 2)) continue;
          const lotW = w + 2.8, lotD = d + setback + 5;
          const [lx, lz] = point(a, c + side * (5 + lotD / 2));
          const width = alongX ? lotW : lotD;
          const depth = alongX ? lotD : lotW;
          blockers.push({ x: lx - width / 2, y: lz - depth / 2, width, depth });
          houses.push({ x, z, w, d, setback, heading: alongX ? (side < 0 ? 0 : Math.PI) : -side * Math.PI / 2,
            h: apartment ? 5 + rand() * 4 : 3.2 + rand(), kind: apartment ? 'apartment' : 'house',
            roof: apartment ? 'flat' : 'gable', tone: rand(), roofTone: rand(), garage: 0,
            lotW, lotD, fence: !apartment, pool: false, car: rand() < 0.4, lit: rand(), seed: rand() });
          if (rand() < 0.8) trees.push({ x: tx, z: tz, s: 0.8 + rand() * 0.35 });
        }
      }
    }
    parkStrip(from, c1);
  }
  return { parks: remaining, streets: roads, houses, trees, blockers };
}