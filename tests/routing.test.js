import { describe, expect, test } from "bun:test";
import { buildGraph, findRoute, RouteError } from "../src/server/routing.js";
import { bestMilesPerDay, legTime, meansFor } from "../src/server/travel.js";

describe("travel model", () => {
  test("walking on open land matches the PF2e table", () => {
    // Speed 30 feet: 3 mph, 24 miles in an 8-hour day.
    const t = legTime("walk", "trail", { plains: 24 });
    expect(t.hours).toBeCloseTo(8);
    // Speed 25 feet: 2.5 mph, 20 miles a day.
    expect(legTime("walk", "trail", { plains: 20 }, 8, 25).hours)
      .toBeCloseTo(8);
    // A horse's Speed sets its pace: 40 feet is 4 mph, 60 feet is 6 mph.
    expect(legTime("horse", "trail", { plains: 32 }).hours).toBeCloseTo(8);
    expect(legTime("horse", "trail", { plains: 48 }, 8, 60).hours)
      .toBeCloseTo(8);
    // A train's Speed of 300 is 30 mph; riding to a station keeps 4 mph
    // whatever the train's Speed.
    expect(legTime("train", "rail", { plains: 300 }, 16, 300).hours)
      .toBeCloseTo(10);
    expect(legTime("train", "road", { plains: 4 }, 16, 600).hours)
      .toBeCloseTo(1);
    expect(t.days).toBeCloseTo(1);
  });

  test("a horse covers 32 miles a day on open land", () => {
    expect(legTime("horse", "trail", { plains: 32 }).days).toBeCloseTo(1);
  });

  test("difficult terrain halves speed off-road", () => {
    const flat = legTime("walk", "trail", { plains: 10 }).hours;
    expect(legTime("walk", "trail", { forest: 10 }).hours).toBeCloseTo(flat * 2);
    expect(legTime("walk", "trail", { mountains: 10 }).hours)
      .toBeCloseTo(flat * 3);
  });

  test("roads take away half of the terrain penalty", () => {
    const flat = legTime("horse", "road", { plains: 10 }).hours;
    expect(legTime("horse", "road", { forest: 10 }).hours)
      .toBeCloseTo(flat / 0.75);
  });

  test("ships sail around the clock", () => {
    const t = legTime("walk", "ferry", { sea: 96 });
    expect(t.means).toBe("ship");
    expect(t.days).toBeCloseTo(1);
  });

  test("only train mode can use rail", () => {
    expect(meansFor("walk", "rail")).toBeNull();
    expect(meansFor("horse", "rail")).toBeNull();
    expect(meansFor("train", "rail")).toBe("train");
    expect(meansFor("train", "road")).toBe("horse");
    expect(legTime("train", "rail", { plains: 560 }).days).toBeCloseTo(1);
  });

  test("only airships use the air; they can follow all ways but rail", () => {
    for (const way of ["air", "road", "trail", "ferry"]) {
      expect(meansFor("airship", way)).toBe("airship");
    }
    expect(meansFor("airship", "rail")).toBeNull();
    // Mountains below do not slow them.
    expect(legTime("airship", "trail", { mountains: 65 }).hours)
      .toBeCloseTo(1);
    expect(meansFor("walk", "air")).toBeNull();
  });

  test("the heuristic speed is the fastest available", () => {
    expect(bestMilesPerDay("walk")).toBe(96);
    expect(bestMilesPerDay("train")).toBe(560);
  });
});

describe("route search", () => {
  // A ── B ── C by road, with a rail line straight from A to C and a slow
  // mountain trail A ── C.
  const nodes = [
    { id: "a", name: "Alpha", x: 0, y: 0 },
    { id: "b", name: "Beta", x: 100, y: 0 },
    { id: "c", name: "Gamma", x: 200, y: 0 },
    { id: "d", name: "Delta", x: 500, y: 500 },
  ];
  const edge = (a, b, kind, terrain, miles) => ({
    a, b, kind, terrain, miles,
    geometry: [[nodes.find((n) => n.id === a).x, 0],
      [nodes.find((n) => n.id === b).x, 0]],
  });
  const graph = buildGraph(nodes, [
    edge("a", "b", "road", { plains: 100 }, 100),
    edge("b", "c", "road", { plains: 100 }, 100),
    edge("a", "c", "trail", { mountains: 180 }, 180),
    edge("a", "c", "rail", { plains: 200 }, 200),
  ]);

  test("walking prefers the longer road to the mountain trail", () => {
    const r = findRoute(graph, "a", "c", "walk");
    expect(r.miles).toBe(200);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0].via).toEqual(["Beta"]);
    // 24 miles a day: day 4 ends 4 miles short of Beta, which is on the
    // road, so the walkers push on and spend the night there. That leaves
    // 100 miles: four full days and a sixth of a fifth.
    expect(r.days).toBeCloseTo(8 + 100 / 24 - 4, 1);
    const night4 = r.itinerary[3];
    expect(night4.stop).toMatchObject({ kind: "town", name: "Beta", id: "b" });
    expect(night4.miles).toBeCloseTo(28, 0);
  });

  test("train mode takes the railway", () => {
    const r = findRoute(graph, "a", "c", "train");
    expect(r.steps[0].means).toBe("train");
    expect(r.hours).toBeCloseTo(200 / 35, 1);
  });

  test("routes run in reverse along the same ways", () => {
    const r = findRoute(graph, "c", "a", "horse");
    expect(r.legs[0].geometry[0]).toEqual([200, 0]);
  });

  test("an airship off the straight line flies above the roads", () => {
    const r = findRoute(graph, "a", "c", "airship", { straight: false });
    // The mountain trail is shorter, and mountains do not matter up there.
    expect(r.miles).toBe(180);
    expect(r.steps.map((s) => s.means)).toEqual(["airship"]);
    expect(r.terrain).toEqual({});
  });

  test("a straight line sails over water and slows on hard ground", () => {
    // Water from 50 to 98 miles, a mile-wide pond at 20, then forest.
    const groundAt = ([x]) => ((x > 50 && x < 98) || (x > 20 && x < 21)
      ? "sea" : x > 150 ? "forest" : "plains");
    const go = (options) => findRoute(graph, "a", "c", "walk",
      { straight: true, groundAt, ...options });
    const r = go();
    expect(r.straight).toBe(true);
    expect(r.miles).toBeCloseTo(200);
    expect(r.steps.map((s) => s.means)).toEqual(["walk", "ship", "walk"]);
    expect(r.terrain).toEqual({ plains: 102, sea: 48, forest: 50 });
    expect(r.hours).toBeCloseTo(102 / 3 + 48 / 4 + 50 / 1.5, 1);
    expect(r.legs[0].geometry[0]).toEqual([0, 0]);
    expect(r.legs.at(-1).geometry[1]).toEqual([200, 0]);
    expect(() => go({ avoidWater: true })).toThrow(/crosses water/);
  });

  test("water at the very ends of a straight line is taken for land", () => {
    const r = findRoute(graph, "a", "c", "walk", { straight: true,
      avoidWater: true, groundAt: ([x]) => (x < 5 ? "sea" : "plains") });
    expect(r.steps.map((s) => s.means)).toEqual(["walk"]);
  });

  test("unreachable, unknown and identical places give friendly errors", () => {
    expect(() => findRoute(graph, "a", "d", "walk")).toThrow(RouteError);
    expect(() => findRoute(graph, "a", "zz", "walk")).toThrow(/don't know/);
    expect(() => findRoute(graph, "a", "a", "walk")).toThrow(/same place/);
    expect(() => findRoute(graph, "a", "c", "fly")).toThrow(/walking/);
  });
});
