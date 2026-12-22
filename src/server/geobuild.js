// Pure functions that turn the hand-authored source data into map features.
// Kept free of I/O so the tests can exercise them directly.

import { Delaunay } from "d3-delaunay";
import polygonClipping from "polygon-clipping";
import {
  MAP_HEIGHT, MAP_WIDTH, distance, pointInGeometry, polylineLength,
  samplePolyline, smooth,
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
// to the mainland, less the lakes. Island nations take their whole island
// instead.
export function buildNations(nations, landFeatures, lakeGeometries = []) {
  const lakes = lakeGeometries.flatMap(asMultiPolygon);
  // Every landmass not owned outright by an island nation, as one
  // MultiPolygon (the landmasses do not overlap).
  const mainland = landFeatures
    .filter((f) => !f.properties.nation)
    .flatMap((f) => asMultiPolygon(f.geometry));
  const islands = landFeatures.filter((f) => f.properties.nation);

  const anchors = [];
  for (const n of nations) {
    for (const a of n.anchors) anchors.push({ nation: n.id, at: a });
  }
  const delaunay = Delaunay.from(anchors.map((a) => a.at));
  // Some anchors sit past the map's edge, so the cells reach out there too;
  // clipping to the land then keeps every nation on the map.
  const voronoi = delaunay.voronoi([-1700, -1700, MAP_WIDTH + 1700,
    MAP_HEIGHT + 1700]);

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
      parts = polygonClipping.intersection(territory, mainland);
    }
    for (const island of islands) {
      if (island.properties.nation === n.id) {
        parts = parts.concat(asMultiPolygon(island.geometry));
      }
    }
    if (parts.length && lakes.length) {
      parts = polygonClipping.difference(parts, lakes);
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
// Share of a way that runs over land. The first and last few miles are left
// out: ports stand on the shore, where the smoothed coast may put them just
// off it.
const SHORE_MILES = 10;

export function landShare(points, landGeometries, lakeGeometries) {
  const a = points[0], b = points[points.length - 1];
  const samples = samplePolyline(points, SAMPLE_STEP_MILES).filter((s) =>
    Math.hypot(s.at[0] - a[0], s.at[1] - a[1]) > SHORE_MILES
    && Math.hypot(s.at[0] - b[0], s.at[1] - b[1]) > SHORE_MILES);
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

// ---- Routing ways over a terrain grid -------------------------------------
// Roads, railways and sea lanes are laid out by A* over a grid of square
// cells, so they follow the land (or the water) instead of cutting across
// it, and prefer easy ground.

const CELL_MILES = 5;
const KIND_CODE = { plains: 1, desert: 2, hills: 3, forest: 4, swamp: 5,
  mountains: 6 };
const WATER = 0;
const LAKESHORE = 7;
const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1],
  [-1, 1], [-1, -1]];

// Cost of crossing one cell, by terrain code, for each kind of way.
const STEP_COST = {
  road: [Infinity, 1, 1.4, 1.8, 1.8, 2.5, 3.5, 3],
  rail: [Infinity, 1, 1.3, 2.5, 1.5, 3, 6, 3],
  sea: [1, Infinity, Infinity, Infinity, Infinity, Infinity, Infinity,
    Infinity],
};

function ringsOf(geometry) {
  if (geometry.type === "Polygon") return geometry.coordinates;
  return geometry.coordinates.flat();
}

// Even-odd scanline fill of polygons into a grid of cells.
export function rasterize(geometries, cols, rows, cell, value, grid) {
  for (const geometry of geometries) {
    const rings = ringsOf(geometry);
    let top = Infinity, bottom = -Infinity;
    for (const ring of rings) {
      for (const [, y] of ring) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    const last = Math.min(rows - 1, Math.floor(bottom / cell));
    for (let r = Math.max(0, Math.floor(top / cell)); r <= last; r++) {
      const y = (r + 0.5) * cell;
      const xs = [];
      for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [x1, y1] = ring[i], [x2, y2] = ring[j];
          if ((y1 > y) !== (y2 > y)) {
            xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
          }
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil(xs[k] / cell - 0.5));
        const c1 = Math.min(cols - 1, Math.floor(xs[k + 1] / cell - 0.5));
        for (let c = c0; c <= c1; c++) grid[r * cols + c] = value;
      }
    }
  }
}

