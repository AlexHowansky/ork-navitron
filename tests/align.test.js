// Reading PathfinderWiki's outlines and lining their map up with ours, on
// made-up shapes: the real ones are not ours to distribute.

import { describe, expect, test } from "bun:test";
import {
  alignMaps, coastError, fitPairs, ourShores, theirShores,
} from "../src/server/align.js";
import {
  readLayers, readPolygons, readTar, unpack,
} from "../src/server/kart.js";
import { distance } from "../src/shared/geo.js";

// A GeoPackage geometry holding one polygon, as Kart stores it.
function shape(ring) {
  const b = Buffer.alloc(8 + 9 + 4 + ring.length * 16);
  b.write("GP");
  b[3] = 1;
  b[8] = 1;
  b.writeUInt32LE(3, 9);
  b.writeUInt32LE(1, 13);
  b.writeUInt32LE(ring.length, 17);
  ring.flat().forEach((v, i) => b.writeDoubleLE(v, 21 + i * 8));
  return b;
}
const feature = (ring) => {
  const g = shape(ring);
  return Buffer.concat([Buffer.from([0x92, 0xa1, 0x78, 0x92, 0xc8,
    g.length >> 8, g.length & 255, 0x47]), g, Buffer.from([0xc0])]);
};
function tarFile(path, bytes) {
  const head = Buffer.alloc(512);
  head.write(path);
  head.write(bytes.length.toString(8).padStart(11, "0"), 124);
  head.write("0", 156);
  return Buffer.concat([head, bytes,
    Buffer.alloc((512 - (bytes.length % 512)) % 512)]);
}
const square = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]];

describe("reading the outlines", () => {
  const path = (layer) => `repo-main/${layer}/.table-dataset/feature/A/kQE=`;
  const tar = Buffer.concat([tarFile(path("land"), feature(square)),
    tarFile(path("roads"), feature(square)),
    tarFile("repo-main/land/.table-dataset/meta/title", Buffer.from("Land")),
    Buffer.alloc(1024)]);

  test("takes the shapes of the layers asked for", () => {
    expect(readLayers(tar, ["land", "waters"]))
      .toEqual({ land: [[square]], waters: [] });
  });

  test("reads MessagePack values", () => {
    expect(unpack(Buffer.from([0x94, 0x07, 0xff, 0xa2, 0x68, 0x69, 0xc3])))
      .toEqual([7, -1, "hi", true]);
  });

  test("refuses damaged files", () => {
    expect(() => [...readTar(tar.subarray(0, 600))]).toThrow(/cut off/);
    expect(() => unpack(Buffer.from([0xa5, 0x68]))).toThrow(/cut off/);
    expect(() => readPolygons(Buffer.from("nonsense"))).toThrow();
    expect(() => readPolygons(shape(square).subarray(0, 40))).toThrow();
  });
});

// A gently curved way from their coordinates to ours.
const truth = ([lon, lat]) =>
  [1200 + 50 * lon + 0.2 * lon * lat, 2900 - 55 * lat + 0.3 * lon * lon];
const grid = [];
for (let lon = -15; lon <= 15; lon += 5) {
  for (let lat = 5; lat <= 45; lat += 5) grid.push([lon, lat]);
}

describe("lining the maps up", () => {
  test("starts from the cities, despite a few misplaced ones", () => {
    const pairs = grid.map((from) => ({ from, to: truth(from) }));
    pairs[10].to = [0, 0];
    pairs[30].to = [2400, 0];
    const guess = fitPairs(pairs);
    for (const p of [[2, 12], [-7, 33], [11, 41]]) {
      expect(distance(guess(p), truth(p))).toBeLessThan(2);
    }
  });

  test("refuses to guess from too few cities", () => {
    expect(() => fitPairs([])).toThrow(/Too few/);
  });

  test("the coast puts right what the cities have wrong", () => {
    // A wavy island and a lake in it; our cities all stand 25 miles off.
    // Few cities to much shore, as on the real maps.
    const ring = (rx, ry, wave) => Array.from({ length: 721 }, (_, i) => {
      const t = ((i % 720) / 360) * Math.PI;
      const r = 1 + wave * Math.sin(7 * t) + wave * Math.cos(12 * t);
      return [rx * r * Math.cos(t), 25 + ry * r * Math.sin(t)];
    });
    const coast = ring(13, 17, 0.08), lake = ring(4, 5, 0.1);
    const pairs = grid.filter((_, i) => i % 2 === 0).map((from) => {
      const [x, y] = truth(from);
      return { from, to: [x + 20, y - 15] };
    });
    const map = { width: 2400, height: 3400,
      land: [{ type: "Polygon", coordinates: [coast.map(truth)] }],
      lakes: [{ type: "Polygon", coordinates: [lake.map(truth)] }] };
    const theirs = theirShores({ land: [[coast]], waters: [[lake]] }, pairs);
    const ours = ourShores(map);
    const warp = alignMaps({ theirs, ours, pairs, ...map });
    expect(coastError(fitPairs(pairs), theirs, ours)).toBeGreaterThan(8);
    expect(coastError(warp, theirs, ours)).toBeLessThan(3);
    for (const p of [[8, 30], [-9, 20], [2, 12], [-3, 37]]) {
      expect(distance(warp(p), truth(p))).toBeLessThan(6);
    }
  });
});
