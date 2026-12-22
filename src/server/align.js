// Lines PathfinderWiki's map of Golarion (longitude and latitude) up with
// ours (miles), by laying its coasts and lake shores over ours. Pure
// functions, used by scripts/import-cities.js.
//
// It starts from the cities both maps have, then goes round by round: every
// point of their shore looks for the nearest shore of ours that faces the
// same way, and the map is bent a little to bring them together. The first
// rounds bend it as a cubic, the later ones as a grid of small shifts.

import { distance } from "../shared/geo.js";
import { polygonFromRing, rasterize } from "./geobuild.js";

const MIN_PAIRS = 30;
const ROUNDS = 18;
const CUBIC_ROUNDS = 8;
// How far a shore looks for its match, in the first round and the last. Lakes
// are few and far apart, so they go on looking further.
const REACH = [70, 12];
const LAKE_REACH = 60;
const STIFFNESS = 10; // against bending; higher is smoother
const CITY_WEIGHT = 5; // of a known city, against 1 for a point of shore
const THEIR_CELL = 0.035; // degrees
const OUR_CELL = 2; // miles
const MARGIN = 8; // degrees of their map kept around the known cities
const EDGE_MILES = 12; // our land stops at the map's edge: that is no coast
const THIN = 3; // one in so many of their shore points is enough
const GRID = { step: 80, cols: 46, rows: 60, x: -600, y: -700 };

const dot = (v, c) => v.reduce((s, x, i) => s + x * c[i], 0);

// Weighted least squares by the normal equations, solved by elimination.
function leastSquares(rows, values, weights) {
  const n = rows[0].length;
  const m = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  rows.forEach((r, k) => {
    for (let i = 0; i < n; i++) {
      const wr = weights[k] * r[i];
      for (let j = 0; j < n; j++) m[i][j] += wr * r[j];
      m[i][n] += wr * values[k];
    }
  });
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) {
      if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r;
    }
    [m[i], m[p]] = [m[p], m[i]];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = m[r][i] / m[i][i];
      for (let c = i; c <= n; c++) m[r][c] -= f * m[i][c];
    }
  }
  return m.map((r, i) => r[n] / r[i]);
}

// The terms of a cubic in longitude and latitude, scaled to about -1 to 1.
function cubicTerms([lon, lat]) {
  const a = lon / 20, b = (lat - 30) / 20;
  const out = [];
  for (let i = 0; i <= 3; i++) {
    for (let j = 0; i + j <= 3; j++) out.push(a ** i * b ** j);
  }
  return out;
}

function fitCubic(pairs) {
  const rows = pairs.map((p) => cubicTerms(p.from));
  const weights = pairs.map((p) => p.weight ?? 1);
  const cx = leastSquares(rows, pairs.map((p) => p.to[0]), weights);
  const cy = leastSquares(rows, pairs.map((p) => p.to[1]), weights);
  return (from) => {
    const v = cubicTerms(from);
    return [dot(v, cx), dot(v, cy)];
  };
}

// A first guess from places known on both maps: pairs of { from: [lon, lat],
// to: [x, y] }, leaving out those the two maps disagree on.
export function fitPairs(pairs) {
  if (pairs.length < MIN_PAIRS) {
    throw new Error("Too few known cities to line the two maps up.");
  }
  let kept = pairs, cubic;
  for (let pass = 0; pass < 8; pass++) {
    cubic = fitCubic(kept);
    const errors = pairs.map((p) => distance(cubic(p.from), p.to));
    const median = [...errors].sort((a, b) => a - b)[errors.length >> 1];
    kept = pairs.filter((_, i) => errors[i] < Math.max(4 * median, 20));
  }
  return cubic;
}

// The shore of a raster of land (or lake), as points that know which way the
// land lies: { at, facing }.
function shoreOf(grid, cols, rows, place) {
  const out = [];
  for (let r = 3; r < rows - 3; r++) {
    for (let c = 3; c < cols - 3; c++) {
      const i = r * cols + c;
      if (!grid[i] || (grid[i - 1] && grid[i + 1] && grid[i - cols]
        && grid[i + cols])) continue;
      let x = 0, y = 0;
      for (let dr = -3; dr <= 3; dr++) {
        for (let dc = -3; dc <= 3; dc++) {
          if (grid[i + dr * cols + dc]) { x += dc; y += dr; }
        }
      }
      const length = Math.hypot(x, y);
      if (length < 8) continue; // a speck, or a spit: facing no clear way
      out.push({ at: place([c + 0.5, r + 0.5]),
        facing: [x / length, y / length] });
    }
  }
  return out;
}

