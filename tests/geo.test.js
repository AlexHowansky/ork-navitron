import { describe, expect, test } from "bun:test";
import {
  formatMiles, pointInGeometry, polylineLength, samplePolyline, smooth,
} from "../src/shared/geo.js";
import {
  buildNations, polygonFromRing, terrainAt, terrainMix,
} from "../src/server/geobuild.js";

const square = (x0, y0, x1, y1) =>
  polygonFromRing([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);

describe("geometry", () => {
  test("polyline length sums its segments", () => {
    expect(polylineLength([[0, 0], [3, 4], [3, 10]])).toBe(11);
  });

  test("distances read naturally", () => {
    expect(formatMiles(0)).toBe("0 miles");
    expect(formatMiles(1.04)).toBe("1 mile");
    expect(formatMiles(4.56)).toBe("4.6 miles");
    expect(formatMiles(9.97)).toBe("10 miles");
    expect(formatMiles(1234.5)).toBe("1,235 miles");
  });

  test("samples weigh up to the full length", () => {
    const samples = samplePolyline([[0, 0], [100, 0], [100, 33]], 5);
    const total = samples.reduce((s, x) => s + x.weight, 0);
    expect(total).toBeCloseTo(133, 6);
    expect(samples.every((s) => s.weight <= 5)).toBe(true);
  });

  test("point in polygon respects holes", () => {
    const donut = { type: "Polygon", coordinates: [
      [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
      [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]],
    ] };
    expect(pointInGeometry([1, 1], donut)).toBe(true);
    expect(pointInGeometry([5, 5], donut)).toBe(false);
    expect(pointInGeometry([11, 5], donut)).toBe(false);
  });

  test("smoothing keeps rings closed and lines anchored", () => {
    const ring = smooth([[100, 100], [200, 100], [200, 200], [100, 100]]);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    const line = smooth([[100, 100], [200, 150], [300, 100]], 2, false);
    expect(line[0]).toEqual([100, 100]);
    expect(line[line.length - 1]).toEqual([300, 100]);
  });

  test("smoothing leaves points on the map edge in place", () => {
    const ring = smooth([[0, 0], [500, 0], [500, 500], [0, 0]]);
    expect(ring).toContainEqual([0, 0]);
  });
});

describe("terrain sampling", () => {
  const terrain = [
    { kind: "forest", geometry: square(0, 0, 50, 100) },
    { kind: "mountains", geometry: square(40, 0, 60, 100) },
  ];

  test("higher-priority terrain wins where polygons overlap", () => {
    expect(terrainAt([45, 50], terrain)).toBe("mountains");
    expect(terrainAt([20, 50], terrain)).toBe("forest");
    expect(terrainAt([80, 50], terrain)).toBe("plains");
  });

  test("terrain mix splits a line's miles by terrain", () => {
    const mix = terrainMix([[0, 50], [100, 50]], terrain, 1);
    expect(mix.forest).toBeCloseTo(40, 0);
    expect(mix.mountains).toBeCloseTo(20, 0);
    expect(mix.plains).toBeCloseTo(40, 0);
  });
});

describe("nations", () => {
  test("Voronoi territories are clipped to land and coloured apart", () => {
    const land = [{ properties: {}, geometry: square(0, 0, 1000, 1000) }];
    const nations = [
      { id: "west", anchors: [[200, 500]] },
      { id: "east", anchors: [[800, 500]] },
    ];
    const { shapes, colours } = buildNations(nations, land);
    expect(pointInGeometry([100, 500], shapes.get("west"))).toBe(true);
    expect(pointInGeometry([900, 500], shapes.get("west"))).toBe(false);
    expect(pointInGeometry([900, 500], shapes.get("east"))).toBe(true);
    expect(pointInGeometry([1100, 500], shapes.get("east"))).toBe(false);
    expect(colours.get("west")).not.toBe(colours.get("east"));
  });
});
