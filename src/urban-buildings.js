// Urban building placement is a separate pass over the established street plan.
// It uses repository files only, including when reclaiming leftover shelf lots.
import { hashString } from './utils.js';
import { buildRoadGraph } from './roads.js';
import { planInfill } from './infill.js';

const area = r => r.width * r.depth;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mix = (a, b, t) => a + (b - a) * t;
const center = r => ({ x: r.x + r.width / 2, y: r.y + r.depth / 2 });
const intersects = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.depth && a.y + a.depth > b.y;
const inset = (r, m) => ({ x: r.x + m, y: r.y + m, width: r.width - 2 * m, depth: r.depth - 2 * m });

// Compact the upper tail, while bringing ordinary files closer to the heights
// of the small reference towns. This function is strictly monotonic in height.
function urbanHeight(height, median, strength) {
  const targetMedian = Math.max(median, 14.5 + clamp((median - 8) / 4, 0, 1) * 2);
  const target = 1.4 + (targetMedian - 1.4) * Math.log1p((height - 1.4) / 7.5) / Math.log1p((Math.max(7.5, median) - 1.4) / 7.5);
  return mix(height, target, strength);
}

// Split a rectangle around an obstacle, retaining only disjoint rectangles.
function subtract(rect, obstacle) {
  if (!intersects(rect, obstacle)) return [rect];
  const x0 = Math.max(rect.x, obstacle.x), x1 = Math.min(rect.x + rect.width, obstacle.x + obstacle.width);
  const y0 = Math.max(rect.y, obstacle.y), y1 = Math.min(rect.y + rect.depth, obstacle.y + obstacle.depth);
  return [
    { x: rect.x, y: rect.y, width: x0 - rect.x, depth: rect.depth },
    { x: x1, y: rect.y, width: rect.x + rect.width - x1, depth: rect.depth },
    { x: x0, y: rect.y, width: x1 - x0, depth: y0 - rect.y },
    { x: x0, y: y1, width: x1 - x0, depth: rect.y + rect.depth - y1 },
  ].filter(r => r.width > 0.1 && r.depth > 0.1);
}

function roadClearance(e) {
  const pad = e.width / 2 + 1.7;
  return { x: Math.min(e.x1, e.x2) - pad, y: Math.min(e.z1, e.z2) - pad,
    width: Math.abs(e.x2 - e.x1) + 2 * pad, depth: Math.abs(e.z2 - e.z1) + 2 * pad };
}

function frontage(rect, road) {
  const x = Math.max(0, Math.min(rect.x + rect.width, road.x + road.width) - Math.max(rect.x, road.x));
  const y = Math.max(0, Math.min(rect.y + rect.depth, road.y + road.depth) - Math.max(rect.y, road.y));
  const gx = Math.max(0, rect.x - road.x - road.width, road.x - rect.x - rect.width);
  const gy = Math.max(0, rect.y - road.y - road.depth, road.y - rect.y - rect.depth);
  return (x >= 5 && gy <= 10) || (y >= 5 && gx <= 10);
}

