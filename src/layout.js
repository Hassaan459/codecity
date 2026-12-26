// src/layout.js
//
// Turns a flat GitHub tree into pure layout data for the city. No rendering
// happens here.
//
//   Districts      One per top-level folder (single-child folder chains
//                  collapse, e.g. "src/main/java"), plus one for root files.
//   Neighbourhoods Inside a district, real subfolders become their own blocks
//                  separated by narrow inner streets, up to MAX_BLOCK_DEPTH.
//   Downtown       A seeded point (per repo) that can sit in a corner, on an
//                  edge, in the middle or anywhere between. The heaviest
//                  districts are placed nearest it and rows lean towards it.
//   Skyline        Towers gather around a few seeded hot spots: the downtown
//                  core, some secondary centres, and a cluster or two inside
//                  each neighbourhood, with heights mixed around them rather
//                  than falling off in a smooth staircase.
//   Parks          Leftover lots become parks instead of empty asphalt.
//
// Everything random comes from a PRNG seeded by the repo name, so a repo
// always produces the same city.

import { getLanguage, mulberry32, hashString } from './utils.js';
import { planArchitecture } from './architecture.js';
import { refineUrbanBuildings } from './urban-buildings.js';

// --- Tunable constants -------------------------------------------------------

// Building height = HEIGHT_SCALE * log(size + 1) ^ HEIGHT_CURVE, never lower
// than MIN_HEIGHT. The curve (> 1) stretches the range: small files stay
// low-rise, typical files become mid-rise, and only big ones tower.
export const HEIGHT_SCALE = 0.9;
export const HEIGHT_CURVE = 1.38;
export const MIN_HEIGHT = 1.4;

// Footprint grows (modestly) with file size between these bounds.
export const MIN_BUILDING_SIZE = 2.4;
export const MAX_BUILDING_SIZE = 7.5;
export const FOOTPRINT_SCALE = 0.75;

// Space between neighbouring buildings.
export const BUILDING_GAP = 0.5;

// The street hierarchy. Widths are kerb line to kerb line plus the pavement
// strip the plots bring (scene.js), and every kind is dressed differently:
//   arterial  ring road and the main cross-town roads: two lanes each way,
//             double centre line, traffic lights where they meet main roads
//   avenue    between districts and now and then inside one: a lane each
//             way, dashed centre line, parking both sides
//   local     inside neighbourhoods: narrow, unmarked, no curbside parking
const LOCAL_STREET = 7.2;
const AVENUE_WIDTH = 11;
export const ARTERIAL_WIDTH = 15.5;
const LOCAL_OPTS = { width: LOCAL_STREET, lamps: 22, dashes: false, kind: 'local' };
const AVENUE_OPTS = { width: AVENUE_WIDTH, lamps: 15, dashes: true, kind: 'avenue' };
const ARTERIAL_OPTS = { width: ARTERIAL_WIDTH, lamps: 14, dashes: true, kind: 'arterial' };

// The ring road round the city is an arterial; outskirts.js and scene.js
// measure from it.
export const DISTRICT_GAP = ARTERIAL_WIDTH;
// Districts side by side or stacked in a column are parted by avenues; rows
// of districts by avenues, or by arterials where the city is big enough.
const COLUMN_GAP = AVENUE_WIDTH;
// Cross-town arterials keep at least this far from each other and the ring.
const ARTERIAL_SPACING = 150;

// Street width between neighbourhoods, by nesting level. In a district's
// top level, a street between two rows of neighbourhoods is an avenue
// where it stands at least AVENUE_SPACING from the last one, and in a
// district big enough to be a town of its own, an arterial now and then.
const BLOCK_GAPS = [LOCAL_STREET, LOCAL_STREET];
const AVENUE_SPACING = 100;
const INNER_ARTERIAL_SPACING = 260;
const MAX_BLOCK_DEPTH = 2;
// Smaller subfolders merge into their parent block (more of them merge in a
// small city, so it isn't chopped up by streets).
const MIN_BLOCK_FILES = 4;
const MIN_BLOCK_FILES_SMALL = 10;

// How sparse the street grid is: 1 for a small repo (long blocks, few cross
// streets), 0 for a big one. Interpolated on a log scale between these.
const SMALL_CITY_FILES = 150;
const BIG_CITY_FILES = 4000;

// Blend urban planning on a logarithmic file-count scale.
export function urbanDensity(fileCount) {
  const t = Math.max(0, Math.min(1, Math.log(Math.max(1, fileCount) / 250) / Math.log(4000 / 250)));
  return t * t * (3 - 2 * t);
}

// Tall buildings become stepped towers.
const TIER_MIN_HEIGHT = 15;

// Smallest lot worth turning into a park.
const PARK_MIN = 6;
// Smallest gap inside a district worth turning into a courtyard garden.
const POCKET_MIN = 4;

/**
 * @param {Array<{path: string, type: string, size?: number}>} treeData
 * @param {{seed?: string}} options  seed: usually the repo's full name
 * @returns {{
 *   buildings: Array<{x,y,width,depth,height,name,path,size,lang,district,front,tiers}>,
 *   districts: Array<{name,x,y,width,depth,fileCount,totalSize,maxHeight}>,
 *   cityBlocks: Array<{x,y,width,depth}>,
 *   parks: Array<{x,y,width,depth}>,
 *   streets: Array<[number, number, number, number, {width, lamps, dashes, kind}]>,
 *   bounds: {minX,maxX,minZ,maxZ,maxHeight},
 *   anchor: {x: number, z: number}
 * }}
 *   All x/y pairs are top-left corners on the ground plane; layout y maps to
 *   world z. `front` is the side a building faces its street: -1 (towards
 *   -z), 1 (towards +z) or 0 (inside the block). `tiers` is null or a list of [start, length, scale] fractions
 *   describing a stepped tower.
 */
