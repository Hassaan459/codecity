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
//                  districts are placed nearest it, rows lean towards it, and
//                  inside every block the tallest buildings face it, so the
//                  skyline rises towards downtown and thins out at the edges.
//   Parks          Leftover lots become parks instead of empty asphalt.
//
// Everything random comes from a PRNG seeded by the repo name, so a repo
// always produces the same city.

import { getLanguage, mulberry32, hashString } from './utils.js';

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

// Streets inside a neighbourhood: local streets, and every few blocks a
// wider avenue. Options tell scene.js how to dress and use each street.
const LOCAL_STREET = 9;
const AVENUE_WIDTH = 12;
const LOCAL_OPTS = { width: LOCAL_STREET, lamps: 17, dashes: false, kind: 'local' };
const AVENUE_OPTS = { width: AVENUE_WIDTH, lamps: 14, dashes: true, kind: 'avenue' };

// Street width between districts (scene.js paints lane markings in here).
export const DISTRICT_GAP = 13;
const ARTERIAL_OPTS = { width: DISTRICT_GAP, lamps: 15, dashes: true, kind: 'arterial' };

// Street width between neighbourhoods, by nesting level.
const BLOCK_GAPS = [LOCAL_STREET, LOCAL_STREET];
const MAX_BLOCK_DEPTH = 2;
const MIN_BLOCK_FILES = 4; // smaller subfolders merge into their parent block

// Real cities are a patchwork of grids: each quarter was laid out on its
// own, along an old road, a river or a coast, so neighbouring grids meet at
// an angle along a seam. Each district (and each big part of a very big one)
// turns by its own angle, keeping straight streets and upright buildings,
// gets a street all round it and links to the streets outside; the wedges
// left at the seams are green.
const TURN_MAX = 0.36; // radians (about 20 degrees), for small districts
const TURN_SPAN = 80; // bigger areas turn less: atan(span / size)
const TURN_STRAIGHT_CHANCE = 0.2;
const TURN_MIN_FILES = 8;
const TURN_PART_FILES = 150; // parts of a district this big turn on their own
const RING_MARGIN = 1;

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
  const districts = buildTopLevelDistricts(effectiveRoot);

  for (const d of districts) {
    sizeBlock(d.block, rand);
    d.files = allFiles(d.block);
    d.weight = d.files.reduce((sum, f) => sum + fileHeight(f.size) ** 2, 0);
  }

  const { placed, rows, width: cityWidth, depth: cityDepth } = arrangeDistricts(districts, anchor, rand);
  const anchorWorld = { x: anchor.u * cityWidth, z: anchor.v * cityDepth };

  const buildings = [];
  const cityBlocks = [];
  const innerStreets = [];
  const pockets = [];
  const trees = [];
  const districtOut = [];

  placed.forEach((d, districtIndex) => {
    const start = buildings.length;
    placeBlock(d.block, d.x, d.y, anchorWorld, { buildings, cityBlocks, streets: innerStreets, pockets, trees, districtIndex, rand });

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

  return {
    buildings,
    districts: districtOut,
    cityBlocks,
    parks,
    pockets,
    trees,
    streets: [...streets.map((s) => [...s, ARTERIAL_OPTS]), ...innerStreets],
    bounds,
    anchor: anchorWorld,
  };
}

// --- Downtown ------------------------------------------------------------------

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
function arrangeDistricts(districts, anchor, rand) {
  if (!districts.length) return { placed: [], rows: [], width: 0, depth: 0 };

  const area = districts.reduce((s, d) => s + (d.block.w + DISTRICT_GAP) * (d.block.d + DISTRICT_GAP), 0);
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
    const score = (waste + Math.max(0, aspect - 0.45) * 0.8) * (1 + rand() * 0.06);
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
  const extras = rows.map((row) => row.map((_, i) => (i < row.length - 1 && rand() < 0.4 ? 8 + rand() * 12 : 0)));
  const rowWidths = rows.map((row, r) => rowWidth(row) + extras[r].reduce((s, e) => s + e, 0));
  const cityWidth = Math.max(...rowWidths);

  const placed = [];
  const rowInfo = [];
  let y = 0;
  rows.forEach((row, r) => {
    const rowDepth = Math.max(...row.map(columnDepth));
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
        cy += d.block.d + DISTRICT_GAP;
      }
      columns.push({ x, w, top, bottom: top + depth, items: col });
      x += w + DISTRICT_GAP + extras[r][c];
    });
    rowInfo.push({ top: y, bottom: y + rowDepth, startX, endX: startX + rowWidths[r], columns });
    y += rowDepth + DISTRICT_GAP;
  });

  return { placed, rows: rowInfo, width: cityWidth, depth: y - DISTRICT_GAP };
}