// Their coasts and lake shores around the known cities.
export function theirShores({ land, waters }, pairs) {
  const lons = pairs.map((p) => p.from[0]), lats = pairs.map((p) => p.from[1]);
  const west = Math.min(...lons) - MARGIN, north = Math.max(...lats) + MARGIN;
  const cols = Math.ceil((Math.max(...lons) + MARGIN - west) / THEIR_CELL);
  const rows = Math.ceil((north - Math.min(...lats) + MARGIN) / THEIR_CELL);
  const paint = (polygons) => {
    const grid = new Uint8Array(cols * rows);
    rasterize(polygons.map((rings) => ({ type: "Polygon",
      coordinates: rings.map((ring) => ring.map(([lon, lat]) =>
        [(lon - west) / THEIR_CELL, (north - lat) / THEIR_CELL])) })),
    cols, rows, 1, 1, grid);
    return grid;
  };
  const place = ([c, r]) => [west + c * THEIR_CELL, north - r * THEIR_CELL];
  const dry = paint(land), wet = paint(waters);
  for (let i = 0; i < wet.length; i++) if (!dry[i]) wet[i] = 0;
  return { coast: shoreOf(dry, cols, rows, place),
    lakes: shoreOf(wet, cols, rows, place) };
}

// Our own. Lakes are not holes in our land, nor in theirs.
export function ourShores({ land, lakes, width, height }) {
  const cols = Math.ceil(width / OUR_CELL), rows = Math.ceil(height / OUR_CELL);
  const shore = (geometries) => {
    const grid = new Uint8Array(cols * rows);
    rasterize(geometries, cols, rows, OUR_CELL, 1, grid);
    return shoreOf(grid, cols, rows, ([c, r]) => [c * OUR_CELL, r * OUR_CELL])
      .filter(({ at: [x, y] }) => x > EDGE_MILES && y > EDGE_MILES
        && x < width - EDGE_MILES && y < height - EDGE_MILES);
  };
  const outer = land.flatMap((g) => (g.type === "Polygon"
    ? [g.coordinates] : g.coordinates)).map((p) => polygonFromRing(p[0]));
  return { coast: shore(outer), lakes: shore(lakes) };
}

// Finds the nearest shore point that faces about the same way.
export function shoreFinder(points) {
  const size = 20;
  const cells = new Map();
  const key = (cx, cy) => (cx + 500) * 10_000 + cy + 500;
  for (const s of points) {
    const k = key(Math.floor(s.at[0] / size), Math.floor(s.at[1] / size));
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(s);
  }
  return (at, facing, reach) => {
    const cx = Math.floor(at[0] / size), cy = Math.floor(at[1] / size);
    let best = null, miles = reach;
    for (let r = 0; (r - 1) * size <= miles; r++) {
      for (let i = -r; i <= r; i++) {
        const edge = Math.abs(i) === r;
        for (let j = -r; j <= r; j += edge || !r ? 1 : 2 * r) {
          for (const s of cells.get(key(cx + i, cy + j)) ?? []) {
            if (s.facing[0] * facing[0] + s.facing[1] * facing[1] < 0.6) {
              continue;
            }
            const d = distance(at, s.at);
            if (d < miles) { miles = d; best = s; }
          }
        }
      }
    }
    return best && { at: best.at, miles };
  };
}

// The four grid nodes around a point, and the share of each.
function corners([x, y]) {
  const { step, cols, rows } = GRID;
  const u = Math.min(Math.max((x - GRID.x) / step, 0), cols - 1.001);
  const v = Math.min(Math.max((y - GRID.y) / step, 0), rows - 1.001);
  const c = Math.floor(u), r = Math.floor(v), a = u - c, b = v - r;
  const i = r * cols + c;
  return [[i, (1 - a) * (1 - b)], [i + 1, a * (1 - b)],
    [i + cols, (1 - a) * b], [i + cols + 1, a * b]];
}