export function computeLayout(treeData, { seed = 'codecity' } = {}) {
  const rand = mulberry32(hashString(String(seed).toLowerCase()));
  const anchor = pickAnchor(rand);

  const root = buildTree(treeData);
  const effectiveRoot = collapseToBranchPoint(root);
  const fileCount = treeData.filter((e) => e.type === 'blob').length;
  const sparse = Math.min(1, Math.max(0, Math.log(BIG_CITY_FILES / Math.max(fileCount, 1)) / Math.log(BIG_CITY_FILES / SMALL_CITY_FILES)));
  const urban = urbanDensity(fileCount);
  const minBlockFiles = Math.round(MIN_BLOCK_FILES + (MIN_BLOCK_FILES_SMALL - MIN_BLOCK_FILES) * sparse + urban * 18);
  const districts = buildTopLevelDistricts(effectiveRoot, minBlockFiles);

  for (const d of districts) {
    sizeBlock(d.block, rand, sparse, urban);
    d.files = allFiles(d.block);
    d.weight = d.files.reduce((sum, f) => sum + fileHeight(f.size) ** 2, 0);
  }

  const { placed, rows, width: cityWidth, depth: cityDepth } = arrangeDistricts(districts, anchor, rand, urban);
  const anchorWorld = { x: anchor.u * cityWidth, z: anchor.v * cityDepth };
  // Heights get their own stream, so the street plan stays as it was.
  const skyRand = mulberry32(hashString(`${String(seed).toLowerCase()}#skyline`));
  const hotspots = pickHotspots(anchorWorld, cityWidth, cityDepth, skyRand);

  const buildings = [];
  const parcels = urban ? [] : null;
  const cityBlocks = [];
  const innerStreets = [];
  const pockets = [];
  const trees = [];
  const districtOut = [];

  placed.forEach((d, districtIndex) => {
    const start = buildings.length;
    placeBlock(d.block, d.x, d.y, anchorWorld, { buildings, cityBlocks, streets: innerStreets, pockets, trees, districtIndex, rand, skyRand, hotspots, urban, parcels });

    let maxHeight = 0;
    let totalSize = 0;
    for (let i = start; i < buildings.length; i++) {
      maxHeight = Math.max(maxHeight, buildings[i].height);
      totalSize += buildings[i].size;
    }
    districtOut.push({
      name: d.name,
      x: d.x,
      y: d.y,
      width: d.block.w,
      depth: d.block.d,
      fileCount: d.files.length,
      totalSize,
      maxHeight,
    });
  });

  const { parks, streets } = planStreetsAndParks(rows, cityWidth, cityDepth);

  const bounds = {
    minX: 0,
    maxX: Math.max(cityWidth, 1),
    minZ: 0,
    maxZ: Math.max(cityDepth, 1),
    maxHeight: districtOut.reduce((m, d) => Math.max(m, d.maxHeight), 0),
  };

  const layout = {
    buildings,
    districts: districtOut,
    cityBlocks,
    parks,
    pockets,
    trees,
    streets: [...streets, ...innerStreets],
    bounds,
    anchor: anchorWorld,
  };
  const unassigned = [];
  if (urban) {
    const districtIndices = new Map(placed.map((d, i) => [d, i]));
    for (const row of rows) for (const col of row.columns) for (const d of col.items) {
      const left = d.x - col.x;
      const right = col.x + col.w - d.x - d.block.w;
      if (left > 0) unassigned.push({ x: col.x, y: d.y, width: left, depth: d.block.d, district: districtIndices.get(d) });
      if (right > 0) unassigned.push({ x: d.x + d.block.w, y: d.y, width: right, depth: d.block.d, district: districtIndices.get(d) });
    }
  }
  refineUrbanBuildings(layout, parcels, urban, String(seed).toLowerCase(), unassigned);
  planArchitecture(buildings, districtOut, String(seed).toLowerCase());
  return layout;
}

// --- Downtown ------------------------------------------------------------------

/**
 * The places towers gather: the downtown core plus two to four secondary
 * centres scattered over the city, each with a reach (r) and a pull (w).
 */
function pickHotspots(anchor, width, depth, rand) {
  const size = Math.max(width, depth, 1);
  const spots = [{ x: anchor.x, z: anchor.z, r: size * (0.22 + rand() * 0.1), w: 1 }];
  const count = 2 + Math.floor(rand() * 3);
  for (let i = 0; i < count; i++) {
    let best = null;
    // Of a few tries, keep the spot furthest from the others.
    for (let t = 0; t < 6; t++) {
      const p = { x: width * (0.08 + rand() * 0.84), z: depth * (0.08 + rand() * 0.84) };
      const gap = Math.min(...spots.map((s) => Math.hypot(s.x - p.x, s.z - p.z)));
      if (!best || gap > best.gap) best = { ...p, gap };
    }
    spots.push({ x: best.x, z: best.z, r: size * (0.08 + rand() * 0.1), w: 0.45 + rand() * 0.4 });
  }
  return spots;
}

/** How strongly the city's hot spots pull towers towards a point. */
function cityPull(spots, x, z) {
  let pull = 0;
  for (const s of spots) {
    const d = Math.hypot(x - s.x, z - s.z) / s.r;
    pull = Math.max(pull, s.w * Math.exp(-d * d));
  }
  return pull;
}

/** Picks where downtown sits, as fractions (u across, v down) of the city. */
function pickAnchor(rand) {
  const roll = rand();
  const jitter = () => (rand() - 0.5) * 0.16;
  const clamp = (n) => Math.min(1, Math.max(0, n));
  if (roll < 0.3) {
    // A corner.
    return { u: clamp((rand() < 0.5 ? 0.05 : 0.95) + jitter()), v: clamp((rand() < 0.5 ? 0.05 : 0.95) + jitter()) };
  }
  if (roll < 0.55) {
    // Somewhere near the middle.
    return { u: clamp(0.5 + jitter() * 2), v: clamp(0.5 + jitter() * 2) };
  }
  if (roll < 0.8) {
    // Along one edge.
    const along = 0.25 + rand() * 0.5;
    const side = Math.floor(rand() * 4);
    const edge = [{ u: along, v: 0.05 }, { u: along, v: 0.95 }, { u: 0.05, v: along }, { u: 0.95, v: along }][side];
    return { u: clamp(edge.u + jitter()), v: clamp(edge.v + jitter()) };
  }
  // Anywhere.
  return { u: 0.1 + rand() * 0.8, v: 0.1 + rand() * 0.8 };
}

