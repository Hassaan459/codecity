// src/traffic.js
//
// Cars driving the road network from roads.js. Each car keeps to the right
// of its street, follows the car ahead at a safe gap, stops for red lights,
// and at every junction picks a way on (mostly straight ahead, often a turn)
// and swings round the corner along a smooth curve.
//
// Plain data: scene.js reads each car's pose and draws it.

const STOP_GAP = 1.6; // bumper-to-bumper gap when queueing
const ACCEL = 4;
const BRAKE = 10;
const SIGNAL_CYCLE = 22; // seconds: green, amber and red for both directions

/**
 * Puts traffic lights at busy city junctions: sets each such node's
 * `signal` to an index into the returned list (others get -1).
 */
// Height of the road surface that cars drive on (see buildStreets).
const ROAD_Y = 0.1;

export function planSignals(graph, rand) {
  const { nodes, edges } = graph;
  const signals = [];
  nodes.forEach((n, i) => {
    n.signal = -1;
    if (n.edges.length < 3) return;
    const city = n.edges.every((e) => ['arterial', 'avenue', 'local'].includes(edges[e].kind) && !edges[e].elev);
    const busy = n.edges.some((e) => edges[e].kind !== 'local');
    // Junctions a few metres apart (a jogged street) share one set of
    // lights: the first gets them, its close neighbour goes without.
    const crowded = n.edges.some((e) => {
      const edge = edges[e];
      const other = nodes[edge.a === i ? edge.b : edge.a];
      return edge.len < 18 && other.signal >= 0;
    });
    if (city && busy && !crowded && (n.edges.length >= 4 || rand() < 0.6)) {
      n.signal = signals.length;
      signals.push({ node: i, offset: rand() * SIGNAL_CYCLE });
    }
  });
  return signals;
}

/** 'green' | 'amber' | 'red' for traffic heading (ux, uz) into a signal. */
export function signalState(sig, ux, uz, now) {
  const group = Math.abs(ux) >= Math.abs(uz) ? 0 : 1;
  const t = (now + sig.offset) % SIGNAL_CYCLE;
  const half = SIGNAL_CYCLE / 2;
  const local = group === 0 ? t : (t + half) % SIGNAL_CYCLE;
  if (local < half - 3) return 'green';
  if (local < half - 1) return 'amber';
  return 'red';
}

/**
 * @param {ReturnType<import('./roads.js').buildRoadGraph>} graph  with signals planned
 * @param {ReturnType<typeof planSignals>} signals
 * @param {() => number} rand
 * @param {{count: number, types: Array<{length: number, weight: number}>}} options
 *   The last type is the slow one (buses).
 */
