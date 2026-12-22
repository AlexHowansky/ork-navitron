// Finds the image for the satellite layer: there is one only when the user
// has supplied their own copy.

import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { SATELLITE_BOUNDS, SATELLITE_IMAGE } from "../shared/satellite.js";
import { log } from "./log.js";

const SATELLITE_OPACITY = 0.85;

// `file` is where the image is on disk; `layer` is what the client is told.
export function findUnderlay(root) {
  const file = join(root, SATELLITE_IMAGE);
  const found = existsSync(file);
  log.info("Satellite image", { file: SATELLITE_IMAGE, found });
  if (!found) return null;
  return { file, layer: { url: `/underlay/${basename(file)}`,
    bounds: SATELLITE_BOUNDS, opacity: SATELLITE_OPACITY } };
}