/**
 * Lays districts out in rows of columns.
 *
 * Rows are filled by width, deepest plots first, so they come out evenly full.
 * Inside a deep row, smaller districts stack into columns (separated by their
 * own cross-streets) instead of each leaving a deep empty lot beside a big
 * neighbour. Rows, the columns within a row, and the districts within a
 * column are then reordered so the heaviest sit nearest downtown, and
 * everything leans towards it, so the outskirts end ragged instead of in a
 * hard rectangle.
 */
function arrangeDistricts(districts, anchor, rand, urban) {
  if (!districts.length) return { placed: [], rows: [], width: 0, depth: 0 };

  const area = districts.reduce((s, d) => s + (d.block.w + COLUMN_GAP) * (d.block.d + COLUMN_GAP), 0);
  const widest = Math.max(...districts.map((d) => d.block.w));

  // Try a spread of row widths and keep the packing that wastes the least
  // ground (empty lots become parks, and huge parks read as holes). A little
  // seeded noise in the score lets similar candidates vary between repos.
  let packed = null;
  let bestScore = Infinity;
  const lo = Math.max(widest, Math.sqrt(area) * 0.6);
  const hi = Math.max(widest, Math.sqrt(area) * 2.2);
  for (let i = 0; i <= 24; i++) {
    const candidate = packRows(districts, lo + ((hi - lo) * i) / 24);
    const { width, depth } = packedExtent(candidate);
    const waste = (width * depth) / area;
    const aspect = Math.abs(Math.log(width / Math.max(depth, 1)));
    const score = (waste + Math.max(0, aspect - 0.45 + urban * 0.25) * (0.8 + urban * 0.8)) * (1 + rand() * 0.06);
    if (score < bestScore) {
      bestScore = score;
      packed = candidate;
    }
  }

  const weight = (d) => d.weight;
  const columnWeight = (col) => col.reduce((s, d) => s + d.weight, 0);
  const rowWeight = (row) => row.reduce((s, col) => s + columnWeight(col), 0);
  const rows = orderAround(packed, rowWeight, anchor.v).map((row) =>
    orderAround(row, columnWeight, anchor.u).map((col) => orderAround(col, weight, anchor.v))
  );

  // Now and then a column pulls away from its neighbour, leaving a wider lot
  // between them (it becomes a park), so streets don't all fall on a ruler.
  const extras = rows.map((row) => row.map((_, i) => (i < row.length - 1 && rand() < 0.4 ? (8 + rand() * 12) * (1 - urban * 0.8) : 0)));
  const rowWidths = rows.map((row, r) => rowWidth(row) + extras[r].reduce((s, e) => s + e, 0));
  const cityWidth = Math.max(...rowWidths);

  // Which streets between rows are arterials: first the one nearest
  // downtown, then any others far enough from the ring and each other.
  const rowDepths = rows.map((row) => Math.max(...row.map(columnDepth)));
  const lines = [];
  let acc = 0;
  rowDepths.forEach((d, r) => {
    acc += d;
    if (r < rows.length - 1) {
      lines.push(acc + AVENUE_WIDTH / 2);
      acc += AVENUE_WIDTH;
    }
  });
  const gaps = lines.map(() => AVENUE_WIDTH);
  const mains = [-ARTERIAL_WIDTH / 2, acc + ARTERIAL_WIDTH / 2];
  if (cityWidth >= ARTERIAL_SPACING) {
    const order = lines.map((_, i) => i).sort((a, b) => Math.abs(lines[a] - anchor.v * acc) - Math.abs(lines[b] - anchor.v * acc));
    for (const i of order) {
      if (mains.every((m) => Math.abs(m - lines[i]) >= ARTERIAL_SPACING)) {
        gaps[i] = ARTERIAL_WIDTH;
        mains.push(lines[i]);
      }
    }
  }

  const placed = [];
  const rowInfo = [];
  let y = 0;
  rows.forEach((row, r) => {
    const rowDepth = rowDepths[r];
    // Short rows and shallow columns sit partly towards downtown and partly
    // wherever the seed puts them, so edges come out ragged, not ruled.
    const startX = (cityWidth - rowWidths[r]) * mix(anchor.u, rand(), 0.55);
    const columns = [];
    let x = startX;
    row.forEach((col, c) => {
      const w = columnWidth(col);
      const depth = columnDepth(col);
      const top = y + (rowDepth - depth) * mix(anchor.v, rand(), 0.7);
      let cy = top;
      for (const d of col) {
        d.x = x + (w - d.block.w) * rand();
        d.y = cy;
        placed.push(d);
        cy += d.block.d + COLUMN_GAP;
      }
      columns.push({ x, w, top, bottom: top + depth, items: col });
      x += w + COLUMN_GAP + extras[r][c];
    });
    const gapAfter = r < rows.length - 1 ? gaps[r] : ARTERIAL_WIDTH;
    rowInfo.push({ top: y, bottom: y + rowDepth, startX, endX: startX + rowWidths[r], columns, gapAfter });
    y += rowDepth + gapAfter;
  });

  return { placed, rows: rowInfo, width: cityWidth, depth: y - ARTERIAL_WIDTH };
}

const columnWidth = (col) => Math.max(...col.map((d) => d.block.w));
const columnDepth = (col) => col.reduce((s, d) => s + d.block.d, 0) + COLUMN_GAP * (col.length - 1);
const rowWidth = (row) => row.reduce((s, col) => s + columnWidth(col), 0) + COLUMN_GAP * (row.length - 1);

