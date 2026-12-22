## Navitron

You are a web development expert. You are designing a new web application. This
document explains the requirements that must be adhered to.

## Architecture & Design

* The app must be authored in JavaScript or something that transpiles to
  JavaScript. Prefer bun over node.

* If any local storage is needed, use SQLite.

* Use Tailwind for styling, with daisyUI on top of it for components and for
  colour. Provide a light/dark/system mode selector.

* Make good use of the screen, and avoid scrolling when possible. A page need
  not take the full width of the window: a panel whose content fits comfortably
  in less room may be narrower, sized by judgement to what it holds. But a panel
  that isn't full width never shows a scrollbar because of the amount of content
  in it; it is made wider first. Modals are never full width: they are only as
  wide as their content needs.

* Icons come from Font Awesome v7 Free rather than being drawn per control or
  typed as text symbols, so they match each other and render the same
  everywhere. An icon is never the only thing saying what a control does: it
  carries a label a screen reader can read, and a control that pairs an icon
  with a word keeps the word.

* A question asked before something irreversible is the app's own dialog, drawn
  like every other: `window.confirm` is never used, because the browser draws
  it in its own chrome and it ignores the theme and the palette entirely. The
  button that goes through with it names the action rather than saying "OK", so
  it still says what will happen when read on its own, and the question can be
  refused with Escape or the close control as well as with Cancel.

* Observe OWASP Top Ten guidelines.

* Observe best practices for modern web development.

* All error messages should be user-friendly.

* Implement consistent logging to aid debugging.

* Whenever dealing with file paths, always use the path relative to the project
  root, never the full path.

* When I ask for a new feature or a change to a feature, update this file
  accordingly. Make sure no line exceeds 80 characters when editing either one.

## Features

We are building a Google Maps type of site. Implement features in the following
order:

* Implement the basic functionality of Google Maps, but instead of Earth, we're
  mapping the fictional planet Golarion.

* Implement pan/zoom controls. The closest zoom is 16 pixels to a mile.

* The map opens with the satellite image, cities and roads on, and the
  borders, geographic and rail layers off. A search result on a layer that is
  off switches that layer on. Lakes lie under the satellite image.

* Implement a "Cities" layer with the cities and their names, and a separate
  "Borders" layer with the countries, their borders and their names.
  Every city, town and village shown comes from PathfinderWiki, about 730 in
  all, with its name and position from there, and every one of their popups
  links to its article. The smallest are of rank `village`, shown only when
  zoomed in close, as are the trails and sea crossings that lead to nothing
  but villages. The 137 in `data/geo/cities.json` are for calculations only.

* Roads (with trails and sea crossings) and rail are separate layers, "Roads"
  and "Rail". While the Rail layer is off, the Train travel mode is not
  offered on the directions tab; if it was the chosen mode, the mode goes
  back to horseback and the route is worked out again.

* Implement a layer with geographical entities like mountain ranges, rivers,
  seas.

* Implement directions calculation between major cities. Provide a selector for
  walking, riding horseback, train, and airship. Estimate the time
  travelled based on the selected travel mode, distance, and terrain.
  Start and destination are chosen in city pickers that list cities
  alphabetically and filter as you type; rail stations show a train icon
  (with "rail station" for screen readers) rather than the words.
  Clicking a city (its dot or its name) on the map opens its popup. The
  popup's "Directions from here" and "Directions to here" set that end and
  show the directions tab; if the city is already at the other end, the two
  ends trade places.
  An "Avoid water travel" checkbox, unchecked by default, keeps the route
  off ships; when no route stays on land, say so plainly.
  The route's description names its stops along the way: the capitals and
  major cities it passes, and the places where the travel changes (for
  example "Via Augustana (take ship) and Absalom").
  A "Travel speed" slider sets the Speed in feet of what the mode mainly
  travels by; choosing a mode sets its range and default: walking 10 to 60
  in steps of 5 (default 30), horse 20 to 80 in steps of 5 (default 40),
  train 100 to 600 in steps of 10 (default 350), airship 100 to 1,000 in
  steps of 10 (default 650). These ranges and those of the hours are in
  `src/shared/speeds.js`. Rides to stations and ships keep their own pace.
  A slider sets the hours of travel per day (1 to 16, or 1 to 24 for an
  airship). Choosing a mode sets it: 24 for airship, 16 for train, 8 for
  walking or horseback. In train mode it is how long the trains run and the
  rides to stations last each day; ships always sail around the clock.
  The directions are broken into days of that many hours. A day
  ends in a town on the route reached near its end (within a
  quarter of the day, at most 2 hours), at a settlement within 5 miles of
  where it ends (in the town itself when the route passes through it), or
  else at a camp. Every night is marked on the map and in the day list: a
  tent for a camp, `house-chimney` for a town, `hotel` for a capital or
  major city. Ships, trains and airships are single voyages.
  A "Straight line" checkbox, to the right of "Avoid water travel", heads
  directly for the destination; unchecked, the route uses the roads.
  Choosing a mode sets it: off for walking and horseback, on for airship. It
  is hidden for trains, which keep to their rails. On foot or horseback a
  straight line goes off-road through whatever terrain is there and takes a
  ship over water; with "Avoid water travel" on, a line that crosses water
  is refused with a message saying so.
  An airship flies in one straight line from the start to the destination,
  or, with "Straight line" off, above the roads, trails and sea lanes. No
  terrain slows it either way, it never uses rail, and "Avoid water travel"
  is hidden while it is chosen.
  The day-by-day list is paged so the panel never scrolls.
  Once a start and a different destination are chosen, any change (mode,
  cities, swap, avoid water, straight line, sliders) works the route out again
  by itself; only the latest answer is shown, and a change with no route
  clears it.

