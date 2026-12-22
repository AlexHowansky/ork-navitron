# Plan: Navitron, a map of Golarion (from CLAUDE.md)

## Context
The project folder holds only `CLAUDE.md`. It describes a Google Maps-style web
app for Golarion, the Pathfinder world: a pannable, zoomable map with political
and geographic layers, plus directions between major cities for walking,
horseback and train. This plan builds the app from nothing, following the
feature order in CLAUDE.md.

Decisions you confirmed:
- **Map content:** I author approximate vector geography (GeoJSON). If you
  later supply a map image you have the rights to, it can be shown underneath
  as a raster layer. Paizo's map art is not scraped.
- **Scope:** the Inner Sea region (Avistan and northern Garund).
- **Stack:** Bun with vanilla ES modules, using `Bun.serve` HTML imports and
  the bundler. Leaflet with `CRS.Simple` draws the map. Tailwind v4 with
  daisyUI 5, built by `bun-plugin-tailwind`. Font Awesome 7 Free.
  `bun:sqlite` holds the data.

## Coordinate model
- Leaflet uses `CRS.Simple` with 1 map unit = 1 mile. The origin is the
  north-west corner of the region, which is roughly 4,000 × 3,500 miles.
  Distances then come straight from Euclidean geometry, and the scale bar
  reads in miles.
- All GeoJSON uses `[x, y]` in miles in this plane.

## Project layout
- `package.json`: scripts `dev` (`bun --hot src/server/index.js`), `seed`,
  `test`, `start`.
- `bunfig.toml`: `[serve.static] plugins = ["bun-plugin-tailwind"]`.
- `data/geo/*.geojson`: the hand-authored source data:
  - `land.geojson` (coastline polygons)
  - `nations.geojson` (polygons with name, capital, government, blurb)
  - `cities.geojson` (points with rank: capital, major or town)
  - `seas.geojson` (polygons for seas and lakes, with label points)
  - `rivers.geojson` (lines)
  - `mountains.geojson`, `forests.geojson`, `deserts.geojson`,
    `swamps.geojson`, `hills.geojson` (terrain polygons)
  - `roads.geojson` (lines between city nodes)
  - `rail.geojson` (fictional rail lines between major cities)
