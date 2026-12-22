// Runs the request handler against a freshly seeded database.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync }
  from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, ftsQuery } from "../src/server/app.js";
import { openDatabase } from "../src/server/db.js";
import { buildGraph } from "../src/server/routing.js";
import { seed } from "../src/server/seed.js";
import { findUnderlay, imageSource, tilesAreCurrent }
  from "../src/server/underlay.js";
import { MAP_HEIGHT, MAP_WIDTH } from "../src/shared/geo.js";
import { SATELLITE_BOUNDS, TILES } from "../src/shared/satellite.js";
import { LINK, UNLISTED, writePlaces } from "./places.js";

let dir;
let db;
let app;

const get = (path, init) =>
  app.handle(new Request(`http://test${path}`, init));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navitron-test-"));
  const dbPath = join(dir, "test.sqlite");
  const places = join(dir, "settlements.json");
  await writePlaces(places);
  await seed(dbPath, places);
  writeFileSync(join(dir, "index.html"), "<!DOCTYPE html><title>t</title>");
  db = openDatabase(dbPath);
  app = createApp({
    db, graph: buildGraph(db.nodes(), db.edges()), distDir: dir,
    underlay: null, routesPerMinute: 1000,
  });
});

afterAll(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("security headers", () => {
  test("pages and API responses carry them", async () => {
    for (const path of ["/", "/api/cities", "/api/nope"]) {
      const res = await get(path);
      const csp = res.headers.get("content-security-policy");
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    }
  });
});

describe("satellite image", () => {
  const withFiles = (...files) => {
    const root = mkdtempSync(join(dir, "root-"));
    mkdirSync(join(root, "data"));
    for (const [name, text] of files) writeFileSync(join(root, name), text);
    return createApp({ db, graph: null, distDir: dir,
      underlay: findUnderlay(root) });
  };
  const ask = (a, path) => a.handle(new Request(`http://test${path}`));

  test("it is served when it is there, and nothing beside it", async () => {
    const a = withFiles(["data/satellite.jpg", "sat"],
      ["data/other.jpg", "private"]);
    const { url } = await (await ask(a, "/api/underlay")).json();
    expect(url).toBe("/underlay/satellite.jpg");
    expect(await (await ask(a, url)).text()).toBe("sat");
    expect((await ask(a, "/underlay/other.jpg")).status).toBe(404);
  });

  const withTiles = (change = (meta) => meta) => {
    const root = mkdtempSync(join(dir, "root-"));
    mkdirSync(join(root, "data", "tiles", "5", "23"), { recursive: true });
    const put = (name, text) => writeFileSync(join(root, "data", name), text);
    put("satellite.jpg", "sat");
    put("other.webp", "private");
    put("tiles/5/23/33.webp", "tile");
    put("tiles/meta.json", JSON.stringify(change({
      source: imageSource("sat"), bounds: SATELLITE_BOUNDS, tiles: TILES })));
    return createApp({ db, graph: null, distDir: dir,
      underlay: findUnderlay(root) });
  };

  test("its tiles are served, and nothing beside them", async () => {
    const a = withTiles();
    const { tiles } = await (await ask(a, "/api/underlay")).json();
    const url = tiles.url.replace("{z}", 5).replace("{x}", 23)
      .replace("{y}", 33);
    const res = await ask(a, url);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(await res.text()).toBe("tile");
    for (const path of ["meta.json", "5/23/32.webp", "5/23/033.webp",
      "-1/0/0.webp", "5/23/x.webp", "../other.webp", "..%2Fother.webp",
      "5/23/..%2F..%2F..%2F..%2Fother.webp"]) {
      expect((await ask(a, `/underlay/tiles/${path}`)).status).toBe(404);
    }
  });

  test("tiles of another image are not used", async () => {
    const a = withTiles((m) => ({ ...m, source: imageSource("old") }));
    const layer = await (await ask(a, "/api/underlay")).json();
    expect(layer.url).toBe("/underlay/satellite.jpg");
    expect(layer.tiles).toBeUndefined();
    expect((await ask(a, "/underlay/tiles/5/23/33.webp")).status).toBe(404);
  });

  test("tiles are current only for the image they were made from", () => {
    const root = mkdtempSync(join(dir, "root-"));
    mkdirSync(join(root, "data", "tiles"), { recursive: true });
    const image = join(root, "data", "satellite.jpg");
    const meta = join(root, "data", "tiles", "meta.json");
    expect(tilesAreCurrent(root)).toBe(false);
    writeFileSync(image, "sat");
    expect(tilesAreCurrent(root)).toBe(false);
    writeFileSync(meta, JSON.stringify({ source: imageSource("sat"),
      bounds: SATELLITE_BOUNDS, tiles: TILES }));
    expect(tilesAreCurrent(root)).toBe(true);
    utimesSync(image, 1, 1); // As when copied from another computer.
    expect(tilesAreCurrent(root)).toBe(true);
    writeFileSync(image, "another");
    expect(tilesAreCurrent(root)).toBe(false);
    writeFileSync(meta, "{");
    expect(tilesAreCurrent(root)).toBe(false);
  });

  test("without it there is no layer", async () => {
    const a = withFiles();
    expect((await ask(a, "/api/underlay")).status).toBe(204);
    expect((await ask(a, "/underlay/satellite.jpg")).status).toBe(404);
  });
});

describe("layers", () => {
  test("known layers return GeoJSON", async () => {
    const res = await get("/api/layers/nations");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.type).toBe("FeatureCollection");
    expect(body.features.length).toBeGreaterThan(30);
  });

  test("nothing on any layer lies outside the map", async () => {
    const outside = [];
    const check = (id, c) => {
      if (Array.isArray(c[0])) c.forEach((p) => check(id, p));
      else if (c[0] < 0 || c[1] < 0 || c[0] > MAP_WIDTH || c[1] > MAP_HEIGHT) {
        outside.push(id);
      }
    };
    for (const layer of ["seas", "land", "lakes", "nations", "cities",
      "terrain", "rivers", "roads", "rail"]) {
      const { features } = await (await get(`/api/layers/${layer}`)).json();
      expect(features.length).toBeGreaterThan(0);
      for (const f of features) {
        check(f.properties.id, f.geometry.coordinates);
        if (f.properties.label) check(f.properties.id, f.properties.label);
      }
    }
    expect([...new Set(outside)]).toEqual([]);
  });

  test("unknown layers are refused", async () => {
    const res = await get("/api/layers/..%2Fsecrets");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/doesn't exist/);
  });
});

