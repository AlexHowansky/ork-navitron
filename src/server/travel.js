// Travel-time model. Speeds follow the Pathfinder 2e travel speed table
// (Player Core p. 438): a Speed of N feet travels N / 10 miles per hour, so
// walkers with Speed 30 make 3 mph and a riding horse (Speed 40) 4 mph,
// over an 8-hour travel day.
// Difficult terrain halves travel speed and greater difficult terrain cuts it
// to a third. Ships, trains and airships are this map's own estimates.

import { TRAVEL_HOURS } from "../shared/speeds.js";

export const MODES = {
  walk: { label: "Walking", land: "walk" },
  horse: { label: "Horseback", land: "horse" },
  // Train journeys ride the rail network and reach stations on horseback.
  train: { label: "Train", land: "horse", rail: true },
  // Airships fly straight there, or along the roads and sea lanes below.
  airship: { label: "Airship", air: true },
};

// How each leg is actually travelled.
export const MEANS = {
  walk: { label: "Walk", mph: 3, hoursPerDay: 8 },
  horse: { label: "Ride", mph: 4, hoursPerDay: 8 },
  ship: { label: "Sail", mph: 4, hoursPerDay: 24 },
  train: { label: "Train", mph: 35, hoursPerDay: 16 },
  airship: { label: "Fly", mph: 65, hoursPerDay: 24 },
};

// The hours a day a mode starts at when none are chosen.
export function defaultHours(mode) {
  return TRAVEL_HOURS[mode]?.default;
}

// The means each mode mainly travels by: the one its Speed setting is for.
// Anything else (riding to a station, a ship) keeps its own pace.
const MAIN_MEANS = { walk: "walk", horse: "horse", train: "train",
  airship: "airship" };

// Miles per hour for a means of travel in a mode, given the mode's Speed in
// feet (Speed / 10 mph), or its usual pace when none is given.
export function milesPerHour(means, mode, speed) {
  if (speed != null && MAIN_MEANS[mode] === means) return speed / 10;
  return MEANS[means].mph;
}

// Hours a day that a means of travel is on the move: the chosen hours, or
// its own when none are chosen. Ships never stop.
export function dailyHours(means, travelHours) {
  if (means === "ship") return MEANS.ship.hoursPerDay;
  return travelHours ?? MEANS[means].hoursPerDay;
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
  if (m.air) return wayKind === "rail" ? null : "airship";
  if (wayKind === "air") return null;
  if (wayKind === "ferry") return "ship";
  if (wayKind === "rail") return m.rail ? "train" : null;
  return m.land;
}

// Time to travel one way. `terrain` maps a terrain kind to miles.
export function legTime(mode, wayKind, terrain,
  travelHours = undefined, speed = undefined) {
  const means = meansFor(mode, wayKind);
  if (!means) return null;
  const mph = milesPerHour(means, mode, speed);
  const hoursPerDay = dailyHours(means, travelHours);
  let hours = 0;
  let miles = 0;
  for (const [kind, len] of Object.entries(terrain)) {
    const factor = wayKind === "ferry" || means === "airship" ? 1
      : speedFactor(wayKind, kind);
    hours += len / (mph * factor);
    miles += len;
  }
  return { means, miles, hours, days: hours / hoursPerDay };
}

// The most miles any means available to a mode could cover in a day: used
// as the A* heuristic, so it must never overestimate.
export function bestMilesPerDay(mode, travelHours = defaultHours(mode),
  speed = undefined) {
  const m = MODES[mode];
  const options = m.air ? ["airship"] : [m.land, "ship"];
  if (m.rail) options.push("train");
  return Math.max(...options.map((o) =>
    milesPerHour(o, mode, speed) * dailyHours(o, travelHours)));
}