function reclaimParcel(pocket, roads, strength, minArea) {
  // Keep a green margin and reserve a genuine garden at the far end of a
  // former oversized shelf hole. Only parcels with existing road access qualify.
  const usable = inset(pocket, 1.6);
  if (usable.width < 9 || usable.depth < 9) return [];
  const nearby = roads.filter(r => intersects(inset(pocket, -10), r));
  let clear = [usable];
  for (const road of nearby) {
    clear = clear.flatMap(r => subtract(r, road)).filter(r => r.width >= 9 && r.depth >= 9);
    if (!clear.length) return [];
  }
  clear.sort((a, b) => area(b) - area(a));
  const developed = [];
  for (const r of clear) {
    const share = mix(0.48, area(r) < minArea * 2 ? 1 : 0.88, strength);
    const w = r.width >= r.depth ? r.width * share : r.width;
    const d = r.width < r.depth ? r.depth * share : r.depth;
    const ends = [{ x: r.x, y: r.y, width: w, depth: d },
      { x: r.x + r.width - w, y: r.y + r.depth - d, width: w, depth: d }];
    for (const end of ends) {
      if (end.width >= 9 && end.depth >= 9 && area(end) >= minArea && nearby.some(road => frontage(end, road))) {
        // Long parcels become several blocks separated by pedestrian passages.
        // Keep only plots with direct frontage, leaving deeper ground open.
        const columns = Math.ceil(end.width / 65), rows = Math.ceil(end.depth / 38);
        const gap = 3.2;
        const w = (end.width - (columns - 1) * gap) / columns;
        const d = (end.depth - (rows - 1) * gap) / rows;
        for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
          const plot = { x: end.x + col * (w + gap), y: end.y + row * (d + gap), width: w, depth: d };
          if (w >= 9 && d >= 9 && area(plot) >= minArea && nearby.some(road => frontage(plot, road))) developed.push(plot);
        }
        break;
      }
    }
  }
  return developed;
}

// A fair integer apportionment: no originally populated block loses its last
// file, and extra plots draw their inhabitants from the same folder district.
function apportion(groups, count, meanArea, strength) {
  const weights = groups.map(g => g.original.length
    ? mix(g.original.length, area(g.rect) / meanArea, strength * 0.55)
    : area(g.rect) / meanArea * strength);
  const residual = weights.map(w => Math.max(0.01, w - 1));
  const total = residual.reduce((s, w) => s + w, 0);
  const remaining = count - groups.length;
  const fractions = residual.map(w => remaining * w / total);
  const targets = fractions.map(f => 1 + Math.floor(f));
  let spare = count - targets.reduce((s, n) => s + n, 0);
  const rank = fractions.map((f, i) => ({ i, fraction: f - Math.floor(f) })).sort((a, b) => b.fraction - a.fraction);
  for (const item of rank) {
    if (!spare) break;
    targets[item.i]++;
    spare--;
  }
  return targets;
}

function repackBlock(group, buildings, parcels) {
  const r = group.rect;
  const ids = group.ids;
  const n = ids.length;
  if (!n) return;
  // Choose actual rows from the block aspect, then divide each row's frontage
  // by building mass. Taller buildings receive a broader podium, not a thin shaft.
  let rows = 1, best = Infinity;
  for (let k = 1; k <= Math.min(n, Math.ceil(Math.sqrt(n * r.depth / r.width)) + 3); k++) {
    const w = r.width / Math.ceil(n / k), d = r.depth / k;
    const score = Math.abs(Math.log(w / d)) + Math.max(0, 4 - Math.min(w, d)) * 0.8 + Math.max(0, k - 3) * 0.04;
    if (score < best) { best = score; rows = k; }
  }
  const sorted = [...ids].sort((a, b) => buildings[a].y - buildings[b].y || buildings[a].x - buildings[b].x || a - b);
  const rowIds = [];
  let offset = 0;
  for (let row = 0; row < rows; row++) {
    const count = Math.floor(n / rows) + (row < n % rows ? 1 : 0);
    rowIds.push(sorted.slice(offset, offset + count).sort((a, b) => buildings[a].x - buildings[b].x || a - b));
    offset += count;
  }
  const weight = id => clamp(Math.sqrt(buildings[id].height / 17), 0.72, 1.35);
  const rowWeights = rowIds.map(row => row.reduce((s, id) => s + weight(id), 0) / row.length);
  const depthWeight = rowWeights.reduce((s, w) => s + w, 0);
  let z = r.y;
  for (let row = 0; row < rows; row++) {
    const rowDepth = r.depth * rowWeights[row] / depthWeight;
    const frontageWeight = rowIds[row].reduce((s, id) => s + weight(id), 0);
    let x = r.x;
    for (const id of rowIds[row]) {
      const b = buildings[id];
      const lotWidth = r.width * weight(id) / frontageWeight;
      const front = rows === 1 ? parcels[id].front || -1 : row === 0 ? -1 : row === rows - 1 ? 1 : 0;
      const tone = (hashString(b.path) >>> 0) % 100 / 100;
      const lateral = 0.38 + tone * 0.045;
      const frontMargin = front ? 0.38 + tone * 0.16 : 0.42;
      const backMargin = front ? 0.42 + (1 - tone) * 0.1 : 0.42;
      const maxWidth = Math.max(0.3, lotWidth - lateral * 2);
      const maxDepth = Math.max(0.3, rowDepth - frontMargin - backMargin);
      const span = Math.max(12, b.height * 0.7 + 8);
      const w = Math.min(maxWidth, maxDepth * 2.25, span);
      const d = Math.min(maxDepth, maxWidth * 2.25, span);
      b.width = w;
      b.depth = d;
      b.x = x + (lotWidth - w) / 2;
      b.y = front < 0 ? z + frontMargin : front > 0 ? z + rowDepth - frontMargin - d : z + (rowDepth - d) / 2;
      b.front = front;
      x += lotWidth;
    }
    z += rowDepth;
  }
}

