// The radius tool: the first click drops the centre of a circle, on the city
// if one is clicked, and the second sets its radius. The radius can be typed
// into the tool's panel instead, for an exact number of miles.

import L from "leaflet";
import { distance } from "../shared/geo.js";
import { $ } from "./dom.js";
import { boundsOf, homePadding, toLatLng } from "./map.js";
import {
  TOOL_PANE, createTool, pointAt, toolDot, toolLabel,
} from "./tools.js";

// How near a city's dot a click must be to mean the city, in pixels.
const SNAP = 12;
// A typed circle of a smaller radius than this on the screen is zoomed in on.
const MIN_PIXELS = 10;

// `getIndex` gives the map's features by id (see layers.js).
export function initRadius(map, getIndex) {
  const input = $("#radius-miles");
  const status = $("#radius-status");
  const drawing = L.layerGroup();
  let centre = null; // { at, name }, name being null away from cities
  let done = false; // whether the radius is set
  let radius = 0;
  let circles = [];
  let label = null;
  let timer;

  // The city whose dot or name was clicked, if cities are shown.
  const cityAt = (e) => {
    const cities = [...getIndex().values()].filter(({ feature, layer }) =>
      feature.properties.city && map.hasLayer(layer)
      // Villages are hidden until the map is zoomed in.
      && (feature.properties.kind !== "village"
        || map.getContainer().dataset.zoomBand === "close"));
    let best = null;
    let nearest = SNAP;
    for (const { feature, layer } of cities) {
      const d = map.latLngToContainerPoint(layer.getLatLng())
        .distanceTo(e.containerPoint);
      if (d <= nearest) [best, nearest] = [feature, d];
    }
    if (best) return best;
    const { clientX: x, clientY: y } = e.originalEvent;
    const name = [...map.getContainer()
      .querySelectorAll(".label-city > span")].find((el) => {
      const r = el.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    })?.textContent;
    return cities.find(({ feature }) => feature.properties.name === name)
      ?.feature;
  };

  const limit = (n) =>
    Math.min(Math.max(n, Number(input.min)), Number(input.max));

  const showStatus = () => {
    // Until a radius is set, an empty box is not a mistake.
    const valid = !done || (input.validity.valid && input.value !== "");
    input.setAttribute("aria-invalid", String(!valid));
    input.parentElement.classList.toggle("input-error", !valid);
    if (!valid) {
      status.textContent = `Enter a radius from ${input.min} to `
        + `${Number(input.max).toLocaleString("en")} miles.`;
    } else if (!centre) {
      status.textContent = "Click the centre: a city or any other point.";
    } else if (!done) {
      status.textContent = `around ${centre.name ?? "this point"}. Click to `
        + "set the radius, or type it.";
    } else {
      status.textContent = `around ${centre.name ?? "this point"}. Click to `
        + "draw another circle.";
    }
    return valid;
  };

  const reset = () => {
    clearTimeout(timer);
    drawing.clearLayers();
    centre = null;
    done = false;
    circles = [];
    label = null;
    input.value = "";
    input.disabled = true;
  };

  const begin = (at, name) => {
    reset();
    centre = { at, name };
    toolDot(at).addTo(drawing);
    input.disabled = false;
  };

  const draw = (miles) => {
    radius = miles;
    const { at } = centre;
    if (!label) {
      // The casing keeps the circle readable on any ground.
      circles = ["map-tool-casing", "map-tool-line map-radius"].map(
        (className) => L.circle(toLatLng(at), { pane: TOOL_PANE, radius,
          className, interactive: false }).addTo(drawing),
      );
      label = toolLabel(at, "");
      label.marker.addTo(drawing);
    }
    for (const c of circles) c.setRadius(radius);
    label.set([at[0], at[1] - radius],
      `${radius.toLocaleString("en")} mile${radius === 1 ? "" : "s"}`);
  };

  // Ready to type the radius, but without calling up a phone's keyboard.
  const selectInput = () => {
    if (window.matchMedia("(pointer: fine)").matches) input.select();
  };

  // Stretches the circle to a point.
  const stretch = (at) => {
    const miles = limit(distance(centre.at, at));
    // As precise as the ruler: tenths of a mile only for short distances.
    draw(miles < 9.95 ? Math.round(miles * 10) / 10 : Math.round(miles));
    input.value = String(radius);
    if (document.activeElement === input) input.select();
  };

  // Brings a typed circle into view when it is cut off or too small to see.
  const frame = () => {
    const [x, y] = centre.at;
    const bounds = boundsOf([x - radius, y - radius, x + radius, y + radius]);
    if (map.getBounds().contains(bounds)
      && radius * 2 ** map.getZoom() >= MIN_PIXELS) return;
    map.flyToBounds(bounds.pad(0.15), { duration: 0.6, ...homePadding() });
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    // A typed radius stands: the circle no longer follows the pointer.
    done = true;
    if (!showStatus()) return;
    draw(input.valueAsNumber);
    // Wait for the typing to end before moving the map.
    timer = setTimeout(frame, 500);
  });

  createTool(map, {
    button: $("#radius-toggle"),
    panel: $("#radius-panel"),
    events: {
      click(e) {
        if (centre && !done) {
          stretch(pointAt(e));
          done = true;
        } else {
          const city = cityAt(e);
          begin(city ? city.geometry.coordinates : pointAt(e),
            city?.properties.name ?? null);
        }
        showStatus();
        selectInput();
      },
      mousemove(e) {
        if (centre && !done) stretch(pointAt(e));
      },
    },
    onStart() {
      drawing.addTo(map);
      showStatus();
    },
    onStop() {
      reset();
      drawing.remove();
      status.textContent = "";
    },
  });
}