/** Greedy rows-of-columns packing for one row-width budget. */
function packRows(districts, budget) {
  const queue = [...districts].sort((a, b) => b.block.d - a.block.d);
  const packed = [];
  while (queue.length) {
    const row = [];
    const rowDepth = queue[0].block.d;
    let width = 0;
    while (queue.length) {
      const head = queue[0];
      const added = row.length ? COLUMN_GAP + head.block.w : head.block.w;
      if (row.length && width + added > budget) break;
      queue.shift();

      // Stack narrower, shallower districts underneath while they fit.
      const column = [head];
      let depth = head.block.d;
      for (let i = 0; i < queue.length; ) {
        const c = queue[i];
        if (c.block.w <= head.block.w && depth + COLUMN_GAP + c.block.d <= rowDepth) {
          column.push(c);
          depth += COLUMN_GAP + c.block.d;
          queue.splice(i, 1);
        } else {
          i += 1;
        }
      }
      row.push(column);
      width += added;
    }
    packed.push(row);
  }
  return packed;
}

function packedExtent(rows) {
  const width = Math.max(...rows.map(rowWidth));
  const depth = rows.reduce((s, row) => s + Math.max(...row.map(columnDepth)), 0) + AVENUE_WIDTH * (rows.length - 1);
  return { width, depth };
}

const mix = (a, b, t) => a + (b - a) * t;

/**
 * Reorders items so the heaviest lands at position `frac` (0 = first,
 * 1 = last) and the rest fan out from there by decreasing weight.
 */
function orderAround(items, weightOf, frac) {
  const n = items.length;
  const target = frac * (n - 1);
  const positions = [...Array(n).keys()].sort((a, b) => Math.abs(a - target) - Math.abs(b - target));
  const out = new Array(n);
  [...items].sort((a, b) => weightOf(b) - weightOf(a)).forEach((item, i) => {
    out[positions[i]] = item;
  });
  return out;
}

/**
 * Street centre-lines (with their options) and park lots, derived from the
 * placed rows: the ring road and the streets between rows take each row's
 * gap (arterial or avenue); streets between columns are avenues.
 */
function planStreetsAndParks(rows, cityWidth, cityDepth) {
  const ring = ARTERIAL_WIDTH / 2;
  const half = COLUMN_GAP / 2;
  const streets = [];
  const parks = [];
  if (!rows.length) return { streets, parks };
  const optsFor = (width) => (width >= ARTERIAL_WIDTH ? ARTERIAL_OPTS : AVENUE_OPTS);
  // Streets that should meet a road beyond reach only a little way for it.
  const add = (x1, z1, x2, z2, opts) => streets.push([x1, z1, x2, z2, { ...opts, reach: 10 }]);

  const ringMinX = -ring;
  const ringMaxX = cityWidth + ring;
  const ringMinZ = -ring;
  const ringMaxZ = cityDepth + ring;

  // Ring road around the whole city.
  add(ringMinX, ringMinZ, ringMaxX, ringMinZ, ARTERIAL_OPTS);
  add(ringMinX, ringMaxZ, ringMaxX, ringMaxZ, ARTERIAL_OPTS);
  add(ringMinX, ringMinZ, ringMinX, ringMaxZ, ARTERIAL_OPTS);
  add(ringMaxX, ringMinZ, ringMaxX, ringMaxZ, ARTERIAL_OPTS);

  const path = 2.5;
  rows.forEach((row, r) => {
    const top = row.top - (r > 0 ? rows[r - 1].gapAfter : ARTERIAL_WIDTH) / 2;
    const bottom = row.bottom + row.gapAfter / 2;
    if (r < rows.length - 1) add(ringMinX, bottom, ringMaxX, bottom, optsFor(row.gapAfter));

    row.columns.forEach((col, c) => {
      // Between neighbouring columns: a street, plus a park where the
      // columns stand further apart than one street's width.
      if (c < row.columns.length - 1) {
        const next = row.columns[c + 1];
        const gap = next.x - (col.x + col.w);
        if (gap >= COLUMN_GAP + PARK_MIN) {
          const x = col.x + col.w + half;
          add(x, top, x, bottom, AVENUE_OPTS);
          parks.push({ x: col.x + col.w + COLUMN_GAP, y: row.top, width: gap - COLUMN_GAP - path, depth: row.bottom - row.top });
        } else {
          const x = (col.x + col.w + next.x) / 2;
          add(x, top, x, bottom, AVENUE_OPTS);
        }
      }
      // Cross-streets between districts stacked in one column.
      for (let i = 0; i < col.items.length - 1; i++) {
        const a = col.items[i];
        const b = col.items[i + 1];
        const z = (a.y + a.block.d + b.y) / 2;
        add(col.x - half, z, col.x + col.w + half, z, AVENUE_OPTS);
      }
      // Lots above or below a column that's shallower than its row.
      const above = col.top - row.top;
      const below = row.bottom - col.bottom;
      if (above >= PARK_MIN + path) parks.push({ x: col.x, y: row.top, width: col.w, depth: above - path });
      if (below >= PARK_MIN + path) parks.push({ x: col.x, y: col.bottom + path, width: col.w, depth: below - path });
    });

    // Lots left over at either end of a short row: a street, then a park.
    const left = row.startX;
    if (left >= PARK_MIN + COLUMN_GAP) {
      add(row.startX - half, top, row.startX - half, bottom, AVENUE_OPTS);
      parks.push({ x: 0, y: row.top, width: left - COLUMN_GAP, depth: row.bottom - row.top });
    }
    const right = cityWidth - row.endX;
    if (right >= PARK_MIN + COLUMN_GAP) {
      add(row.endX + half, top, row.endX + half, bottom, AVENUE_OPTS);
      parks.push({ x: row.endX + COLUMN_GAP, y: row.top, width: right - COLUMN_GAP, depth: row.bottom - row.top });
    }
  });

  return { streets, parks };
}

// --- Tree construction ---------------------------------------------------------

