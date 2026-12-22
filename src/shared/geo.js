// Planar geometry helpers. Coordinates are [x, y] in miles, with x east and
// y south from the north-west corner of the map.

export const MAP_WIDTH = 2400;
export const MAP_HEIGHT = 3400;

export function distance(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

// A distance in words: tenths of a mile matter only for short ones.
export function formatMiles(miles) {
  const n = miles < 9.95 ? Math.round(miles * 10) / 10 : Math.round(miles);
  return `${n.toLocaleString("en")} mile${n === 1 ? "" : "s"}`;
}

export function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distance(points[i - 1], points[i]);
  }
  return total;
}

// Ray-casting point-in-polygon test for one ring.
export function pointInRing(point, ring) {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = (yi > y) !== (yj > y) &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

// Polygon = [outer, ...holes]; MultiPolygon = [polygon, ...].
export function pointInPolygon(point, polygon) {
  if (!pointInRing(point, polygon[0])) return false;
  for (let h = 1; h < polygon.length; h++) {
    if (pointInRing(point, polygon[h])) return false;
  }
  return true;
}

export function pointInGeometry(point, geometry) {
  if (geometry.type === "Polygon") {
    return pointInPolygon(point, geometry.coordinates);
  }
  if (geometry.type === "MultiPolygon") {
    return geometry.coordinates.some((p) => pointInPolygon(point, p));
  }
  return false;
}

// Midpoints of consecutive pieces of at most `step` miles along a polyline.
// Each sample stands for `weight` miles of the line; the weights sum to the
// line's length.
export function samplePolyline(points, step) {
  const samples = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = distance(a, b);
    if (len === 0) continue;
    const pieces = Math.max(1, Math.ceil(len / step));
    const weight = len / pieces;
    for (let p = 0; p < pieces; p++) {
      const t = (p + 0.5) / pieces;
      samples.push({
        at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        weight,
      });
    }
  }
  return samples;
}

export function ringBounds(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

export function geometryBounds(geometry) {
  const rings = [];
  const g = geometry;
  if (g.type === "Point") return [g.coordinates[0], g.coordinates[1],
    g.coordinates[0], g.coordinates[1]];
  if (g.type === "LineString") rings.push(g.coordinates);
  if (g.type === "Polygon") rings.push(g.coordinates[0]);
  if (g.type === "MultiPolygon") {
    for (const p of g.coordinates) rings.push(p[0]);
  }
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) {
    const rb = ringBounds(r);
    b = [Math.min(b[0], rb[0]), Math.min(b[1], rb[1]),
      Math.max(b[2], rb[2]), Math.max(b[3], rb[3])];
  }
  return b;
}

// Area-weighted centroid of a ring (shoelace formula).
export function ringCentroid(ring) {
  let area = 0, cx = 0, cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    area += f;
    cx += (ring[j][0] + ring[i][0]) * f;
    cy += (ring[j][1] + ring[i][1]) * f;
  }
  if (area === 0) return ring[0];
  return [cx / (3 * area), cy / (3 * area)];
}

// Points on the edge of the map stay put when smoothing, so the land still
// reaches the map's border.
const onMapEdge = ([x, y]) =>
  x <= 0 || y <= 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT;

// Chaikin corner cutting: rounds hand-drawn outlines. Closed rings keep
// being closed; open lines keep their end points.
export function smooth(points, iterations = 2, closed = true) {
  let pts = closed && points.length > 1 &&
    points[0][0] === points[points.length - 1][0] &&
    points[0][1] === points[points.length - 1][1]
    ? points.slice(0, -1)
    : points.slice();
  for (let it = 0; it < iterations; it++) {
    const out = [];
    const n = pts.length;
    const segs = closed ? n : n - 1;
    if (!closed) out.push(pts[0]);
    for (let i = 0; i < segs; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      out.push(onMapEdge(a) ? a
        : [a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push(onMapEdge(b) ? b
        : [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    if (!closed) out.push(pts[n - 1]);
    pts = out;
  }
  const round = (p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];
  pts = pts.map(round);
  return closed ? [...pts, pts[0]] : pts;
}
