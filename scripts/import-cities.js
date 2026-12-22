// Fetches the cities of the map from PathfinderWiki's mapping project into
// data/geo/settlements.json (see src/server/importer.js).
//
//   bun scripts/import-cities.js [--force]
//
// Does nothing when they are already there, unless --force is given.

import { parseArgs } from "node:util";
import { importSettlements } from "../src/server/importer.js";
import { log } from "../src/server/log.js";
import { readSettlements } from "../src/server/seed.js";

let force;
try {
  ({ force } = parseArgs({ options: { force: { type: "boolean" } } }).values);
} catch {
  log.error("The only option is --force, which downloads the cities again.");
  process.exit(1);
}
if (!force && await readSettlements()) {
  log.info("The cities are already downloaded: nothing to do. To download "
    + "them again, use --force", { path: "data/geo/settlements.json" });
  process.exit(0);
}

try {
  await importSettlements();
} catch (err) {
  log.error("The cities could not be imported, so nothing was changed. "
    + "Check your connection and try again.", { err });
  process.exit(1);
}
