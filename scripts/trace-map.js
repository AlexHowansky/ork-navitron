// Traces coastlines, lakes, forests and mountain ranges from a satellite-style
// reference map into the map's own vector data. Needs ImageMagick (`magick`).
//
//   bun scripts/trace-map.js [data/satellite.jpg]
//
// The image is copyrighted and not distributed with the project: each user
// supplies their own copy (see README.md). Any resolution will do, as long as
// it is the whole, uncropped picture.
//
// Writes data/geo/land.geojson and data/geo/traced.json. The image is laid
// over a grid of the map frame, one cell to MILES_PER_PX miles, so everything
// below works in grid cells whatever the size of the image.

import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { MAP_HEIGHT, MAP_WIDTH } from "../src/shared/geo.js";
import { SATELLITE_BOUNDS, SATELLITE_IMAGE } from "../src/shared/satellite.js";

const ROOT = join(import.meta.dir, "..");
const MILES_PER_PX = 0.8;

// Width over height of the image, to catch a wrong or cropped picture.
const ASPECT = 3268 / 4348;

// The Eye of Abendego, a hurricane painted over the sea, in miles.
const EYE = { x: 436, y: 2506, r: 215 };
// The Worldwound, whose cracked ground looks like mountains, in miles.
const WORLDWOUND = { x: 1630, y: 200, r: 200 };
// The Shackles, islands whose straits are narrower than some rivers.
const SHACKLES = { x: 255, y: 2820, r: 175 };
// The Sodden Lands, a dark marsh the colour of woods. The marsh itself is
// drawn by hand in data/geo/geography.json.
const SODDEN_LANDS = [{ x: 780, y: 2390, r: 125 }, { x: 675, y: 2610, r: 110 }];
// Water narrower than this many miles is a river, not coast or lake.
const RIVER_MILES = 7;
// Land nowhere wider than this many miles is a reef, not an island.
const REEF_MILES = 6;
// The polar ice fades out over the sea along the top of the map: land there
// less than this many miles deep is only its shadow.
const ICE_MILES = 24;

const log = (message, extra = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), level: "info",
    message, ...extra }));

// A problem the user can put right: shown without a stack trace.
class TraceError extends Error {}

const cells = (miles) => Math.round(miles / MILES_PER_PX);

// Whether grid cell `i` lies in a circle given in miles.
const within = (i, w, { x, y, r }) =>
  Math.hypot((i % w) * MILES_PER_PX - x,
    ((i / w) | 0) * MILES_PER_PX - y) < r;

function magick(args, problem) {
  let run;
  try {
    run = Bun.spawnSync(["magick", ...args],
      { stdout: "pipe", stderr: "pipe", maxBuffer: 256 * 1024 * 1024 });
  } catch {
    throw new TraceError("ImageMagick is needed to trace the map: install it "
      + "so that the `magick` command works, then try again.");
  }
  if (run.exitCode !== 0) throw new TraceError(problem);
  return run.stdout;
}

// Reads the image onto the map's grid. The sliver of the frame it does not
// reach takes the colour of the nearest pixel.
async function readPixels(path, name) {
  if (!existsSync(path)) {
    throw new TraceError(`The reference map ${name} is missing. It is `
      + "copyrighted, so it does not come with this project: README.md "
      + "explains how to supply your own copy.");
  }
  const unreadable = `${name} could not be read as an image.`;
  const [iw, ih] = magick(["identify", "-format", "%w %h", path], unreadable)
    .toString().trim().split(" ").map(Number);
  if (Math.abs(iw / ih / ASPECT - 1) > 0.01) {
    throw new TraceError(`${name} is ${iw} by ${ih} pixels, which is not the `
      + "shape of the expected map. Use the whole picture, uncropped.");
  }
  const [[x0, y0], [x1, y1]] = SATELLITE_BOUNDS;
  const sw = cells(x1 - x0), sh = cells(y1 - y0);
  const src = new Uint8Array(magick([path, "-resize", `${sw}x${sh}!`,
    "-colorspace", "sRGB", "-type", "TrueColor", "-depth", "8", "rgb:-"],
  unreadable));
  if (src.length !== sw * sh * 3) throw new TraceError(unreadable);

  const w = cells(MAP_WIDTH), h = cells(MAP_HEIGHT);
  const rgb = new Uint8Array(w * h * 3);
  const clamp = (v, max) => Math.min(max, Math.max(0, v));
  for (let y = 0, p = 0; y < h; y++) {
    const row = clamp(y - cells(y0), sh - 1) * sw;
    for (let x = 0; x < w; x++) {
      const q = (row + clamp(x - cells(x0), sw - 1)) * 3;
      rgb[p++] = src[q];
      rgb[p++] = src[q + 1];
      rgb[p++] = src[q + 2];
    }
  }
  return { w, h, rgb, image: `${iw}x${ih}` };
}

