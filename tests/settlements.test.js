// Importing and linking settlements, on made-up places: the real list is not
// ours to distribute.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db.js";
import {
  bridgeGaps, buildTravelGrid, linkSettlements, polygonFromRing, splitWay,
} from "../src/server/geobuild.js";
import { buildGraph, findRoute } from "../src/server/routing.js";
import { databaseIsStale, readSettlements, seed }
  from "../src/server/seed.js";
import {
  convertSettlements, nudgeToLand, readRecords,
} from "../src/server/settlements.js";
import { distance } from "../src/shared/geo.js";
import { LINK, writePlaces } from "./places.js";

const record = (labels, coordinates, props = {}) => ({
  type: "Feature", geometry: { type: "Point", coordinates },
  properties: { labels, link: LINK, size: 2, ...props },
});

// A gently curved way from their coordinates to ours.
const truth = ([lon, lat]) =>
  [1200 + 50 * lon + 0.2 * lon * lat, 2900 - 55 * lat + 0.3 * lon * lon];
const grid = [];
for (let lon = -15; lon <= 15; lon += 5) {
  for (let lat = 5; lat <= 45; lat += 5) grid.push([lon, lat]);
}

describe("reading the list", () => {
  test("drops records that cannot be used", () => {
    const good = record("Good", [1, 2], { size: 0 });
    const records = readRecords({ features: [good, null, {},
      record(7, [1, 2]), record("", [1, 2]), record("NaN", ["x", 2]),
      record("Link", [1, 2], { link: "javascript:alert(1)" }),
      record("x".repeat(61), [1, 2])] });
    expect(records.map((r) => [r.name, r.rank])).toEqual([["Good", "major"]]);
    expect(readRecords({ message: "Not found" })).toEqual([]);
  });
});

describe("moving ashore", () => {
  test("places just off the coast move ashore, others stay", () => {
    const isLand = ([x]) => x >= 100;
    expect(isLand(nudgeToLand([90, 50], isLand))).toBe(true);
    expect(nudgeToLand([10, 50], isLand)).toEqual([10, 50]);
    expect(nudgeToLand([150, 50], isLand)).toEqual([150, 50]);
  });
});

describe("converting the list", () => {
  const cities = [
    ...grid.map((g, i) => ({ id: `c${i}`, name: `City ${i}`, nation: "n",
      at: truth(g) })),
    { id: "eleder", name: "Eleder", nation: "n", at: truth([0, 21]) },
  ];
  const run = (extra) => convertSettlements({ features: [
    ...grid.map((g, i) => record(`City ${i}`, g)), ...extra,
  ] }, {
    cities, nations: [{ id: "n", name: "The Nation" }, { id: "g", name: "Geb" }],
    land: [polygonFromRing([[0, 0], [2400, 0], [2400, 3400], [0, 3400]])],
    lakes: [], width: 2400, height: 3400, warpFrom: () => truth,
  });
  const convert = (extra) => run(extra).settlements;

  test("moves our cities to where the list has them", () => {
    const { cities: moved, known } = run([record("Eleder", [3, 24])]);
    expect(known).toBe(cities.length);
    expect(distance(moved.eleder.at, truth([3, 24]))).toBeLessThan(0.1);
    expect(distance(moved.c5.at, truth(grid[5]))).toBeLessThan(0.1);
  });

  test("shows our cities under the list's name, if it has them", () => {
    const { cities: ours } = run([record("Anthusis", [0, 21])]);
    expect(ours.eleder).toMatchObject({ name: "Anthusis", link: LINK });
    expect(run([]).cities.eleder.link).toBeUndefined();
  });

  test("moves cities it does not list along with their neighbours", () => {
    const shifted = ([lon, lat]) => {
      const [x, y] = truth([lon, lat]);
      return [x + 30, y - 10];
    };
    const { cities: moved } = convertSettlements({ features:
      grid.map((g, i) => record(`City ${i}`, g)) }, {
      cities, nations: [], lakes: [], width: 2400, height: 3400,
      land: [polygonFromRing([[0, 0], [2400, 0], [2400, 3400], [0, 3400]])],
      warpFrom: () => shifted,
    });
    expect(distance(moved.eleder.at, shifted([0, 21]))).toBeLessThan(1);
  });

  test("a city listed past the edge of our map stays on it", () => {
    const { cities: moved } = run([record("Eleder", [60, 21])]);
    expect(distance(moved.eleder.at, truth([0, 21]))).toBeLessThan(1);
  });

  test("skips our own cities, also under another name", () => {
    expect(convert([record("Çity 3", [1, 1]), record("Anthusis", [0, 21])]))
      .toEqual([]);
  });

  test("skips places off the map", () => {
    expect(convert([record("Far", [120, 10])])).toEqual([]);
  });

  test("gives each place an id of its own", () => {
    const ids = convert([record("Haven", [1, 11]), record("Haven", [2, 22]),
      record("Pier's End", [3, 13]), record("City-3!", [1, 30], {})])
      .map((s) => s.id);
    expect(ids).toEqual(["haven", "haven-2", "piers-end"]);
  });

  test("takes the nation from the article when it names one of ours", () => {
    const [a, b, c] = convert([
      record("A", [1, 11], { text: "<p>A town in <a>Nation</a>.</p>" }),
      record("B", [1, 12], { text: "Between Nation and Geb." }),
      record("C", [1, 13], { text: "Far from Geb." })]);
    expect(a.nation).toBe("n");
    expect(b.nation).toBeUndefined();
    expect(c.nation).toBeUndefined();
  });
});

