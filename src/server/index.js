// Server entry point. `bun run dev` rebuilds the client when its files
// change; `bun run start` builds once with minification.

import { watch } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { buildClient, DIST } from "./build.js";
import { openDatabase } from "./db.js";
import { importSettlements } from "./importer.js";
import { log } from "./log.js";
import { buildGraph } from "./routing.js";
import {
  DB_PATH, databaseIsStale, readSettlements, seed,
} from "./seed.js";
import { findUnderlay } from "./underlay.js";

const ROOT = join(import.meta.dir, "..", "..");
const production = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT) || 3000;

// Every city on the map comes from PathfinderWiki, so there is no map to show
// until they have been fetched once.
if (!await readSettlements()) {
  try {
    await importSettlements();
  } catch (err) {
    log.error("The cities could not be downloaded, and the map needs them to "
      + "start. Check your connection and try again.", { err });
    process.exit(1);
  }
}
if (databaseIsStale()) {
  log.info("Seeding data/golarion.sqlite from data/geo");
  await seed();
}
// Always build at start-up (it takes well under a second), so dist/ never
// holds a stale or development bundle in production.
await buildClient({ production });

const db = openDatabase(DB_PATH);
const graph = buildGraph(db.nodes(), db.edges());
const app = createApp({
  db, graph, distDir: DIST, underlay: findUnderlay(ROOT),
});

const server = Bun.serve({ port, fetch: app.handle });
log.info("Navitron is running", { url: server.url.href, production });

if (!production) {
  let timer;
  watch(join(ROOT, "src", "client"), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        await buildClient();
        app.refreshStatic();
      } catch (err) {
        log.error("Rebuild failed", { err });
      }
    }, 150);
  });
}