const columnWidth = (col) => Math.max(...col.map((d) => d.block.w));
const columnDepth = (col) => col.reduce((s, d) => s + d.block.d, 0) + DISTRICT_GAP * (col.length - 1);
const rowWidth = (row) => row.reduce((s, col) => s + columnWidth(col), 0) + DISTRICT_GAP * (row.length - 1);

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
      const added = row.length ? DISTRICT_GAP + head.block.w : head.block.w;
      if (row.length && width + added > budget) break;
      queue.shift();

      // Stack narrower, shallower districts underneath while they fit.
      const column = [head];
      let depth = head.block.d;
      for (let i = 0; i < queue.length; ) {
        const c = queue[i];
        if (c.block.w <= head.block.w && depth + DISTRICT_GAP + c.block.d <= rowDepth) {
          column.push(c);
          depth += DISTRICT_GAP + c.block.d;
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
  const depth = rows.reduce((s, row) => s + Math.max(...row.map(columnDepth)), 0) + DISTRICT_GAP * (rows.length - 1);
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

/** Street centre-lines and park lots, derived from the placed rows. */
function planStreetsAndParks(rows, cityWidth, cityDepth) {
  const half = DISTRICT_GAP / 2;
  const streets = [];
  const parks = [];
  if (!rows.length) return { streets, parks };

  const ringMinX = -half;
  const ringMaxX = cityWidth + half;
  const ringMinZ = -half;
  const ringMaxZ = cityDepth + half;

  // Ring road around the whole city.
  streets.push([ringMinX, ringMinZ, ringMaxX, ringMinZ]);
  streets.push([ringMinX, ringMaxZ, ringMaxX, ringMaxZ]);
  streets.push([ringMinX, ringMinZ, ringMinX, ringMaxZ]);
  streets.push([ringMaxX, ringMinZ, ringMaxX, ringMaxZ]);

  const path = 2.5;
  rows.forEach((row, r) => {
    const top = row.top - half;
    const bottom = row.bottom + half;
    if (r < rows.length - 1) streets.push([ringMinX, bottom, ringMaxX, bottom]);

    row.columns.forEach((col, c) => {
      // Between neighbouring columns: a street, plus a park where the
      // columns stand further apart than one street's width.
      if (c < row.columns.length - 1) {
        const next = row.columns[c + 1];
        const gap = next.x - (col.x + col.w);
        if (gap >= DISTRICT_GAP + PARK_MIN) {
          const x = col.x + col.w + half;
          streets.push([x, top, x, bottom]);
          parks.push({ x: col.x + col.w + DISTRICT_GAP, y: row.top, width: gap - DISTRICT_GAP - path, depth: row.bottom - row.top });
        } else {
          const x = (col.x + col.w + next.x) / 2;
          streets.push([x, top, x, bottom]);
        }
      }
      // Cross-streets between districts stacked in one column.
      for (let i = 0; i < col.items.length - 1; i++) {
        const a = col.items[i];
        const b = col.items[i + 1];
        const z = (a.y + a.block.d + b.y) / 2;
        streets.push([col.x - half, z, col.x + col.w + half, z]);
      }
      // Lots above or below a column that's shallower than its row.
      const above = col.top - row.top;
      const below = row.bottom - col.bottom;
      if (above >= PARK_MIN + path) parks.push({ x: col.x, y: row.top, width: col.w, depth: above - path });
      if (below >= PARK_MIN + path) parks.push({ x: col.x, y: col.bottom + path, width: col.w, depth: below - path });
    });

    // Lots left over at either end of a short row: a street, then a park.
    const left = row.startX;
    if (left >= PARK_MIN + DISTRICT_GAP) {
      streets.push([row.startX - half, top, row.startX - half, bottom]);
      parks.push({ x: 0, y: row.top, width: left - DISTRICT_GAP, depth: row.bottom - row.top });
    }
    const right = cityWidth - row.endX;
    if (right >= PARK_MIN + DISTRICT_GAP) {
      streets.push([row.endX + half, top, row.endX + half, bottom]);
      parks.push({ x: row.endX + DISTRICT_GAP, y: row.top, width: right - DISTRICT_GAP, depth: row.bottom - row.top });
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

function buildTopLevelDistricts(effectiveRoot) {
  const districts = [];
  const rootFiles = [];

  for (const child of effectiveRoot.children.values()) {
    if (child.type === 'blob') {
      rootFiles.push(child);
    } else {
      const { name, node } = collapseChainNamed(child);
      const block = buildBlock(node, 1);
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
function buildBlock(node, depth) {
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

    if (depth >= MAX_BLOCK_DEPTH || innerFiles.length < MIN_BLOCK_FILES) {
      files.push(...innerFiles);
    } else {
      children.push(buildBlock(inner, depth + 1));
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
 */
function gridMetrics(files, rand) {
  const n = files.length;
  const shape = 0.6 + rand() * 1.1; // < 1 tall and narrow, > 1 long and wide
  const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n * shape))));
  const rows = Math.max(1, Math.ceil(n / cols));
  const largest = files.reduce((max, f) => Math.max(max, f.size || 0), 0);
  const cell = computeBuildingFootprint(largest) + BUILDING_GAP;

  // Bands of rows: each band is one strip of blocks between two streets.
  const bands = [];
  for (let r = 0; r < rows; ) {
    const roll = rand();
    const count = Math.min(rows - r, roll < 0.12 ? 1 : roll < 0.88 ? 2 : 3);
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
      band.gapAfter = avenue ? AVENUE_WIDTH : LOCAL_STREET * (0.95 + rand() * 0.2);
      z += band.gapAfter;
    }
  });

  // Width: the lots plus room for the cross streets of a typical band.
  const typicalStreets = cols >= 5 ? Math.max(1, Math.round(cols / 5.5)) : 0;
  const width = cols * cell + typicalStreets * LOCAL_STREET;

  for (const band of bands) {
    // How many cross streets this band has, and where (each block >= 2 lots).
    let cuts = cols >= 5 ? Math.round(cols / (3.5 + rand() * 4)) : 0;
    cuts = Math.max(0, Math.min(cuts, Math.floor(cols / 2) - 1));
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

/**
 * Sizes a block, then decides whether it turns: districts mostly do, and so
 * do very big parts of a district. A turned block keeps its own size in
 * `inner` and takes the box its turned self (plus ring street) needs.
 */
function sizeBlock(block, rand) {
  sizeBlockInner(block, rand);
  const straight = rand() < TURN_STRAIGHT_CHANCE;
  const amount = 0.35 + 0.65 * rand();
  const sign = rand() < 0.5 ? -1 : 1;
  const files = allFiles(block).length;
  const size = Math.max(block.w, block.d);
  const eligible = block.depth === 1 ? files >= TURN_MIN_FILES : files >= TURN_PART_FILES;
  if (straight || !eligible || size < 22) return;
  const angle = sign * amount * Math.min(TURN_MAX, Math.atan(TURN_SPAN / size));
  const pad = LOCAL_STREET + RING_MARGIN;
  const c = Math.abs(Math.cos(angle));
  const sn = Math.abs(Math.sin(angle));
  block.turn = { angle, w: block.w, d: block.d };
  block.w = (block.turn.w + pad * 2) * c + (block.turn.d + pad * 2) * sn;
  block.d = (block.turn.w + pad * 2) * sn + (block.turn.d + pad * 2) * c;
}

/** Bottom-up: sizes each block to fit its loose-file grid plus child blocks. */
function sizeBlockInner(block, rand) {
  const items = [];
  if (block.files.length) {
    block.grid = gridMetrics(block.files, rand);
    items.push({ kind: 'grid', w: block.grid.w, d: block.grid.d });
  }
  for (const child of block.children) {
    sizeBlock(child, rand);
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
  const { w, d, holes, rows } = shelfPack(items, gap);
  block.items = items;
  block.holes = holes;
  block.shelf = rows;
  block.gap = gap;
  block.w = w;
  block.d = d;
}

/** Packs rects into roughly square rows, tallest first. Mutates x/y on items. */
function shelfPack(items, gap) {
  const totalArea = items.reduce((s, it) => s + it.w * it.d, 0);
  const maxW = Math.max(...items.map((it) => it.w));
  const budget = Math.max(Math.sqrt(totalArea) * 1.15, maxW);
  const maxPerRow = Math.max(1, Math.ceil(Math.sqrt(items.length)));

  const ordered = [...items].sort((a, b) => b.d - a.d);
  let x = 0;
  let y = 0;
  let rowDepth = 0;
  let inRow = 0;
  let width = 0;
  const rows = [];
  let row = [];

  for (const it of ordered) {
    if ((x > 0 && x + it.w > budget) || inRow >= maxPerRow) {
      rows.push({ y, depth: rowDepth, items: row });
      y += rowDepth + gap;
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
  rows.push({ y, depth: rowDepth, items: row });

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
  if (block.turn) {
    placeTurned(block, x, y, anchor, ctx);
    return;
  }
  const flipX = anchor.x > x + block.w / 2;
  const flipZ = anchor.z > y + block.d / 2;
  for (const item of block.items) {
    const ix = x + (flipX ? block.w - item.x - item.w : item.x);
    const iz = y + (flipZ ? block.d - item.y - item.d : item.y);

    if (item.kind === 'grid') layoutGrid(block.files, block.grid, ix, iz, anchor, ctx);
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
        const z = pz(row.y + row.depth + g / 2);
        ctx.streets.push([x, z, x + block.w, z, LOCAL_OPTS]);
      }
      row.items.slice(0, -1).forEach((it) => {
        const sx = px(it.x + it.w + g / 2);
        const za = pz(r > 0 ? row.y - g / 2 : row.y);
        const zb = pz(last ? row.y + row.depth : row.y + row.depth + g / 2);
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
 * Places a turned block in its box at (x, y): laid out straight in its own
 * frame, then turned by its angle about the box centre, with a ring street
 * round it, links out to the streets beyond, and trees on the green wedges
 * at the corners. Turned rects keep their size, move their centre and add
 * the angle to their `heading`.
 */
function placeTurned(block, x, y, anchor, ctx) {
  const { angle } = block.turn;
  const g = { w: block.turn.w, d: block.turn.d };
  const item = { w: block.w, d: block.d };
  const { rand } = ctx;
  const cx = x + item.w / 2;
  const cz = y + item.d / 2;
  const c = Math.cos(angle);
  const sn = Math.sin(angle);
  // Grid-local (0..w, 0..d) to world, and back. Same turn as a heading of
  // `angle` in scene.js: local +x goes to (cos, -sin).
  const toWorld = (lx, lz) => {
    const u = lx - g.w / 2;
    const v = lz - g.d / 2;
    return [cx + u * c + v * sn, cz - u * sn + v * c];
  };
  const toLocal = (wx, wz) => {
    const dx = wx - cx;
    const dz = wz - cz;
    return [g.w / 2 + dx * c - dz * sn, g.d / 2 + dx * sn + dz * c];
  };

  const [ax, az] = toLocal(anchor.x, anchor.z);
  const local = { ...ctx, buildings: [], cityBlocks: [], streets: [], pockets: [], trees: [] };
  placeBlock({ ...block, turn: null, w: g.w, d: g.d }, 0, 0, { x: ax, z: az }, local);

  const move = (r) => {
    const [wx, wz] = toWorld(r.x + r.width / 2, r.y + r.depth / 2);
    return { ...r, x: wx - r.width / 2, y: wz - r.depth / 2, heading: (r.heading || 0) + angle };
  };
  for (const b of local.buildings) ctx.buildings.push(move(b));
  for (const b of local.cityBlocks) ctx.cityBlocks.push(move(b));
  for (const p of local.pockets) ctx.pockets.push(move(p));
  for (const t of local.trees) {
    const [wx, wz] = toWorld(t.x, t.z);
    ctx.trees.push({ ...t, x: wx, z: wz });
  }
  for (const [x1, z1, x2, z2, o] of local.streets) ctx.streets.push([...toWorld(x1, z1), ...toWorld(x2, z2), o]);

  // The ring street, half a street out from the blocks.
  const h = LOCAL_STREET / 2;
  const ring = [[-h, -h], [g.w + h, -h], [g.w + h, g.d + h], [-h, g.d + h]].map(([lx, lz]) => toWorld(lx, lz));
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % 4];
    ctx.streets.push([a[0], a[1], b[0], b[1], LOCAL_OPTS]);
  });

  // Links out: carry some of the grid's own streets on across the seam
  // (scene.js extends each link straight on until it meets a street).
  const sides = [[], [], [], []]; // top, right, bottom, left: positions along the side
  const near = (a, b) => Math.abs(a - b) < 0.5;
  for (const [x1, z1, x2, z2] of local.streets) {
    for (const [px, pz] of [[x1, z1], [x2, z2]]) {
      if (near(pz, 0)) sides[0].push(px);
      else if (near(px, g.w)) sides[1].push(pz);
      else if (near(pz, g.d)) sides[2].push(px);
      else if (near(px, 0)) sides[3].push(pz);
    }
  }
  const links = [];
  sides.forEach((list, side) => {
    const length = side % 2 === 0 ? g.w : g.d;
    let picks = [...new Set(list.map((v) => Math.round(v * 2) / 2))].filter((v) => v > 2 && v < length - 2);
    if (!picks.length) picks = [length / 2];
    // Every street on short sides; about every other one on long sides.
    picks = picks.filter((_, i) => picks.length <= 2 || i % 2 === 0 || rand() < 0.3);
    for (const t of picks) {
      const [px, pz, ox, oz] =
        side === 0 ? [t, -h, 0, -1] : side === 1 ? [g.w + h, t, 1, 0] : side === 2 ? [t, g.d + h, 0, 1] : [-h, t, -1, 0];
      const a = toWorld(px, pz);
      const b = toWorld(px + ox * 1.5, pz + oz * 1.5);
      ctx.streets.push([a[0], a[1], b[0], b[1], { ...LOCAL_OPTS, reach: 90 }]);
      links.push({ x: a[0], z: a[1], ux: b[0] - a[0], uz: b[1] - a[1] });
    }
  });

  // Trees on the green wedges between the turned grid and its box.
  const pad = h * 2 + 1;
  const count = Math.round((item.w * item.d - (g.w + pad * 2) * (g.d + pad * 2)) / 26);
  for (let i = 0; i < count * 2 && i < 600; i++) {
    const wx = x + 1.5 + rand() * (item.w - 3);
    const wz = y + 1.5 + rand() * (item.d - 3);
    const [lx, lz] = toLocal(wx, wz);
    if (lx > -pad && lx < g.w + pad && lz > -pad && lz < g.d + pad) continue;
    // Keep clear of the link roads crossing the wedge.
    const onLink = links.some((l) => {
      const len = Math.hypot(l.ux, l.uz) || 1;
      const ux = l.ux / len;
      const uz = l.uz / len;
      const along = (wx - l.x) * ux + (wz - l.z) * uz;
      return along > -2 && Math.abs((wx - l.x) * uz - (wz - l.z) * ux) < 6.5;
    });
    if (onLink) continue;
    ctx.trees.push({ x: wx, z: wz, s: 0.6 + rand() * 0.6 });
  }
}

/**
 * Fills a neighbourhood grid with buildings, tallest in the lots closest to
 * downtown. Buildings stand at the front of their lot, facing the street,
 * leaving yards and courtyards behind; it also records the grid's blocks and
 * streets.
 */
function layoutGrid(files, grid, x, y, anchor, ctx) {
  const { rand } = ctx;
  const cells = [];
  grid.bands.forEach((band, b) => {
    const top = y + band.z;
    const before = b > 0 ? grid.bands[b - 1].gapAfter : 0;
    band.segments.forEach((seg, s) => {
      ctx.cityBlocks.push({ x: x + seg.x, y: top, width: seg.w, depth: band.depth });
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
          cells.push({ cx, cz: rz, cw: lot.w, cd: depth, front, dist: Math.hypot(cx + lot.w / 2 - anchor.x, rz + depth / 2 - anchor.z) });
        }
        rz += depth;
      });
    });
    if (band.gapAfter) {
      const sz = top + band.depth + band.gapAfter / 2;
      ctx.streets.push([x, sz, x + grid.w, sz, band.avenue ? AVENUE_OPTS : LOCAL_OPTS]);
    }
  });

  cells.sort((a, b) => a.dist - b.dist);
  const ordered = [...files].sort((a, b) => (b.size || 0) - (a.size || 0));

  ordered.forEach((file, i) => {
    const { cx, cz, cw, cd, front } = cells[i];
    const fileSize = file.size || 0;
    const roomX = cw - BUILDING_GAP;
    const roomZ = cd - BUILDING_GAP;
    const t = (computeBuildingFootprint(fileSize) - MIN_BUILDING_SIZE) / (MAX_BUILDING_SIZE - MIN_BUILDING_SIZE);
    // Wide along the street (frontages nearly touch, like a real street
    // wall), less deep, so yards open up behind.
    const width = Math.max(roomX * Math.min(0.97, 0.78 + 0.17 * t + rand() * 0.06), 0.3);
    const depth = Math.max(roomZ * Math.min(0.95, 0.58 + 0.3 * t + rand() * 0.12), 0.3);
    const setback = BUILDING_GAP / 2 + rand() * Math.min(0.6, (roomZ - depth) * 0.3);
    const bx = cx + cw / 2 - width / 2 + (roomX - width) * (rand() - 0.5) * 0.5;
    const by = front < 0 ? cz + setback : front > 0 ? cz + cd - setback - depth : cz + cd / 2 - depth / 2;
    const height = fileHeight(fileSize);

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