* Implement a ruler that measures the straight-line distance in miles between
  two points. Its button sits above the zoom buttons. While it is on, a click
  on the map places a point rather than opening a popup: the first click
  starts the line, which follows the pointer with the distance above its middle,
  the second ends it, and the next starts again. A line at the foot of the
  screen says what to do or what was measured. The button or Escape turns the
  ruler off and removes the line.

* Implement a radius tool that shows what lies within so many miles of a
  place. Its button sits below the ruler's, and it works like the ruler: the
  first click drops the centre, the circle then follows the pointer with its
  radius as a label, the second click sets the radius, and the next starts
  again. A first click on a city (its dot or its name) centres the circle on
  the city exactly. A panel at the foot of the screen names the city, says
  what to do and shows the radius, which can also be typed there once there
  is a centre (1 to 2,000 miles). A typed radius stops the circle following
  the pointer, and moves the map if the circle would be cut off or too small
  to see. The button or Escape turns the tool off and removes the circle.
  Only one of the ruler and the radius tool is on at a time; what they share
  is in `src/client/tools.js`.

## Implementation decisions

These were agreed while building the first version; see PLAN.md for detail.

* Scope is the Inner Sea region (Avistan and northern Garund). The satellite
  map is `data/satellite.jpg`. It is copyrighted, so it is kept out of git
  and never distributed: each user supplies their own copy, as `README.md`
  explains. The app runs without it, on the traced data in `data/geo/`; `bun
  run trace` needs it.

* The "Satellite" layer shows `data/satellite.jpg` when it is there at
  start-up, placed by the bounds in `src/shared/satellite.js` and clipped to
  the map. Without it the layer is not offered. No other file in `data/` is
  ever served, except the tiles made from it.

* `bun run upscale` (needs ImageMagick) enlarges `data/satellite.jpg` four
  times with the Real-ESRGAN model `realesr-general-x4v3`, on this computer,
  and cuts it into `data/tiles/`; the image itself is never changed, as
  `bun run trace` is tuned to it. The model is downloaded into
  `data/models/` and checked against its SHA-256. The tiles derive from a
  copyrighted image, so they are kept out of git and never distributed.
  The command does nothing when the tiles there already match the image (by
  the SHA-256 of its contents, so tiles can be copied between computers) and
  layout; deleting `data/tiles/` makes it run again. Their layout is in
  `src/shared/satellite.js`. The layer uses them when `data/tiles/meta.json`
  matches the image, or else the image in one piece.

* `bun run trace` (needs ImageMagick) traces coastlines, lakes, forests and
  mountains from `data/satellite.jpg` into `data/geo/land.geojson` and
  `data/geo/traced.json`, on a grid of 0.8 miles to a cell. The whole image
  covers `[[4, -43], [2396, 3432]]`, found by matching its water to the coast
  the cities were placed on. Rivers are dropped by width, and the Eye of
  Abendego, Worldwound, Shackles and Sodden Lands have rules of their own. A
  missing or cropped image stops the trace with a plain message. Cities,
  nation anchors, names, rivers, deserts, swamps, hills and routes were read
  off the reference maps by hand into the other files in `data/geo/`. Nation
  names follow the Remaster (Gravelands, Sarkoris Scar, Ravounel, Vidrian).

