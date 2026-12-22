// The satellite map: copyrighted, so each user supplies their own copy (see
// README.md). Used by `bun run trace` and as the satellite layer.

export const SATELLITE_IMAGE = "data/satellite.jpg";

// Where the whole image's corners fall on the map, in miles: found by
// matching its water to the coast that the cities, borders and routes were
// placed on. It reaches a little past the map at the top and bottom.
export const SATELLITE_BOUNDS = [[4, -43], [2396, 3432]];

// The upscaled image, cut into tiles by `bun run upscale`. At the closest
// level a tile covers 100 by 100 miles, so the map is exactly 24 by 34 of
// them; each level above covers twice as many miles a side.
export const TILES_DIR = "data/tiles";
export const TILES = {
  pixels: 512, // a side, as stored
  size: 400, // a side, as drawn at the zoom the level is meant for
  levels: 6, // 0 is the furthest out
  miles: 100, // a side, at the closest level
  nativeZoom: 2, // the map zoom that the closest level is meant for
};
