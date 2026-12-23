// src/roads.js
//
// Turns loose street segments (from layout.js and outskirts.js) into one road
// network: nodes where streets meet, edges between them. Traffic drives on it,
// turning at the nodes, and scene.js paints crossings and signals there.
//
// Streets planned separately don't always meet exactly, so a street whose end
// stops short of another road is extended until it reaches it (within a
// limit), making a proper T-junction instead of a dead end; never across a
// park or parking lot, though: there the street ends at the lot.

const EPS = 0.05;
const CELL = 48;

/**
 * @param {Array<{x1:number, z1:number, x2:number, z2:number, width:number, kind:string,
 *   elev?:number, dashes?:boolean, lamps?:number, cars?:boolean, reach?:number}>} input
 *   reach: how far a loose end may be extended to meet another road.
 * @param {{blockers?: Array<{x:number, y:number, width:number, depth:number}>, connectedOnly?: boolean}} [options]
 *   blockers: lots (layout coordinates, y = world z) no extension may cross.
 *   connectedOnly: keep isolated passages separate from the vehicle network.
 * @returns {{
 *   nodes: Array<{x:number, z:number, edges:number[], width:number}>,
 *   edges: Array<{a:number, b:number, x1:number, z1:number, x2:number, z2:number,
 *     len:number, dx:number, dz:number, width:number, kind:string, elev:number,
 *     dashes:boolean, lamps:number, cars:boolean, lanes:number}>
 * }}
 *   dx/dz is the unit direction from a to b. A node's width is the widest
 *   road meeting there. lanes: per direction (see laneOffsets).
 */