export function buildTravelGrid(landGeometries, lakeGeometries, terrain,
  width = MAP_WIDTH, height = MAP_HEIGHT, cell = CELL_MILES) {
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const grid = new Uint8Array(cols * rows); // 0 = water
  rasterize(landGeometries, cols, rows, cell, KIND_CODE.plains, grid);
  // Lower-priority terrain first, so higher priority overwrites it.
  for (const kind of [...TERRAIN_KINDS].reverse()) {
    if (kind === "plains") continue;
    const shapes = terrain.filter((t) => t.kind === kind).map((t) => t.geometry);
    const layer = new Uint8Array(cols * rows);
    rasterize(shapes, cols, rows, cell, KIND_CODE[kind], layer);
    for (let i = 0; i < grid.length; i++) {
      if (layer[i] && grid[i] !== WATER) grid[i] = layer[i];
    }
  }
  // Lakes are water; the land cells beside them cost more, which keeps
  // roads from shaving their shores.
  const lakes = new Uint8Array(cols * rows);
  rasterize(lakeGeometries, cols, rows, cell, 1, lakes);
  for (let i = 0; i < grid.length; i++) {
    if (!lakes[i]) continue;
    grid[i] = WATER;
    const c = i % cols, r = (i / cols) | 0;
    for (const [dc, dr] of NEIGHBOURS) {
      const n = (r + dr) * cols + c + dc;
      if (c + dc < 0 || c + dc >= cols || r + dr < 0 || r + dr >= rows) continue;
      if (!lakes[n] && grid[n] !== WATER) grid[n] = LAKESHORE;
    }
  }
  return { grid, cols, rows, cell };
}

class MinHeap {
  constructor() { this.keys = []; this.vals = []; }
  get size() { return this.keys.length; }
  push(k, v) {
    const ks = this.keys, vs = this.vals;
    ks.push(k); vs.push(v);
    let i = ks.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (ks[p] <= ks[i]) break;
      [ks[p], ks[i]] = [ks[i], ks[p]];
      [vs[p], vs[i]] = [vs[i], vs[p]];
      i = p;
    }
  }
  pop() {
    const ks = this.keys, vs = this.vals;
    const top = vs[0];
    const lk = ks.pop(), lv = vs.pop();
    if (ks.length) {
      ks[0] = lk; vs[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < ks.length && ks[l] < ks[m]) m = l;
        if (r < ks.length && ks[r] < ks[m]) m = r;
        if (m === i) break;
        [ks[m], ks[i]] = [ks[i], ks[m]];
        [vs[m], vs[i]] = [vs[i], vs[m]];
        i = m;
      }
    }
    return top;
  }
}