// ---- classification ------------------------------------------------------

function waterMask({ w, h, rgb }) {
  const water = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    water[i] = (b > r + 45 && b > g + 14) || within(i, w, EYE) ? 1 : 0;
  }
  return water;
}

// Mean of `values` over the square of the given radius around each cell,
// clipped at the edges of the grid.
function boxMean(values, w, h, radius) {
  const s = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += values[y * w + x];
      s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(w, x + radius + 1);
      out[y * w + x] = (s[y1 * (w + 1) + x1] - s[y0 * (w + 1) + x1]
        - s[y1 * (w + 1) + x0] + s[y0 * (w + 1) + x0])
        / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

// Majority filter: removes thin lines and specks.
const majority = (mask, w, h, radius) =>
  Uint8Array.from(boxMean(mask, w, h, radius), (v) => (v > 0.5 ? 1 : 0));

// Cells within `radius` of a set cell (chamfer distance). Beyond the grid
// counts as unset.
function dilate(mask, w, h, radius) {
  const D = Math.SQRT2;
  const d = Float32Array.from(mask, (v) => (v ? 0 : 1e6));
  const pull = (i, x, y, dx, dy, cost) => {
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= w || yy >= h) return;
    const v = d[yy * w + xx] + cost;
    if (v < d[i]) d[i] = v;
  };
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i / w) | 0;
    pull(i, x, y, -1, 0, 1);
    pull(i, x, y, 0, -1, 1);
    pull(i, x, y, -1, -1, D);
    pull(i, x, y, 1, -1, D);
  }
  for (let i = w * h - 1; i >= 0; i--) {
    const x = i % w, y = (i / w) | 0;
    pull(i, x, y, 1, 0, 1);
    pull(i, x, y, 0, 1, 1);
    pull(i, x, y, 1, 1, D);
    pull(i, x, y, -1, 1, D);
  }
  return Uint8Array.from(d, (v) => (v <= radius ? 1 : 0));
}

const invert = (mask) => mask.map((v) => 1 - v);

// The cells of `mask` in places wide enough to hold a circle this many miles
// across.
function wideParts(mask, w, h, miles) {
  const radius = miles / 2 / MILES_PER_PX;
  const middles = invert(dilate(invert(mask), w, h, radius));
  return dilate(middles, w, h, radius).map((v, i) => v & mask[i]);
}

function dropIceShadow(water, w) {
  const out = water.slice();
  const depth = cells(ICE_MILES);
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < depth && !water[y * w + x]) y++;
    if (y < depth) for (let k = 0; k < y; k++) out[k * w + x] = 1;
  }
  return out;
}

// Sinks the reefs, which would otherwise close the straits between islands
// when the rivers are dropped.
function dropReefs(water, w, h) {
  const land = invert(water);
  const wide = wideParts(land, w, h, REEF_MILES);
  const out = water.slice();
  for (const c of components(land, w, h, 1, false).comps) {
    if (!c.cells.some((i) => wide[i])) for (const i of c.cells) out[i] = 1;
  }
  return out;
}

// Rivers are painted as wide as narrow lakes and join the lakes to the sea.
const dropRivers = (water, w, h) => wideParts(water, w, h, RIVER_MILES)
  .map((v, i) => v | (water[i] && within(i, w, SHACKLES) ? 1 : 0));

// Connected components of cells where mask === value.
function components(mask, w, h, value, eight) {
  const label = new Int32Array(w * h).fill(-1);
  const comps = [];
  const stack = [];
  const nbr = eight
    ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    : [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let i = 0; i < w * h; i++) {
    if (mask[i] !== value || label[i] !== -1) continue;
    const id = comps.length;
    const comp = { id, cells: [], border: false };
    label[i] = id;
    stack.push(i);
    while (stack.length) {
      const c = stack.pop();
      comp.cells.push(c);
      const x = c % w, y = (c / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) comp.border = true;
      for (const [dx, dy] of nbr) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (mask[j] === value && label[j] === -1) {
          label[j] = id;
          stack.push(j);
        }
      }
    }
    comps.push(comp);
  }
  return { label, comps };
}