// The grid of shifts that best fits the wanted ones, { at, shift, weight },
// without bending more than it must: least squares by conjugate gradients,
// starting from the last round's answer.
function fitGrid(wanted, stiffness, last) {
  const { cols, rows } = GRID;
  const n = cols * rows;
  // The matrix is banded: each node only knows those up to two steps away.
  const bands = new Map();
  const add = (i, j, v) => {
    const d = j - i;
    if (!bands.has(d)) bands.set(d, new Float64Array(n));
    bands.get(d)[i] += v;
  };
  const right = [new Float64Array(n), new Float64Array(n)];
  for (const w of wanted) {
    const near = corners(w.at);
    for (const [i, a] of near) {
      for (const [j, b] of near) add(i, j, w.weight * a * b);
      right[0][i] += w.weight * a * w.shift[0];
      right[1][i] += w.weight * a * w.shift[1];
    }
  }
  const bend = (nodes) => {
    for (const [i, a] of nodes) {
      for (const [j, b] of nodes) add(i, j, stiffness * a * b);
    }
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      add(i, i, stiffness * 1e-4);
      if (c > 0 && c < cols - 1) bend([[i - 1, 1], [i, -2], [i + 1, 1]]);
      if (r > 0 && r < rows - 1) bend([[i - cols, 1], [i, -2], [i + cols, 1]]);
    }
  }
  const times = (x) => {
    const y = new Float64Array(n);
    for (const [d, band] of bands) {
      const to = Math.min(n, n - d);
      for (let i = Math.max(0, -d); i < to; i++) y[i] += band[i] * x[i + d];
    }
    return y;
  };
  const sum = (a, b) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += a[i] * b[i];
    return s;
  };
  return right.map((b, axis) => {
    const x = last ? last[axis].slice() : new Float64Array(n);
    const ax = times(x);
    const rest = b.map((v, i) => v - ax[i]);
    const way = rest.slice();
    let size = sum(rest, rest);
    const enough = 1e-10 * sum(b, b);
    for (let k = 0; k < 600 && size > enough; k++) {
      const aw = times(way);
      const go = size / sum(way, aw);
      for (let i = 0; i < n; i++) {
        x[i] += go * way[i];
        rest[i] -= go * aw[i];
      }
      const next = sum(rest, rest);
      for (let i = 0; i < n; i++) way[i] = rest[i] + (next / size) * way[i];
      size = next;
    }
    return x;
  });
}

// How to get from their coordinates to ours. `theirs` and `ours` are shores
// from the functions above; `skip` leaves out shores by where they fall on
// our map, to try the fit on places it has not seen.
export function alignMaps({ theirs, ours, pairs, width, height,
  skip = () => false }) {
  let base = fitPairs(pairs);
  const thin = (_, i) => i % THIN === 0;
  const shores = [...theirs.coast.filter(thin),
    ...theirs.lakes.filter(thin).map((s) => ({ ...s, lake: true }))];
  const nearest = shoreFinder([...ours.coast, ...ours.lakes]);
  // What lies far from its match counts for little.
  const trust = (miles, scale) => 1 / (1 + (miles / scale) ** 2);

  let warp = base, grid = null;
  for (let round = 0; round < ROUNDS; round++) {
    const t = round / (ROUNDS - 1);
    const reach = REACH[0] + (REACH[1] - REACH[0]) * t;
    const matches = [];
    for (const s of shores) {
      const at = warp(s.at);
      if (at[0] < -20 || at[1] < -20 || at[0] > width + 20
        || at[1] > height + 20 || skip(at)) continue;
      const far = s.lake ? Math.max(reach, LAKE_REACH) : reach;
      const match = nearest(at, s.facing, far);
      if (match) {
        matches.push({ from: s.at, to: match.at,
          weight: trust(match.miles, far / 3) });
      }
    }
    if (round < CUBIC_ROUNDS) {
      base = fitCubic([...matches, ...pairs.map((p) => ({ ...p,
        weight: 4 * trust(distance(warp(p.from), p.to), 30) }))]);
      warp = base;
      continue;
    }
    const bent = base;
    const wanted = [...matches, ...pairs.map((p) => ({ ...p,
      weight: CITY_WEIGHT * trust(distance(warp(p.from), p.to), 20) }))]
      .map(({ from, to, weight }) => {
        const at = bent(from);
        return { at, shift: [to[0] - at[0], to[1] - at[1]], weight };
      });
    grid = fitGrid(wanted, STIFFNESS * (1 + 30 * (1 - t)), grid);
    const [gx, gy] = grid;
    warp = (from) => {
      const at = bent(from);
      let x = at[0], y = at[1];
      for (const [i, share] of corners(at)) {
        x += share * gx[i];
        y += share * gy[i];
      }
      return [x, y];
    };
  }
  return warp;
}

// How far our coast lies from theirs once warped, in miles: the middle value.
export function coastError(warp, theirs, ours, within = () => true) {
  const nearest = shoreFinder(theirs.coast.map((s) =>
    ({ at: warp(s.at), facing: s.facing })));
  const miles = ours.coast.filter((s) => within(s.at))
    .map((s) => nearest(s.at, s.facing, 100)?.miles ?? 100)
    .sort((a, b) => a - b);
  return miles[miles.length >> 1];
}
