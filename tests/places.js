// Stands in for the imported cities, which are not ours to distribute: our own
// cities where we have them, with made-up links. As in the real list, a few
// are missing, and so are not shown.

import { join } from "node:path";
import { SETTLEMENTS_FORMAT } from "../src/server/seed.js";

export const LINK = "https://pathfinderwiki.com/wiki/Test";
export const UNLISTED = ["hillscross", "tulguth", "vigil", "undarin"];

export async function writePlaces(path, settlements = []) {
  const { cities } = await Bun.file(join(import.meta.dir, "..", "data", "geo",
    "cities.json")).json();
  await Bun.write(path, JSON.stringify({
    format: SETTLEMENTS_FORMAT, settlements,
    cities: Object.fromEntries(cities.map((c) => [c.id,
      UNLISTED.includes(c.id) ? { at: c.at }
        : { at: c.at, name: c.name, link: LINK }])),
  }));
}
