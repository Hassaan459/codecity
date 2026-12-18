/**
 * Graphics presets. "auto" keeps the adaptive ladder in scene.js, which
 * lowers resolution and edge smoothing when frames run slow; the others are
 * fixed and turn the ladder off.
 *
 * ratio: pixel ratio, capped at the screen's own (Ultra goes up to 2)
 * msaa: edge smoothing samples (0 = off)
 * shadows: shadow map size, 0 = no shadows
 * trees, people, parked: share of each that is drawn (1 = all)
 * lodNear: detailed models within this distance of the camera
 * ground: 0 = colour and stains, 1 = surface and material maps, 2 = fine grain
 * wet: wet roads with puddles; streaks: street lights reflected in them
 */
export const QUALITY_PRESETS = {
  auto: {
    ground: 2,
    label: 'Auto',
    note: 'Adjusts itself to keep the city moving smoothly',
    auto: true,
    ratio: 1.5,
    msaa: 2,
    shadows: 'fit', // 2048, or 4096 for big cities
    bloom: true,
    trees: 1,
    people: 1,
    parked: 1,
    lodNear: 230,
    wet: true,
    streaks: true,
  },
  low: {
    ground: 0,
    label: 'Low',
    note: 'Fastest. No shadows or glow, fewer trees, people and cars',
    ratio: 0.75,
    msaa: 0,
    shadows: 0,
    bloom: false,
    trees: 0.35,
    people: 0.3,
    parked: 0.3,
    lodNear: 120,
    wet: false,
    streaks: false,
  },
  medium: {
    ground: 1,
    label: 'Medium',
    note: 'Balanced, for most laptops and phones',
    ratio: 1,
    msaa: 0,
    shadows: 1024,
    bloom: true,
    trees: 0.65,
    people: 0.6,
    parked: 0.6,
    lodNear: 170,
    wet: true,
    streaks: false,
  },
  high: {
    ground: 2,
    label: 'High',
    note: 'Sharp, with every effect turned on',
    ratio: 1.5,
    msaa: 2,
    shadows: 2048,
    bloom: true,
    trees: 1,
    people: 1,
    parked: 1,
    lodNear: 230,
    wet: true,
    streaks: true,
  },
  ultra: {
    ground: 2,
    label: 'Ultra',
    note: 'Full screen sharpness and the finest shadows. Needs a fast graphics card',
    ratio: 2,
    msaa: 4,
    shadows: 4096,
    bloom: true,
    trees: 1,
    people: 1,
    parked: 1,
    lodNear: 320,
    wet: true,
    streaks: true,
  },
};

export const DEFAULT_QUALITY = 'auto';
