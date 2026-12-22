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

// The wiki's records of our own cities, and the places that are new to us.
export function matchCities(records, cities) {
  const ours = new Map(cities.map((c) => [normalise(c.name), c]));
  const byId = new Map(cities.map((c) => [c.id, c]));
  const pairs = [], fresh = [];
  for (const r of records) {
    const city = ours.get(normalise(r.name)) ?? byId.get(ALIASES[r.name]);
    if (city) {
      pairs.push({ id: city.id, from: r.at, to: city.at, name: r.name,
        link: r.link });
    }
    else fresh.push(r);
  }
  return { pairs, fresh };
}

const round = (at) => at.map((v) => Math.round(v * 10) / 10);

// How far things near a point of our map have moved, from the cities that
// were: { from: [x, y], to: [x, y] }. The nearest count the most.
function shiftNear(moves) {
  return (at) => {
    let w = 0, dx = 0, dy = 0;
    for (const m of moves) {
      const weight = 1 / (distance(at, m.from) ** 2 + 400);
      w += weight;
      dx += weight * (m.to[0] - m.from[0]);
      dy += weight * (m.to[1] - m.from[1]);
    }
    return w ? [at[0] + dx / w, at[1] + dy / w] : at;
  };
}

// Our cities at the wiki's positions: { id: [x, y] }. Those it does not list,
// or has past the edge of our map, move along with their neighbours.
export function moveCities(cities, pairs, warp, { isLand, inside }) {
  const moved = {};
  const moves = [];
  for (const p of pairs) {
    const spot = warp(p.from);
    if (!inside(spot)) continue;
    moved[p.id] = round(nudgeToLand(spot, isLand));
    moves.push({ from: p.to, to: moved[p.id] });
  }
  const shift = shiftNear(moves);
  for (const c of cities) {
    if (moved[c.id]) continue;
    const spot = shift(c.at);
    moved[c.id] = inside(spot) ? round(nudgeToLand(spot, isLand)) : c.at;
  }
  return moved;
}

export function convertSettlements(collection, { cities, nations, land,
  lakes, width, height, warpFrom }) {
  const { pairs, fresh } = matchCities(readRecords(collection), cities);
  const warp = warpFrom(pairs);
  const inside = ([x, y]) => x >= 0 && y >= 0 && x <= width && y <= height;
  const isLand = (p) => inside(p) && land.some((g) => pointInGeometry(p, g))
    && !lakes.some((g) => pointInGeometry(p, g));
  const moved = moveCities(cities, pairs, warp, { isLand, inside });
  const placed = cities.map((c) => ({ ...c, at: moved[c.id] }));

  const taken = new Set(cities.map((c) => c.id));
  const settlements = [];
  // The warp means nothing far outside the area it was fitted on.
  const lons = pairs.map((p) => p.from[0]), lats = pairs.map((p) => p.from[1]);
  const inReach = ([lon, lat]) =>
    lon > Math.min(...lons) - 6 && lon < Math.max(...lons) + 6
    && lat > Math.min(...lats) - 6 && lat < Math.max(...lats) + 6;
  for (const r of fresh.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    if (!inReach(r.at)) continue;
    const spot = warp(r.at);
    if (!inside(spot)) continue;
    const at = round(nudgeToLand(spot, isLand));
    const base = slug(r.name);
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    const nation = nationHint(r.text, at, nations, placed);
    settlements.push({ id, name: r.name, rank: r.rank, at,
      ...(nation ? { nation } : {}), link: r.link });
  }
  // A city of ours that the wiki does not list has a position only: it takes
  // part in the calculations, but is not shown.
  const listed = new Map(pairs.map((p) => [p.id, p]));
  const ours = Object.fromEntries(cities.map(({ id }) => {
    const { name, link } = listed.get(id) ?? {};
    return [id, { at: moved[id], ...(link ? { name, link } : {}) }];
  }));
  return { settlements, cities: ours, known: listed.size };
}
