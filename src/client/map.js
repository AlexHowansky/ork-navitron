// Leaflet map on a flat plane: 1 map unit = 1 mile. Data uses [x, y] with
// y growing southward; Leaflet's CRS.Simple has lat growing northward, so
// y is negated on the way in and out.

import L from "leaflet";
import { $ } from "./dom.js";

export { MAP_HEIGHT, MAP_WIDTH } from "../shared/geo.js";
import { MAP_HEIGHT, MAP_WIDTH } from "../shared/geo.js";

export const toLatLng = ([x, y]) => L.latLng(-y, x);
export const fromLatLng = (ll) => [ll.lng, -ll.lat];
export const coordsToLatLng = (c) => L.latLng(-c[1], c[0]);

export const REGION = L.latLngBounds(toLatLng([0, MAP_HEIGHT]),
  toLatLng([MAP_WIDTH, 0]));
const MIN_ZOOM = -3;
const MAX_ZOOM = 4;
// The Inner Sea itself, framed when the map opens.
const HOME = L.latLngBounds(toLatLng([350, 3100]), toLatLng([2400, 150]));

// Bounds of [minX, minY, maxX, maxY].
export const boundsOf = ([x0, y0, x1, y1]) =>
  L.latLngBounds(toLatLng([x0, y1]), toLatLng([x1, y0]));

const PANES = {
  // Lakes sit under the satellite image, which paints its own.
  land: 300, lakes: 310, underlay: 320, terrain: 340, nations: 360,
  water: 380, roads: 400, rail: 410, route: 440,
  // City names can be clicked, so they lie under the dots, which come first.
  cityLabels: 450, cities: 460, labels: 480, tools: 490,
};

function zoomBand(zoom) {
  if (zoom < -1.5) return "far";
  if (zoom < -0.25) return "mid";
  if (zoom < 0.25) return "near";
  return "close";
}

export function createMap() {
  const el = $("#map");
  const map = L.map(el, {
    crs: L.CRS.Simple,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    zoomSnap: 0.25,
    zoomDelta: 0.5,
    wheelPxPerZoomLevel: 120,
    zoomControl: false,
    attributionControl: false,
    maxBounds: REGION.pad(0.15),
    maxBoundsViscosity: 0.8,
    keyboard: true,
  });
  for (const [name, z] of Object.entries(PANES)) {
    const pane = map.createPane(name);
    pane.style.zIndex = String(z);
    if (name === "labels" || name === "tools") {
      pane.style.pointerEvents = "none";
    }
  }
  map.fitBounds(HOME, homePadding());
  const syncBand = () => { el.dataset.zoomBand = zoomBand(map.getZoom()); };
  map.on("zoomend", syncBand);
  syncBand();
  return map;
}

// Keeps the framed area clear of the floating search panel.
export function homePadding() {
  const panel = document.getElementById("panel");
  const left = panel && window.innerWidth > 900 ? panel.offsetWidth + 24 : 0;
  return { paddingTopLeft: [left, 0], paddingBottomRight: [70, 0] };
}

export function fitRegion(map) {
  map.flyToBounds(HOME, { duration: 0.6, ...homePadding() });
}

// Zoom buttons, scale bar in miles and cursor coordinates.
export function initMapControls(map) {
  $("#zoom-in").addEventListener("click", () => map.zoomIn());
  $("#zoom-out").addEventListener("click", () => map.zoomOut());
  $("#zoom-fit").addEventListener("click", () => fitRegion(map));

  const bar = $("#scale-bar");
  const label = $("#scale-label");
  const nice = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
  const updateScale = () => {
    const pxPerMile = 2 ** map.getZoom();
    const maxMiles = 120 / pxPerMile;
    const miles = nice.filter((n) => n <= maxMiles).pop() ?? nice[0];
    bar.style.width = `${Math.round(miles * pxPerMile)}px`;
    label.textContent = `${miles} mi`;
  };
  map.on("zoomend", updateScale);
  updateScale();

  const coords = $("#coords");
  map.on("mousemove", (e) => {
    const [x, y] = fromLatLng(e.latlng);
    coords.textContent = `${Math.round(x)} mi E, ${Math.round(y)} mi S`;
  });
  map.on("mouseout", () => { coords.textContent = ""; });
}
