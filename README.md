# Navitron

A Google Maps style web app for the Inner Sea region of Golarion.

    bun install
    bun run start

## The satellite map

The map data in `data/geo/` was traced from a satellite-style map that is
copyrighted and not distributed with this project. The app runs without it,
but you need your own copy to see the "Satellite" layer or to trace the
map again.

It comes from the supplement `PZO9301 001 Inner Sea Poster Map`, bundled with
`PZO9301 Lost Omens: World Guide`. Use `qpdf` to extract the Rob McCaleb map
from page 2:

    qpdf --show-object=2209 --raw-stream-data path/to/file.pdf \
      > data/satellite.jpg

Restart the server and the layer appears. To trace the map again, with
ImageMagick installed:

    bun run trace
    bun run seed
