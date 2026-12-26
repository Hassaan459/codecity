// src/traffic.js
//
// Cars driving the road network from roads.js. Each car keeps to a lane on
// the right of its street (arterials have two each way), follows the car
// ahead in its lane at a safe gap, stops at the line for red lights,
// and at every junction picks a way on (mostly straight ahead, often a turn)
// and swings round the corner along a smooth curve.
//
// Plain data: scene.js reads each car's pose and draws it.

import { laneOffsets, roadJunctions, roadElevation, carriageWidth, junctionContains } from './road-profile.js';

const STOP_GAP = 1.6; // bumper-to-bumper gap when queueing
const ACCEL = 7;
const BRAKE = 18;
const SIGNAL_CYCLE = 22; // seconds: green, amber and red for both directions
// At a red light cars wait this far back from where they'd start turning,
// behind the zebra crossing scene.js paints in between.
export const STOP_LINE = 3.4;
// Traffic lights never stand closer together than this.
const SIGNAL_SPACING = 34;

// Height of the road surface that cars drive on (see buildStreets).
const ROAD_Y = 0.1;

const MAIN = { arterial: 2, avenue: 1 };

/**
 * Puts traffic lights at the city's main junctions: where two main roads
 * (arterials and avenues) cross, or one meets another at a T. A main road
 * passing a local side street gets none. The most important junctions are
 * served first, and no two sets of lights stand within SIGNAL_SPACING. Sets
 * each such node's `signal` to an index into the returned list (others get -1).
 */
