// Distances are world metres, calibrated against the existing 4.2 x 2 m coupe.
// Width is the entire reserved corridor; sidewalks and parking are accounted for
// independently of the running lanes. Suburban pavements sit outside the road.
export const ROAD_LEVEL = 0.1;
export const PLOT_SIDEWALK = 0.8;
export const LOCAL_ROAD = { kind: 'local', width: 7, sidewalk: 0.8, lanes: 1, lamps: 24, dashes: false };
export const AVENUE_ROAD = { kind: 'avenue', width: 10, sidewalk: 1, parking: 2, lanes: 1, lamps: 17, dashes: true };
export const ARTERIAL_ROAD = { kind: 'arterial', width: 13.6, sidewalk: 1.2, lanes: 2, lamps: 15, dashes: true };
export const COLLECTOR_ROAD = { kind: 'collector', width: 7, sidewalk: 0, outsideWalk: 1.1, lanes: 1, lamps: 26, dashes: true, reach: 0 };
export const RESIDENTIAL_ROAD = { kind: 'residential', width: 5.6, sidewalk: 0, outsideWalk: 1.1, lanes: 1, lamps: 34, dashes: false, reach: 0 };
export const BRIDGE_ROAD = { kind: 'collector', width: 8.6, sidewalk: 1.2, lanes: 1, lamps: 19, dashes: true, reach: 0 };
export function ringRoad(urban) {
  return urban >= 0.72 ? { ...ARTERIAL_ROAD, ring: true } : { kind: 'avenue', width: 9.2 + urban * 1.1, sidewalk: 1.15, lanes: 1, lamps: 19, dashes: true, ring: true };
}
export const carriageWidth = e => e.width - 2 * (e.sidewalk ?? 0);
export const parkingWidth = e => e.parking ?? 0;
export const travelWidth = e => carriageWidth(e) - parkingWidth(e);
export const travelCenter = e => -parkingWidth(e) / 2;
export const laneWidth = e => Math.min(3.4, travelWidth(e) / (2 * e.lanes));
export function laneOffsets(e, direction = 1) {
  const width = laneWidth(e);
  return Array.from({ length: e.lanes }, (_, i) => width * (i + 0.5) + direction * travelCenter(e));
}

// An elevation profile is defined in the coordinate of the entire crossing.
// Graph splitting preserves this coordinate, so no new ramp appears at a split.
export function roadElevation(edge, along) {
  const p = edge.profile;
  if (!p) return ROAD_LEVEL;
  const x = edge.x1 + edge.dx * along, z = edge.z1 + edge.dz * along;
  const t = (x - p.x) * p.dx + (z - p.z) * p.dz;
  const points = p.points;
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (t > points[i][0]) continue;
    const [a, h] = points[i - 1], [b, k] = points[i];
    return h + (k - h) * (t - a) / (b - a);
  }
  return points[points.length - 1][1];
}
export function roadSamples(edge, from = 0, to = edge.len) {
  if (!edge.profile) return [from, to];
  const p = edge.profile;
  const origin = (edge.x1 - p.x) * p.dx + (edge.z1 - p.z) * p.dz;
  const sign = edge.dx * p.dx + edge.dz * p.dz;
  const samples = p.points.map(([t]) => (t - origin) / sign).filter(t => t > from + 0.0001 && t < to - 0.0001);
  return [from, ...samples.sort((a,b) => a-b), to];
}

// The rendered outline is clockwise. Include a small curb tolerance for
// vehicle collision and ensure adjacent asphalt cuts share their boundary.
export function junctionContains(points, x, z, shoulder = 0) {
  if (!points) return false;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i+1)%points.length];
    const dx = b[0]-a[0], dz = b[1]-a[1];
    if (dx*(z-a[1])-dz*(x-a[0]) > (shoulder+0.0001)*Math.hypot(dx,dz)) return false;
  }
  return true;
}

// A junction must include each entire approach cut. Sorting the corners by
// angle alone can interleave short and wide approaches, leaving small notches.
function junctionOutline(corners) {
  const points = [...corners].sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  const cross = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
  const half = ordered => {
    const hull = [];
    for (const point of ordered) {
      while (hull.length >= 2 && cross(hull[hull.length-2],hull[hull.length-1],point) <= 0.000001) hull.pop();
      hull.push(point);
    }
    return hull.slice(0,-1);
  };
  return [...half(points), ...half(points.reverse())].reverse();
}

// The same approach cuts and junction polygons feed the renderer and driver.
// An ordinary end is flat; a residential cul-de-sac has a rounded turning head.
export function roadJunctions(edges) {
  const nodes = new Map();
  for (const e of edges) for (const id of [e.a, e.b]) {
    if (!nodes.has(id)) nodes.set(id, { x: id === e.a ? e.x1 : e.x2, z: id === e.a ? e.z1 : e.z2, edges: [], width: 0 });
    const n = nodes.get(id);
    n.edges.push(e);
    n.width = Math.max(n.width, carriageWidth(e));
  }
  const trims = new Map();
  const polygons = new Map();
  for (const [id, n] of nodes) {
    const corners = [];
    for (const e of n.edges) {
      const half = carriageWidth(e) / 2;
      const dir = e.a === id ? 1 : -1;
      const ux = e.dx * dir, uz = e.dz * dir;
      const residentialEnd = n.edges.length === 1 && e.kind === 'residential';
      const trim = n.edges.length > 1 ? Math.min(n.width / 2, e.len * 0.45)
        : residentialEnd ? Math.min(Math.sqrt(Math.max(0, 4.5 ** 2 - half ** 2)), e.len * 0.45) : 0;
      if (!trims.has(e)) trims.set(e, [0, 0]);
      trims.get(e)[e.a === id ? 0 : 1] = trim;
      if (residentialEnd) {
        const r = Math.hypot(trim, half), a = Math.atan2(half, trim);
        for (let i = 0; i <= 18; i++) {
          const angle = a + (2 * Math.PI - 2 * a) * i / 18;
          const t = r * Math.cos(angle), off = r * Math.sin(angle);
          corners.push([n.x + ux * t - uz * off, n.z + uz * t + ux * off]);
        }
      } else if (trim) {
        const x = n.x + ux * trim, z = n.z + uz * trim;
        corners.push([x - uz * half, z + ux * half], [x + uz * half, z - ux * half]);
      }
    }
    if (corners.length) {
      polygons.set(id, junctionOutline(corners));
    }
  }
  const trim = (edge, node) => trims.get(edge)?.[edge.a === node ? 0 : 1] ?? 0;
  const clearance = (edge, node) => Math.min(trim(edge,node) + (polygons.has(node) ? 0.45 : 0), edge.len * 0.45);
  return { nodes, polygons, trim, clearance };
}