import { carriageWidth, roadElevation, roadJunctions, laneOffsets } from './road-profile.js';
// Player car simulation. World distances are in scene units.
const STEP = 1 / 120;
const CELL_SIZE = 24;
const TOP_SPEED = 24;
const REVERSE_SPEED = 7;
const ROAD_HEIGHT = 0.1;
const TAU = Math.PI * 2;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const approach = (value, target, amount) => value + clamp(target - value, -amount, amount);
const key = (x, z) => `${Math.floor(x / CELL_SIZE)},${Math.floor(z / CELL_SIZE)}`;

export function createDrivingCourse(roads, isSolid) {
  const grid = new Map();
  const junctions = roadJunctions(roads);
  for (const road of roads) {
    const margin = Math.max(road.width / 2 + 1, junctions.nodes.get(road.a).width/2+5, junctions.nodes.get(road.b).width/2+5);
    const xMin = Math.floor((Math.min(road.x1, road.x2) - margin) / CELL_SIZE);
    const xMax = Math.floor((Math.max(road.x1, road.x2) + margin) / CELL_SIZE);
    const zMin = Math.floor((Math.min(road.z1, road.z2) - margin) / CELL_SIZE);
    const zMax = Math.floor((Math.max(road.z1, road.z2) + margin) / CELL_SIZE);
    for (let x = xMin; x <= xMax; x++) {
      for (let z = zMin; z <= zMax; z++) {
        const cell = `${x},${z}`;
        if (!grid.has(cell)) grid.set(cell, []);
        grid.get(cell).push(road);
      }
    }
  }

  function surface(x, z, shoulder = 0) {
    const candidates = grid.get(key(x, z));
    if (!candidates) return null;
    let altitude = null;
    for (const road of candidates) {
      const along = (x-road.x1)*road.dx+(z-road.z1)*road.dz;
      const across = -(x-road.x1)*road.dz+(z-road.z1)*road.dx;
      const reach = carriageWidth(road)/2 + (road.profile ? 0 : Math.min(shoulder,0.35));
      if (along >= junctions.trim(road,road.a)-0.0001 && along <= road.len-junctions.trim(road,road.b)+0.0001 && Math.abs(across)<=reach)
        altitude = Math.max(altitude ?? ROAD_HEIGHT,roadElevation(road,along));
      for (const id of [road.a,road.b]) {
        const poly = junctions.polygons.get(id);
        if (!poly) continue;
        let inside=true;
        for (let i=0;i<poly.length;i++) {
          const a=poly[i], b=poly[(i+1)%poly.length];
          if ((b[0]-a[0])*(z-a[1])-(b[1]-a[1])*(x-a[0]) > (Math.min(shoulder,0.35)+0.0001)*Math.hypot(b[0]-a[0],b[1]-a[1])) { inside=false; break; }
        }
        if (inside) altitude=Math.max(altitude ?? ROAD_HEIGHT,ROAD_HEIGHT);
      }
    }
    return altitude;
  }

  // Four points near the corners let the nose and tail catch a barrier
  // before the centre crosses it. Give ordinary curbs a small shoulder.
  function canPlace(x, z, yaw) {
    const floor = surface(x, z, 0.72);
    if (floor === null) return false;
    const s = Math.sin(yaw), c = Math.cos(yaw);
    for (const front of [-1.82, 1.82]) {
      for (const side of [-0.82, 0.82]) {
        const cx = x + s * front + c * side;
        const cz = z + c * front - s * side;
        if (surface(cx, cz, 0.72) === null || isSolid(cx, floor + 0.45, cz)) return false;
      }
    }
    return !isSolid(x, floor + 0.45, z);
  }

  function spawnNear(x, z, preferredRun = 0) {
    let best = Infinity;
    let spawn = null;
    for (const road of roads) {
      if (road.elev || road.width < 3 || road.len < 5) continue;
      const margin = Math.min(5, road.len / 2);
      const along = clamp((x - road.x1) * road.dx + (z - road.z1) * road.dz, margin, road.len - margin);
      for (const direction of [1, -1]) {
        const lane=laneOffsets(road,direction)[0];
        const dx = road.dx * direction, dz = road.dz * direction;
        const yaw = Math.atan2(dx, dz);
        const sx = road.x1 + along * road.dx - dz * lane;
        const sz = road.z1 + along * road.dz + dx * lane;
        let score = (sx - x) ** 2 + (sz - z) ** 2 + 260 / road.len;
        if (score >= best || !canPlace(sx, sz, yaw) || !canPlace(sx + dx * 2.8, sz + dz * 2.8, yaw)) continue;
        // In a dense city, favor a nearby street with room to pull away.
        // Short streets and small towns still have a valid fallback spawn.
        for (let ahead = 5; ahead <= preferredRun; ahead += 3) {
          if (canPlace(sx + dx * ahead, sz + dz * ahead, yaw)) continue;
          score += (preferredRun - ahead + 3) ** 2 * 5;
          break;
        }
        if (score >= best) continue;
        best = score;
        spawn = { x: sx, z: sz, yaw };
      }
    }
    return spawn;
  }

  return { surface, canPlace, spawnNear };
}