* `bun run import-cities` downloads the settlements and the land and lake
  outlines of PathfinderWiki's mapping project, and writes
  `data/geo/settlements.json`. They are licensed CC BY-NC-SA 4.0, so the file
  is kept out of git and never distributed. There is no map without it, so
  the server runs the import (`src/server/importer.js`) at start-up when the
  file is missing or of an older `SETTLEMENTS_FORMAT`, and stops with a plain
  message if that fails. `bun run seed` asks for the import instead.
  Their coordinates are bent to ours by laying their coasts and lake shores
  over ours (`src/server/align.js`), starting from the cities both maps have:
  the coasts end up about 2 miles apart. Far from any shore it is less sure.
  An import that ends with the coasts over 10 miles apart changes nothing.
  The command does nothing when `settlements.json` is already there in the
  present format, unless it is given `--force`.

* `data/geo/cities.json` holds reference points, never shown as they are:
  they line up the two maps, anchor the nations and are the ends of the ways
  in `routes.json`. The import gives them the wiki's positions, and moves
  those it does not list, or has past the map's edge, along with their
  neighbours. Those it lists are shown under the wiki's name with our rank
  and nation. Those it does not list still shape the borders but appear
  nowhere: `bridgeGaps` joins the shown places around them directly. Other
  imported places never move a border.

* When seeding, a road within 10 miles of an imported place is led through
  it, or else a trail (or a ship, for islands) joins it to the nearest place,
  so everywhere can be reached. The tests seed from made-up places
  (`tests/places.js`).

* Stack: Bun, vanilla ES modules, Leaflet with `CRS.Simple`, Tailwind v4 and
  daisyUI 5 via `bun-plugin-tailwind`, Font Awesome 7 Free (solid icons only),
  `bun:sqlite`. The client is bundled into `dist/` by `Bun.build` and served
  by our own handler, because Bun's HTML-import routes cannot add the
  security headers.

* Coordinates are `[x, y]` in miles from the map's north-west corner, x east
  and y south. The map is 2400 by 3400 miles, and nothing is drawn
  outside it: land that reaches an edge stops there.

* Source data lives in `data/geo/`. Nations are built from anchor points:
  each is the union of the Voronoi cells of its cities and extra anchors,
  clipped to the land; island nations take the whole island their cities
  stand on. Traced shapes are named by label points that fall inside them.
  Roads, rail and sea lanes are laid out by A* over a 5-mile terrain grid,
  so they follow the land or the water. Outlines are smoothed when seeding.
  `bun run seed` builds `data/golarion.sqlite`, and the server reseeds by
  itself when a source file is newer than the database. By the same check
  (`databaseIsStale` in `src/server/seed.js`), `bun run seed` does nothing
  when the database is up to date, unless it is given `--force`, which a
  change to the seeding code needs. The database is opened read-only at run
  time.

* Travel times follow the PF2e travel speed table: a Speed of N feet is
  N / 10 mph. Walkers default to Speed 30 (3 mph) and riders to a riding
  horse's 40 (4 mph), 8 hours a day by default; the user can change both.
  Off-road, difficult terrain (hills, forest, desert) halves speed and
  greater difficult terrain (mountains, swamp) cuts it to a third; roads
  take away half of the penalty. Ships sail at 4 mph around the clock.
  Trains run at 35 mph (Speed 350) for 16 hours a day by default on a rail
  network invented for this map; they slow on harder ground (hills to 80%,
  forest and desert 90%, swamp 70%, mountains 50%). Train journeys reach
  stations on horseback at 4 mph. Routes minimise
  travel days with A*.

* Straight lines over the ground are sampled every mile against the land,
  lakes and terrain in the database (`src/server/ground.js`). Water or land
  under 2 miles across is gone around rather than changing the way of
  travel, and water within 10 miles of either end counts as land, since
  ports may stand just off the smoothed coast. Rivers are ignored.

* Map colours come from daisyUI theme variables through CSS classes on the
  SVG paths, so the map follows the theme without restyling in script. The
  theme choice is a per-browser preference kept in `localStorage`.

* All text from data is put into the page with `textContent` (see
  `src/client/dom.js`), never `innerHTML`.

* Commands: `bun run dev` (rebuilds the client on change), `bun run start`,
  `bun run seed`, `bun run trace`, `bun run import-cities`, `bun run test`.

## Conclusion

Ask me about design decisions or for any additional details you may need.