describe("splitting a road", () => {
  const road = [[0, 0], [50, 0], [100, 0]];
  test("leads it through a place beside it", () => {
    const [a, b] = splitWay(road, [50, 5], () => true);
    expect(a[0]).toEqual([0, 0]);
    expect(a.at(-1)).toEqual([50, 5]);
    expect(b[0]).toEqual([50, 5]);
    expect(b.at(-1)).toEqual([100, 0]);
  });
  test("but not over water or past its end", () => {
    expect(splitWay(road, [50, 5], ([, y]) => y < 2)).toBeNull();
    expect(splitWay(road, [105, 0], () => true)).toBeNull();
  });
});

describe("ways through places that are not shown", () => {
  const shown = [["a", 0], ["b", 100], ["c", 250]]
    .map(([id, x]) => ({ id, at: [x, 0] }));
  const way = (a, b, kind = "road") => ({ a, b, kind });
  test("join the places around them", () => {
    expect(bridgeGaps([way("a", "x"), way("x", "y"), way("y", "b"),
      way("y", "c", "trail"), way("c", "end")], shown))
      .toEqual([way("a", "b"), way("b", "c", "trail")]);
  });
  test("keep a road between places that had one, however far", () => {
    expect(bridgeGaps([way("a", "x"), way("x", "b", "trail"), way("x", "c")],
      shown)).toEqual([way("a", "c"), way("a", "b", "trail")]);
  });
  test("are not doubled, and others stay as they are", () => {
    const direct = way("b", "a", "trail");
    expect(bridgeGaps([direct, way("a", "x"), way("x", "b")], shown))
      .toEqual([direct]);
  });
});

describe("ways to villages", () => {
  test("are minor unless they lead on to somewhere larger", () => {
    const land = [polygonFromRing([[0, 0], [600, 0], [600, 200], [0, 200]])];
    const at = (id, rank, x) => ({ id, rank, at: [x, 100] });
    const { ways } = linkSettlements({
      ways: [], cities: [at("city", "capital", 300)],
      settlements: [at("v1", "village", 350), at("town", "town", 400),
        at("v2", "village", 450), at("v3", "village", 250)],
      travelGrid: buildTravelGrid(land, [], [], 600, 200),
      landGeometries: land, lakeGeometries: [],
    });
    expect(Object.fromEntries(ways.map((w) => [`${w.a}-${w.b}`, !!w.minor])))
      .toEqual({ "city-v1": false, "v1-town": false, "town-v2": true,
        "city-v3": true });
  });
});

describe("seeding with settlements", () => {
  let dir, db, graph, bare;
  const extra = [
    // Beside the road, in open country, on an island, and out at sea.
    { id: "t-road", at: null }, { id: "t-inland", at: [1750, 1480] },
    { id: "t-island", at: [2130, 2790] }, { id: "t-sea", at: [100, 1500] },
  ].map((s) => ({ ...s, name: s.id, rank: "village", link: LINK }));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navitron-settlements-"));
    const none = join(dir, "none.json");
    await writePlaces(none);
    await seed(join(dir, "bare.sqlite"), none);
    bare = openDatabase(join(dir, "bare.sqlite"));
    const road = bare.edges().find((e) => e.kind === "road" && e.miles > 100);
    extra[0].at = road.geometry[road.geometry.length >> 1];
    extra[0].road = [road.a, road.b];
    const file = join(dir, "settlements.json");
    await writePlaces(file, extra);
    await seed(join(dir, "full.sqlite"), file);
    db = openDatabase(join(dir, "full.sqlite"));
    graph = buildGraph(db.nodes(), db.edges());
  }, 30_000); // builds two databases
  afterAll(() => {
    bare?.close();
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("every place can be reached", () => {
    for (const s of extra) {
      expect(findRoute(graph, "absalom", s.id, "walk").miles)
        .toBeGreaterThan(0);
    }
  });

  test("a road is led through, islands get a ship", () => {
    const kinds = (id) => graph.adjacency.get(id).map((x) => x.edge.kind);
    expect(kinds("t-road").slice(0, 2)).toEqual(["road", "road"]);
    const [a, b] = extra[0].road;
    expect(graph.adjacency.get(a).some((x) => x.to === b
      && x.edge.kind === "road")).toBe(false);
    expect(kinds("t-inland")).not.toContain("ferry");
    expect(kinds("t-sea")).toContain("ferry");
  });

  test("a database is stale once its sources have changed", async () => {
    const path = join(dir, "stale.sqlite");
    const file = join(dir, "settlements.json");
    expect(databaseIsStale(path, file)).toBe(true); // missing
    await Bun.write(path, Bun.file(join(dir, "full.sqlite")));
    expect(databaseIsStale(path, file)).toBe(false);
    expect(databaseIsStale(path, join(dir, "gone.json"))).toBe(true);
    utimesSync(path, 1, 1);
    expect(databaseIsStale(path, file)).toBe(true); // older than its sources
    writeFileSync(path, "not a database");
    expect(databaseIsStale(path, file)).toBe(true);
  });

  test("cities that are missing or in an old format are refused", async () => {
    const old = join(dir, "old.json");
    await Bun.write(old, JSON.stringify({ cities: {}, settlements: [] }));
    for (const path of [old, join(dir, "gone.json")]) {
      expect(await readSettlements(path)).toBeNull();
      await expect(seed(join(dir, "no.sqlite"), path)).rejects
        .toThrow(/import-cities/);
    }
  });

  test("borders do not move", () => {
    expect(db.layer("nations")).toEqual(bare.layer("nations"));
  });
});