export function createDriver(course, spawn) {
  let x, z, yaw, vx, vz, steer, wheel, accumulator;
  const previous = {};
  const pose = {};

  function reset() {
    ({ x, z, yaw } = spawn);
    vx = vz = steer = wheel = accumulator = 0;
    previous.x = x;
    previous.z = z;
    previous.yaw = yaw;
    previous.wheel = wheel;
  }
  reset();

  function tick(input) {
    previous.x = x;
    previous.z = z;
    previous.yaw = yaw;
    previous.wheel = wheel;
    const s = Math.sin(yaw), c = Math.cos(yaw);
    let forward = vx * s + vz * c;
    let lateral = vx * c - vz * s;
    const pedal = Number(Boolean(input.forward)) - Number(Boolean(input.back));
    const steering = Number(Boolean(input.left)) - Number(Boolean(input.right));
    const grip = input.handbrake ? 2.1 : 10;
    const curb = course.surface(x, z) === null;
    const speedLimit = curb ? 7 : TOP_SPEED;
    steer = approach(steer, steering, (steering ? 4.8 : 6.8) * STEP);

    if (input.forward && input.back) {
      forward = approach(forward, 0, 17 * STEP);
    } else if (pedal && forward * pedal < -0.18) {
      forward = approach(forward, 0, 17 * STEP);
    } else if (pedal) {
      const limit = pedal > 0 ? speedLimit : REVERSE_SPEED;
      const power = pedal > 0 ? 10.5 : 5.2;
      forward += pedal * power * clamp(1 - (Math.abs(forward) / limit) ** 2, 0, 1) * STEP;
    } else {
      forward = approach(forward, 0, (0.75 + Math.abs(forward) * 0.09) * STEP);
    }
    if (curb && forward > speedLimit) forward = approach(forward, speedLimit, 7 * STEP);
    if (input.handbrake) forward = approach(forward, 0, 7.5 * STEP);
    forward = clamp(forward, -REVERSE_SPEED, TOP_SPEED);

    const angle = steer * 0.64 / (1 + Math.abs(forward) * 0.085);
    const turn = forward / 2.6 * Math.tan(angle) * STEP * (input.handbrake ? 1.36 : 1);
    const wrappedYaw = (yaw + turn + Math.PI + TAU) % TAU - Math.PI;
    if (Math.abs(turn) > 0 && course.canPlace(x, z, wrappedYaw)) yaw = wrappedYaw;

    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    lateral = (lateral + forward * (s * cos - c * sin)) * Math.exp(-grip * STEP);
    vx = sin * forward + cos * lateral;
    vz = cos * forward - sin * lateral;
    const nx = x + vx * STEP;
    const nz = z + vz * STEP;
    if (course.canPlace(nx, nz, yaw)) {
      x = nx;
      z = nz;
    } else {
      // Slide along a barrier when there is room. A head-on impact stops
      // the car, leaving reverse available immediately.
      if (Math.abs(vx) > 0.015 && course.canPlace(nx, z, yaw)) x = nx;
      else vx = 0;
      if (Math.abs(vz) > 0.015 && course.canPlace(x, nz, yaw)) z = nz;
      else vz = 0;
      vx *= 0.78;
      vz *= 0.78;
    }
    wheel += (vx * sin + vz * cos) * STEP / 0.34;
  }

  function update(delta, input) {
    accumulator += clamp(delta, 0, 0.1);
    while (accumulator >= STEP) {
      tick(input);
      accumulator -= STEP;
    }
    const blend = accumulator / STEP;
    const yawDelta = Math.atan2(Math.sin(yaw - previous.yaw), Math.cos(yaw - previous.yaw));
    pose.x = previous.x + (x - previous.x) * blend;
    pose.z = previous.z + (z - previous.z) * blend;
    pose.yaw = previous.yaw + yawDelta * blend;
    pose.y = course.surface(pose.x, pose.z, 0.72) ?? ROAD_HEIGHT;
    const front = course.surface(pose.x + Math.sin(pose.yaw)*1.3, pose.z + Math.cos(pose.yaw)*1.3, 0.35) ?? pose.y;
    const rear = course.surface(pose.x - Math.sin(pose.yaw)*1.3, pose.z - Math.cos(pose.yaw)*1.3, 0.35) ?? pose.y;
    pose.pitch = -Math.atan2(front-rear,2.6);
    pose.speed = Math.hypot(vx, vz);
    pose.reversing = vx * Math.sin(yaw) + vz * Math.cos(yaw) < -0.2;
    pose.wheel = previous.wheel + (wheel - previous.wheel) * blend;
    pose.steer = steer * 0.46;
    return pose;
  }

  return { update, reset };
}
