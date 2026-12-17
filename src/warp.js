// src/warp.js
//
// layout.js and outskirts.js plan the city on a tidy grid: every street is
// straight and every crossing square. Real towns aren't like that, so the
// scene draws the plan through a smooth, seeded warp. A few long, gentle
// waves bend the streets into curves and shear the crossings off square,
// while each building, plot and car is mapped with the local stretch of the
// warp (its Jacobian), so everything still lines up with the street beside it.
//
// The waves are kept gentle enough (total slope well under 1) that the warp
// never folds over itself: nothing that was apart in the plan can overlap.

import { mulberry32, hashString } from './utils.js';

/**
 * @param {string} seed
 * @param {{minX:number, maxX:number, minZ:number, maxZ:number}} bounds
 * @returns {{
 *   sample: (x: number, z: number) => {x:number, z:number, xx:number, xz:number, zx:number, zz:number},
 *   point: (x: number, z: number) => [number, number],
 *   reach: number
 * }}
 *   sample() returns the warped point and the Jacobian, so a plan-space step
 *   (dx, dz) becomes (xx*dx + xz*dz, zx*dx + zz*dz) in the world. The result
 *   object is reused between calls: copy what you need before calling again.
 *   reach is the furthest any point can move.
 */
export function createWarp(seed, bounds) {
  const rand = mulberry32(hashString(`${String(seed).toLowerCase()}:warp`));
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ, 80);
  const waves = [];
  let reach = 0;

  // Each wave runs in a random direction and mostly pushes sideways to it,
  // which bends lines (a little push along it squeezes and spreads blocks).
  const addWaves = (length, slope, count) => {
    for (let i = 0; i < count; i++) {
      const k = (Math.PI * 2) / length;
      const dir = rand() * Math.PI * 2;
      const push = dir + Math.PI / 2 + (rand() - 0.5) * 0.7;
      const amp = Math.min(slope / k, 70);
      reach += amp;
      waves.push({
        kx: Math.cos(dir) * k,
        kz: Math.sin(dir) * k,
        ex: Math.cos(push) * amp,
        ez: Math.sin(push) * amp,
        phase: rand() * Math.PI * 2,
      });
    }
  };
  addWaves(span * (0.8 + rand() * 0.6), 0.32, 2); // broad bends across the city
  addWaves(span * (0.38 + rand() * 0.22), 0.14, 2); // a street or two curving
  addWaves(Math.max(120, span * 0.22), 0.05, 2); // a little local wobble

  const out = { x: 0, z: 0, xx: 1, xz: 0, zx: 0, zz: 1 };
  function sample(x, z) {
    let px = x;
    let pz = z;
    let xx = 1;
    let xz = 0;
    let zx = 0;
    let zz = 1;
    for (const w of waves) {
      const arg = w.kx * x + w.kz * z + w.phase;
      const s = Math.sin(arg);
      const c = Math.cos(arg);
      px += w.ex * s;
      pz += w.ez * s;
      xx += w.ex * c * w.kx;
      xz += w.ex * c * w.kz;
      zx += w.ez * c * w.kx;
      zz += w.ez * c * w.kz;
    }
    out.x = px;
    out.z = pz;
    out.xx = xx;
    out.xz = xz;
    out.zx = zx;
    out.zz = zz;
    return out;
  }

  function point(x, z) {
    const s = sample(x, z);
    return [s.x, s.z];
  }

  return { sample, point, reach };
}
