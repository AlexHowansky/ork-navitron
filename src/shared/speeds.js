// Speed settings for each travel mode, shared by the server and the page.
// A Speed of N feet travels N / 10 miles per hour (PF2e travel speed table,
// Player Core p. 438). The setting is the Speed of what the mode mainly
// travels by: the walkers, the horse, the train or the airship.
export const SPEEDS = {
  walk: { min: 10, max: 60, step: 5, default: 30 },
  horse: { min: 20, max: 80, step: 5, default: 40 },
  // Trains are this map's invention; 350 is 35 mph.
  train: { min: 100, max: 600, step: 10, default: 350 },
  // So are airships; 650 is 65 mph.
  airship: { min: 100, max: 1000, step: 10, default: 650 },
};

// Hours on the move each day in each mode: the traveller chooses. 8 is the
// Pathfinder norm for walking and riding; trains run longer, and an airship
// can fly around the clock. Ships always sail around the clock, whatever is
// chosen.
export const TRAVEL_HOURS = {
  walk: { min: 1, max: 16, default: 8 },
  horse: { min: 1, max: 16, default: 8 },
  train: { min: 1, max: 16, default: 16 },
  airship: { min: 1, max: 24, default: 24 },
};

// Whether each mode starts out going in a straight line rather than along the
// roads. Trains are not here: they are bound to their rails, so they are
// never offered the choice.
export const STRAIGHT_LINE = { walk: false, horse: false, airship: true };

// True when `speed` is one the mode's slider can be set to.
export function validSpeed(mode, speed) {
  const s = SPEEDS[mode];
  return !!s && Number.isInteger(speed) && speed >= s.min && speed <= s.max
    && (speed - s.min) % s.step === 0;
}
