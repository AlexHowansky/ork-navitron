// Map layers: base (sea, land, lakes), cities, borders, geographic, roads,
// rail, and the optional raster underlay. Also keeps an index of features so that
// search results can fly to them and open their popups.

import L from "leaflet";
import { getJson } from "./api.js";
import { $, h, icon } from "./dom.js";
import { log } from "./log.js";
import {
  MAP_HEIGHT, MAP_WIDTH, REGION, boundsOf, coordsToLatLng, toLatLng,
} from "./map.js";

const TERRAIN_NOTES = {
  mountains: "Mountains: greater difficult terrain, a third of normal speed "
    + "off-road.",
  hills: "Hills: difficult terrain, half speed off-road.",
  forest: "Forest: difficult terrain, half speed off-road.",
  desert: "Desert: difficult terrain, half speed off-road.",
  swamp: "Swamp: greater difficult terrain, a third of normal speed "
    + "off-road.",
};
const RANK_LABEL = { capital: "Capital city", major: "Major city",
  town: "Town", village: "Village" };
const WAY_LABEL = { road: "Road", trail: "Trail", ferry: "Sea crossing",
  rail: "Railway" };

// The layer toggle (checkbox) each feature's map layer belongs to.
const layerToggle = new WeakMap();

// Features that carry a name and a place for it.
const named = (collection) => collection.features
  .filter((f) => f.properties.name && f.properties.label);

function label(text, at, kind, options = {}) {
  return L.marker(toLatLng(at), {
    pane: "labels",
    interactive: false,
    keyboard: false,
    icon: L.divIcon({
      className: `map-label ${kind}`,
      html: h("span", {}, text),
      iconSize: [0, 0],
    }),
    ...options,
  });
}

function popupBody(title, subtitle, ...rest) {
  return h("div", { class: "space-y-1 min-w-48" },
    h("h3", { class: "font-bold text-base" }, title),
    subtitle ? h("p", { class: "text-base-content/70" }, subtitle) : null,
    ...rest);
}

export async function loadLayers(map, { onCityAction }) {
  const names = ["seas", "land", "lakes", "nations", "cities", "terrain",
    "rivers", "roads", "rail"];
  const data = Object.fromEntries(await Promise.all(
    names.map(async (n) => [n, await getJson(`/api/layers/${n}`)]),
  ));
  const index = new Map();

  // Shapes only: named points (seas, and names of ranges and lakes that
  // run together with another) are shown as labels alone.
  const geo = (collection, pane, style, popup) =>
    L.geoJSON(collection, {
      pane,
      coordsToLatLng,
      style,
      filter: (feature) => feature.geometry.type !== "Point",
      onEachFeature: (feature, layer) => {
        if (popup) layer.bindPopup(() => popup(feature), { maxWidth: 320 });
        index.set(feature.properties.id, { feature, layer });
      },
    });

  // Open water is the map's own background; seas are only names on it.
  for (const f of data.seas.features) {
    index.set(f.properties.id, { feature: f, layer: null });
  }
  for (const f of [...data.lakes.features, ...data.terrain.features]) {
    if (f.geometry.type === "Point") {
      index.set(f.properties.id, { feature: f, layer: null });
    }
  }

  const base = L.layerGroup([
    geo(data.land, "land", () => ({ className: "map-land" })),
    geo(data.lakes, "lakes", () => ({ className: "map-lake" }),
      (f) => popupBody(f.properties.name, "Lake")),
  ]).addTo(map);

  const borders = L.layerGroup([
    geo(data.nations, "nations", (f) => ({
      className: `map-nation ${f.properties.colour === null
        ? "nation-wild" : `nation-c${f.properties.colour}`}`,
    }), (f) => popupBody(f.properties.name, f.properties.government,
      h("p", {}, f.properties.blurb))),
    ...data.nations.features.map((f) =>
      label(f.properties.name, f.properties.label,
        `label-nation ${f.properties.minor ? "label-minor" : ""}`)),
  ]);

  const cities = L.layerGroup([
    L.geoJSON(data.cities, {
      pane: "cities",
      coordsToLatLng,
      pointToLayer: (f, latlng) => L.circleMarker(latlng, {
        pane: "cities",
        radius: { capital: 5, village: 3 }[f.properties.kind] ?? 4,
        className: `map-city map-city-${f.properties.kind}`,
      }),
      onEachFeature: (feature, layer) => {
        const p = feature.properties;
        layer.bindPopup(() => popupBody(p.name,
          [RANK_LABEL[p.kind], p.nation].filter(Boolean).join(", "),
          h("div", { class: "flex gap-2 pt-2" },
            h("button", {
              class: "btn btn-xs",
              onclick: () => { map.closePopup(); onCityAction(p.city, "from"); },
            }, icon("location-dot"), "Directions from here"),
            h("button", {
              class: "btn btn-xs",
              onclick: () => { map.closePopup(); onCityAction(p.city, "to"); },
            }, icon("flag-checkered"), "Directions to here")),
          // Imported places credit the wiki they came from.
          p.link ? h("p", { class: "pt-1" },
            h("a", { class: "link", href: p.link, target: "_blank",
              rel: "noopener noreferrer" }, "Read more on PathfinderWiki",
            h("span", { class: "sr-only" }, " (opens in a new tab)")))
            : null));
        index.set(p.id, { feature, layer });
      },
    }),
    // Clicking a city's name is the same as clicking its dot.
    ...data.cities.features.map((f) =>
      label(f.properties.name, f.properties.label,
        `label-city label-${f.properties.kind}`,
        { pane: "cityLabels", interactive: true })
        .on("click", () => index.get(f.properties.id).layer.fire("click"))),
  ]);

  const geographic = L.layerGroup([
    geo(data.terrain, "terrain", (f) => ({
      className: `map-terrain terrain-${f.properties.kind}`,
    }), (f) => popupBody(f.properties.name, null,
      h("p", {}, TERRAIN_NOTES[f.properties.kind] ?? ""))),
    geo(data.rivers, "water", () => ({ className: "map-river" }),
      (f) => popupBody(f.properties.name, "River")),
    ...named(data.terrain).map((f) =>
      label(f.properties.name, f.properties.label, "label-terrain")),
    ...named(data.seas).map((f) =>
      label(f.properties.name, f.properties.label, "label-sea")),
    ...named(data.lakes).map((f) =>
      label(f.properties.name, f.properties.label, "label-lake")),
  ]);

  const wayPopup = (f) => popupBody(
    `${f.properties.from} – ${f.properties.to}`,
    `${WAY_LABEL[f.properties.kind] ?? "Route"}, ${f.properties.miles} miles`,
    f.properties.kind === "rail"
      ? h("p", { class: "text-xs text-base-content/70" },
        "Railways are an invention of this map.")
      : null);
  const roads = L.layerGroup([
    geo(data.roads, "roads", (f) => ({
      className: `map-${f.properties.kind}${
        f.properties.minor ? " map-way-minor" : ""}`,
    }), wayPopup),
  ]);
  const rail = L.layerGroup([
    geo(data.rail, "rail", () => ({ className: "map-rail" }), wayPopup),
  ]);

  // The toggles decide what is shown, starting from their default state in
  // the page. Each feature remembers its toggle, so that a search result on
  // a hidden layer can switch it back on.
  const groups = { cities, borders, geographic, roads, rail };
  for (const [name, group] of Object.entries(groups)) {
    const box = $(`#layer-${name}`);
    const sync = () => {
      if (box.checked) group.addTo(map);
      else group.remove();
    };
    box.addEventListener("change", sync);
    sync();
    group.eachLayer((layer) => {
      if (layer.eachLayer) layer.eachLayer((l) => layerToggle.set(l, box));
      else layerToggle.set(layer, box);
    });
  }
  await initUnderlay(map);
  log.info("Layers loaded", { features: index.size });
  return { base, index };
}

