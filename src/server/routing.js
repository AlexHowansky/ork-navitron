// A* route search over the travel network, minimising travel days.

import { distance } from "../shared/geo.js";
import { SPEEDS } from "../shared/speeds.js";
import { planItinerary } from "./itinerary.js";
import {
  bestMilesPerDay, defaultHours, legTime, MEANS, MODES,
} from "./travel.js";

export class RouteError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// A binary heap keyed on `f`.
class Heap {
  #items = [];
  get size() { return this.#items.length; }
  push(item) {
    const a = this.#items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.#items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

export function buildGraph(nodes, edges) {
  const byId = new Map(nodes.map((n) => [n.id, { ...n, at: [n.x, n.y] }]));
  const adjacency = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!byId.has(e.a) || !byId.has(e.b)) continue;
    adjacency.get(e.a).push({ edge: e, to: e.b, forward: true });
    adjacency.get(e.b).push({ edge: e, to: e.a, forward: false });
  }
  return { nodes: byId, adjacency };
}

// avoidWater leaves out sea crossings, so the route stays on land.
// travelHours is how long walkers and riders are on the move each day, and
// speed is the Speed in feet of what the mode mainly travels by.
export function findRoute(graph, fromId, toId, mode, { avoidWater = false,
  travelHours: chosenHours, speed: chosenSpeed } = {}) {
  // Without a choice, walkers and riders go 8 hours a day, trains 16 and
  // airships 24.
  const travelHours = chosenHours ?? defaultHours(mode);
  const speed = chosenSpeed ?? SPEEDS[mode]?.default;
  if (!MODES[mode]) {
    throw new RouteError("Choose walking, horseback, train or airship.");
  }
  const from = graph.nodes.get(fromId);
  const to = graph.nodes.get(toId);
  if (!from || !to) {
    throw new RouteError("We don't know one of those places. Pick a city "
      + "from the list.", 404);
  }
  if (fromId === toId) {
    throw new RouteError("The start and the destination are the same place.");
  }

  const finish = (legs, overLand) => {
    const { entries, days } = planItinerary(legs, graph.nodes, travelHours);
    return {
      ...summarise(mode, from, to, legs),
      days: Math.round(days * 10) / 10,
      avoidWater: overLand,
      travelHours,
      speed,
      itinerary: entries,
    };
  };

  if (MODES[mode].air) {
    // One straight line, whatever lies below; it never needs a ship.
    const time = legTime(mode, "air", { sky: distance(from.at, to.at) },
      travelHours, speed);
    return finish([{ from: from.name, to: to.name, toId, toRank: to.rank,
      way: "air", ...time, terrain: {}, geometry: [from.at, to.at] }], false);
  }

  const perDay = bestMilesPerDay(mode, travelHours, speed);
  const h = (id) => distance(graph.nodes.get(id).at, to.at) / perDay;
  const best = new Map([[fromId, 0]]);
  const came = new Map();
  const open = new Heap();
  open.push({ id: fromId, g: 0, f: h(fromId) });

  while (open.size) {
    const cur = open.pop();
    if (cur.id === toId) break;
    if (cur.g > best.get(cur.id)) continue;
    for (const link of graph.adjacency.get(cur.id)) {
      if (avoidWater && link.edge.kind === "ferry") continue;
      const time = legTime(mode, link.edge.kind, link.edge.terrain,
        travelHours, speed);
      if (!time) continue;
      const g = cur.g + time.days;
      if (g < (best.get(link.to) ?? Infinity)) {
        best.set(link.to, g);
        came.set(link.to, { from: cur.id, link, time });
        open.push({ id: link.to, g, f: g + h(link.to) });
      }
    }
  }

  if (!came.has(toId)) {
    throw new RouteError(`There is no ${MODES[mode].label.toLowerCase()} `
      + `route from ${from.name} to ${to.name}`
      + (avoidWater ? " that stays on land. Allow water travel to sail "
        + "there." : "."), 404);
  }

  const legs = [];
  for (let id = toId; id !== fromId;) {
    const step = came.get(id);
    const { edge, forward } = step.link;
    const geometry = forward ? edge.geometry : [...edge.geometry].reverse();
    legs.unshift({
      from: graph.nodes.get(step.from).name,
      to: graph.nodes.get(id).name,
      toId: id,
      toRank: graph.nodes.get(id).rank,
      way: edge.kind,
      means: step.time.means,
      miles: edge.miles,
      hours: step.time.hours,
      days: step.time.days,
      terrain: edge.terrain,
      geometry,
    });
    id = step.from;
  }
  return finish(legs, avoidWater);
}

// Joins consecutive legs travelled the same way into itinerary steps and
// totals everything up.
export function summarise(mode, from, to, legs) {
  const steps = [];
  for (const leg of legs) {
    const prev = steps[steps.length - 1];
    if (prev && prev.means === leg.means) {
      prev.to = leg.to;
      prev.via.push(leg.from);
      prev.miles += leg.miles;
      prev.hours += leg.hours;
      prev.days += leg.days;
      prev.ways.add(leg.way);
    } else {
      steps.push({ ...leg, via: [], ways: new Set([leg.way]) });
    }
  }
  // Stops worth naming in the route's description: the cities passed that
  // are capitals or major cities, and the places where the way of
  // travelling changes (boarding a ship, leaving the train).
  const stops = [];
  for (let i = 0; i < legs.length - 1; i++) {
    const leg = legs[i];
    const change = leg.means !== legs[i + 1].means;
    const notable = leg.toRank === "capital" || leg.toRank === "major";
    if (change || notable) {
      stops.push({ id: leg.toId, name: leg.to,
        change: change ? legs[i + 1].means : null });
    }
  }

  const terrain = {};
  for (const leg of legs) {
    for (const [k, v] of Object.entries(leg.terrain)) {
      terrain[k] = (terrain[k] ?? 0) + v;
    }
  }
  const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
  for (const k of Object.keys(terrain)) terrain[k] = round(terrain[k]);
  return {
    mode,
    modeLabel: MODES[mode].label,
    from: { id: from.id, name: from.name, at: from.at },
    to: { id: to.id, name: to.name, at: to.at },
    miles: round(legs.reduce((s, l) => s + l.miles, 0)),
    hours: round(legs.reduce((s, l) => s + l.hours, 0)),
    days: round(legs.reduce((s, l) => s + l.days, 0)),
    terrain,
    stops,
    steps: steps.map((s) => ({
      from: s.from,
      to: s.to,
      via: s.via,
      means: s.means,
      meansLabel: MEANS[s.means].label,
      ways: [...s.ways],
      miles: round(s.miles),
      hours: round(s.hours),
      days: round(s.days),
    })),
    legs: legs.map((l) => ({ means: l.means, way: l.way,
      geometry: l.geometry })),
  };
}
