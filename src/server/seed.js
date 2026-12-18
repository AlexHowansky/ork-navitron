// Builds data/golarion.sqlite from the source files in data/geo.
// Run with `bun run seed`. The database is written to a temporary file and
// moved into place, so a running server never sees a half-built file.

import { Database } from "bun:sqlite";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  geometryBounds, pointInGeometry, ringCentroid, smooth,
} from "../shared/geo.js";
import {
  buildNations, landShare, polygonFromRing, polylineLength, terrainMix,
  wayPoints,
} from "./geobuild.js";
import { log } from "./log.js";

const ROOT = join(import.meta.dir, "..", "..");
const GEO = join(ROOT, "data", "geo");
export const DB_PATH = join(ROOT, "data", "golarion.sqlite");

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

export async function seed(target = DB_PATH) {
  const started = performance.now();
  const land = await readJson("land.geojson");
  const { nations } = await readJson("nations.json");
  const { cities } = await readJson("cities.json");
  const geo = await readJson("geography.json");
  const routes = await readJson("routes.json");

  // Round the hand-drawn outlines before anything is derived from them.
  for (const f of land.features) {
    f.geometry.coordinates = f.geometry.coordinates.map((r) => smooth(r));
  }
  for (const item of [...geo.lakes, ...geo.terrain]) {
    item.ring = smooth(item.ring);
  }
  for (const r of geo.rivers) r.line = smooth(r.line, 2, false);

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
  const cityMap = new Map(cities.map((c) => [c.id, c]));
  const terrainFeatures = geo.terrain.map((t) => ({
    ...t, geometry: polygonFromRing(t.ring),
  }));
  const lakeGeometries = geo.lakes.map((l) => polygonFromRing(l.ring));
  const landGeometries = land.features.map((f) => f.geometry);

  const run = db.transaction(() => {
    for (const f of land.features) {
      addFeature({
        id: `land:${f.properties.id}`, layer: "land", kind: "land",
        name: f.properties.name, geometry: f.geometry,
      });
    }

    const { shapes, colours } = buildNations(nations, land.features);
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

    const rankSort = { capital: 2, major: 1, town: 0 };
    for (const c of cities) {
      if (!landGeometries.some((g) => pointInGeometry(c.at, g))) {
        log.warn("City is not on land", { city: c.id });
      }
      addFeature({
        id: `city:${c.id}`, layer: "cities", kind: c.rank, name: c.name,
        geometry: { type: "Point", coordinates: c.at }, label: c.at,
        props: { city: c.id, nation: nationNames.get(c.nation) ?? null },
        sort: rankSort[c.rank] ?? 0,
      });
    }

    for (const s of geo.seas) {
      addFeature({
        id: `sea:${s.id}`, layer: "seas", kind: "sea", name: s.name,
        geometry: polygonFromRing(s.ring), label: s.label,
      });
    }
    for (const l of geo.lakes) {
      addFeature({
        id: `lake:${l.id}`, layer: "lakes", kind: "lake", name: l.name,
        geometry: polygonFromRing(l.ring), label: l.label,
      });
    }
    for (const t of terrainFeatures) {
      addFeature({
        id: `terrain:${t.id}`, layer: "terrain", kind: t.kind, name: t.name,
        geometry: t.geometry, label: ringCentroid(t.geometry.coordinates[0]),
      });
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
    const stations = new Set(routes.rail.flatMap(([a, b]) => [a, b]));
    for (const c of cities) {
      insertNode.run({
        id: c.id, name: c.name, nation: nationNames.get(c.nation) ?? null,
        rank: c.rank, x: c.at[0], y: c.at[1],
        station: stations.has(c.id) ? 1 : 0,
      });
    }

    const insertEdge = db.prepare(`INSERT INTO edges
      (a, b, kind, miles, terrain, geometry)
      VALUES ($a, $b, $kind, $miles, $terrain, $geometry)`);
    const ways = [
      ...routes.ways.map(([a, b, kind, via]) => ({ a, b, kind, via })),
      ...routes.rail.map(([a, b, via]) => ({ a, b, kind: "rail", via })),
    ];
    for (const w of ways) {
      const points = wayPoints(cityMap, w.a, w.b, w.via);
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
          miles },
      });
    }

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
  try {
    await seed();
  } catch (err) {
    log.error("Seeding failed", { err });
    process.exit(1);
  }
}