// The passable cell nearest to a point, searching outward a few cells.
function snap(tg, point, costs, reach = 8) {
  const { cols, rows, cell, grid } = tg;
  const c0 = Math.min(cols - 1, Math.max(0, Math.floor(point[0] / cell)));
  const r0 = Math.min(rows - 1, Math.max(0, Math.floor(point[1] / cell)));
  for (let rad = 0; rad <= reach; rad++) {
    let best = -1, bestD = Infinity;
    for (let dr = -rad; dr <= rad; dr++) {
      for (let dc = -rad; dc <= rad; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
        if (costs[grid[r * cols + c]] === Infinity) continue;
        const d = dr * dr + dc * dc;
        if (d < bestD) { bestD = d; best = r * cols + c; }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

// A* from one point to another over cells passable for `kind` (road and
// trail share the road costs). Returns the path in miles, or null.
export function routeWay(tg, from, to, kind) {
  const costs = STEP_COST[kind === "trail" ? "road" : kind];
  const { grid, cols, rows, cell } = tg;
  // Ports may stand a little way up a river from open water.
  const reach = kind === "sea" ? 20 : 8;
  const start = snap(tg, from, costs, reach);
  const goal = snap(tg, to, costs, reach);
  if (start < 0 || goal < 0) return null;
  const gc = goal % cols, gr = (goal / cols) | 0;
  const minCost = Math.min(...costs);
  const h = (i) => Math.hypot(i % cols - gc, ((i / cols) | 0) - gr) * minCost;
  const g = new Float64Array(cols * rows).fill(Infinity);
  const came = new Int32Array(cols * rows).fill(-1);
  const open = new MinHeap();
  g[start] = 0;
  open.push(h(start), start);
  while (open.size) {
    const cur = open.pop();
    if (cur === goal) break;
    const cc = cur % cols, cr = (cur / cols) | 0;
    for (const [dc, dr] of NEIGHBOURS) {
      const c = cc + dc, r = cr + dr;
      if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
      const n = r * cols + c;
      const step = costs[grid[n]];
      if (step === Infinity) continue;
      // No slipping diagonally between two cells that cannot be crossed.
      if (dc && dr && (costs[grid[cr * cols + c]] === Infinity
        || costs[grid[r * cols + cc]] === Infinity)) continue;
      const ng = g[cur] + step * (dc && dr ? Math.SQRT2 : 1);
      if (ng < g[n]) {
        g[n] = ng;
        came[n] = cur;
        open.push(ng + h(n), n);
      }
    }
  }
  if (start !== goal && came[goal] === -1) return null;
  const cells = [];
  for (let i = goal; i !== -1; i = i === start ? -1 : came[i]) cells.push(i);
  cells.reverse();
  const mid = cells.map((i) => [(i % cols + 0.5) * cell,
    (((i / cols) | 0) + 0.5) * cell]);
  // Open water costs the same everywhere, so a sea lane can run straight
  // wherever it has a clear line of sight; on land the cell costs matter
  // and the path is only simplified.
  const simple = kind === "sea"
    ? pullString(tg, mid, costs)
    : simplifyLine(mid, cell * 0.4);
  return smooth([from, ...simple.slice(1, -1), to], kind === "sea" ? 2 : 1,
    false);
}

// True when every cell on the segment a-b can be crossed.
function clearLine(tg, a, b, costs) {
  const { grid, cols, cell } = tg;
  const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (cell / 3));
  for (let i = 0; i <= steps; i++) {
    const x = a[0] + ((b[0] - a[0]) * i) / steps;
    const y = a[1] + ((b[1] - a[1]) * i) / steps;
    const c = Math.floor(x / cell), r = Math.floor(y / cell);
    if (costs[grid[r * cols + c]] === Infinity) return false;
  }
  return true;
}

// Keeps only the points needed to go from start to end in straight runs
// that stay on crossable cells.
function pullString(tg, points, costs) {
  const out = [points[0]];
  let i = 0;
  while (i < points.length - 1) {
    let j = points.length - 1;
    while (j > i + 1 && !clearLine(tg, points[i], points[j], costs)) j--;
    out.push(points[j]);
    i = j;
  }
  return out;
}

// Douglas-Peucker for an open line.
export function simplifyLine(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], [bx, by] = points[b];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tolerance && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// A hand-drawn area cut to the coastline, so it never spills into the sea.
export function clipToLand(geometry, landGeometries) {
  const land = landGeometries.flatMap(asMultiPolygon);
  const parts = polygonClipping.intersection(asMultiPolygon(geometry), land);
  if (!parts.length) return null;
  return parts.length === 1
    ? { type: "Polygon", coordinates: parts[0] }
    : { type: "MultiPolygon", coordinates: parts };
}

// ---- Linking imported settlements to the network --------------------------

const JOIN_MILES = 10; // a road this near is led through the settlement
const BEND_MILES = 15; // how far either side of it the road is bent
const MAX_DETOUR_MILES = 8;
const LAND_TRIES = 3;
const SEA_TRIES = 12;
const PORT_CELLS = 3;

// The nearest point of a polyline, and how many miles along it that is.
function nearestOnLine(points, at) {
  let best = { d: Infinity, along: 0 };
  let along = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i];
    const len = Math.hypot(bx - ax, by - ay);
    const t = len ? Math.min(1, Math.max(0,
      ((at[0] - ax) * (bx - ax) + (at[1] - ay) * (by - ay)) / len ** 2)) : 0;
    const d = Math.hypot(ax + (bx - ax) * t - at[0], ay + (by - ay) * t - at[1]);
    if (d < best.d) best = { d, along: along + len * t };
    along += len;
  }
  return best;
}

// Leads a way through a point beside it. Returns the two halves, or null if
// that would take it over water or too far round.
export function splitWay(points, at, isLand) {
  const total = polylineLength(points);
  const { along } = nearestOnLine(points, at);
  // Past the end of the way: going there and back would be a dead end.
  if (along < 2 || along > total - 2) return null;
  const before = [points[0]], after = [];
  let m = 0;
  for (let i = 1; i < points.length; i++) {
    m += distance(points[i - 1], points[i]);
    if (i === points.length - 1 || m > along + BEND_MILES) {
      after.push(points[i]);
    } else if (m < along - BEND_MILES) before.push(points[i]);
  }
  const first = [...before, at], second = [at, ...after];
  if (polylineLength(first) + polylineLength(second)
    > total + MAX_DETOUR_MILES) return null;
  const bends = [[before.at(-1), at], [at, after[0]]];
  const dry = bends.every((b) => samplePolyline(b, 2)
    .every((s) => isLand(s.at)));
  return dry ? [first, second] : null;
}

// The ways between the places that are shown. `ways` are { a, b, kind }. Where
// some led through places that are not, the shown places around that gap are
// joined directly instead, so that all of them can still be reached: by road
// where there were roads at both ends, then each to the nearest.
export function bridgeGaps(ways, shown) {
  const at = new Map(shown.map((c) => [c.id, c.at]));
  const kept = ways.filter((w) => at.has(w.a) && at.has(w.b));
  const cut = ways.filter((w) => !at.has(w.a) || !at.has(w.b));
  const seen = new Set();
  for (const start of cut.flatMap((w) => [w.a, w.b])) {
    if (at.has(start) || seen.has(start)) continue;
    // Everything hidden that hangs together, and the shown places around it.
    const around = new Map(); // id -> kinds of the ways that led in
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const id = queue.pop();
      for (const w of cut) {
        if (w.a !== id && w.b !== id) continue;
        const other = w.a === id ? w.b : w.a;
        if (at.has(other)) {
          around.set(other, [...around.get(other) ?? [], w.kind]);
        } else if (!seen.has(other)) {
          seen.add(other);
          queue.push(other);
        }
      }
    }
    const kindOf = (a, b) => {
      const kinds = [...around.get(a), ...around.get(b)];
      return ["ferry", "trail"].find((k) => kinds.includes(k)) ?? kinds[0];
    };
    const [first, ...rest] = around.keys();
    const joined = [first];
    while (rest.length) {
      const { a, b, kind } = joined.flatMap((a) => rest.map((b) =>
        ({ a, b, kind: kindOf(a, b), d: distance(at.get(a), at.get(b)) })))
        .sort((p, q) => (q.kind === "road") - (p.kind === "road")
          || p.d - q.d)[0];
      joined.push(...rest.splice(rest.indexOf(b), 1));
      if (kept.some((w) => (w.a === a && w.b === b)
        || (w.a === b && w.b === a))) continue;
      kept.push({ a, b, kind });
    }
  }
  return kept;
}

