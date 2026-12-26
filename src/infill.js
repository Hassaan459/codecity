import { mulberry32, hashString } from './utils.js';
import { LOCAL_ROAD } from './road-profile.js';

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
      roads.push({ x1, z1, x2, z2, ...LOCAL_ROAD, lamps: 24, reach: 0 });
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