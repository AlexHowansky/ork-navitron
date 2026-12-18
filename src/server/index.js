// Server entry point. `bun run dev` rebuilds the client when its files
// change; `bun run start` builds once with minification.

import { existsSync, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { buildClient, DIST } from "./build.js";
import { openDatabase } from "./db.js";
import { log } from "./log.js";
import { buildGraph } from "./routing.js";
import { DB_PATH, seed } from "./seed.js";

const ROOT = join(import.meta.dir, "..", "..");
const production = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT) || 3000;
const UNDERLAY_DIR = join(ROOT, "data", "underlay");
const UNDERLAY_CONFIG = join(ROOT, "data", "underlay.json");

// data/underlay.json: { "image": "map.jpg", "bounds": [[x0, y0], [x1, y1]],
// "opacity": 0.6 } with the image in data/underlay/.
async function loadUnderlay() {
  if (!existsSync(UNDERLAY_CONFIG)) return null;
  try {
    const cfg = await Bun.file(UNDERLAY_CONFIG).json();
    const ok = typeof cfg.image === "string"
      && /^[\w-]+\.(png|jpe?g|webp)$/i.test(cfg.image)
      && Array.isArray(cfg.bounds) && cfg.bounds.length === 2
      && cfg.bounds.flat().length === 4
      && cfg.bounds.flat().every(Number.isFinite);
    if (!ok || !existsSync(join(UNDERLAY_DIR, cfg.image))) {
      log.warn("Ignoring data/underlay.json: it needs an image file name in "
        + "data/underlay/ and bounds [[x0, y0], [x1, y1]]");
      return null;
    }
    const opacity = Number.isFinite(cfg.opacity)
      ? Math.min(1, Math.max(0, cfg.opacity)) : 0.6;
    return { url: `/underlay/${cfg.image}`, bounds: cfg.bounds, opacity };
  } catch (err) {
    log.warn("Could not read data/underlay.json", { err });
    return null;
  }
}

// Reseed when the database is missing or older than any source file.
function databaseIsStale() {
  if (!existsSync(DB_PATH)) return true;
  const built = statSync(DB_PATH).mtimeMs;
  const geo = join(ROOT, "data", "geo");
  return readdirSync(geo).some((f) => statSync(join(geo, f)).mtimeMs > built);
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
  db, graph, distDir: DIST,
  underlay: await loadUnderlay(), underlayDir: UNDERLAY_DIR,
});

const server = Bun.serve({ port, fetch: app.handle });
log.info("Golarion Map is running", { url: server.url.href, production });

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
