// Speed settings for each travel mode, shared by the server and the page.
// A Speed of N feet travels N / 10 miles per hour (PF2e travel speed table,
// Player Core p. 438). The setting is the Speed of what the mode mainly
// travels by: the walkers, the horse or the train.
export const SPEEDS = {
  walk: { min: 10, max: 60, step: 5, default: 30 },
  horse: { min: 20, max: 80, step: 5, default: 40 },
  // Trains are this map's invention; 350 is 35 mph.
  train: { min: 100, max: 600, step: 10, default: 350 },
};

// True when `speed` is one the mode's slider can be set to.
export function validSpeed(mode, speed) {
  const s = SPEEDS[mode];
  return !!s && Number.isInteger(speed) && speed >= s.min && speed <= s.max
    && (speed - s.min) % s.step === 0;
}
