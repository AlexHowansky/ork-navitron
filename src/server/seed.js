// Builds data/golarion.sqlite from the source files in data/geo.
// Run with `bun run seed`, which does nothing when the database is up to date
// unless it is given --force. The database is written to a temporary file and
// moved into place, so a running server never sees a half-built file.

import { Database } from "bun:sqlite";
import { existsSync, readdirSync, renameSync, rmSync, statSync }
  from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  distance, geometryBounds, pointInGeometry, ringCentroid, smooth,
} from "../shared/geo.js";
import {
  bridgeGaps, buildNations, buildTravelGrid, clipToLand, landShare,
  linkSettlements,
  polygonFromRing, polylineLength, routeWay, terrainMix, wayPoints,
} from "./geobuild.js";
import { log } from "./log.js";

const ROOT = join(import.meta.dir, "..", "..");
const GEO = join(ROOT, "data", "geo");
export const DB_PATH = join(ROOT, "data", "golarion.sqlite");
// Written by `bun run import-cities`; there are no cities without it. The
// format goes up when files from before a change can no longer be used.
export const SETTLEMENTS_FORMAT = 2;
export const SETTLEMENTS_PATH = join(GEO, "settlements.json");

async function readJson(name) {
  return Bun.file(join(GEO, name)).json();
}