describe("search", () => {
  test("finds places by prefix", async () => {
    const body = await (await get("/api/search?q=magni")).json();
    expect(body.results[0].name).toBe("Magnimar");
  });

  test("strips FTS syntax from queries", () => {
    expect(ftsQuery('abs" OR name:*')).toBe('"abs"* "OR"* "name"*');
    expect(ftsQuery("***")).toBe("");
  });

  test("hostile and empty queries are harmless", async () => {
    for (const q of ['"', "NEAR(", "a' OR 1=1 --", ""]) {
      const res = await get(`/api/search?q=${encodeURIComponent(q)}`);
      expect(res.status).toBe(200);
    }
  });

  test("overlong queries are refused", async () => {
    const res = await get(`/api/search?q=${"a".repeat(81)}`);
    expect(res.status).toBe(400);
  });
});

describe("routes", () => {
  test("a train is faster than a horse, and a horse than walking", async () => {
    const days = {};
    for (const mode of ["walk", "horse", "train"]) {
      const res = await get(`/api/route?from=egorian&to=kerse&mode=${mode}`);
      expect(res.status).toBe(200);
      days[mode] = (await res.json()).days;
    }
    expect(days.train).toBeLessThan(days.horse);
    expect(days.horse).toBeLessThan(days.walk);
  });

  test("only cities the wiki lists are shown, each with a link", () => {
    const { features } = db.layer("cities");
    expect(features.length).toBeGreaterThan(100);
    for (const f of features) expect(f.properties.link).toBe(LINK);
    const ids = [...features.map((f) => f.properties.city),
      ...db.nodes().map((n) => n.id),
      ...db.edges().flatMap((e) => [e.a, e.b])];
    for (const id of UNLISTED) expect(ids).not.toContain(id);
  });

  test("every pair of cities is connected", async () => {
    const { cities } = await (await get("/api/cities")).json();
    for (const c of cities) {
      const res = await get(`/api/route?from=absalom&to=${c.id}&mode=walk`);
      if (c.id === "absalom") continue;
      expect(res.status).toBe(200);
    }
  });

  test("bad input gets a friendly 4xx", async () => {
    const cases = [
      ["/api/route?from=absalom&to=oppara&mode=fly", 400, /walking/],
      ["/api/route?from=absalom&to=nowhere&mode=walk", 404, /don't know/],
      ["/api/route?from=<script>&to=oppara&mode=walk", 400, /Choose/],
      ["/api/route?from=absalom&to=absalom&mode=walk", 400, /same place/],
    ];
    for (const [path, status, message] of cases) {
      const res = await get(path);
      expect(res.status).toBe(status);
      expect((await res.json()).error).toMatch(message);
    }
  });
});

describe("client logs", () => {
  test("accepts small reports and refuses large ones", async () => {
    const post = (body) => get("/api/log", { method: "POST", body });
    expect((await post(JSON.stringify({ message: "x" }))).status).toBe(204);
    expect((await post("x".repeat(5000))).status).toBe(413);
    expect((await post("{not json")).status).toBe(400);
  });
});

describe("avoid water travel", () => {
  test("a route to an island needs the sea", async () => {
    const res = await get("/api/route?from=westcrown&to=absalom&mode=walk"
      + "&avoidWater=1");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/stays on land/);
  });

  test("an overland route never takes a ship", async () => {
    const sails = await (await get("/api/route?from=westcrown&to=oppara"
      + "&mode=horse&avoidWater=0")).json();
    expect(sails.steps.some((s) => s.means === "ship")).toBe(true);
    const res = await get("/api/route?from=westcrown&to=oppara&mode=horse"
      + "&avoidWater=1");
    expect(res.status).toBe(200);
    const land = await res.json();
    expect(land.avoidWater).toBe(true);
    expect(land.steps.some((s) => s.means === "ship")).toBe(false);
  });

  test("a bad value is refused", async () => {
    const res = await get("/api/route?from=westcrown&to=oppara&mode=horse"
      + "&avoidWater=yes");
    expect(res.status).toBe(400);
  });
});