async function initUnderlay(map) {
  const row = $("#layer-underlay-row");
  let cfg;
  try {
    const res = await fetch("/api/underlay");
    if (res.status !== 200) return;
    cfg = await res.json();
  } catch {
    return;
  }
  const overlay = cfg.tiles ? tiledUnderlay(map, cfg) : imageUnderlay(cfg);
  row.classList.remove("hidden");
  const box = $("#layer-underlay");
  const sync = () => {
    if (box.checked) overlay.addTo(map);
    else overlay.remove();
  };
  box.addEventListener("change", sync);
  sync();
}

// The upscaled image, in tiles that are already cut to the map. Its levels
// count up from 0; past the closest, the tiles are stretched.
function tiledUnderlay(map, { tiles, opacity }) {
  return L.tileLayer(tiles.url, {
    pane: "underlay", opacity, tileSize: tiles.size, bounds: REGION,
    minZoom: map.getMinZoom(), maxZoom: map.getMaxZoom(),
    minNativeZoom: tiles.nativeZoom - tiles.levels + 1,
    maxNativeZoom: tiles.nativeZoom,
    zoomOffset: tiles.levels - 1 - tiles.nativeZoom,
  });
}

// The image as the user supplied it, in one piece.
function imageUnderlay(cfg) {
  const [[x0, y0], [x1, y1]] = cfg.bounds;
  const overlay = L.imageOverlay(cfg.url, boundsOf([x0, y0, x1, y1]), {
    pane: "underlay", opacity: cfg.opacity, alt: "Satellite map",
  });
  // Nothing is drawn outside the map: cut off what the image has there.
  const cut = (miles, size) => `${Math.max(0, miles / size) * 100}%`;
  overlay.on("add", () => {
    overlay.getElement().style.clipPath = `inset(${cut(-y0, y1 - y0)} `
      + `${cut(x1 - MAP_WIDTH, x1 - x0)} ${cut(y1 - MAP_HEIGHT, y1 - y0)} `
      + `${cut(-x0, x1 - x0)})`;
  });
  return overlay;
}

// Flies to a feature (by id or search result) and opens its popup.
export function focusFeature(map, index, result) {
  const entry = index.get(result.id);
  const [x0, y0, x1, y1] = result.bounds;
  // A named point that is not a city (a sea, say) is a wide place: frame it
  // from further out.
  const pointZoom = result.layer === "cities" ? 0.5 : -1;
  if (x0 === x1 && y0 === y1) map.flyTo(toLatLng([x0, y0]), pointZoom);
  else map.flyToBounds(boundsOf(result.bounds).pad(0.1), { maxZoom: 1 });
  // A feature on a layer that is switched off: switch it on to show it.
  const box = entry?.layer && layerToggle.get(entry.layer);
  if (box && !box.checked) {
    box.checked = true;
    box.dispatchEvent(new Event("change"));
  }
  if (entry?.layer) {
    map.once("moveend", () => {
      const at = result.label ? toLatLng(result.label) : undefined;
      entry.layer.openPopup(at);
    });
  }
}