export function createTraffic(graph, signals, rand, { count, types }) {
  const { nodes, edges } = graph;
  const usable = edges.map((e, i) => i).filter((i) => edges[i].cars);
  if (!usable.length || count <= 0) return null;

  // How far from a node's centre a car leaves the straight and starts its
  // turn: about half the widest road meeting there.
  const clearAt = (edge, node) => Math.min(nodes[node].width * 0.5 + 0.6, edges[edge].len * 0.45);
  const laneOffset = (e) => Math.min(2, Math.max(0.95, e.width * 0.15));

  // --- Cars --------------------------------------------------------------------------
  const totalWeight = types.reduce((s, t) => s + t.weight, 0);
  const pickType = () => {
    let r = rand() * totalWeight;
    for (let i = 0; i < types.length; i++) {
      r -= types[i].weight;
      if (r <= 0) return i;
    }
    return 0;
  };
  const lengths = usable.map((i) => edges[i].len);
  const totalLen = lengths.reduce((a, b) => a + b, 0);
  const cars = [];
  for (let k = 0; k < count; k++) {
    let r = rand() * totalLen;
    let edge = usable[0];
    for (let i = 0; i < usable.length; i++) {
      r -= lengths[i];
      if (r <= 0) {
        edge = usable[i];
        break;
      }
    }
    const e = edges[edge];
    const dir = rand() < 0.5 ? 1 : -1;
    const from = dir > 0 ? e.a : e.b;
    const to = dir > 0 ? e.b : e.a;
    const s0 = clearAt(edge, from);
    const s1 = e.len - clearAt(edge, to);
    const type = pickType();
    const cruise = (e.kind === 'local' ? 5.5 : 8) + rand() * 3;
    cars.push({
      type,
      length: types[type].length,
      edge,
      dir,
      s: s0 + rand() * Math.max(0, s1 - s0),
      speed: cruise * 0.5,
      cruise: type === types.length - 1 ? cruise * 0.8 : cruise,
      turn: null,
      x: 0,
      z: 0,
      y: ROAD_Y,
      heading: 0,
    });
  }

  const dirOf = (e, dir) => [e.dx * dir, e.dz * dir];

  function pose(car) {
    if (car.turn) {
      const { p0, c, p1, u } = car.turn;
      const a = 1 - u;
      car.x = a * a * p0[0] + 2 * a * u * c[0] + u * u * p1[0];
      car.z = a * a * p0[1] + 2 * a * u * c[1] + u * u * p1[1];
      const tx = 2 * a * (c[0] - p0[0]) + 2 * u * (p1[0] - c[0]);
      const tz = 2 * a * (c[1] - p0[1]) + 2 * u * (p1[1] - c[1]);
      if (tx * tx + tz * tz > 1e-8) car.heading = Math.atan2(-tz, tx);
      car.y = ROAD_Y;
      return;
    }
    const e = edges[car.edge];
    const [ux, uz] = dirOf(e, car.dir);
    const off = laneOffset(e);
    const bx = car.dir > 0 ? e.x1 : e.x2;
    const bz = car.dir > 0 ? e.z1 : e.z2;
    car.x = bx + ux * car.s - uz * off;
    car.z = bz + uz * car.s + ux * off;
    car.heading = Math.atan2(-uz, ux);
    // Bridges: climb onto the deck from either end.
    car.y = e.elev ? Math.max(ROAD_Y, e.elev * Math.min(1, Math.min(car.s, e.len - car.s) / 6)) : ROAD_Y;
  }

  /** Picks the way on at the node ahead and builds the curve round the corner. */
  function startTurn(car) {
    const e = edges[car.edge];
    const node = car.dir > 0 ? e.b : e.a;
    const n = nodes[node];
    const [ux, uz] = dirOf(e, car.dir);
    const options = n.edges.filter((i) => i !== car.edge && edges[i].cars);
    let next = car.edge;
    let nextDir = -car.dir;
    if (options.length) {
      let total = 0;
      const weights = options.map((i) => {
        const o = edges[i];
        const odir = o.a === node ? 1 : -1;
        const [vx, vz] = dirOf(o, odir);
        const straight = ux * vx + uz * vz;
        const w = (0.6 + Math.max(0, straight) * 2.2) * (o.kind === 'local' ? 0.7 : 1.2);
        total += w;
        return w;
      });
      let r = rand() * total;
      for (let k = 0; k < options.length; k++) {
        r -= weights[k];
        if (r <= 0) {
          next = options[k];
          break;
        }
      }
      if (next === car.edge) next = options[options.length - 1];
      nextDir = edges[next].a === node ? 1 : -1;
    }

    const o = edges[next];
    const [vx, vz] = dirOf(o, nextDir);
    const offIn = laneOffset(e);
    const offOut = laneOffset(o);
    const clIn = clearAt(car.edge, node);
    const clOut = clearAt(next, node);
    const p0 = [car.x, car.z];
    const p1 = [n.x + vx * clOut - vz * offOut, n.z + vz * clOut + vx * offOut];
    // Control point: where the incoming and outgoing lanes would cross.
    let c;
    const den = ux * vz - uz * vx;
    if (Math.abs(den) > 0.08) {
      const t = ((p1[0] - p0[0]) * vz - (p1[1] - p0[1]) * vx) / den;
      c = t > 0 && t < clIn * 4 + 6 ? [p0[0] + ux * t, p0[1] + uz * t] : [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
    } else if (ux * vx + uz * vz > 0) {
      c = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
    } else {
      // U-turn at a dead end: swing out past the end and back.
      const reach = clIn + offIn + 2;
      c = [n.x + ux * reach, n.z + uz * reach];
    }
    const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const len = (Math.hypot(c[0] - p0[0], c[1] - p0[1]) + Math.hypot(p1[0] - c[0], p1[1] - c[1]) + chord) / 2;
    car.turn = { p0, c, p1, u: 0, len: Math.max(len, 0.5), next, nextDir, clOut };
  }

  // Cars grouped by the lane they're on, front first, to find who's ahead.
  const laneKey = (car) => car.edge * 2 + (car.dir > 0 ? 0 : 1);

  function step(delta, now) {
    const lanes = new Map();
    for (const car of cars) {
      if (car.turn) continue;
      const key = laneKey(car);
      if (!lanes.has(key)) lanes.set(key, []);
      lanes.get(key).push(car);
    }
    for (const list of lanes.values()) list.sort((a, b) => b.s - a.s);

    for (const list of lanes.values()) {
      list.forEach((car, idx) => {
        const e = edges[car.edge];
        const node = car.dir > 0 ? e.b : e.a;
        const end = e.len - clearAt(car.edge, node);
        let target = car.cruise;

        // Keep a safe gap behind the car in front.
        const leader = list[idx - 1];
        if (leader) {
          const gap = leader.s - car.s - (leader.length + car.length) / 2 - STOP_GAP;
          target = Math.min(target, Math.max(0, gap) * 1.6);
        }
        // Stop at the line on red (and on amber unless too close to stop).
        const n = nodes[node];
        if (n.signal >= 0 && signals[n.signal]) {
          const [ux, uz] = dirOf(e, car.dir);
          const state = signalState(signals[n.signal], ux, uz, now);
          const toLine = end - 0.4 - car.length / 2 - car.s;
          if (state === 'red' || (state === 'amber' && toLine > 2.5)) {
            if (toLine > -0.2) target = Math.min(target, Math.max(0, toLine) * 1.4);
          }
        }
        // Ease off before a corner.
        target = Math.min(target, 3 + Math.max(0, end - car.s) * 0.8);

        const dv = target - car.speed;
        car.speed = Math.max(0, car.speed + Math.max(-BRAKE * delta, Math.min(ACCEL * delta, dv)));
        car.s += car.speed * delta;
        if (car.s >= end) {
          car.s = end;
          pose(car);
          startTurn(car);
        }
      });
    }

    for (const car of cars) {
      if (car.turn) {
        const turnSpeed = Math.max(2.5, Math.min(car.speed, 4.5));
        car.speed = turnSpeed;
        car.turn.u += (turnSpeed * delta) / car.turn.len;
        if (car.turn.u >= 1) {
          const { next, nextDir, clOut } = car.turn;
          car.turn = null;
          car.edge = next;
          car.dir = nextDir;
          car.s = clOut;
        }
      }
      pose(car);
    }
  }

  cars.forEach(pose);
  return { cars, signals, step };
}
