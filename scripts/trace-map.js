// Traces coastlines, lakes, forests and mountain ranges from a reference map
// image into the map's own vector data. Needs ImageMagick (`magick`).
//
//   bun scripts/trace-map.js [assets/map2.jpg]
//
// Writes data/geo/land.geojson and data/geo/traced.json. Pixel (px, py) of
// the reference image becomes (px, py) * MILES_PER_PX miles on the map.

import { join } from "node:path";
import { MAP_HEIGHT, MAP_WIDTH } from "../src/shared/geo.js";

const ROOT = join(import.meta.dir, "..");
const SOURCE = process.argv[2] ?? join(ROOT, "assets", "map2.jpg");
export const MILES_PER_PX = 1.25;

const log = (message, extra = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), level: "info",
    message, ...extra }));

async function readPixels(path) {
  const size = Bun.spawnSync(["magick", "identify", "-format", "%w %h", path]);
  if (size.exitCode !== 0) throw new Error(`Cannot read ${path}`);
  const [w, h] = size.stdout.toString().trim().split(" ").map(Number);
  const raw = Bun.spawnSync(["magick", path, "-depth", "8", "rgb:-"],
    { stdout: "pipe", maxBuffer: 256 * 1024 * 1024 });
  if (raw.exitCode !== 0) throw new Error(`Cannot decode ${path}`);
  const rgb = new Uint8Array(raw.stdout);
  if (rgb.length !== w * h * 3) {
    throw new Error(`Expected ${w * h * 3} bytes from magick, got ${rgb.length}`);
  }
  return { w, h, rgb };
}

// ---- classification ------------------------------------------------------

function classify({ w, h, rgb }, eye) {
  const water = new Uint8Array(w * h);
  const tan = new Uint8Array(w * h); // unmistakably land-coloured
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    let isWater = b > r + 28 && b > g + 12 && r < 130;
    if (eye) {
      const x = i % w, y = (i / w) | 0;
      const d = Math.hypot(x - eye.x, y - eye.y);
      // The painted hurricane: anything bluish-white inside it is sea.
      if (d < eye.r && b >= r - 4) isWater = true;
    }
    water[i] = isWater ? 1 : 0;
    tan[i] = !isWater && g > b + 15 ? 1 : 0;
  }
  return { water, tan };
}

// Majority filter: removes thin lines and text strokes.
function majority(mask, w, h, radius) {
  const out = new Uint8Array(mask.length);
  const area = (2 * radius + 1) ** 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          n += mask[yy * w + xx];
        }
      }
      out[y * w + x] = n * 2 > area ? 1 : 0;
    }
  }
  return out;
}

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
const CHANNEL_PX = 80;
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

function forestMask({ w, h, rgb }, land) {
  const m = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
    m[i] = land[i] && g > b + 32 && r < 118 && g < 140 ? 1 : 0;
  }
  return m;
}

// Mountains are drawn as dense clusters of small peak icons with dark
// shading; plains, forests and deserts have few dark pixels. Mark land where
// dark pixels are dense nearby.
function mountainMask({ w, h, rgb }, land, iceRows, forest) {
  // The black coastline outline is not a mountain: ignore land near water.
  const nearWater = majority(land.map((v) => 1 - v), w, h, 0);
  const coast = new Uint8Array(w * h);
  const C = 7;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!nearWater[y * w + x]) continue;
      for (let dy = -C; dy <= C; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -C; dx <= C; dx += 1) {
          const xx = x + dx;
          if (xx >= 0 && xx < w) coast[yy * w + xx] = 1;
        }
      }
    }
  }
  const dark = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 3) {
    dark[i] = land[i] && !coast[i] && !forest[i]
      && rgb[p] + rgb[p + 1] + rgb[p + 2] < 170 ? 1 : 0;
  }
  const s = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += dark[y * w + x];
      s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + row;
    }
  }
  const R = 12;
  const m = new Uint8Array(w * h);
  for (let y = iceRows; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!land[y * w + x] || forest[y * w + x]) continue;
      const x0 = Math.max(0, x - R), y0 = Math.max(0, y - R);
      const x1 = Math.min(w, x + R + 1), y1 = Math.min(h, y + R + 1);
      const n = s[y1 * (w + 1) + x1] - s[y0 * (w + 1) + x1]
        - s[y1 * (w + 1) + x0] + s[y0 * (w + 1) + x0];
      m[y * w + x] = n > (x1 - x0) * (y1 - y0) * 0.12 ? 1 : 0;
    }
  }
  return m;
}

// ---- main ----------------------------------------------------------------

if (import.meta.main) {
  const img = await readPixels(SOURCE);
  const { w, h } = img;
  log("Read reference image", { w, h });
  // Map 2 paints the Eye of Abendego over the sea west of the Sodden Lands.
  const eye = SOURCE.endsWith("map2.jpg") ? { x: 330, y: 1945, r: 165 } : null;
  const { water: rawWater, tan } = classify(img, eye);
  const water = majority(majority(rawWater, w, h, 2), w, h, 1);
  closeEdgeChannels(water, w, h);
  const land = water.map((v) => 1 - v);

  // Keep land blobs that hold real land colour (drops text on the sea).
  const tanCount = (c) => {
    let n = 0;
    for (const i of c.cells) n += tan[i];
    return n >= 25;
  };
  const landRings = ringsOf(land, w, h, 1,
    { minArea: 90, keep: tanCount, tolerance: 1.0, eight: true });
  const lakeRings = ringsOf(water, w, h, 1,
    { minArea: 120, keep: (c) => !c.border, tolerance: 1.0, eight: false });
  log("Traced coast", { landmasses: landRings.length, lakes: lakeRings.length });

  const forestCells = majority(forestMask(img, land), w, h, 3);
  const forests = ringsOf(forestCells, w, h, 1,
    { minArea: 220, tolerance: 2.0, eight: true });
  const iceRows = 90;
  const mountains = ringsOf(majority(mountainMask(img, land, iceRows,
    majority(forestCells, w, h, 0)), w, h, 5),
    w, h, 1, { minArea: 700, tolerance: 2.5, eight: true });
  log("Traced terrain", { forests: forests.length, mountains: mountains.length });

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
    size: [Math.round(w * MILES_PER_PX), Math.round(h * MILES_PER_PX)],
    lakes: lakeRings.map((r) => r.ring),
    forests: forests.map((r) => r.ring),
    mountains: mountains.map((r) => r.ring),
  }));
  log("Wrote data/geo/land.geojson and data/geo/traced.json");
}