export function buildRoadGraph(input, { blockers = [], connectedOnly = false } = {}) {
  const segs = input
    .map((s) => ({ ...s }))
    .filter((s) => Math.hypot(s.x2 - s.x1, s.z2 - s.z1) > 0.5);

  // --- Spatial hash over segment bounding boxes --------------------------------
  const grid = new Map();
  const cellsOf = (s, pad = 0) => {
    const out = [];
    const x0 = Math.floor((Math.min(s.x1, s.x2) - pad) / CELL);
    const x1 = Math.floor((Math.max(s.x1, s.x2) + pad) / CELL);
    const z0 = Math.floor((Math.min(s.z1, s.z2) - pad) / CELL);
    const z1 = Math.floor((Math.max(s.z1, s.z2) + pad) / CELL);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) out.push(`${x},${z}`);
    return out;
  };
  const index = () => {
    grid.clear();
    segs.forEach((s, i) => {
      for (const key of cellsOf(s)) {
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(i);
      }
    });
  };
  const near = (s, pad) => {
    const found = new Set();
    for (const key of cellsOf(s, pad)) for (const i of grid.get(key) || []) found.add(i);
    return found;
  };

  // --- Extend loose ends to the nearest road ahead ---------------------------
  index();
  const touches = (px, pz, skip) => {
    const probe = { x1: px, z1: pz, x2: px, z2: pz };
    for (const j of near(probe, 1)) {
      if (j === skip) continue;
      if (distToSeg(px, pz, segs[j]) < 0.6) return true;
    }
    return false;
  };
  segs.forEach((s, i) => {
    const reach = s.reach ?? 0;
    if (!reach || s.elev) return;
    for (const end of [0, 1]) {
      const px = end ? s.x2 : s.x1;
      const pz = end ? s.z2 : s.z1;
      if (touches(px, pz, i)) continue;
      const len = Math.hypot(s.x2 - s.x1, s.z2 - s.z1);
      const ux = ((end ? 1 : -1) * (s.x2 - s.x1)) / len;
      const uz = ((end ? 1 : -1) * (s.z2 - s.z1)) / len;
      const ray = { x1: px, z1: pz, x2: px + ux * reach, z2: pz + uz * reach };
      let best = Infinity;
      for (const j of near(ray, 0)) {
        if (j === i || segs[j].elev) continue;
        const t = intersect(ray, segs[j]);
        if (t && t.t > 0.001 && t.t * reach < best) best = t.t * reach;
      }
      if (best < Infinity && !blockers.some((b) => crossesLot(px, pz, px + ux * best, pz + uz * best, b))) {
        if (end) {
          s.x2 = px + ux * best;
          s.z2 = pz + uz * best;
        } else {
          s.x1 = px + ux * best;
          s.z1 = pz + uz * best;
        }
      }
    }
  });

  // --- Split every segment where others cross or touch it -------------------
  index();
  const splits = segs.map(() => [0, 1]);
  segs.forEach((s, i) => {
    for (const j of near(s, 0.5)) {
      if (j <= i) continue;
      const o = segs[j];
      if (!!s.elev !== !!o.elev) {
        // A bridge only meets the roads at its two ends.
        addEndTouches(s, o, splits[i], splits[j]);
        continue;
      }
      const hit = intersect(s, o);
      if (hit) {
        splits[i].push(hit.t);
        splits[j].push(hit.u);
      } else {
        addEndTouches(s, o, splits[i], splits[j]);
      }
    }
  });

  // --- Nodes and edges ------------------------------------------------------------
  const nodes = [];
  const nodeKey = new Map();
  const nodeAt = (x, z) => {
    // Intersection parameters are rounded before splitting long segments.
    // Search the surrounding cells as well: two coincident ends on either
    // side of a cell boundary must still share one junction.
    const ix = Math.floor(x * 2), iz = Math.floor(z * 2);
    let closest = -1;
    let distance = 0.31;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const id of nodeKey.get(`${ix + dx},${iz + dz}`) || []) {
          const node = nodes[id];
          const d = Math.hypot(node.x - x, node.z - z);
          if (d < distance) {
            distance = d;
            closest = id;
          }
        }
      }
    }
    if (closest >= 0) return closest;
    const id = nodes.length;
    nodes.push({ x, z, edges: [], width: 0 });
    const key = `${ix},${iz}`;
    if (!nodeKey.has(key)) nodeKey.set(key, []);
    nodeKey.get(key).push(id);
    return id;
  };

  const edges = [];
  const edgeKey = new Map();
  segs.forEach((s, i) => {
    const ts = [...new Set(splits[i].map((t) => Math.round(t * 1e5) / 1e5))].sort((a, b) => a - b);
    for (let k = 0; k < ts.length - 1; k++) {
      const xa = s.x1 + (s.x2 - s.x1) * ts[k];
      const za = s.z1 + (s.z2 - s.z1) * ts[k];
      const xb = s.x1 + (s.x2 - s.x1) * ts[k + 1];
      const zb = s.z1 + (s.z2 - s.z1) * ts[k + 1];
      const len = Math.hypot(xb - xa, zb - za);
      if (len < 0.5) continue;
      const a = nodeAt(xa, za);
      const b = nodeAt(xb, zb);
      if (a === b) continue;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      const existing = edgeKey.get(key);
      if (existing !== undefined) {
        // Two streets on the same stretch: it is the wider one.
        const e = edges[existing];
        if (s.width > e.width) {
          Object.assign(e, { width: s.width, kind: s.kind, dashes: s.dashes ?? true, lamps: s.lamps ?? 15, lanes: lanesFor(s.width) });
        }
        continue;
      }
      const na = nodes[a];
      const nb = nodes[b];
      const L = Math.hypot(nb.x - na.x, nb.z - na.z);
      edgeKey.set(key, edges.length);
      edges.push({
        a,
        b,
        x1: na.x,
        z1: na.z,
        x2: nb.x,
        z2: nb.z,
        len: L,
        dx: (nb.x - na.x) / L,
        dz: (nb.z - na.z) / L,
        width: s.width,
        kind: s.kind,
        elev: s.elev || 0,
        dashes: s.dashes ?? true,
        lamps: s.lamps ?? 15,
        cars: s.cars ?? true,
        lanes: lanesFor(s.width),
      });
    }
  });
  edges.forEach((e, i) => {
    nodes[e.a].edges.push(i);
    nodes[e.b].edges.push(i);
    nodes[e.a].width = Math.max(nodes[e.a].width, e.width);
    nodes[e.b].width = Math.max(nodes[e.b].width, e.width);
  });
  if (!connectedOnly || !nodes.length) return { nodes, edges, walkways: [] };

  // An enclosed access lane can be trapped between neighbouring plots with
  // no safe route to the street grid. Keep it as a pedestrian passage, so no
  // vehicles or road markings spawn on disconnected pieces of asphalt.
  const visited = new Set();
  let largest = [];
  for (let i = 0; i < nodes.length; i++) {
    if (visited.has(i)) continue;
    const component = [i];
    visited.add(i);
    for (const ni of component) {
      for (const ei of nodes[ni].edges) {
        const e = edges[ei];
        const next = e.a === ni ? e.b : e.a;
        if (!visited.has(next)) {
          visited.add(next);
          component.push(next);
        }
      }
    }
    if (component.length > largest.length) largest = component;
  }
  if (largest.length === nodes.length) return { nodes, edges, walkways: [] };
  const ids = new Map(largest.map((id, i) => [id, i]));
  const connected = largest.map(id => ({ ...nodes[id], edges: [] }));
  const roads = [];
  const walkways = [];
  for (const e of edges) {
    if (!ids.has(e.a)) {
      walkways.push(e);
      continue;
    }
    const a = ids.get(e.a), b = ids.get(e.b);
    connected[a].edges.push(roads.length);
    connected[b].edges.push(roads.length);
    roads.push({ ...e, a, b });
  }
  return { nodes: connected, edges: roads, walkways };
}

