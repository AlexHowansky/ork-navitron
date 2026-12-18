// Travel-time model. Speeds follow the Pathfinder 2e travel speed table
// (Player Core p. 438): a Speed of 25 feet is 2.5 miles per hour and a riding
// horse (Speed 40 feet) is 4 miles per hour, over an 8-hour travel day.
// Difficult terrain halves travel speed and greater difficult terrain cuts it
// to a third. Ships and trains are this map's own estimates.

export const MODES = {
  walk: { label: "Walking", land: "walk" },
  horse: { label: "Horseback", land: "horse" },
  // Train journeys ride the rail network and reach stations on horseback.
  train: { label: "Train", land: "horse", rail: true },
};

// How each leg is actually travelled.
export const MEANS = {
  walk: { label: "Walk", mph: 2.5, hoursPerDay: 8 },
  horse: { label: "Ride", mph: 4, hoursPerDay: 8 },
  ship: { label: "Sail", mph: 4, hoursPerDay: 24 },
  train: { label: "Train", mph: 30, hoursPerDay: 16 },
};

// Hours spent walking or riding each day: the traveller chooses, 8 is the
// Pathfinder norm. Ships and trains keep their own hours.
export const TRAVEL_HOURS = { min: 1, max: 16, default: 8 };

// Hours a day that a means of travel is on the move.
export function dailyHours(means, travelHours = TRAVEL_HOURS.default) {
  return means === "walk" || means === "horse"
    ? travelHours : MEANS[means].hoursPerDay;
}

export const TERRAIN_KINDS = [
  "mountains", "swamp", "forest", "desert", "hills", "plains",
];

// Fraction of normal speed when travelling cross-country.
export const TERRAIN_FACTOR = {
  plains: 1,
  hills: 0.5,
  forest: 0.5,
  desert: 0.5,
  swamp: 1 / 3,
  mountains: 1 / 3,
};

// Trains slow on grades and soft ground, but much less than travellers do.
export const RAIL_FACTOR = {
  plains: 1,
  hills: 0.8,
  forest: 0.9,
  desert: 0.9,
  swamp: 0.7,
  mountains: 0.5,
};

// A road keeps half of the speed that difficult terrain would take away.
export function roadFactor(terrainFactor) {
  return (1 + terrainFactor) / 2;
}

export function speedFactor(wayKind, terrain) {
  if (wayKind === "rail") return RAIL_FACTOR[terrain] ?? 1;
  if (wayKind === "road") return roadFactor(TERRAIN_FACTOR[terrain] ?? 1);
  return TERRAIN_FACTOR[terrain] ?? 1;
}

// Which means of travel a mode uses on a way, or null if it cannot use it.
export function meansFor(mode, wayKind) {
  const m = MODES[mode];
  if (!m) return null;
  if (wayKind === "ferry") return "ship";
  if (wayKind === "rail") return m.rail ? "train" : null;
  return m.land;
}

// Time to travel one way. `terrain` maps a terrain kind to miles.
export function legTime(mode, wayKind, terrain,
  travelHours = TRAVEL_HOURS.default) {
  const means = meansFor(mode, wayKind);
  if (!means) return null;
  const { mph } = MEANS[means];
  const hoursPerDay = dailyHours(means, travelHours);
  let hours = 0;
  let miles = 0;
  for (const [kind, len] of Object.entries(terrain)) {
    const factor = wayKind === "ferry" ? 1 : speedFactor(wayKind, kind);
    hours += len / (mph * factor);
    miles += len;
  }
  return { means, miles, hours, days: hours / hoursPerDay };
}

// The most miles any means available to a mode could cover in a day: used
// as the A* heuristic, so it must never overestimate.
export function bestMilesPerDay(mode, travelHours = TRAVEL_HOURS.default) {
  const m = MODES[mode];
  const options = [m.land, "ship"];
  if (m.rail) options.push("train");
  return Math.max(...options.map((o) =>
    MEANS[o].mph * dailyHours(o, travelHours)));
}