function buildTree(treeData) {
  const root = { name: '', path: '', type: 'tree', size: 0, children: new Map() };

  for (const entry of treeData) {
    if (entry.type !== 'blob' && entry.type !== 'tree') continue;
    if (!entry.path) continue;

    const parts = entry.path.split('/').filter(Boolean);
    let node = root;
    let currentPath = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const isLast = i === parts.length - 1;

      if (!node.children.has(part)) {
        node.children.set(part, {
          name: part,
          path: currentPath,
          type: isLast ? entry.type : 'tree',
          size: isLast && entry.type === 'blob' ? entry.size || 0 : 0,
          children: new Map(),
        });
      } else if (isLast) {
        const existing = node.children.get(part);
        existing.type = entry.type;
        if (entry.type === 'blob') existing.size = entry.size || 0;
      }

      node = node.children.get(part);
    }
  }

  return root;
}

/** Skips wrapper folders that contain exactly one folder and nothing else. */
function collapseToBranchPoint(node) {
  let current = node;
  while (current.children.size === 1) {
    const onlyChild = current.children.values().next().value;
    if (onlyChild.type !== 'tree') break;
    current = onlyChild;
  }
  return current;
}

/** Same walk, but also joins the folder names: "src" + "main" -> "src/main". */
function collapseChainNamed(node) {
  const names = [node.name];
  let current = node;
  while (current.children.size === 1) {
    const onlyChild = current.children.values().next().value;
    if (onlyChild.type !== 'tree') break;
    names.push(onlyChild.name);
    current = onlyChild;
  }
  return { name: names.join('/'), node: current };
}

function collectFiles(node, out) {
  if (node.type === 'blob') {
    out.push(node);
    return;
  }
  for (const child of node.children.values()) collectFiles(child, out);
}

function buildTopLevelDistricts(effectiveRoot, minBlockFiles) {
  const districts = [];
  const rootFiles = [];

  for (const child of effectiveRoot.children.values()) {
    if (child.type === 'blob') {
      rootFiles.push(child);
    } else {
      const { name, node } = collapseChainNamed(child);
      const block = buildBlock(node, 1, minBlockFiles);
      if (block) districts.push({ name, block });
    }
  }

  if (rootFiles.length > 0) {
    districts.push({
      name: effectiveRoot.path ? `${effectiveRoot.path}/` : 'Root files',
      block: { depth: 1, files: rootFiles, children: [] },
    });
  }

  return districts;
}

/**
 * A block is one neighbourhood: its own loose files plus child blocks for
 * subfolders big enough to deserve one. Deeper or smaller folders are
 * flattened into their parent's grid.
 */
function buildBlock(node, depth, minBlockFiles) {
  const files = [];
  const children = [];

  for (const child of node.children.values()) {
    if (child.type === 'blob') {
      files.push(child);
      continue;
    }
    const { node: inner } = collapseChainNamed(child);
    const innerFiles = [];
    collectFiles(inner, innerFiles);
    if (!innerFiles.length) continue;

    if (depth >= MAX_BLOCK_DEPTH || innerFiles.length < minBlockFiles) {
      files.push(...innerFiles);
    } else {
      children.push(buildBlock(inner, depth + 1, minBlockFiles));
    }
  }

  if (!files.length && !children.length) return null;
  if (!files.length && children.length === 1) return { ...children[0], depth };
  return { depth, files, children: children.filter(Boolean) };
}

function allFiles(block, out = []) {
  out.push(...block.files);
  for (const child of block.children) allFiles(child, out);
  return out;
}

// --- Sizing & packing ------------------------------------------------------------

function fileHeight(size) {
  return Math.max(MIN_HEIGHT, HEIGHT_SCALE * Math.log((size || 0) + 1) ** HEIGHT_CURVE);
}

function computeBuildingFootprint(fileSize) {
  return Math.min(MAX_BUILDING_SIZE, Math.max(MIN_BUILDING_SIZE, Math.log((fileSize || 0) + 1) * FOOTPRINT_SCALE));
}

/**
 * A neighbourhood's street grid, laid out the way real city blocks are:
 *
 *  - Rows of lots pair up back to back into blocks two lots deep (now and
 *    then one or three), each lot fronting a street.
 *  - Local streets run between the blocks; every few blocks the street is a
 *    wider avenue.
 *  - Each band of blocks has its own cross streets, so they jog from one band
 *    to the next (T-junctions, not a ruled grid).
 *  - Inside a block every row splits its frontage into lots of its own width.
 *
 * `sparse` (0..1) stretches the blocks in small cities: deeper blocks (rows
 * in the middle face a courtyard) and fewer, later cross streets.
 */
