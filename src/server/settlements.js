// Turns PathfinderWiki's settlement list (longitude and latitude on their own
// map of Golarion) into places on ours. Pure functions, used by
// scripts/import-cities.js.

import { distance, pointInGeometry } from "../shared/geo.js";

const WIKI_PREFIX = "https://pathfinderwiki.com/";
const RANKS = ["major", "town", "village", "village"];
const MAX_ID_LENGTH = 40;
const MAX_NAME_LENGTH = 60;
// How far a place that falls in the water may be moved to reach land.
const NUDGE_MILES = 25;
// An article may mention a nation far away: believe it only near one of that
// nation's own cities.
const HINT_MILES = 200;
const MIN_PAIRS = 30;

// Our cities that the wiki lists under another name.
const ALIASES = {
  "Alkenstar City": "alkenstar",
  Anthusis: "eleder",
  Umnyango: "kalabuto",
  Greengold: "greengald",
};

const plain = (s) => s.normalize("NFD").replace(/\p{M}/gu, "");
const normalise = (s) => plain(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const slug = (s) => plain(s).toLowerCase().replace(/['’]/g, "")
  .replace(/[^a-z0-9]+/g, "-").slice(0, MAX_ID_LENGTH - 4)
  .replace(/^-+|-+$/g, "") || "place";

// The records that can be used, reduced to what is needed.
export function readRecords(collection) {
  if (!Array.isArray(collection?.features)) return [];
  const out = [];
  for (const f of collection.features) {
    const p = f?.properties;
    const at = f?.geometry?.coordinates;
    const name = typeof p?.labels === "string"
      ? p.labels.replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > MAX_NAME_LENGTH) continue;
    if (f.geometry?.type !== "Point" || !Array.isArray(at)
      || !Number.isFinite(at[0]) || !Number.isFinite(at[1])) continue;
    if (typeof p.link !== "string" || !p.link.startsWith(WIKI_PREFIX)) continue;
    out.push({
      name, at: [at[0], at[1]], link: p.link,
      rank: RANKS[p.size] ?? "village",
      text: typeof p.text === "string" ? p.text.replace(/<[^>]*>/g, "") : "",
    });
  }
  return out;
}

// Least squares by the normal equations, solved by elimination.
function leastSquares(rows, values) {
  const n = rows[0].length;
  const m = Array.from({ length: n }, (_, i) => [
    ...Array.from({ length: n }, (_, j) =>
      rows.reduce((s, r) => s + r[i] * r[j], 0)),
    rows.reduce((s, r, k) => s + r[i] * values[k], 0),
  ]);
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

// Finds how to get from their coordinates to ours, from places known on
// both: pairs of { from: [lon, lat], to: [x, y] }. A cubic takes care of the
// overall difference between the maps, leaving out places the two disagree
// on; what is left over is evened out by the nearest known places.
export function fitWarp(pairs) {
  if (pairs.length < MIN_PAIRS) {
    throw new Error("Too few known cities to line the two maps up.");
  }
  const dot = (v, c) => v.reduce((s, x, i) => s + x * c[i], 0);
  let kept = pairs;
  let cubic;
  for (let pass = 0; pass < 8; pass++) {
    const rows = kept.map((p) => cubicTerms(p.from));
    const cx = leastSquares(rows, kept.map((p) => p.to[0]));
    const cy = leastSquares(rows, kept.map((p) => p.to[1]));
    cubic = (from) => {
      const v = cubicTerms(from);
      return [dot(v, cx), dot(v, cy)];
    };
    const errors = pairs.map((p) => distance(cubic(p.from), p.to));
    const median = [...errors].sort((a, b) => a - b)[errors.length >> 1];
    kept = pairs.filter((_, i) => errors[i] < Math.max(4 * median, 20));
  }
  const known = kept.map((p) => {
    const at = cubic(p.from);
    return { at, dx: p.to[0] - at[0], dy: p.to[1] - at[1] };
  });
  const warp = (from) => {
    const [x, y] = cubic(from);
    let w = 0, dx = 0, dy = 0;
    for (const k of known) {
      const weight = 1 / (distance([x, y], k.at) ** 2 + 400);
      w += weight;
      dx += weight * k.dx;
      dy += weight * k.dy;
    }
    return [x + dx / w, y + dy / w];
  };
  return { warp, used: kept.length };
}

// The nearest dry spot to a point, a little inland where there is room.
// Points with no land nearby stay where they are.
export function nudgeToLand(at, isLand) {
  const inland = (p) => isLand(p) && [[2, 0], [-2, 0], [0, 2], [0, -2]]
    .every(([dx, dy]) => isLand([p[0] + dx, p[1] + dy]));
  if (isLand(at)) return at;
  let shore = null;
  for (let r = 1; r <= NUDGE_MILES; r++) {
    if (shore && r > shore.r + 4) break;
    for (let i = 0; i < 48; i++) {
      const t = (i / 48) * 2 * Math.PI;
      const p = [at[0] + r * Math.cos(t), at[1] + r * Math.sin(t)];
      if (inland(p)) return p;
      if (!shore && isLand(p)) shore = { p, r };
    }
  }
  return shore?.p ?? at;
}

// The one nation of ours that an article names, if exactly one.
function nationHint(text, at, nations, cities) {
  const said = nations.filter((n) => {
    const name = n.name.replace(/^(The|Lands of the|Realm of the) /, "")
      .replace(/ (Island|Scar|Expanse)$/, "");
    return new RegExp(`\\b${name}\\b`).test(text);
  });
  if (said.length !== 1) return null;
  const near = cities.some((c) => c.nation === said[0].id
    && distance(c.at, at) <= HINT_MILES);
  return near ? said[0].id : null;
}

export function convertSettlements(collection, { cities, nations, land,
  lakes, width, height }) {
  const records = readRecords(collection);
  const ours = new Map(cities.map((c) => [normalise(c.name), c]));
  const byId = new Map(cities.map((c) => [c.id, c]));
  const match = (r) => ours.get(normalise(r.name)) ?? byId.get(ALIASES[r.name]);

  const pairs = [];
  const fresh = [];
  for (const r of records) {
    const city = match(r);
    if (city) pairs.push({ from: r.at, to: city.at });
    else fresh.push(r);
  }
  const { warp, used } = fitWarp(pairs);

  const isLand = (p) => p[0] >= 0 && p[1] >= 0 && p[0] <= width
    && p[1] <= height && land.some((g) => pointInGeometry(p, g))
    && !lakes.some((g) => pointInGeometry(p, g));
  const taken = new Set(byId.keys());
  const settlements = [];
  // The cubic means nothing far outside the area it was fitted on.
  const lons = pairs.map((p) => p.from[0]), lats = pairs.map((p) => p.from[1]);
  const inReach = ([lon, lat]) =>
    lon > Math.min(...lons) - 6 && lon < Math.max(...lons) + 6
    && lat > Math.min(...lats) - 6 && lat < Math.max(...lats) + 6;
  for (const r of fresh.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    if (!inReach(r.at)) continue;
    const spot = warp(r.at);
    if (spot[0] < 0 || spot[1] < 0 || spot[0] > width || spot[1] > height) {
      continue;
    }
    const at = nudgeToLand(spot, isLand).map((v) => Math.round(v * 10) / 10);
    const base = slug(r.name);
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    const nation = nationHint(r.text, at, nations, cities);
    settlements.push({ id, name: r.name, rank: r.rank, at,
      ...(nation ? { nation } : {}), link: r.link });
  }
  return { settlements, known: pairs.length, used };
}
