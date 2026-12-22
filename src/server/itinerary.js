// Breaks a route into days of travel. Walking and riding go in chunks of the
// chosen hours; each day ends in a town on the way when one comes up near
// the end of the day, at a settlement close to where the day ends, or else
// at a camp by the road. Ships, trains and airships run on their own hours
// and are listed as single voyages.

import { distance, polylineLength } from "../shared/geo.js";
import { dailyHours, MEANS } from "./travel.js";

// A town reached within this much of the end of the day is where the day
// ends, rather than pushing on to camp a little further along.
const TOWN_WINDOW_SHARE = 0.25;
const TOWN_WINDOW_MAX_HOURS = 2;
// A day that ends this close to a settlement stays there instead of camping.
const NEAR_MILES = 5;
// Times closer than this are the same moment (floating point slack).
const EPSILON = 1e-6;

const OVERLAND = new Set(["walk", "horse"]);

// The point a share `f` (0..1) of the way along a polyline.
export function pointAlong(points, f) {
  const total = polylineLength(points);
  let left = Math.min(Math.max(f, 0), 1) * total;
  for (let i = 1; i < points.length; i++) {
    const seg = distance(points[i - 1], points[i]);
    if (left <= seg || i === points.length - 1) {
      const t = seg ? Math.min(left / seg, 1) : 0;
      const [x0, y0] = points[i - 1], [x1, y1] = points[i];
      return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
    }
    left -= seg;
  }
  return points[0];
}

export function nearestSettlement(nodes, at) {
  let best = null;
  for (const n of nodes.values()) {
    const d = distance(n.at, at);
    if (d <= NEAR_MILES && (!best || d < best.miles)) {
      best = { id: n.id, name: n.name, rank: n.rank, at: n.at, miles: d };
    }
  }
  return best;
}

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// Days for one unbroken stretch of walking or riding.
function planOverland(legs, nodes, travelHours, nextMeans) {
  // Each leg's start time and start mileage within the stretch.
  const marks = [];
  let t = 0, m = 0;
  for (const leg of legs) {
    marks.push({ leg, t0: t, t1: t + leg.hours, m0: m });
    t += leg.hours;
    m += leg.miles;
  }
  const total = t;
  const window = Math.min(TOWN_WINDOW_MAX_HOURS,
    travelHours * TOWN_WINDOW_SHARE);

  // Where the traveller is at time `at`: the point, miles so far and the
  // last town passed. A leg that starts out in the open has no `from`.
  const position = (at) => {
    const mk = marks.find((x) => at <= x.t1 + EPSILON) ?? marks.at(-1);
    const named = marks.slice(0, marks.indexOf(mk) + 1)
      .findLast((x) => x.leg.from);
    const f = mk.leg.hours ? (at - mk.t0) / mk.leg.hours : 1;
    return {
      at: pointAlong(mk.leg.geometry, f),
      miles: mk.m0 + mk.leg.miles * Math.min(Math.max(f, 0), 1),
      lastTown: { name: named.leg.from, miles: named.m0 },
    };
  };

  const days = [];
  let start = 0, startName = legs[0].from, startMiles = 0;
  while (total - start > EPSILON) {
    const nominal = start + travelHours;
    let end;
    if (nominal >= total - EPSILON) {
      const last = legs.at(-1);
      end = { t: total, miles: marks.at(-1).m0 + last.miles,
        stop: { kind: nextMeans ? "board" : "arrive", name: last.to,
          change: nextMeans ?? null } };
    } else {
      // The last town on the way reached near the end of the day.
      const town = [...marks].reverse().find((x) =>
        x.leg.toId && x.t1 > start + EPSILON && x.t1 <= nominal + EPSILON
        && x.t1 >= nominal - window);
      // The day ends in the town at the end of a leg.
      const inTown = (mk) => ({ t: mk.t1, miles: mk.m0 + mk.leg.miles,
        stop: { kind: "town", name: mk.leg.to, id: mk.leg.toId,
          rank: mk.leg.toRank,
          at: nodes.get(mk.leg.toId).at.map((v) => round(v)) } });
      const p = town ? null : position(nominal);
      const near = p && nearestSettlement(nodes, p.at);
      // A settlement close by that the route itself passes through is
      // where the day ends, even if it is a little further on.
      const onRoute = near && marks.find((x) => x.leg.toId === near.id
        && x.t1 > start + EPSILON && x !== marks.at(-1));
      if (town || onRoute) {
        end = inTown(town ?? onRoute);
      } else {
        end = { t: nominal, miles: p.miles,
          stop: near
            // The night is spent in the settlement, so it is marked there.
            ? { kind: "near", name: near.name, id: near.id, rank: near.rank,
              offMiles: round(near.miles), at: near.at.map((v) => round(v)) }
            : { kind: "camp", after: p.lastTown.name,
              pastMiles: round(p.miles - p.lastTown.miles),
              at: p.at.map((v) => round(v)) } };
      }
    }
    const hours = end.t - start;
    // A day that ends for the night counts whole; the last stretch before
    // arriving or boarding counts for the hours it takes.
    const night = !["arrive", "board"].includes(end.stop.kind);
    days.push({
      type: "travel",
      means: legs[0].means,
      from: startName,
      stop: end.stop,
      miles: round(end.miles - startMiles),
      hours: round(hours),
      days: night ? 1 : hours / travelHours,
    });
    start = end.t;
    startMiles = end.miles;
    startName = end.stop.kind === "camp" ? "camp"
      : end.stop.kind === "near" ? `near ${end.stop.name}` : end.stop.name;
  }
  return days;
}

// The whole journey as a list of travel days and voyages, numbered.
export function planItinerary(legs, nodes, travelHours) {
  const groups = [];
  for (const leg of legs) {
    const g = groups.at(-1);
    if (g && g.means === leg.means) g.legs.push(leg);
    else groups.push({ means: leg.means, legs: [leg] });
  }
  const entries = [];
  groups.forEach((g, i) => {
    if (OVERLAND.has(g.means)) {
      entries.push(...planOverland(g.legs, nodes, travelHours,
        groups[i + 1]?.means));
      return;
    }
    const hours = g.legs.reduce((s, l) => s + l.hours, 0);
    entries.push({
      type: "voyage",
      means: g.means,
      meansLabel: MEANS[g.means].label,
      from: g.legs[0].from,
      to: g.legs.at(-1).to,
      // An airship calls nowhere: only the large cities below are named.
      via: g.legs.slice(0, -1).filter((l) => l.to && (g.means !== "airship"
        || l.toRank === "capital" || l.toRank === "major"))
        .map((l) => l.to),
      miles: round(g.legs.reduce((s, l) => s + l.miles, 0)),
      hours: round(hours),
      days: hours / dailyHours(g.means, travelHours),
    });
  });

  // Number the days: entry k runs from day firstDay to lastDay.
  let elapsed = 0;
  for (const e of entries) {
    e.firstDay = Math.floor(elapsed + EPSILON) + 1;
    elapsed += e.days;
    e.lastDay = Math.max(e.firstDay, Math.ceil(elapsed - EPSILON));
    e.days = round(e.days, 2);
  }
  return { entries, days: elapsed };
}