function gridMetrics(files, rand, sparse = 0, urban = 0) {
  const n = files.length;
  const shape = 0.6 + rand() * 1.1; // < 1 tall and narrow, > 1 long and wide
  const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n * shape))));
  // Bigger districts get spare lots, so a block or two can be a square.
  const rows = Math.max(1, Math.ceil((n >= 20 ? n * 1.08 : n) / cols));
  const largest = files.reduce((max, f) => Math.max(max, f.size || 0), 0);
  const cell = (computeBuildingFootprint(largest) + BUILDING_GAP) * (1 - urban * 0.065);

  // Bands of rows: each band is one strip of blocks between two streets.
  const bands = [];
  for (let r = 0; r < rows; ) {
    const roll = rand();
    const p1 = 0.12 * (1 - sparse) * (1 - urban);
    const p3 = 0.12 + 0.38 * sparse + urban * 0.35;
    const p4 = 0.22 * sparse;
    let count = Math.min(rows - r, roll < p1 ? 1 : roll < 1 - p3 - p4 ? 2 : roll < 1 - p4 ? 3 : 4);
    // Never leave a lone row for the last band when it can join this one.
    if (rows - r - count === 1 && count < 3 + Math.round(sparse)) count += 1;
    const rowDepths = Array.from({ length: count }, () => cell * (0.85 + rand() * 0.45));
    bands.push({ count, rowDepths, depth: rowDepths.reduce((a, b) => a + b, 0) });
    r += count;
  }
  let z = 0;
  let sinceAvenue = 0;
  let avenueEvery = 3 + Math.floor(rand() * 3);
  bands.forEach((band, i) => {
    band.z = z;
    z += band.depth;
    band.gapAfter = 0;
    if (i < bands.length - 1) {
      sinceAvenue += 1;
      const avenue = sinceAvenue >= avenueEvery;
      if (avenue) {
        sinceAvenue = 0;
        avenueEvery = 3 + Math.floor(rand() * 3);
      }
      band.avenue = avenue;
      band.gapAfter = avenue ? AVENUE_WIDTH : LOCAL_STREET;
      if (!avenue) rand(); // preserve the seeded block-packing stream
      z += band.gapAfter;
    }
  });

  // Cross streets: none in a narrow grid, then one every few lots (fewer in
  // a small city). Width: the lots plus room for a typical band's streets.
  const minCols = 5 + Math.round(sparse * 4 + urban * 3);
  const spacing = 3.5 + sparse * 3 + urban * 3.5;
  const typicalStreets = cols >= minCols ? Math.max(1, Math.round(cols / (spacing + 2))) : 0;
  const width = cols * cell + typicalStreets * LOCAL_STREET;

  for (const band of bands) {
    // How many cross streets this band has, and where (each block >= 2 lots).
    let cuts = cols >= minCols ? Math.round(cols / (spacing + rand() * 4)) : 0;
    cuts = Math.max(0, Math.min(cuts, Math.floor(cols / (2 + Math.round(sparse * 2))) - 1));
    while (cuts > 0 && width - cuts * LOCAL_STREET < cols * cell * 0.7) cuts -= 1;
    const counts = Array(cuts + 1).fill(2);
    for (let left = cols - counts.length * 2; left > 0; left--) counts[Math.floor(rand() * counts.length)] += 1;
    const weights = counts.map((c) => c * (0.85 + rand() * 0.3));
    const usable = width - cuts * LOCAL_STREET;
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    let x = 0;
    band.segments = counts.map((count, i) => {
      const w = (usable * weights[i]) / totalWeight;
      const seg = { x, w, rows: [] };
      // Every row of the block divides the frontage its own way.
      for (let r = 0; r < band.count; r++) {
        const sizes = Array.from({ length: count }, () => 0.65 + rand() * 0.7);
        const total = sizes.reduce((a, b) => a + b, 0);
        let lx = x;
        seg.rows.push(
          sizes.map((sz) => {
            const lot = { x: lx, w: (w * sz) / total };
            lx += lot.w;
            return lot;
          })
        );
      }
      x += w + LOCAL_STREET;
      return seg;
    });
  }

  return { cols, rows, bands, w: width, d: z };
}

/** Bottom-up: sizes each block to fit its loose-file grid plus child blocks. */
function sizeBlock(block, rand, sparse, urban) {
  const items = [];
  if (block.files.length) {
    block.grid = gridMetrics(block.files, rand, sparse, urban);
    items.push({ kind: 'grid', w: block.grid.w, d: block.grid.d });
  }
  for (const child of block.children) {
    sizeBlock(child, rand, sparse, urban);
    items.push({ kind: 'block', block: child, w: child.w, d: child.d });
  }

  if (items.length === 1) {
    items[0].x = 0;
    items[0].y = 0;
    block.items = items;
    block.w = items[0].w;
    block.d = items[0].d;
    return;
  }

  const gap = BLOCK_GAPS[Math.min(block.depth - 1, BLOCK_GAPS.length - 1)];
  const avenueEvery = block.depth === 1 ? AVENUE_SPACING : Infinity;
  const { w, d, holes, rows } = shelfPack(items, gap, avenueEvery, urban);
  block.items = items;
  block.holes = holes;
  block.shelf = rows;
  block.gap = gap;
  block.w = w;
  block.d = d;
}

/**
 * Packs rects into roughly square rows, tallest first. Mutates x/y on items.
 * Rows are parted by `gap`, or by an avenue every `avenueEvery` or so.
 */
function shelfPack(items, gap, avenueEvery = Infinity, urban = 0) {
  if (urban > 0 && items.length > 2) {
    // Try several aspect ratios using copies, then apply the winning placement.
    // Include the original budget among the candidates.
    const area = items.reduce((sum, it) => sum + it.w * it.d, 0);
    let bestScore = Infinity;
    let bestFactor = 1.15;
    for (const factor of [0.8, 0.95, 1.15, 1.35, 1.55, 1.8]) {
      const candidate = packShelf(items.map(it => ({ ...it })), gap, avenueEvery, factor);
      const aspect = Math.abs(Math.log(candidate.w / candidate.d));
      const score = candidate.w * candidate.d / area + aspect * 0.2
        + Math.abs(factor - 1.15) * (1 - urban) * 2;
      if (score < bestScore) {
        bestScore = score;
        bestFactor = factor;
      }
    }
    return packShelf(items, gap, avenueEvery, bestFactor);
  }
  return packShelf(items, gap, avenueEvery, 1.15);
}