// ---- contour tracing -----------------------------------------------------

// Moore-neighbour tracing of the outer boundary of component `id`, starting
// from its top-left cell. Stops on returning to the start in the same
// direction as the first step (Jacob's criterion).
function traceOuter(label, w, h, id, start) {
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h &&
    label[y * w + x] === id;
  // Clockwise on screen (y grows downward), starting west.
  const dirs = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1],
    [-1, 1]];
  const sx = start % w, sy = (start / w) | 0;
  const step = (cx, cy, from) => {
    for (let k = 1; k <= 8; k++) {
      const d = (from + k) % 8;
      if (at(cx + dirs[d][0], cy + dirs[d][1])) return d;
    }
    return -1;
  };
  const first = step(sx, sy, 0);
  if (first === -1) return [[sx, sy]];
  const ring = [[sx, sy]];
  let cx = sx, cy = sy, d = first;
  for (let guard = 0; guard < 8 * w * h; guard++) {
    cx += dirs[d][0];
    cy += dirs[d][1];
    const from = (d + 4) % 8; // direction back to the previous cell
    const next = step(cx, cy, from);
    if (cx === sx && cy === sy && next === first) break;
    ring.push([cx, cy]);
    d = next;
  }
  return ring;
}

// Douglas-Peucker simplification of a closed ring.
function simplify(points, tolerance) {
  if (points.length < 4) return points;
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

// Closed rings: split at the point farthest from the start, simplify both
// halves.
function simplifyRing(ring, tolerance) {
  if (ring.length < 4) return ring;
  let far = 0, best = -1;
  ring.forEach(([x, y], i) => {
    const d = Math.hypot(x - ring[0][0], y - ring[0][1]);
    if (d > best) { best = d; far = i; }
  });
  const a = simplify(ring.slice(0, far + 1), tolerance);
  const b = simplify([...ring.slice(far), ring[0]], tolerance);
  return [...a, ...b.slice(1, -1)];
}

// Land that reaches the image edge stops at the map's edge: points within
// EDGE_PX of an edge are moved onto it, before simplifying, so a run along
// an edge becomes one straight side and nothing lies outside the map.
const EDGE_PX = 2;
const RIGHT_PX = MAP_WIDTH / MILES_PER_PX;
const BOTTOM_PX = MAP_HEIGHT / MILES_PER_PX;

function snapToEdges(ring, w, h) {
  return ring.map(([x, y]) => [
    x <= EDGE_PX ? 0 : x >= w - 1 - EDGE_PX ? RIGHT_PX : x,
    y <= EDGE_PX ? 0 : y >= h - 1 - EDGE_PX ? BOTTOM_PX : y,
  ]);
}

function toMiles(ring) {
  const out = ring.map(([x, y]) => [Math.round(x * MILES_PER_PX * 10) / 10,
    Math.round(y * MILES_PER_PX * 10) / 10]);
  out.push(out[0]);
  return out;
}

function ringsOf(mask, w, h, value, { minArea, keep, tolerance, eight }) {
  const { label, comps } = components(mask, w, h, value, eight);
  const rings = [];
  for (const c of comps) {
    if (c.cells.length < minArea || (keep && !keep(c))) continue;
    const start = c.cells.reduce((m, v) => (v < m ? v : m), Infinity);
    const traced = traceOuter(label, w, h, c.id, start);
    const ring = simplifyRing(snapToEdges(traced, w, h), tolerance);
    if (ring.length >= 3) {
      rings.push({ ring: toMiles(ring), area: c.cells.length,
        border: c.border });
    }
  }
  return rings.sort((a, b) => b.area - a.area);
}

// Water that meets the image edge only in a narrow channel would count as
// open sea: close such channels with a band of land along the edge, which
// turns a landlocked lake into a lake.
const CHANNEL_PX = cells(100);
const CHANNEL_DEPTH = 4;

function closeEdgeChannels(water, w, h) {
  const edges = [
    { n: w, at: (k, d) => d * w + k }, // top
    { n: w, at: (k, d) => (h - 1 - d) * w + k }, // bottom
    { n: h, at: (k, d) => k * w + d }, // left
    { n: h, at: (k, d) => k * w + (w - 1 - d) }, // right
  ];
  for (const { n, at } of edges) {
    let start = -1;
    for (let k = 0; k <= n; k++) {
      const wet = k < n && water[at(k, 0)];
      if (wet && start < 0) start = k;
      if (!wet && start >= 0) {
        if (k - start < CHANNEL_PX) {
          for (let j = start; j < k; j++) {
            for (let d = 0; d < CHANNEL_DEPTH; d++) water[at(j, d)] = 0;
          }
        }
        start = -1;
      }
    }
  }
}

// ---- features ------------------------------------------------------------

// Woods are a dense dark olive texture; lone trees are too sparse to count.
function forestMask({ w, h, rgb }, land) {
  const dark = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    dark[i] = land[i] && g >= r && g > b + 18 && g < 150
      && !SODDEN_LANDS.some((zone) => within(i, w, zone)) ? 1 : 0;
  }
  return boxMean(dark, w, h, cells(5)).map((v) => (v > 0.6 ? 1 : 0));
}

