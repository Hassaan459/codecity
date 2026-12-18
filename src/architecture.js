import { hashString } from './utils.js';

// Indexes are shared by the layout, facade shader and instanced details.
// Window rectangles are fractions of a bay, measured from its lower left.
export const FACADES = [
  { name: 'office', col: 0.9, row: 1.1, open: [0.2, 0.3, 0.8, 0.82] },
  { name: 'glass', col: 1.5, row: 1.05, open: [0.04, 0.12, 0.96, 0.96] },
  { name: 'apartment', col: 1.15, row: 1.2, open: [0.27, 0.22, 0.73, 0.8] },
  { name: 'ribbon', col: 2.6, row: 1, open: [0.03, 0.3, 0.97, 0.76] },
  { name: 'warehouse', col: 2.1, row: 1.85, open: [0.06, 0.58, 0.94, 0.9] },
  { name: 'brick', col: 0.86, row: 1.16, open: [0.23, 0.21, 0.77, 0.85] },
  { name: 'shop', col: 1.7, row: 1.3, open: [0.11, 0.18, 0.89, 0.84] },
  { name: 'landmark', col: 0.82, row: 1.24, open: [0.16, 0.08, 0.84, 0.94] },
];

// Nearby addresses share a palette. Keep the random stream separate from
// street packing so changes to architecture can't move a file to another lot.
const palettes = [
  [0, 1, 1, 3, 6],
  [2, 2, 5, 5, 6],
  [0, 3, 4, 4, 5],
  [0, 2, 3, 6, 6],
];

export function planArchitecture(buildings, districts, seed) {
  const zones = districts.map(d => hashString(seed + '/' + d.name) % palettes.length);
  const peaks = new Map();
  for (const b of buildings) {
    const hash = hashString(seed + ':' + b.path);
    const zone = zones[b.district];
    const palette = palettes[zone];
    let kind = hash % 5 === 0 ? (hash >>> 8) % 7 : palette[(hash >>> 12) % palette.length];
    if (b.height > 18 && (kind === 4 || kind === 6)) kind = (hash >>> 11) % 4;
    if (b.height < 6 && kind < 4) kind = 4 + ((hash >>> 16) % 3);
    b.architecture = kind;
    if (b.height > 17 && Math.min(b.width, b.depth) >= 2.8 && districts[b.district].fileCount >= 12) {
      const peak = peaks.get(b.district);
      if (!peak || b.height > peak.height) peaks.set(b.district, b);
    }
    // A long shed, a slim glass shaft above a podium, or a masonry walk-up.
    // All edits stay inside the original lot and preserve the file height.
    if (kind === 4) {
      b.tiers = null;
      b.y += b.depth * 0.07;
      b.depth *= 0.86;
    } else if (kind === 1 && b.height > 10) {
      const base = 0.12 + (hash % 8) / 100;
      b.tiers = [[0, base, 1], [base, 1 - base, 0.78 + (hash % 12) / 100]];
    } else if (kind === 5 && b.height > 8) {
      b.tiers = [[0, 0.82, 1], [0.82, 0.18, 0.86]];
    }
  }
  for (const b of peaks.values()) {
    b.architecture = 7;
    b.tiers = [[0, 0.18, 1], [0.18, 0.56, 0.86], [0.74, 0.18, 0.69], [0.92, 0.08, 0.5]];
  }
}