const SCHEMA = `
CREATE TABLE features (
  id TEXT PRIMARY KEY,
  layer TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT,
  props TEXT NOT NULL,
  geometry TEXT NOT NULL,
  label_x REAL, label_y REAL,
  min_x REAL, min_y REAL, max_x REAL, max_y REAL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX features_layer ON features(layer, sort);
CREATE VIRTUAL TABLE features_fts USING fts5(
  fid UNINDEXED, name, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  nation TEXT,
  rank TEXT NOT NULL,
  x REAL NOT NULL, y REAL NOT NULL,
  station INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE edges (
  id INTEGER PRIMARY KEY,
  a TEXT NOT NULL REFERENCES nodes(id),
  b TEXT NOT NULL REFERENCES nodes(id),
  kind TEXT NOT NULL CHECK (kind IN ('road', 'trail', 'ferry', 'rail')),
  miles REAL NOT NULL,
  terrain TEXT NOT NULL,
  geometry TEXT NOT NULL
);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const SEARCHABLE = new Set(["nations", "cities", "seas", "lakes", "terrain",
  "rivers"]);

// Gives each traced shape the name whose point lies inside it, or failing
// that the nearest shape within 40 miles.
export function nameShapes(shapes, names) {
  const leftovers = [];
  for (const n of names) {
    let match = shapes.find((s) => !s.name && pointInGeometry(n.at, s.geometry));
    if (!match) {
      let best = 40;
      for (const s of shapes) {
        if (s.name) continue;
        const d = distance(n.at, ringCentroid(s.geometry.coordinates[0]));
        if (d < best) { best = d; match = s; }
      }
    }
    if (match) {
      match.name = n.name;
      match.label = n.at;
    } else {
      // Part of a shape that already has a name (ranges often run
      // together): keep the name as a labelled point.
      leftovers.push(n);
    }
  }
  return leftovers;
}

// The imported cities, or null when there are none or when they were written
// by an older version of the importer.
export async function readSettlements(path = SETTLEMENTS_PATH) {
  try {
    const data = await Bun.file(path).json();
    return data.format === SETTLEMENTS_FORMAT ? data : null;
  } catch {
    return null;
  }
}

function isReadable(path) {
  try {
    const db = new Database(path, { readonly: true });
    try {
      return !!db.query("SELECT 1 FROM meta WHERE key = 'seeded_at'").get();
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

// Whether to seed: when the database is missing, unreadable or older than any
// source file, or when the imported cities are gone.
export function databaseIsStale(path = DB_PATH,
  settlementsPath = SETTLEMENTS_PATH) {
  if (!existsSync(path) || !existsSync(settlementsPath)) return true;
  if (!isReadable(path)) return true;
  const built = statSync(path).mtimeMs;
  return readdirSync(GEO).some((f) => statSync(join(GEO, f)).mtimeMs > built);
}

// A problem the user can put right: shown without a stack trace.
class MissingCitiesError extends Error {
  constructor() {
    super("The cities have not been downloaded yet, or need downloading "
      + "again. Run `bun run import-cities`, then try again.");
  }
}

export async function seed(target = DB_PATH,
  settlementsPath = SETTLEMENTS_PATH) {
  const started = performance.now();
  const land = await readJson("land.geojson");
  const { nations } = await readJson("nations.json");
  const { cities } = await readJson("cities.json");
  const geo = await readJson("geography.json");
  const routes = await readJson("routes.json");
  const traced = await readJson("traced.json");
  // Our own cities are only for the calculations: they shape the nations and
  // carry the ways, at the positions the import gave them. Those the wiki
  // lists are shown, under its name for them; other imported places never
  // shape a nation.
  const imported = await readSettlements(settlementsPath);
  if (!imported) throw new MissingCitiesError();
  const { settlements } = imported;
  for (const c of cities) Object.assign(c, { link: null },
    imported.cities[c.id]);
  const listed = cities.filter((c) => c.link);

  // Traced outlines are pixel-stepped: round them a little. Hand-drawn
  // shapes get a stronger rounding.
  for (const f of land.features) {
    f.geometry.coordinates = f.geometry.coordinates.map((r) => smooth(r, 1));
  }
  for (const t of geo.terrain) t.ring = smooth(t.ring);
  for (const r of geo.rivers) r.line = smooth(r.line, 2, false);

  // Island nations take the whole island their cities stand on, and their
  // cities do not claim mainland territory.
  const islandNations = new Set(nations.filter((n) => n.island)
    .map((n) => n.id));
  for (const f of land.features) {
    if (f.properties.id === "mainland") continue;
    const owner = cities.find((c) => islandNations.has(c.nation)
      && pointInGeometry(c.at, f.geometry));
    if (owner) f.properties.nation = owner.nation;
  }
  for (const n of nations) {
    if (n.island) continue;
    n.anchors = [...n.anchors,
      ...cities.filter((c) => c.nation === n.id).map((c) => c.at)];
  }

  const lakes = traced.lakes.map((ring, i) => ({
    id: `lake-${i + 1}`, geometry: polygonFromRing(smooth(ring, 1)),
  }));
  const lakeLabels = nameShapes(lakes, geo.lakes);
  const terrainFeatures = [
    ...traced.mountains.map((ring, i) => ({ id: `mountains-${i + 1}`,
      kind: "mountains", geometry: polygonFromRing(smooth(ring, 1)) })),
    ...traced.forests.map((ring, i) => ({ id: `forest-${i + 1}`,
      kind: "forest", geometry: polygonFromRing(smooth(ring, 1)) })),
    ...geo.terrain.map((t) => ({ id: t.id, kind: t.kind, name: t.name,
      label: ringCentroid(t.ring),
      geometry: clipToLand(polygonFromRing(t.ring),
        land.features.map((f) => f.geometry)) })),
  ].filter((t) => t.geometry);
  const terrainLabels = ["mountains", "forest"].flatMap((kind) =>
    nameShapes(terrainFeatures.filter((t) => t.kind === kind),
      geo.terrainNames.filter((n) => n.kind === kind)));

  const tmp = `${target}.tmp`;
  rmSync(tmp, { force: true });
  const db = new Database(tmp, { create: true, strict: true });
  db.exec(SCHEMA);

  const insertFeature = db.prepare(`INSERT INTO features
    (id, layer, kind, name, props, geometry, label_x, label_y,
     min_x, min_y, max_x, max_y, sort)
    VALUES ($id, $layer, $kind, $name, $props, $geometry, $lx, $ly,
     $x0, $y0, $x1, $y1, $sort)`);
  const insertFts = db.prepare(
    "INSERT INTO features_fts (fid, name) VALUES ($fid, $name)",
  );

  function addFeature({ id, layer, kind, name, props = {}, geometry, label,
    sort = 0 }) {
    const [x0, y0, x1, y1] = geometryBounds(geometry);
    insertFeature.run({
      id, layer, kind, name: name ?? null,
      props: JSON.stringify(props),
      geometry: JSON.stringify(geometry),
      lx: label?.[0] ?? null, ly: label?.[1] ?? null,
      x0, y0, x1, y1, sort,
    });
    if (name && SEARCHABLE.has(layer)) insertFts.run({ fid: id, name });
  }

  const nationNames = new Map(nations.map((n) => [n.id, n.name]));
  const places = [...listed, ...settlements];
  const cityMap = new Map(places.map((c) => [c.id, c]));
  const lakeGeometries = lakes.map((l) => l.geometry);
  const landGeometries = land.features.map((f) => f.geometry);

  const run = db.transaction(() => {
    for (const f of land.features) {
      addFeature({
        id: `land:${f.properties.id}`, layer: "land", kind: "land",
        name: f.properties.name, geometry: f.geometry,
      });
    }

    const { shapes, colours } = buildNations(nations, land.features,
      lakeGeometries);
    for (const n of nations) {
      const geometry = shapes.get(n.id);
      if (!geometry) {
        log.warn("Nation has no territory", { nation: n.id });
        continue;
      }
      addFeature({
        id: `nation:${n.id}`, layer: "nations", kind: "nation",
        name: n.name, geometry, label: n.label,
        props: { government: n.government, blurb: n.blurb,
          colour: n.wild ? null : colours.get(n.id),
          minor: !!n.minor },
      });
    }

    for (const s of settlements) {
      s.nation ??= [...shapes].find(([, g]) => pointInGeometry(s.at, g))?.[0];
    }

    const rankSort = { capital: 2, major: 1, town: 0, village: -1 };
    for (const c of places) {
      addFeature({
        id: `city:${c.id}`, layer: "cities", kind: c.rank, name: c.name,
        geometry: { type: "Point", coordinates: c.at }, label: c.at,
        props: { city: c.id, nation: nationNames.get(c.nation) ?? null,
          link: c.link },
        sort: rankSort[c.rank] ?? 0,
      });
    }

    // Seas are named places on the open water: points with labels.
    for (const s of geo.seas) {
      addFeature({
        id: `sea:${s.id}`, layer: "seas", kind: "sea", name: s.name,
        geometry: { type: "Point", coordinates: s.at }, label: s.at,
      });
    }
    for (const l of lakes) {
      addFeature({
        id: `lake:${l.id}`, layer: "lakes", kind: "lake", name: l.name,
        geometry: l.geometry, label: l.label,
      });
    }
    for (const t of terrainFeatures) {
      addFeature({
        id: `terrain:${t.id}`, layer: "terrain", kind: t.kind, name: t.name,
        geometry: t.geometry, label: t.label,
      });
    }
    for (const [layer, list] of [["lakes", lakeLabels],
      ["terrain", terrainLabels]]) {
      for (const n of list) {
        addFeature({
          id: `${layer}:label-${n.name.toLowerCase().replace(/[^a-z0-9]+/g, "")}`,
          layer, kind: n.kind ?? "lake", name: n.name,
          geometry: { type: "Point", coordinates: n.at }, label: n.at,
        });
      }
    }
    for (const r of geo.rivers) {
      addFeature({
        id: `river:${r.id}`, layer: "rivers", kind: "river", name: r.name,
        geometry: { type: "LineString", coordinates: r.line },
        label: r.line[Math.floor(r.line.length / 2)],
      });
    }

    const insertNode = db.prepare(`INSERT INTO nodes
      (id, name, nation, rank, x, y, station)
      VALUES ($id, $name, $nation, $rank, $x, $y, $station)`);
    const wayOf = ([a, b, kind, via]) => ({ a, b, kind, via });
    const railOf = ([a, b, via]) => ({ a, b, kind: "rail", via });
    const rail = bridgeGaps(routes.rail.map(railOf), listed);
    const stations = new Set(rail.flatMap((w) => [w.a, w.b]));
    for (const c of places) {
      insertNode.run({
        id: c.id, name: c.name, nation: nationNames.get(c.nation) ?? null,
        rank: c.rank, x: c.at[0], y: c.at[1],
        station: stations.has(c.id) ? 1 : 0,
      });
    }

    const insertEdge = db.prepare(`INSERT INTO edges
      (a, b, kind, miles, terrain, geometry)
      VALUES ($a, $b, $kind, $miles, $terrain, $geometry)`);
    const ways = [...bridgeGaps(routes.ways.map(wayOf), listed), ...rail];
    const travelGrid = buildTravelGrid(landGeometries, lakeGeometries,
      terrainFeatures);
    let unrouted = 0;
    for (const w of ways) {
      let points = routeWay(travelGrid, cityMap.get(w.a).at,
        cityMap.get(w.b).at, w.kind === "ferry" ? "sea" : w.kind);
      if (!points) {
        unrouted++;
        log.warn("No path for way; drawing it straight", {
          from: w.a, to: w.b, kind: w.kind,
        });
        points = wayPoints(cityMap, w.a, w.b, w.via);
      }
      w.points = points;
    }
    let network = ways;
    if (settlements.length) {
      const linked = linkSettlements({ ways, cities: listed, settlements,
        travelGrid, landGeometries, lakeGeometries });
      network = linked.ways;
      if (linked.straight.length) {
        log.warn("No path to these places; crossing drawn straight", {
          places: linked.straight,
        });
      }
    }
    for (const w of network) {
      const { points } = w;
      const miles = Math.round(polylineLength(points) * 10) / 10;
      const terrain = w.kind === "ferry"
        ? { sea: miles }
        : terrainMix(points, terrainFeatures);
      if (w.kind !== "ferry") {
        const share = landShare(points, landGeometries, lakeGeometries);
        if (share < 0.97) {
          log.warn("Overland route crosses water", {
            from: w.a, to: w.b, kind: w.kind,
            landShare: Math.round(share * 100) / 100,
          });
        }
      }
      insertEdge.run({
        a: w.a, b: w.b, kind: w.kind, miles,
        terrain: JSON.stringify(terrain), geometry: JSON.stringify(points),
      });
      const layer = w.kind === "rail" ? "rail" : "roads";
      addFeature({
        id: `${layer}:${w.a}-${w.b}`, layer, kind: w.kind,
        geometry: { type: "LineString", coordinates: points },
        props: { from: cityMap.get(w.a).name, to: cityMap.get(w.b).name,
          miles, minor: w.minor },
      });
    }

    log.info("Ways routed", { ways: network.length, unrouted });
    db.prepare("INSERT INTO meta (key, value) VALUES ($k, $v)")
      .run({ k: "seeded_at", v: new Date().toISOString() });
  });
  run();
  db.exec("VACUUM");
  db.close();
  renameSync(tmp, target);
  log.info("Database seeded", {
    path: "data/golarion.sqlite",
    ms: Math.round(performance.now() - started),
  });
}

if (import.meta.main) {
  let force;
  try {
    ({ force } = parseArgs({ options: { force: { type: "boolean" } } })
      .values);
  } catch {
    log.error("The only option is --force, which builds the database again.");
    process.exit(1);
  }
  if (!force && !databaseIsStale()) {
    log.info("The database is already up to date: nothing to do. To build it "
      + "again, use --force", { path: "data/golarion.sqlite" });
    process.exit(0);
  }
  try {
    await seed();
  } catch (err) {
    if (err instanceof MissingCitiesError) log.error(err.message);
    else log.error("Seeding failed", { err });
    process.exit(1);
  }
}
