// What lies under a point, and straight lines across it: the legs of a
// journey that ignores the roads and heads directly for its destination.

import {
  distance, geometryBounds, pointInGeometry, samplePolyline,
} from "../shared/geo.js";
import { terrainAt } from "./geobuild.js";

const STEP_MILES = 1;
// Stretches of water or land shorter than this are gone around rather than
// changing the way of travel.
const SKIRT_MILES = 2;
// Ports stand on the shore, where the smoothed coast may put them just off
// it: water this close to an end of the line is taken for land.
const SHORE_MILES = 10;

const isArea = (f) => /Polygon$/.test(f.geometry.type);

// Returns a function giving the terrain kind at a point, or "sea" for any
// water, from the map layers in the database.
export function createGround(db) {
  const areas = (layer) => db.layer(layer).features.filter(isArea)
    .map((f) => ({ kind: f.properties.kind, geometry: f.geometry,
      bounds: geometryBounds(f.geometry) }));
  const land = areas("land");
  const lakes = areas("lakes");
  const terrain = areas("terrain");
  // Most shapes are nowhere near a given point; their bounds rule them out.
  const near = ([x, y], list) => list.filter(({ bounds: b }) =>
    x >= b[0] && y >= b[1] && x <= b[2] && y <= b[3]);
  const within = (at, list) =>
    near(at, list).some((s) => pointInGeometry(at, s.geometry));
  return (at) => (!within(at, land) || within(at, lakes) ? "sea"
    : terrainAt(at, near(at, terrain)));
}

// Joins neighbouring stretches of the same kind.
function join(stretches) {
  const out = [];
  for (const s of stretches) {
    const prev = out.at(-1);
    if (prev?.kind === s.kind) prev.miles += s.miles;
    else out.push({ ...s });
  }
  return out;
}

// Runs of water and of land, each holding its stretches of one terrain.
function joinRuns(runs) {
  const out = [];
  for (const r of runs) {
    const prev = out.at(-1);
    if (prev?.wet === r.wet) {
      prev.miles += r.miles;
      prev.stretches = join([...prev.stretches, ...r.stretches]);
    } else out.push({ ...r });
  }
  return out;
}

// Splits the straight line between two points into stretches of one kind:
// [{ kind, miles, geometry }], where kind is a terrain or "sea".
export function straightStretches(from, to, groundAt) {
  let runs = joinRuns(samplePolyline([from, to], STEP_MILES).map((s) => {
    const kind = groundAt(s.at);
    return { wet: kind === "sea", miles: s.weight,
      stretches: [{ kind, miles: s.weight }] };
  }));
  const become = (r, kind) => ({ wet: kind === "sea", miles: r.miles,
    stretches: [{ kind, miles: r.miles }] });
  // A line that is all water stays so, however short it is.
  if (runs.length > 1) {
    runs = joinRuns(runs.map((r, i) => {
      const atEnd = i === 0 || i === runs.length - 1;
      return r.wet && r.miles < (atEnd ? SHORE_MILES : SKIRT_MILES)
        ? become(r, "plains") : r;
    }));
  }
  if (runs.length > 1) {
    runs = joinRuns(runs.map((r) =>
      (!r.wet && r.miles < SKIRT_MILES ? become(r, "sea") : r)));
  }

  const stretches = runs.flatMap((r) => r.stretches);
  const total = distance(from, to);
  const along = (m) => [from[0] + ((to[0] - from[0]) * m) / total,
    from[1] + ((to[1] - from[1]) * m) / total];
  let done = 0;
  return stretches.map((s, i) => {
    const start = i ? along(done) : from;
    done += s.miles;
    const end = i === stretches.length - 1 ? to : along(done);
    return { ...s, geometry: [start, end] };
  });
}
