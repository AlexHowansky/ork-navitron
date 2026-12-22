# Navitron

A Google Maps style web app for Golarion, the world of the Pathfinder
roleplaying game. It covers the Inner Sea region: Avistan and northern
Garund, with 42 nations and more than 700 cities, towns and villages from
PathfinderWiki.

## Features

- **Pan and zoom** around the map, with a scale bar in miles.
- **Layers** you can switch on and off: cities, borders, geographic features,
  roads, rail, and an optional satellite image.
- **Search** for cities, nations, seas, mountains and more.
- **Ruler** that measures the straight-line distance between two points.
- **Radius** tool that draws a circle of so many miles around a city or any
  other point.
- **Directions** between cities on foot, on horseback, by train or by
  airship. Travel times depend on distance, terrain, your Speed and how many
  hours you travel each day, and you can choose to avoid water or
  to go in a straight line instead of by road.
- **Day-by-day itinerary**, with every night's camp or town marked on the map.
- **Light and dark themes**, or follow the system setting.

## Getting started

You need [Bun](https://bun.sh); the project was developed with version 1.5.

```
bun install
bun run start
```

Then open <http://localhost:3000>. The first start needs an internet connection
and takes up to a minute longer, while the cities are downloaded and the map
database is built.

To get directions, open the **Directions** tab and choose two cities, or click
a city on the map and use the buttons in its popup. To travel by train, switch
on the **Rail** layer first.

## The satellite layer

The satellite image is copyrighted, so it is not included. Everything else
works without it; the Satellite switch is simply hidden.

To add it, you need the supplement `PZO9301 001 Inner Sea Poster Map`, which is
bundled with `PZO9301 Lost Omens: World Guide`. Use
[qpdf](https://qpdf.sourceforge.io) to extract the Rob McCaleb map from page 2:

```
qpdf --show-object=2209 --raw-stream-data path/to/file.pdf > data/satellite.jpg
```

Restart the server and the layer appears. To make it sharper when zoomed in,
enlarge it with an AI upscaler, then restart the server again:

```
bun run upscale
```

This needs [ImageMagick](https://imagemagick.org) 7, takes a few minutes and
runs on your own computer: apart from downloading
a 5 MB model the first time, it uses no network. The result goes into
`data/tiles/`, and the original is not changed. Run it again if you replace
the image; if the tiles are already up to date it does nothing. To upscale
again anyway, delete `data/tiles/` first. You can copy `data/tiles/` to another
of your computers, as long as `data/satellite.jpg` is the same file there. The
finest texture is the model's
guess, not real detail.

The image and its tiles are ignored by git: please don't commit or share them.
Anyone who can reach your server can download the
image, so leave it out if you host the app publicly.

## The cities

Every city, town and village comes from PathfinderWiki, and its popup links to
its article there. The first start downloads them, or you can do it yourself:

```
bun run import-cities
```

It downloads the settlement list and the coastlines of the
[PathfinderWiki mapping project](https://github.com/pf-wikis/mapping) (about
12 MB) and writes `data/geo/settlements.json`. Once the file is there, the command does nothing.
To update the list, run `bun run import-cities --force` and restart.

`data/geo/cities.json` holds 137 reference points that are never shown as they
are. They are used to line up the two maps, to work out the borders, and to
lay out the roads and rail.

- **License:** the list is by the PathfinderWiki contributors, under
  [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), not
  this project's MIT license. You may not use it commercially, and must credit
  them and share under the same terms. That is why it is not included and is
  ignored by git: please don't commit it.
- **Positions are approximate.** Their map is drawn differently from this one,
  so places are shifted to make the coasts and lakes of the two match. That is
  good to a few miles near a shore, and less certain far inland.
- **The trails and sea crossings to the smaller places are invented** by this
  map, so that directions work everywhere.

## Configuration

Every setting is optional. To change one, copy `.env.example` to `.env`, edit
it and restart the server. You can also set it for a single run, for example
`PORT=8080 bun run start`, which overrides `.env`.

| Variable    | Default | Purpose                                         |
| ----------- | ------- | ----------------------------------------------- |
| `PORT`      | `3000`  | Port the server listens on                      |
| `LOG_LEVEL` | `info`  | `debug`, `info`, `warn` or `error`              |

## Development

| Command         | What it does                                          |
| --------------- | ----------------------------------------------------- |
| `bun run dev`   | Runs the server, rebuilding the client on change      |
| `bun run start` | Runs the server with a minified client                |
| `bun run test`  | Runs the tests                                        |
| `bun run seed`  | Rebuilds the database if `data/geo/` has changed; `--force` rebuilds it anyway |
| `bun run trace` | Traces the coast and terrain from the satellite image |
| `bun run upscale` | Sharpens the satellite layer for closer zoom        |
| `bun run import-cities` | Downloads the cities from PathfinderWiki     |

The code is laid out like this:

| Path          | Contents                                               |
| ------------- | ------------------------------------------------------ |
| `src/client/` | The web page: Leaflet map, search, directions          |
| `src/server/` | HTTP server, database, routing and itineraries         |
| `src/shared/` | Code used by both                                      |
| `scripts/`    | The map tracer, upscaler and city importer             |
| `data/geo/`   | Source map data                                        |
| `tests/`      | Tests                                                  |

It is written in plain JavaScript modules, with Leaflet for the map, Tailwind
and daisyUI for styling, and SQLite for storage. `CLAUDE.md` records the
requirements and design decisions, and `PLAN.md` the plan and its history.

### Changing the map

Edit the files in `data/geo/`, then restart the server. It rebuilds
`data/golarion.sqlite` whenever a source file is newer, so that file is never
edited by hand or committed.

Don't edit `land.geojson` or `traced.json`, which are generated by
`bun run trace`. Tracing needs [ImageMagick](https://imagemagick.org) 7 (the
`magick` command) and the satellite image; you only need it if you change the
tracer.

## How travel times work

Times follow the Pathfinder travel speed table: a Speed of N feet covers N / 10
miles an hour.

| Mode    | Default Speed     | Default hours a day |
| ------- | ----------------- | ------------------- |
| Walk    | 30 feet (3 mph)   | 8                   |
| Horse   | 40 feet (4 mph)   | 8                   |
| Train   | 350 feet (35 mph) | 16                  |
| Airship | 650 feet (65 mph) | 24                  |

- Off-road, hills, forest and desert halve your speed; mountains and swamp cut
  it to a third. Roads take away half of that penalty.
- Ships sail at 4 mph around the clock.
- Airships fly in a straight line, or along the roads if you turn "Straight
  line" off. No terrain slows them.
- With "Straight line" on, walkers and riders go off-road directly to the
  destination, and take a ship where the line crosses water.
- Trains slow down on harder ground, and you ride to and from stations.

The railways are an invention of this map, and borders and distances are
approximate.

## Legal

This is an unofficial fan project. It uses trademarks and/or copyrights owned
by Paizo Inc., used under Paizo's Community Use Policy. We are expressly
prohibited from charging you to use or access this content. This project is not
published, endorsed, or specifically approved by Paizo.