describe("stops along the way", () => {
  const stopsOf = async (avoid) => (await (await get(
    `/api/route?from=elidir&to=oppara&mode=horse&avoidWater=${avoid}`,
  )).json()).stops;

  test("by sea the route calls at Absalom", async () => {
    const stops = await stopsOf(0);
    expect(stops.map((s) => s.id)).toContain("absalom");
    expect(stops.some((s) => s.change === "ship")).toBe(true);
  });

  test("over land the route passes through Almas", async () => {
    const stops = await stopsOf(1);
    expect(stops.map((s) => s.id)).toContain("almas");
    expect(stops.map((s) => s.id)).not.toContain("absalom");
  });
});

describe("day by day", () => {
  const route = async (query) => get(`/api/route?from=elidir&to=oppara&${query}`);

  test("days are chunks of the chosen hours, ending in towns or camps",
    async () => {
      const r = await (await route("mode=horse&avoidWater=1&hours=8")).json();
      expect(r.travelHours).toBe(8);
      const travel = r.itinerary.filter((e) => e.type === "travel");
      // A day may run on a little to a town within 5 miles, never to a camp.
      for (const e of travel) {
        if (e.stop.kind === "town") expect(e.hours).toBeLessThan(10);
        else expect(e.hours).toBeLessThanOrEqual(8);
      }
      expect(travel.at(-1).stop.kind).toBe("arrive");
      const camps = travel.filter((e) => e.stop.kind === "camp");
      expect(camps.length).toBeGreaterThan(0);
      for (const c of camps) expect(c.stop.at).toHaveLength(2);
      // Days are numbered without gaps.
      r.itinerary.forEach((e, i) => {
        if (i) expect(e.firstDay).toBeGreaterThanOrEqual(r.itinerary[i - 1].lastDay);
      });
    });

  test("longer days mean fewer of them", async () => {
    const short = await (await route("mode=walk&avoidWater=1&hours=6")).json();
    const long = await (await route("mode=walk&avoidWater=1&hours=10")).json();
    expect(long.days).toBeLessThan(short.days);
  });

  test("a sea voyage is one entry", async () => {
    const r = await (await route("mode=horse&avoidWater=0&hours=8")).json();
    const voyages = r.itinerary.filter((e) => e.type === "voyage");
    expect(voyages.map((v) => v.means)).toEqual(["ship"]);
    const before = r.itinerary[r.itinerary.indexOf(voyages[0]) - 1];
    expect(before.stop).toMatchObject({ kind: "board", change: "ship" });
  });

  test("hours outside 1 to 16 are refused", async () => {
    for (const h of ["0", "17", "8.5", "x"]) {
      const res = await route(`mode=horse&hours=${h}`);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/hours of travel a day/);
    }
  });
});

describe("travel speed", () => {
  const trip = async (mode, speed) => (await (await get("/api/route?from=egorian"
    + `&to=kerse&mode=${mode}${speed ? `&speed=${speed}` : ""}`)).json());

  test("each mode has its own default Speed", async () => {
    expect((await trip("airship")).speed).toBe(650);
    expect((await trip("walk")).speed).toBe(30);
    expect((await trip("horse")).speed).toBe(40);
    expect((await trip("train")).speed).toBe(350);
  });

  test("a faster Speed takes fewer days in every mode", async () => {
    for (const [mode, slow, fast] of [["walk", 20, 40], ["horse", 30, 60],
      ["train", 150, 600], ["airship", 300, 1000]]) {
      const a = await trip(mode, slow);
      const b = await trip(mode, fast);
      expect(a.speed).toBe(slow);
      expect(b.days).toBeLessThan(a.days);
    }
  });

  test("Speeds outside a mode's range are refused", async () => {
    const cases = [["walk", "65", /Speed from 10 to 60 feet/],
      ["walk", "32", /in steps of 5/], ["horse", "10", /from 20 to 80/],
      ["train", "90", /from 100 to 600/], ["train", "305", /steps of 10/],
      ["airship", "1010", /from 100 to 1000/],
      ["walk", "x", /Speed from/]];
    for (const [mode, s, message] of cases) {
      const res = await get(`/api/route?from=egorian&to=kerse&mode=${mode}&speed=${s}`);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(message);
    }
  });
});