function packShelf(items, gap, avenueEvery, factor) {
  const totalArea = items.reduce((s, it) => s + it.w * it.d, 0);
  const maxW = Math.max(...items.map((it) => it.w));
  const budget = Math.max(Math.sqrt(totalArea) * factor, maxW);
  const maxPerRow = Math.max(1, Math.ceil(Math.sqrt(items.length)));

  const ordered = [...items].sort((a, b) => b.d - a.d);
  let x = 0;
  let y = 0;
  let rowDepth = 0;
  let inRow = 0;
  let width = 0;
  const rows = [];
  let row = [];
  let lastAvenue = 0;
  let lastArterial = 0;

  for (const it of ordered) {
    if ((x > 0 && x + it.w > budget) || inRow >= maxPerRow) {
      const avenue = y + rowDepth - lastAvenue >= avenueEvery;
      const arterial = avenue && y + rowDepth - lastArterial >= INNER_ARTERIAL_SPACING && budget >= INNER_ARTERIAL_SPACING;
      const gapAfter = arterial ? ARTERIAL_WIDTH : avenue ? AVENUE_WIDTH : gap;
      if (avenue) lastAvenue = y + rowDepth + gapAfter;
      if (arterial) lastArterial = lastAvenue;
      rows.push({ y, depth: rowDepth, items: row, gapAfter });
      y += rowDepth + gapAfter;
      x = 0;
      rowDepth = 0;
      inRow = 0;
      row = [];
    }
    it.x = x;
    it.y = y;
    row.push(it);
    x += it.w + gap;
    width = Math.max(width, x - gap);
    rowDepth = Math.max(rowDepth, it.d);
    inRow += 1;
  }
  rows.push({ y, depth: rowDepth, items: row, gapAfter: 0 });

  // Empty pockets the packing leaves: under items shallower than their row,
  // and at the end of rows narrower than the block.
  const holes = [];
  for (const r of rows) {
    for (const it of r.items) {
      const below = r.depth - it.d - gap;
      if (below >= POCKET_MIN) holes.push({ x: it.x, y: it.y + it.d + gap, w: it.w, d: below });
    }
    const last = r.items[r.items.length - 1];
    const end = last.x + last.w + gap;
    if (width - end >= POCKET_MIN) holes.push({ x: end, y: r.y, w: width - end, d: r.depth });
  }

  return { w: width, d: y + rowDepth, holes, rows };
}

// --- Placement ---------------------------------------------------------------------

/**
 * Top-down: positions a sized block at (x, y). Packing puts the biggest items
 * at the block's top-left, so the block is mirrored on each axis where
 * downtown lies the other way; its heavy end always faces downtown.
 */
function placeBlock(block, x, y, anchor, ctx) {
  const flipX = anchor.x > x + block.w / 2;
  const flipZ = anchor.z > y + block.d / 2;
  for (const item of block.items) {
    const ix = x + (flipX ? block.w - item.x - item.w : item.x);
    const iz = y + (flipZ ? block.d - item.y - item.d : item.y);

    if (item.kind === 'grid') layoutGrid(block.files, block.grid, ix, iz, ctx);
    else placeBlock(item.block, ix, iz, anchor, ctx);
  }

  // Streets between the packed neighbourhoods: one between each pair of
  // shelf rows, and one between neighbours within a row.
  if (block.shelf) {
    const g = block.gap;
    const px = (lx) => x + (flipX ? block.w - lx : lx);
    const pz = (lz) => y + (flipZ ? block.d - lz : lz);
    block.shelf.forEach((row, r) => {
      const last = r === block.shelf.length - 1;
      if (!last) {
        const z = pz(row.y + row.depth + row.gapAfter / 2);
        const opts = row.gapAfter >= ARTERIAL_WIDTH ? ARTERIAL_OPTS : row.gapAfter >= AVENUE_WIDTH ? AVENUE_OPTS : LOCAL_OPTS;
        ctx.streets.push([x, z, x + block.w, z, opts]);
      }
      row.items.slice(0, -1).forEach((it) => {
        const sx = px(it.x + it.w + g / 2);
        const za = pz(r > 0 ? row.y - block.shelf[r - 1].gapAfter / 2 : row.y);
        const zb = pz(last ? row.y + row.depth : row.y + row.depth + row.gapAfter / 2);
        ctx.streets.push([sx, Math.min(za, zb), sx, Math.max(za, zb), LOCAL_OPTS]);
      });
    });
  }

  for (const h of block.holes || []) {
    ctx.pockets.push({
      x: x + (flipX ? block.w - h.x - h.w : h.x),
      y: y + (flipZ ? block.d - h.y - h.d : h.y),
      width: h.w,
      depth: h.d,
      level: block.depth,
    });
  }
}

/**
 * Fills a neighbourhood grid with buildings. Each lot gets a score from the
 * city's hot spots, from one to three local clusters of its own, and from
 * chance; the biggest files take the best-scoring lots, so towers bunch up in
 * a few places with lower buildings mixed in around them. Buildings stand at the front of their lot, facing the street,
 * leaving yards and courtyards behind; it also records the grid's blocks and
 * streets.
 */
