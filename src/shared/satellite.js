// The satellite map: copyrighted, so each user supplies their own copy (see
// README.md). Used by `bun run trace` and as the satellite layer.

export const SATELLITE_IMAGE = "data/satellite.jpg";

// Where the whole image's corners fall on the map, in miles: found by
// matching its water to the coast that the cities, borders and routes were
// placed on. It reaches a little past the map at the top and bottom.
export const SATELLITE_BOUNDS = [[4, -43], [2396, 3432]];