// Joins settlements to the network of ways, so that every one of them can be
// reached: a road close by is led through it, or else a trail runs to the
// nearest place on the same land, or else a ship. `ways` are { a, b, kind,
// points }; the result is the whole network, with the ways that were split
// replaced by their halves, and the places that needed a straight crossing
// because the grid is too coarse to show a way. New ways that lead to nothing
// but villages are marked `minor`: the map hides them along with the villages.
export function linkSettlements({ ways, cities, settlements, travelGrid,
  landGeometries, lakeGeometries }) {
  const network = [...ways];
  const isLand = (p) => landGeometries.some((g) => pointInGeometry(p, g))
    && !lakeGeometries.some((g) => pointInGeometry(p, g));
  const place = (c) => ({ id: c.id, at: c.at, rank: c.rank,
    land: landGeometries.findIndex((g) => pointInGeometry(c.at, g)) });
  const joined = cities.map(place);
  const straight = [];
  const links = []; // the new ways, each one leading on from earlier ones

  const nearestWay = (at) => {
    let best = null;
    network.forEach((w, i) => {
      if (w.kind !== "road" && w.kind !== "trail") return;
      const { d } = nearestOnLine(w.points, at);
      if (d <= JOIN_MILES && (!best || d < best.d)) best = { i, d };
    });
    return best;
  };

  let waiting = [];
  const byRoad = settlements.map(place)
    .map((s) => ({ s, d: nearestWay(s.at)?.d ?? Infinity }))
    .sort((a, b) => a.d - b.d);
  for (const { s } of byRoad) {
    const near = s.land >= 0 ? nearestWay(s.at) : null;
    const way = near && network[near.i];
    const halves = way && splitWay(way.points, s.at, isLand);
    if (!halves) {
      waiting.push(s);
      continue;
    }
    network.splice(near.i, 1,
      { ...way, b: s.id, points: halves[0] },
      { ...way, a: s.id, points: halves[1] });
    joined.push(s);
  }

  const nearest = (s, among) => among
    .map((j) => ({ j, d: distance(s.at, j.at) }))
    .sort((a, b) => a.d - b.d)
    .map(({ j }) => j);
  const shortest = (s, candidates, kind, enough) => {
    let best = null;
    let found = 0;
    for (const j of candidates) {
      const points = routeWay(travelGrid, j.at, s.at, kind);
      if (!points) continue;
      const miles = polylineLength(points);
      if (!best || miles < best.miles) {
        best = { a: j.id, b: s.id, kind, points, miles };
      }
      if (++found === enough) break;
    }
    return best;
  };
  const join = (s, way) => {
    const { miles, ...rest } = way;
    network.push(rest);
    links.push(rest);
    joined.push(s);
    waiting = waiting.filter((x) => x !== s);
  };

  // Nearest first, so that trails run from place to place. Only when no more
  // can be reached by land does a ship set out for the next island.
  const noTrail = new Set();
  while (waiting.length) {
    let next = null;
    for (const s of waiting) {
      if (s.land < 0 || noTrail.has(s)) continue;
      for (const j of joined) {
        if (j.land !== s.land) continue;
        const d = distance(s.at, j.at);
        if (!next || d < next.d) next = { s, d };
      }
    }
    if (next) {
      const { s } = next;
      const way = shortest(s, nearest(s, joined.filter((j) =>
        j.land === s.land)).slice(0, LAND_TRIES), "trail", LAND_TRIES);
      if (way) join(s, way);
      else noTrail.add(s);
      continue;
    }
    const ports = joined.filter((j) =>
      snap(travelGrid, j.at, STEP_COST.sea, PORT_CELLS) >= 0);
    const s = waiting
      .map((w) => ({ w, d: Math.min(...ports.map((p) =>
        distance(w.at, p.at))) }))
      .sort((a, b) => a.d - b.d)[0].w;
    const way = shortest(s, nearest(s, ports).slice(0, SEA_TRIES), "sea", 2);
    if (way) join(s, { ...way, kind: "ferry" });
    else {
      const from = nearest(s, joined)[0];
      straight.push(s.id);
      join(s, { a: from.id, b: s.id, kind: "ferry", points: [from.at, s.at] });
    }
  }
  // Backwards, so that what lies beyond a village is known before the way to
  // the village itself is looked at.
  const rank = new Map(joined.map((j) => [j.id, j.rank]));
  const leadsOn = new Set();
  for (const way of links.reverse()) {
    if (rank.get(way.b) === "village" && !leadsOn.has(way.b)) way.minor = true;
    else leadsOn.add(way.a);
  }
  return { ways: network, straight };
}