function layoutGrid(files, grid, x, y, ctx) {
  const { rand } = ctx;
  const cells = [];
  const segs = [];
  grid.bands.forEach((band, b) => {
    const top = y + band.z;
    const before = b > 0 ? grid.bands[b - 1].gapAfter : 0;
    band.segments.forEach((seg, s) => {
      const block = ctx.cityBlocks.length;
      ctx.cityBlocks.push({ x: x + seg.x, y: top, width: seg.w, depth: band.depth });
      const segId = segs.length;
      segs.push({ x: x + seg.x, y: top, w: seg.w, d: band.depth, count: 0, block });
      // A cross street after every block but the last in the band.
      if (s < band.segments.length - 1) {
        const sx = x + seg.x + seg.w + LOCAL_STREET / 2;
        ctx.streets.push([sx, top - before / 2, sx, top + band.depth + band.gapAfter / 2, LOCAL_OPTS]);
      }
      let rz = top;
      seg.rows.forEach((lots, r) => {
        const depth = band.rowDepths[r];
        // Which street the row faces: up or down; a middle row faces neither.
        const front = band.count === 1 ? (rand() < 0.5 ? -1 : 1) : r === 0 ? -1 : r === band.count - 1 ? 1 : 0;
        for (const lot of lots) {
          const cx = x + lot.x;
          cells.push({ cx, cz: rz, cw: lot.w, cd: depth, front, seg: segId });
          segs[segId].count += 1;
        }
        rz += depth;
      });
    });
    if (band.gapAfter) {
      const sz = top + band.depth + band.gapAfter / 2;
      ctx.streets.push([x, sz, x + grid.w, sz, band.avenue ? AVENUE_OPTS : LOCAL_OPTS]);
    }
  });

  scoreLots(cells, files.length, ctx);

  // Squares: whole blocks left free of buildings, wherever the spare lots
  // allow (never the block at the heart of the skyline), planted as small parks.
  let spare = cells.length - files.length;
  if (segs.length > 3) {
    const nearest = cells.reduce((best, c) => (c.score > best.score ? c : best), cells[0]).seg;
    const order = segs.map((_, i) => i).filter((i) => i !== nearest);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const squares = new Set();
    const most = Math.max(1, Math.round(segs.length / 10));
    for (const i of order) {
      if (squares.size >= most) break;
      if (segs[i].count <= spare && rand() < 0.6) {
        squares.add(i);
        spare -= segs[i].count;
        const sq = segs[i];
        ctx.pockets.push({ x: sq.x + 0.4, y: sq.y + 0.4, width: sq.w - 0.8, depth: sq.d - 0.8, level: 0, square: true });
      }
    }
    if (squares.size) {
      for (let i = cells.length - 1; i >= 0; i--) if (squares.has(cells[i].seg)) cells.splice(i, 1);
    }
  }

  cells.sort((a, b) => b.score - a.score);
  const ordered = [...files].sort((a, b) => (b.size || 0) - (a.size || 0));

  ordered.forEach((file, i) => {
    const { cx, cz, cw, cd, front } = cells[i];
    const fileSize = file.size || 0;
    const roomX = cw - BUILDING_GAP;
    const roomZ = cd - BUILDING_GAP;
    const t = (computeBuildingFootprint(fileSize) - MIN_BUILDING_SIZE) / (MAX_BUILDING_SIZE - MIN_BUILDING_SIZE);
    // Wide along the street (frontages nearly touch, like a real street
    // wall), less deep, so yards open up behind.
    const width = Math.max(roomX * Math.min(0.97, 0.7 + 0.17 * t + rand() * 0.18 + ctx.urban * 0.08), 0.3);
    const depth = Math.max(roomZ * Math.min(0.95, 0.5 + 0.3 * t + rand() * 0.25 + ctx.urban * 0.14), 0.3);
    const setback = BUILDING_GAP / 2 + rand() * Math.min(0.6, (roomZ - depth) * 0.3);
    const bx = cx + cw / 2 - width / 2 + (roomX - width) * (rand() - 0.5) * 0.5;
    const by = front < 0 ? cz + setback : front > 0 ? cz + cd - setback - depth : cz + cd / 2 - depth / 2;
    const height = fileHeight(fileSize);

    ctx.parcels?.push({ cx, cz, cw, cd, front, block: segs[cells[i].seg].block });
    ctx.buildings.push({
      x: bx,
      y: by,
      width,
      depth,
      height,
      name: file.name,
      path: file.path,
      size: fileSize,
      lang: getLanguage(file.name),
      district: ctx.districtIndex,
      front,
      tiers: pickTiers(height, Math.min(width, depth), rand),
    });
  });

  // Lots left over become small gardens.
  for (let i = ordered.length; i < cells.length; i++) {
    const c = cells[i];
    ctx.pockets.push({ x: c.cx + 0.3, y: c.cz + 0.3, width: c.cw - 0.6, depth: c.cd - 0.6, level: 0 });
  }
}

/**
 * Scores every lot of a grid: higher means a taller building. The city-wide
 * pull is stretched to the grid's own range (its files are fixed, only their
 * order matters), then mixed with local clusters and a good share of chance.
 */
function scoreLots(cells, fileCount, ctx) {
  const rand = ctx.skyRand;
  if (!cells.length) return;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const c of cells) {
    c.mx = c.cx + c.cw / 2;
    c.mz = c.cz + c.cd / 2;
    c.pull = cityPull(ctx.hotspots, c.mx, c.mz);
    minX = Math.min(minX, c.mx); maxX = Math.max(maxX, c.mx);
    minZ = Math.min(minZ, c.mz); maxZ = Math.max(maxZ, c.mz);
  }
  const lo = Math.min(...cells.map((c) => c.pull));
  const hi = Math.max(...cells.map((c) => c.pull));
  const span = hi - lo;

  // Local clusters: random lots that a knot of taller buildings gathers round.
  const extent = Math.max(maxX - minX, maxZ - minZ, 1);
  const clusters = [];
  const n = 1 + (fileCount > 20 ? 1 : 0) + (fileCount > 70 && rand() < 0.7 ? 1 : 0);
  for (let i = 0; i < n; i++) {
    const c = cells[Math.floor(rand() * cells.length)];
    clusters.push({ x: c.mx, z: c.mz, r: extent * (0.14 + rand() * 0.16), w: i === 0 ? 1 : 0.6 + rand() * 0.35 });
  }

  // A small grid has no room for a gradient; there chance matters more.
  const cityShare = span > 0.05 ? (0.45 + ctx.urban * 0.3) * Math.min(1, span / 0.3) : 0;
  for (const c of cells) {
    const city = span > 0 ? (c.pull - lo) / span : 0;
    const local = cityPull(clusters, c.mx, c.mz);
    c.score = cityShare * city + 0.6 * local + 0.55 * rand();
  }
}

/** Stepped-tower profile: [start, length, scale] per tier, as fractions. */
function pickTiers(height, footprint, rand) {
  if (height < TIER_MIN_HEIGHT || footprint < 2.6 || rand() > 0.75) return null;
  if (height > 23 && rand() < 0.55) {
    const a = 0.48 + rand() * 0.12;
    const b = a + 0.2 + rand() * 0.08;
    return [
      [0, a, 1],
      [a, b - a, 0.74 + rand() * 0.08],
      [b, 1 - b, 0.48 + rand() * 0.1],
    ];
  }
  const split = 0.58 + rand() * 0.17;
  return [
    [0, split, 1],
    [split, 1 - split, 0.62 + rand() * 0.14],
  ];
}
