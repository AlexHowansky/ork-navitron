// Finds the image for the satellite layer: there is one only when the user
// has supplied their own copy. If it has been upscaled, its tiles are used.

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import {
  SATELLITE_BOUNDS, SATELLITE_IMAGE, TILES, TILES_DIR,
} from "../shared/satellite.js";
import { log } from "./log.js";

const SATELLITE_OPACITY = 0.85;

// What meta.json's `source` says of the image its tiles were made from. It
// goes by the contents, not the file's date, so that tiles still match when
// they are copied to another computer.
export function imageSource(bytes) {
  return { sha256: new Bun.CryptoHasher("sha256").update(bytes)
    .digest("hex") };
}

// Whether there are upscaled tiles made from the image as it is now, to the
// present layout. `bun run upscale` writes meta.json last, so tiles that have
// one are complete.
export function tilesAreCurrent(root) {
  const image = join(root, SATELLITE_IMAGE);
  const meta = join(root, TILES_DIR, "meta.json");
  if (!existsSync(image) || !existsSync(meta)) return false;
  try {
    const wanted = { source: imageSource(readFileSync(image)),
      bounds: SATELLITE_BOUNDS, tiles: TILES };
    return Bun.deepEquals(JSON.parse(readFileSync(meta, "utf8")), wanted);
  } catch {
    return false; // Unreadable is as good as out of date.
  }
}

// The upscaled tiles' folder, or null when there are none that can be used.
function findTiles(root) {
  const dir = join(root, TILES_DIR);
  if (!existsSync(join(dir, "meta.json"))) return null;
  if (tilesAreCurrent(root)) return dir;
  log.warn("Satellite tiles are out of date: run `bun run upscale`",
    { folder: TILES_DIR });
  return null;
}

// `file` is where the image is on disk, `tilesDir` where its tiles are, if
// it has any; `layer` is what the client is told.
export function findUnderlay(root) {
  const file = join(root, SATELLITE_IMAGE);
  const found = existsSync(file);
  const tilesDir = found ? findTiles(root) : null;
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