export function planSignals(graph, rand) {
  const { nodes, edges } = graph;
  const signals = [];
  const candidates = [];
  nodes.forEach((n, i) => {
    n.signal = -1;
    if (n.edges.length < 3) return;
    const list = n.edges.map((e) => edges[e]);
    if (!list.every((e) => ['arterial', 'avenue', 'local'].includes(e.kind) && !e.elev)) return;
    const main = list.filter((e) => MAIN[e.kind]);
    if (main.length < 3) return;
    // Both directions must carry a main road: one running across the other.
    const across = main.some((e) => Math.abs(e.dx) > 0.7) && main.some((e) => Math.abs(e.dz) > 0.7);
    if (!across) return;
    const rank = main.reduce((s, e) => s + MAIN[e.kind], 0) + (n.edges.length >= 4 ? 1 : 0);
    candidates.push({ i, rank, roll: rand() });
  });
  candidates.sort((a, b) => b.rank - a.rank || a.roll - b.roll);
  const taken = [];
  for (const { i, rank, roll } of candidates) {
    const n = nodes[i];
    // T-junctions of two avenues only sometimes get lights.
    if (rank < 4 && roll > 0.6) continue;
    if (taken.some((t) => Math.hypot(t.x - n.x, t.z - n.z) < SIGNAL_SPACING)) continue;
    taken.push(n);
    n.signal = signals.length;
    signals.push({ node: i, offset: rand() * SIGNAL_CYCLE });
  }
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
  const junctions = roadJunctions(edges);
  const clearAt = (edge, node) => {
    const e = edges[edge];
    const clearance = junctions.clearance(e, node);
    // Leave room for a turnaround before a flat terminal.
    return nodes[node].edges.length === 1 && !junctions.polygons.has(node)
      ? Math.min(Math.max(3.2, clearance), e.len * 0.45) : clearance;
  };
  const lanesOf = edges.map(e => laneOffsets(e));
  const laneOffset = (edgeIndex, lane, direction) => {
    const offs = laneOffsets(edges[edgeIndex], direction);
    return offs[Math.min(lane, offs.length - 1)];
  };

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
  const lanes = new Map();
  const keyOf = (edge, dir, lane) => edge * 4 + (dir > 0 ? 0 : 2) + lane;
  const laneKey = (car) => keyOf(car.edge, car.dir, car.lane);
  const occupied = new Map();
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
    const cruise = (e.kind === 'residential' ? 6 : e.kind === 'local' ? 9 : e.kind === 'collector' ? 11 : 13) + rand() * 4;
    const lane = Math.floor(rand() * lanesOf[edge].length);
    const length = types[type].length;
    const room = s1 - s0 - length - STOP_LINE;
    const s = s0 + length / 2 + rand() * room;
    if (room < 0) continue;
    const key = keyOf(edge, dir, lane);
    if (!lanes.has(key)) lanes.set(key, []);
    const queue = lanes.get(key);
    if (queue.some(other => Math.abs(other.s - s) < (length + other.length) / 2 + STOP_GAP)) continue;
    const car = {
      type,
      length,
      edge,
      dir,
      lane,
      s,
      speed: cruise * 0.5,
      cruise: type === types.length - 1 ? cruise * 0.8 : cruise,
      turn: null,
      x: 0,
      z: 0,
      y: ROAD_Y,
      heading: 0,
    };
    cars.push(car);
    queue.push(car);
  }
  if (!cars.length) return null;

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
      car.pitch = 0;
      return;
    }
    const e = edges[car.edge];
    const [ux, uz] = dirOf(e, car.dir);
    const off = laneOffset(car.edge, car.lane, car.dir);
    const bx = car.dir > 0 ? e.x1 : e.x2;
    const bz = car.dir > 0 ? e.z1 : e.z2;
    car.x = bx + ux * car.s - uz * off;
    car.z = bz + uz * car.s + ux * off;
    car.heading = Math.atan2(-uz, ux);
    // Bridges: climb onto the deck from either end.
    const along = car.dir > 0 ? car.s : e.len - car.s;
    car.y = roadElevation(e, along);
    car.pitch = Math.atan2(roadElevation(e, along + 1.3*car.dir) - roadElevation(e, along - 1.3*car.dir),2.6);
  }

  /** Picks the way on at the node ahead and builds the curve round the corner. */
  function planTurn(car) {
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
    // Lane on the way out: a right turn keeps to the kerb lane, a left turn
    // to the inner one; straight on stays in lane (or picks one).
    const cross = ux * vz - uz * vx; // > 0: turning right (screen +z is south)
    const outLanes = lanesOf[next].length;
    let nextLane;
    if (outLanes === 1) nextLane = 0;
    else if (ux * vx + uz * vz > 0.7) nextLane = lanesOf[car.edge].length === 2 ? car.lane : Math.floor(rand() * 2);
    else nextLane = cross > 0 ? 1 : 0;
    const offIn = laneOffset(car.edge, car.lane, car.dir);
    const offOut = laneOffset(next, nextLane, nextDir);
    const clIn = clearAt(car.edge, node);
    const clOut = clearAt(next, node);
    const p0 = [n.x - ux * clIn - uz * offIn, n.z - uz * clIn + ux * offIn];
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
      // Turn around inside the turning head or before a flat terminal.
      const reach = junctions.polygons.has(node) ? Math.min(4, clIn + 1) : -0.5;
      c = [n.x + ux * reach, n.z + uz * reach];
    }
    // Acute or unequal-width approaches can put the tangent intersection
    // outside the paved junction. Move its control point toward the centre
    // until the curve stays on the incoming road, junction or outgoing road.
    const onRoad = (road, x, z) => {
      const dx = x - road.x1, dz = z - road.z1;
      const along = dx * road.dx + dz * road.dz;
      return along >= junctions.trim(road,road.a)-0.0001 && along <= road.len-junctions.trim(road,road.b)+0.0001 &&
        Math.abs(-dx * road.dz + dz * road.dx) <= carriageWidth(road) / 2 - 0.2;
    };
    const fits = control => {
      for (let k = 1; k < 24; k++) {
        const t = k / 24, a = 1 - t;
        const x = a*a*p0[0] + 2*a*t*control[0] + t*t*p1[0];
        const z = a*a*p0[1] + 2*a*t*control[1] + t*t*p1[1];
        if (!onRoad(e,x,z) && !onRoad(o,x,z) &&
            !junctionContains(junctions.polygons.get(node),x,z)) return false;
      }
      return true;
    };
    for (let k = 0; k < 8 && !fits(c); k++) {
      c = [(c[0] + n.x) / 2, (c[1] + n.z) / 2];
    }
    const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const len = (Math.hypot(c[0] - p0[0], c[1] - p0[1]) + Math.hypot(p1[0] - c[0], p1[1] - c[1]) + chord) / 2;
    return { node, p0, c, p1, u: 0, len: Math.max(len, 0.5), next, nextDir, nextLane, clOut };
  }

  // Cars grouped by the lane they're on, front first, to find who's ahead.
  function step(delta, now) {
    for (const queue of lanes.values()) queue.length = 0;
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
        let limit = end;
        const leader = list[idx - 1];
        if (leader) {
          limit = Math.min(limit, leader.s - (leader.length + car.length) / 2 - STOP_GAP);
        }
        // Reserve a junction before crossing the stop bar. Once committed,
        // finish crossing even if the light changes under the car.
        const n = nodes[node];
        const line = end - STOP_LINE - car.length / 2;
        const distance = line - car.s;
        const braking = car.speed * car.speed / (2 * BRAKE);
        if (occupied.get(node) !== car && distance <= braking + 4) {
          const signal = signals[n.signal];
          const state = signal ? signalState(signal, e.dx, e.dz, now) : 'green';
          let wait = leader || occupied.has(node) || state === 'red' ||
            (state === 'amber' && distance >= braking);
          if (!wait) {
            car.route ??= planTurn(car);
            const route = car.route;
            const exit = lanes.get(keyOf(route.next, route.nextDir, route.nextLane));
            const tail = exit?.[exit.length - 1];
            wait = tail && tail.s - route.clOut < (tail.length + car.length) / 2 + STOP_GAP;
            if (!wait) {
              occupied.set(node, car);
              car.blocked = 0;
            } else {
              // Reconsider a backed-up exit so a ring of short links cannot
              // leave every driver waiting indefinitely for the next one.
              car.blocked = (car.blocked || 0) + delta;
              if (car.blocked >= 1.5 && n.edges.length > 2) {
                car.route = null;
                car.blocked = 0;
              }
            }
          }
          if (wait) limit = Math.min(limit, line);
        }
        const gap = Math.max(0, limit - car.s);
        if (limit < end) target = Math.min(target, gap * 2, Math.sqrt(2 * BRAKE * gap));
        // Ease off before a corner.
        target = Math.min(target, 5 + Math.max(0, end - car.s) * 1.2);

        const dv = target - car.speed;
        car.speed = Math.max(0, car.speed + Math.max(-BRAKE * delta, Math.min(ACCEL * delta, dv)));
        car.s += Math.min(gap, car.speed * delta);
        if (car.s >= end) {
          car.s = end;
          car.turn = car.route;
          car.route = null;
        }
      });
    }

    for (const car of cars) {
      if (car.turn) {
        const turnSpeed = Math.max(4, Math.min(car.speed, 7));
        car.speed = turnSpeed;
        car.turn.u += (turnSpeed * delta) / car.turn.len;
        if (car.turn.u >= 1) {
          const { next, nextDir, nextLane, clOut } = car.turn;
          occupied.delete(car.turn.node);
          car.turn = null;
          car.edge = next;
          car.dir = nextDir;
          car.lane = nextLane;
          car.s = clOut;
        }
      }
      pose(car);
    }
  }

  cars.forEach(pose);
  return { cars, signals, step };
}
