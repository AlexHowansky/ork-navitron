// Finds the image for the satellite layer: there is one only when the user
// has supplied their own copy. If it has been upscaled, its tiles are used.

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import {
  SATELLITE_BOUNDS, SATELLITE_IMAGE, TILES, TILES_DIR,
} from "../shared/satellite.js";
import { log } from "./log.js";

const SATELLITE_OPACITY = 0.85;

// The upscaled tiles' folder, or null when there are none or they were made
// from another image or to another layout.
function findTiles(root, image) {
  const dir = join(root, TILES_DIR);
  const meta = join(dir, "meta.json");
  if (!existsSync(meta)) return null;
  const { size, mtimeMs } = statSync(image);
  const wanted = { source: { size, mtimeMs }, bounds: SATELLITE_BOUNDS,
    tiles: TILES };
  try {
    if (Bun.deepEquals(JSON.parse(readFileSync(meta, "utf8")), wanted)) {
      return dir;
    }
  } catch {
    // Unreadable is as good as out of date.
  }
  log.warn("Satellite tiles are out of date: run `bun run upscale`",
    { folder: TILES_DIR });
  return null;
}

// `file` is where the image is on disk, `tilesDir` where its tiles are, if
// it has any; `layer` is what the client is told.
export function findUnderlay(root) {
  const file = join(root, SATELLITE_IMAGE);
  const found = existsSync(file);
  const tilesDir = found ? findTiles(root, file) : null;
  log.info("Satellite image", { file: SATELLITE_IMAGE, found,
    tiles: !!tilesDir });
  if (!found) return null;
  const layer = { url: `/underlay/${basename(file)}`,
    bounds: SATELLITE_BOUNDS, opacity: SATELLITE_OPACITY };
  if (tilesDir) {
    // The version keeps a browser from mixing old tiles with new ones.
    const version = Math.round(statSync(join(tilesDir, "meta.json")).mtimeMs);
    layer.tiles = { url: `/underlay/tiles/{z}/{x}/{y}.webp?v=${version}`,
      size: TILES.size, levels: TILES.levels, nativeZoom: TILES.nativeZoom };
  }
  return { file, tilesDir, layer };
}