describe("hours per mode", () => {
  const train = async (hours) => (await (await get("/api/route?from=westcrown"
    + `&to=oppara&mode=train${hours ? `&hours=${hours}` : ""}`)).json());

  test("trains run 16 hours a day unless told otherwise", async () => {
    expect((await train()).travelHours).toBe(16);
    const walk = await (await get("/api/route?from=egorian&to=kerse&mode=walk"))
      .json();
    expect(walk.travelHours).toBe(8);
  });

  test("fewer hours a day make a train journey take more days", async () => {
    const full = await train(16);
    const half = await train(8);
    expect(half.days).toBeGreaterThan(full.days);
  });
});

describe("nights in towns", () => {
  test("walking Almas to Oppara over land stays in Cassomir", async () => {
    const r = await (await get("/api/route?from=almas&to=oppara&mode=walk"
      + "&avoidWater=1&hours=10")).json();
    const stay = r.itinerary.find((e) => e.stop?.id === "cassomir");
    expect(stay.stop).toMatchObject({ kind: "town", rank: "major" });
    expect(stay.stop.at).toHaveLength(2);
  });
});

describe("straight line", () => {
  const go = (query) => get(`/api/route?${query}`);

  test("walkers and riders use the roads unless told otherwise", async () => {
    for (const mode of ["walk", "horse"]) {
      const trip = `from=egorian&to=kerse&mode=${mode}`;
      const road = await (await go(trip)).json();
      const line = await (await go(`${trip}&straight=1`)).json();
      expect(road.straight).toBe(false);
      expect(line.straight).toBe(true);
      expect(line.miles).toBeLessThan(road.miles);
      expect(line.miles).toBeCloseTo(Math.hypot(line.to.at[0]
        - line.from.at[0], line.to.at[1] - line.from.at[1]), 0);
      expect(line.itinerary.at(-1).stop.kind).toBe("arrive");
    }
  });

  test("takes a ship to an island, unless water is avoided", async () => {
    const trip = "from=westcrown&to=absalom&mode=walk&straight=1";
    const r = await (await go(trip)).json();
    expect(r.steps.some((s) => s.means === "ship")).toBe(true);
    const res = await go(`${trip}&avoidWater=1`);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/crosses water/);
  });

  test("airships can follow the roads instead", async () => {
    const trip = "from=egorian&to=kerse&mode=airship";
    const line = await (await go(trip)).json();
    const road = await (await go(`${trip}&straight=0`)).json();
    expect(line.straight).toBe(true);
    expect(road.straight).toBe(false);
    expect(road.miles).toBeGreaterThan(line.miles);
    expect(road.itinerary).toHaveLength(1);
  });

  test("trains and bad values are refused", async () => {
    const trip = "from=egorian&to=kerse";
    const train = await go(`${trip}&mode=train&straight=1`);
    expect(train.status).toBe(400);
    expect((await train.json()).error).toMatch(/follow their rails/);
    expect((await go(`${trip}&mode=walk&straight=yes`)).status).toBe(400);
  });
});

describe("airships", () => {
  const fly = async (query = "") => get("/api/route?from=almas&to=absalom"
    + `&mode=airship${query}`);

  test("fly one straight line around the clock", async () => {
    const r = await (await fly()).json();
    expect(r.legs).toHaveLength(1);
    expect(r.legs[0].geometry).toEqual([r.from.at, r.to.at]);
    const miles = Math.hypot(r.to.at[0] - r.from.at[0],
      r.to.at[1] - r.from.at[1]);
    expect(r.miles).toBeCloseTo(miles, 0);
    expect(r.hours).toBeCloseTo(miles / 65, 1);
    expect(r.travelHours).toBe(24);
    expect(r.stops).toEqual([]);
    expect(r.itinerary).toHaveLength(1);
    expect(r.itinerary[0]).toMatchObject({ type: "voyage", means: "airship" });
  });

  test("reach an island even when water travel is avoided", async () => {
    expect((await fly("&avoidWater=1")).status).toBe(200);
  });

  test("may fly up to 24 hours a day, unlike the other modes", async () => {
    expect((await fly("&hours=24")).status).toBe(200);
    expect((await fly("&hours=25")).status).toBe(400);
    const walk = await get("/api/route?from=almas&to=oppara&mode=walk&hours=24");
    expect(walk.status).toBe(400);
  });
});