// Mountains are painted relief: brown or grey slopes much darker than the
// ground around them, packed close together. Trees are green, so they do not
// count, and nor does the shading along the coast.
function mountainMask({ w, h, rgb }, land, forest) {
  const light = new Float32Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    light[i] = (rgb[p] + rgb[p + 1] + rgb[p + 2]) / 3;
  }
  const around = boxMean(light, w, h, cells(10));
  const coast = dilate(invert(land), w, h, cells(5));
  const slope = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    slope[i] = !coast[i] && !forest[i] && rgb[p] >= rgb[p + 1]
      && light[i] < around[i] - 16
      && !within(i, w, WORLDWOUND) ? 1 : 0;
  }
  return boxMean(slope, w, h, cells(12)).map((v) => (v > 0.16 ? 1 : 0));
}

// ---- main ----------------------------------------------------------------

async function main() {
  const name = process.argv[2] ?? SATELLITE_IMAGE;
  const path = isAbsolute(name) ? name : join(ROOT, name);
  const img = await readPixels(path, relative(ROOT, path));
  const { w, h } = img;
  log("Read reference image", { image: img.image, grid: `${w}x${h}` });

  const painted = dropIceShadow(majority(waterMask(img), w, h, 1), w);
  const water = dropRivers(dropReefs(painted, w, h), w, h);
  closeEdgeChannels(water, w, h);
  const land = invert(water);

  // Smallest shapes worth keeping, in square miles.
  const area = (miles) => miles / MILES_PER_PX ** 2;
  const landRings = ringsOf(land, w, h, 1,
    { minArea: area(140), tolerance: 1.0, eight: true });
  const lakeRings = ringsOf(water, w, h, 1,
    { minArea: area(150), keep: (c) => !c.border, tolerance: 1.0,
      eight: false });
  log("Traced coast", { landmasses: landRings.length,
    lakes: lakeRings.length });

  const forestCells = forestMask(img, land);
  const forests = ringsOf(forestCells, w, h, 1,
    { minArea: area(350), tolerance: 3.0, eight: true });
  const mountains = ringsOf(mountainMask(img, land, forestCells), w, h, 1,
    { minArea: area(1100), tolerance: 4.0, eight: true });
  log("Traced terrain", { forests: forests.length,
    mountains: mountains.length });

  const land_ = {
    type: "FeatureCollection",
    features: landRings.map((r, i) => ({
      type: "Feature",
      properties: { id: i === 0 ? "mainland" : `island-${i}` },
      geometry: { type: "Polygon", coordinates: [r.ring] },
    })),
  };
  await Bun.write(join(ROOT, "data", "geo", "land.geojson"),
    JSON.stringify(land_));
  await Bun.write(join(ROOT, "data", "geo", "traced.json"), JSON.stringify({
    _comment: "Generated by scripts/trace-map.js; do not edit by hand.",
    size: [MAP_WIDTH, MAP_HEIGHT],
    lakes: lakeRings.map((r) => r.ring),
    forests: forests.map((r) => r.ring),
    mountains: mountains.map((r) => r.ring),
  }));
  log("Wrote data/geo/land.geojson and data/geo/traced.json");
}

if (import.meta.main) {
  try {
    await main();
  } catch (err) {
    if (!(err instanceof TraceError)) throw err;
    console.error(err.message);
    process.exit(1);
  }
}