function refineExistingLot(b, p, strength) {
  const width = Math.max(b.width, p.cw - 0.9), depth = Math.max(b.depth, p.cd - 1.1);
  b.width = mix(b.width, width, strength);
  b.depth = mix(b.depth, depth, strength);
  b.x = mix(b.x, p.cx + (p.cw - width) / 2, strength);
  b.y = mix(b.y, p.front < 0 ? p.cz + 0.48 : p.front > 0 ? p.cz + p.cd - depth - 0.48 : p.cz + (p.cd - depth) / 2, strength);
}

export function refineUrbanBuildings(layout, parcels, strength, seed, unassigned) {
  if (!strength) return;
  const { buildings, districts, cityBlocks, parks, pockets, streets } = layout;
  // The original infill and graph blockers are retained, so new urban blocks
  // cannot alter the existing vehicle routes or decorative residential plan.
  const infill = planInfill([...parks, ...pockets], streets, strength, seed);
  const originalBlocks = cityBlocks.slice();
  const publicParks = infill.parks.filter(p => p.level == null);
  const graph = buildRoadGraph([...streets.map(([x1, z1, x2, z2, o]) => ({ x1, z1, x2, z2, ...o, reach: o.reach ?? (o.kind === 'arterial' ? 8 : 90) })), ...infill.streets],
    { blockers: [...publicParks, ...originalBlocks, ...infill.blockers], connectedOnly: false });
  const clearances = graph.edges.map(roadClearance);
  const groups = districts.map(() => []);
  const byBlock = new Map();
  const heights = buildings.map(b => b.height).sort((a,b) => a-b);
  const median = Math.max(2, heights[Math.floor(heights.length / 2)]);
  parcels.forEach((parcel, id) => {
    let group = byBlock.get(parcel.block);
    if (!group) {
      group = { rect: originalBlocks[parcel.block], block: parcel.block, original: [], ids: [] };
      byBlock.set(parcel.block, group);
      groups[buildings[id].district].push(group);
    }
    group.original.push(id);
    buildings[id].height = urbanHeight(buildings[id].height, median, strength);
  });
  const available = new Set(infill.parks);
  const replacements = new Map();
  const repacked = new Set();
  for (let districtIndex = 0; districtIndex < districts.length; districtIndex++) {
    const district = districts[districtIndex], groupList = groups[districtIndex];
    const total = groupList.reduce((s, g) => s + g.original.length, 0);
    if (!total) continue;
    const meanArea = groupList.reduce((s, g) => s + area(g.rect), 0) / total;
    const minArea = Math.max(180, meanArea * 3 / Math.max(strength, 0.05));
    const shelfLots = pockets.filter(p => p.level > 0 && available.has(p) && area(p) >= minArea &&
      p.x >= district.x - 0.05 && p.y >= district.y - 0.05 && p.x + p.width <= district.x + district.width + 0.05 && p.y + p.depth <= district.y + district.depth + 0.05)
      .sort((a, b) => area(b) - area(a));
    // The column packing also leaves land beside narrower districts. These
    // parcels were never designated as parks or residential land.
    const sideLots = unassigned.filter(p => p.district === districtIndex && area(p) >= minArea).sort((a, b) => area(b) - area(a));
    const possible = [...shelfLots, ...sideLots];
    let sideArea = 0;
    const sideLimit = meanArea * total * strength * 0.85;
    for (const p of possible) {
      if (groupList.length >= total) break;
      let remaining = [p];
      const side = p.district != null;
      for (const rect of reclaimParcel(p, clearances, strength, minArea)) {
        if (groupList.length >= total) break;
        if (cityBlocks.some(b => intersects(inset(rect, -1.25), b))) continue;
        if (side && sideArea + area(rect) > sideLimit) continue;
        if (side) {
          sideArea += area(rect);
          const x = Math.min(district.x, rect.x), y = Math.min(district.y, rect.y);
          district.width = Math.max(district.x + district.width, rect.x + rect.width) - x;
          district.depth = Math.max(district.y + district.depth, rect.y + rect.depth) - y;
          district.x = x;
          district.y = y;
        }
        const group = { rect, block: cityBlocks.length, original: [], ids: [] };
        groupList.push(group);
        cityBlocks.push(rect);
        remaining = remaining.flatMap(r => subtract(r, inset(rect, -1.25)));
      }
      // Preserve unused land as gardens, including room for perimeter sidewalks.
      if (!side && (remaining.length !== 1 || remaining[0] !== p)) {
        replacements.set(p, remaining.map(r => ({ ...p, ...r })));
        available.delete(p);
      }
    }
    const targets = apportion(groupList, total, meanArea, strength);
    const free = [];
    for (let i = 0; i < groupList.length; i++) {
      const g = groupList[i];
      const ordered = [...g.original].sort((a, b) => buildings[b].height - buildings[a].height || a - b);
      g.ids = ordered.slice(0, targets[i]);
      free.push(...ordered.slice(targets[i]));
    }
    for (let i = 0; i < groupList.length; i++) {
      const g = groupList[i], c = center(g.rect);
      while (g.ids.length < targets[i]) {
        let nearest = 0, distance = Infinity;
        for (let j = 0; j < free.length; j++) {
          const b = buildings[free[j]];
          const dist = (b.x + b.width / 2 - c.x) ** 2 + (b.y + b.depth / 2 - c.y) ** 2;
          if (dist < distance) { distance = dist; nearest = j; }
        }
        g.ids.push(free.splice(nearest, 1)[0]);
      }
      const changed = g.ids.length !== g.original.length || g.ids.some(id => parcels[id].block !== g.block);
      const sample = (hashString(`${seed}:block:${g.block}`) >>> 0) / 4294967296;
      if (changed || sample < strength) {
        repackBlock(g, buildings, parcels);
        repacked.add(g.block);
      } else for (const id of g.ids) refineExistingLot(buildings[id], parcels[id], strength);
    }
  }
  // Repacking occupied blocks consumes their incidental single-lot gaps. Keep
  // whole planned squares, and gardens in blocks that were only enlarged in place.
  const keptPockets = p => {
    if (replacements.has(p)) return replacements.get(p);
    if (p.level === 0 && !p.square && originalBlocks.some((b, i) => repacked.has(i) && p.x >= b.x - 0.01 && p.y >= b.y - 0.01 && p.x + p.width <= b.x + b.width + 0.01 && p.y + p.depth <= b.y + b.depth + 0.01)) return [];
    return [p];
  };
  layout.pockets = pockets.flatMap(keptPockets);
  layout.infill = { ...infill, parks: infill.parks.flatMap(keptPockets) };
  layout.roadBlocks = originalBlocks;
  for (const district of districts) district.maxHeight = 0;
  for (const b of buildings) districts[b.district].maxHeight = Math.max(districts[b.district].maxHeight, b.height);
  layout.bounds.maxHeight = districts.reduce((max, d) => Math.max(max, d.maxHeight), 0);
}