// Roads this wide or wider carry two lanes each way.
const TWO_LANE_WIDTH = 14.5;
const lanesFor = (width) => (width >= TWO_LANE_WIDTH ? 2 : 1);

/**
 * Distances from the centre line to the middle of each lane on one side of
 * an edge, inner lane first. Traffic drives on them and scene.js paints the
 * lines between them, so both agree.
 */
export function laneOffsets(edge) {
  if (edge.lanes === 2) return [edge.width * 0.104, edge.width * 0.285];
  return [Math.min(1.65, Math.max(1.12, edge.width * 0.145))];
}

/** Whether the segment a-b passes through lot b (shrunk a little). */
function crossesLot(ax, az, bx, bz, lot) {
  const m = 0.5;
  const x0 = lot.x + m;
  const x1 = lot.x + lot.width - m;
  const z0 = lot.y + m;
  const z1 = lot.y + lot.depth - m;
  if (x1 <= x0 || z1 <= z0) return false;
  // Clip the segment against the box (Liang-Barsky).
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  for (const [p, q] of [
    [-dx, ax - x0],
    [dx, x1 - ax],
    [-dz, az - z0],
    [dz, z1 - az],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** Where s (p + t r) meets o (q + u s), both within their lengths. */
function intersect(s, o) {
  const rx = s.x2 - s.x1;
  const rz = s.z2 - s.z1;
  const sx = o.x2 - o.x1;
  const sz = o.z2 - o.z1;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const qx = o.x1 - s.x1;
  const qz = o.z1 - s.z1;
  const t = (qx * sz - qz * sx) / den;
  const u = (qx * rz - qz * rx) / den;
  const et = EPS / Math.hypot(rx, rz);
  const eu = EPS / Math.hypot(sx, sz);
  if (t < -et || t > 1 + et || u < -eu || u > 1 + eu) return null;
  return { t: clamp01(t), u: clamp01(u) };
}

/** Records where either segment's end lies on the other (parallel overlaps, T's). */
function addEndTouches(s, o, sSplits, oSplits) {
  for (const [px, pz] of [
    [o.x1, o.z1],
    [o.x2, o.z2],
  ]) {
    const t = projectOn(px, pz, s);
    if (t !== null) sSplits.push(t);
  }
  for (const [px, pz] of [
    [s.x1, s.z1],
    [s.x2, s.z2],
  ]) {
    const t = projectOn(px, pz, o);
    if (t !== null) oSplits.push(t);
  }
}

function projectOn(px, pz, s) {
  const rx = s.x2 - s.x1;
  const rz = s.z2 - s.z1;
  const l2 = rx * rx + rz * rz;
  const t = ((px - s.x1) * rx + (pz - s.z1) * rz) / l2;
  if (t < -1e-6 || t > 1 + 1e-6) return null;
  const cx = s.x1 + rx * t - px;
  const cz = s.z1 + rz * t - pz;
  return cx * cx + cz * cz < 0.3 * 0.3 ? clamp01(t) : null;
}

function distToSeg(px, pz, s) {
  const rx = s.x2 - s.x1;
  const rz = s.z2 - s.z1;
  const l2 = rx * rx + rz * rz || 1;
  const t = clamp01(((px - s.x1) * rx + (pz - s.z1) * rz) / l2);
  return Math.hypot(s.x1 + rx * t - px, s.z1 + rz * t - pz);
}

const clamp01 = (t) => Math.min(1, Math.max(0, t));