- `data/satellite.jpg` (optional, user supplied): the satellite layer.
- `src/server/`
  - `index.js`: `Bun.serve` routes, security headers, error mapping.
  - `db.js`: opens `data/golarion.sqlite` read-only and holds the prepared
    statements.
  - `seed.js`: builds the SQLite database from the GeoJSON. It fills these
    tables: `features` (id, layer, kind, name, props JSON, geometry JSON),
    `features_fts` (FTS5 search over names), `nodes` (cities and junctions),
    and `edges` (from, to, mode: road or rail, length in miles, terrain mix
    JSON). The terrain mix comes from sampling every ~5 miles along each edge
    and testing each sample against the terrain polygons (point-in-polygon).
  - `routing.js`: A* over `nodes`/`edges` (the heuristic is straight-line
    distance divided by the mode's top speed), followed by travel-time
    estimation.
  - `ground.js`: what lies at a point, and the stretches of land and water
    along a straight line, for routes that ignore the roads.
  - `travel.js`: speeds and terrain multipliers, kept in one table.
  - `log.js`: a structured logger (JSON lines with timestamp, level, request
    id, message and context), with the level set by `LOG_LEVEL`.
- `src/client/`
  - `index.html`: imported by the server and bundled by Bun.
  - `styles.css`: `@import "tailwindcss"; @plugin "daisyui"` with light and
    dark themes, plus the Leaflet CSS.
  - `main.js`: bootstraps the app.
  - `map.js`: map setup, zoom limits, scale bar, cursor coordinates.
  - `layers.js`: the city, border, geographic and underlay layers, the layer
    toggles, labels by zoom level, and popups.
  - `search.js`: search box with autocomplete; selecting a result flies the
    map to the place.
  - `directions.js`: from/to pickers, the mode selector, the drawn route, and
    the itinerary panel.
  - `theme.js`: the light/dark/system selector.
  - `dialog.js`: the app's own confirm dialog (a daisyUI `<dialog>`).
  - `log.js`: a client logger that reports uncaught errors to `/api/log`,
    rate-limited.
- `tests/`: `bun test` suites.

## API (all GET, input validated, JSON responses)
- `/api/layers/:layer`: a GeoJSON FeatureCollection. The layer name is checked
  against an allowlist.
- `/api/search?q=`: FTS5 prefix search, limited to 10 results. The query has a
  length limit and is passed as a bound parameter.
- `/api/cities`: the major cities offered by the directions pickers.
- `/api/route?from=&to=&mode=walk|horse|train`: returns the path geometry, the
  legs, the distance, a terrain breakdown and the time estimate.
- `POST /api/log`: client error reports, with a size cap.
- Errors go out as `{ error: "<friendly message>" }` with the right status
  code. Internal details are logged on the server and never sent to the
  client.

## Travel-time model (`src/server/travel.js`)
- Base speeds:
  - walk: 3 mph for 8 hours/day
  - horse: 5 mph for 8 hours/day
  - train: 30 mph for 16 hours/day, rail edges only
- Terrain multipliers apply to walk and horse:
  - road: 1.0
  - plains: 0.75
  - hills or forest: 0.5
  - desert: 0.5
  - swamp: 0.33
  - mountains: 0.25
- Train mode rides the rail graph between stations. If the origin or the
  destination has no station, a horse leg connects it to the nearest station.
  The itinerary marks each leg's mode.
- The output gives total hours, travel days, and the time for each leg. I will
  check the base speeds against the pf2e skill's overland-travel rules while
  implementing.

## UI layout (no page scroll)
- The map fills the viewport.
- A floating left panel holds the search box and directions tabs, about
  22–26rem wide. It grows wider before it would ever scroll.
- Top right: the layer toggles (Cities, Borders, Geographic, Roads and rail,
  Satellite when present)
  and the theme selector (light/dark/system).
- Bottom right: zoom +/− and a fit-to-region button. Bottom left: scale bar and
  cursor coordinates.
- Every control uses a Font Awesome icon with an `aria-label` or visible text.
  Controls that pair an icon with a word keep the word.
- Map colours come from daisyUI theme variables (`--color-base-*`,
  `--color-primary`, and so on). Vector styles are re-applied when the theme
  changes.
- Any destructive action (for example "Clear route" when the route has
  waypoints) goes through `dialog.js`. The confirm button names the action,
  and Escape, the close control and Cancel all refuse. `window.confirm` is
  never used.
- The theme choice is kept in browser `localStorage`. This is a client UI
  preference, not app data. Tell me if you want it on the server in SQLite
  instead.

## Security (OWASP)
- A strict CSP (`default-src 'self'`, no inline script, `img-src 'self' data:`),
  plus `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`
  and `Permissions-Policy`.
- Only parameterized SQL. The database is opened read-only at runtime.
- Data shown in the page is set with `textContent` or DOM builders, never with
  `innerHTML`. Popups are built from DOM nodes.
- Input is validated by allowlist, length and type. `/api/log` and `/api/route`
  have simple in-memory rate limits.
- Dependencies are pinned in `bun.lock`.

## Implementation phases (CLAUDE.md order)
0. **Plan file:** first write this plan verbatim to `PLAN.md` in the project
   root.
1. **Scaffold:** set up bun, Tailwind and daisyUI, Font Awesome, Leaflet,
   theme selector, logger, security headers, dialog component, the empty map
   and the region outline.
2. **Pan and zoom:** set zoom limits and max bounds, add custom zoom and fit
   buttons, keyboard and wheel support, the scale bar in miles, and coordinates.
3. **Political layer:** add nation polygons, borders, city markers by rank,
   labels that appear by zoom level, popups, and search.
4. **Geographic layer:** add seas and lakes, rivers, mountains, forests,
   deserts, swamps and hills. Add the optional raster underlay.
5. **Directions:** build road and rail graphs, terrain sampling in the seed
   script, A* search, the travel model, the directions UI, and the itinerary.
6. Update `CLAUDE.md` with the architecture decisions above, keeping every line
   at 80 characters or fewer.

## Verification
- `bun test` covers:
  - the terrain-sampling maths
  - A* on a small fixture graph
  - travel-time numbers for each mode and terrain
  - API validation (bad layer, bad mode, overlong query, unknown city)
  - the security headers on responses
- `bun run seed`, then `bun run dev`. Then check in a browser:
  - pan and zoom
  - layer toggles
  - search and fly-to
  - theme switching (light, dark and system)
  - a route in each mode (for example Absalom → Magnimar), with times that
    differ sensibly by mode
  - the confirm dialog's Escape and Cancel behaviour
  - no scrollbar on the panel at common viewport sizes
  - no CSP violations in the console

## Status (2026-12-18)

All phases are implemented; `bun run test` passes (30 tests). Changes from
the plan made while building:

- Source data is compact JSON rather than full GeoJSON for most layers:
  `data/geo/land.geojson`, `nations.json` (anchor points; borders are Voronoi
  cells clipped to land), `cities.json`, `geography.json` (seas, lakes,
  terrain, rivers) and `routes.json` (roads, trails, sea crossings, rail).
- The client is bundled to `dist/` with `Bun.build` and served by our own
  handler (`src/server/app.js`), because Bun's HTML-import routes cannot add
  security headers.
- Sea crossings (ferries) were added so that Absalom, Mediogalti and the far
  coasts can be reached. Ships sail at 4 mph, 24 hours a day.
- Speeds come from the PF2e travel speed table: walking 2.5 mph (not 3) and a
  horse 4 mph (not 5). Mountains and swamp are greater difficult terrain
  (a third of speed); roads take away half of any terrain penalty.
- The satellite image is optional; `/api/underlay` answers 204 when it is
  not there.

## Geography from reference maps (2026-12-18)

The user added three reference maps to `assets/`. `map2.jpg` (1920 x 2716,
clearest labels) is the main reference; `map1.jpg` and `map3.webp` (Remaster
names) were used to check names and borders.

- The map frame changed to 2400 x 3400 miles: one map2 pixel is 1.25 miles.
- `scripts/trace-map.js` (`bun run trace`, needs ImageMagick) classifies
  map2's pixels and traces coastlines (76 landmasses), lakes (16), forests and
  mountain ranges into `data/geo/land.geojson` and `data/geo/traced.json`.
  Land touching the image edge stops at the map's edge; narrow water
  channels at the edge are closed first, so a landlocked lake stays a lake.
- 137 cities, 42 nations with Remaster names, named mountain ranges, forests,
  lakes, seas, rivers and hand-drawn deserts, swamps and hills were read off
  the maps by hand. Names attach to the traced shape their label point falls
  in; a name that falls in an already-named shape becomes a label point.
- Seas are label points over one water plane, not polygons.
- Island nations (Absalom, Hermea, Mediogalti, Jalmeray) own their islands;
  other nations are Voronoi cells of their cities plus extra anchors.
- Roads, rail and sea lanes (221 in all) are laid out by A* over a 5-mile
  terrain grid built from the traced shapes; sea lanes are then pulled
  straight wherever they have a clear line of sight.
- `map1.jpg` was the toggleable image layer until the satellite map replaced
  it on 2026-12-22.

## Tracing from the satellite map (2026-12-22)

`data/satellite.jpg` (3268 x 4348, no labels) replaced `map2.jpg` as the
reference for `bun run trace`. It is copyrighted and not distributed; see
`README.md` for how to supply a copy.

- The image is stretched onto the existing map frame, so cities, borders and
  routes kept their places. A least-mismatch fit of its water to the old
  coast gave bounds `[[4, -43], [2396, 3432]]` with 98.5% agreement.
- It is resampled to 0.8 miles a cell, so any resolution of the whole image
  gives much the same trace.
- Rivers (under 7 miles wide) and reefs (under 6) are dropped. Zones in the
  script handle the Eye of Abendego (sea), the Worldwound (not mountains),
  the Sodden Lands (marsh, not forest) and the Shackles (straits kept).
- It gives 69 landmasses, 27 lakes, 100 forests and 46 mountain ranges.
- Kerse moved 4 miles to stay on the shore of Lake Encarthan, and three
  forest names moved into the woods they name.
- The same image is the "Satellite" layer when it is there at start-up
  (`src/server/underlay.js`); without it there is no layer.

## Upscaling the satellite map (2026-12-22)

The closest zoom went from 4 pixels a mile to 16. The image has only about
1.3, so `bun run upscale` enlarges it four times and cuts it into tiles.

- `realesr-general-x4v3` was chosen over `RealESRGAN_x4plus`: on sample crops
  it kept the colours closer and was about 18 times faster, for nearly the
  same sharpness.
- A closest-level tile is 512 pixels for 100 miles, drawn at 400 pixels at
  zoom 2. That is close to the enlarged image's own detail, and the map is
  exactly 24 by 34 tiles. There are six levels, down to zoom -3.
- ImageMagick only decodes the image and encodes single tiles. Handling the
  whole enlarged image (227 megapixels) in it would need too much memory.
