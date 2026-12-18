// Pure functions that turn the hand-authored source data into map features.
// Kept free of I/O so the tests can exercise them directly.

import { Delaunay } from "d3-delaunay";
import polygonClipping from "polygon-clipping";
import {
  MAP_HEIGHT, MAP_WIDTH, pointInGeometry, polylineLength, samplePolyline,
} from "../shared/geo.js";
import { TERRAIN_KINDS } from "./travel.js";

const SAMPLE_STEP_MILES = 5;
const PALETTE_SIZE = 6;

function closeRing(ring) {
  const [first, last] = [ring[0], ring[ring.length - 1]];
  return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
}

export function polygonFromRing(ring) {
  return { type: "Polygon", coordinates: [closeRing(ring)] };
}

function asMultiPolygon(geometry) {
  return geometry.type === "Polygon"
    ? [geometry.coordinates]
    : geometry.coordinates;
}

// Nations: the union of the Voronoi cells of each nation's anchors, clipped
// to the mainland. Island nations take their whole island instead.
export function buildNations(nations, landFeatures) {
  const mainland = landFeatures
    .filter((f) => !f.properties.nation)
    .map((f) => asMultiPolygon(f.geometry));
  const islands = landFeatures.filter((f) => f.properties.nation);

  const anchors = [];
  for (const n of nations) {
    for (const a of n.anchors) anchors.push({ nation: n.id, at: a });
  }
  const delaunay = Delaunay.from(anchors.map((a) => a.at));
  // Land runs on past the edge of the map, so the cells do too.
  const voronoi = delaunay.voronoi([-800, -800, MAP_WIDTH + 1400,
    MAP_HEIGHT + 800]);

  const cells = new Map();
  anchors.forEach((a, i) => {
    const cell = voronoi.cellPolygon(i);
    if (!cell) return;
    if (!cells.has(a.nation)) cells.set(a.nation, []);
    cells.get(a.nation).push([cell]);
  });

  const neighbours = new Map(nations.map((n) => [n.id, new Set()]));
  anchors.forEach((a, i) => {
    for (const j of delaunay.neighbors(i)) {
      const other = anchors[j].nation;
      if (other !== a.nation) neighbours.get(a.nation).add(other);
    }
  });

  const shapes = new Map();
  for (const n of nations) {
    let parts = [];
    const own = cells.get(n.id);
    if (own && mainland.length) {
      const territory = polygonClipping.union(...own);
      parts = polygonClipping.intersection(territory, ...mainland);
    }
    for (const island of islands) {
      if (island.properties.nation === n.id) {
        parts = parts.concat(asMultiPolygon(island.geometry));
      }
    }
    if (parts.length) {
      shapes.set(n.id, { type: "MultiPolygon", coordinates: parts });
    }
  }

  return { shapes, colours: colourNations(nations, neighbours) };
}

// Greedy colouring so that neighbouring nations get different fills.
export function colourNations(nations, neighbours) {
  const colours = new Map();
  const order = [...nations].sort(
    (a, b) => neighbours.get(b.id).size - neighbours.get(a.id).size,
  );
  for (const n of order) {
    if (n.wild) continue;
    const taken = new Set(
      [...neighbours.get(n.id)].map((id) => colours.get(id)),
    );
    let c = 0;
    while (taken.has(c) && c < PALETTE_SIZE - 1) c++;
    colours.set(n.id, c);
  }
  return colours;
}

// The kind of terrain at a point: the first terrain polygon that contains it,
// in priority order, or plains.
export function terrainAt(point, terrainFeatures) {
  for (const kind of TERRAIN_KINDS) {
    if (kind === "plains") break;
    for (const t of terrainFeatures) {
      if (t.kind === kind && pointInGeometry(point, t.geometry)) return kind;
    }
  }
  return "plains";
}

// Miles of each terrain kind along a polyline.
export function terrainMix(points, terrainFeatures, step = SAMPLE_STEP_MILES) {
  const mix = {};
  for (const s of samplePolyline(points, step)) {
    const kind = terrainAt(s.at, terrainFeatures);
    mix[kind] = (mix[kind] ?? 0) + s.weight;
  }
  for (const k of Object.keys(mix)) mix[k] = Math.round(mix[k] * 10) / 10;
  return mix;
}

// Share of a polyline's samples that fall on land (and not in a lake).
export function landShare(points, landGeometries, lakeGeometries) {
  const samples = samplePolyline(points, SAMPLE_STEP_MILES);
  if (!samples.length) return 1;
  let onLand = 0;
  for (const s of samples) {
    const land = landGeometries.some((g) => pointInGeometry(s.at, g));
    const lake = lakeGeometries.some((g) => pointInGeometry(s.at, g));
    if (land && !lake) onLand++;
  }
  return onLand / samples.length;
}

export function wayPoints(cities, from, to, via = []) {
  const a = cities.get(from);
  const b = cities.get(to);
  if (!a || !b) throw new Error(`Unknown city in route: ${from} - ${to}`);
  return [a.at, ...via, b.at];
}

export { polylineLength };
