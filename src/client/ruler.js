// The ruler: measures the straight-line distance between two clicked points.
// While it is on, clicks on the map place its ends instead of opening popups
// (see .map-measuring in styles.css).

import L from "leaflet";
import {
  MAP_HEIGHT, MAP_WIDTH, distance, formatMiles,
} from "../shared/geo.js";
import { $, h } from "./dom.js";
import { fromLatLng, toLatLng } from "./map.js";

const PANE = "ruler";
const clamp = (n, max) => Math.min(Math.max(n, 0), max);

// The place under the pointer, kept on the map.
const pointAt = (e) => {
  const [x, y] = fromLatLng(e.latlng);
  return [clamp(x, MAP_WIDTH), clamp(y, MAP_HEIGHT)];
};

export function initRuler(map) {
  const button = $("#ruler-toggle");
  const status = $("#ruler-status");
  const drawing = L.layerGroup();
  let on = false;
  let start = null;
  let done = false;
  let line = null;
  let text = null;
  let label = null;

  const dot = (at) => L.circleMarker(toLatLng(at), {
    pane: PANE, radius: 5, className: "map-ruler-end", interactive: false,
  }).addTo(drawing);

  const reset = () => {
    drawing.clearLayers();
    start = null;
    done = false;
  };

  const begin = (at) => {
    reset();
    start = at;
    const ends = [toLatLng(at), toLatLng(at)];
    // The casing keeps the line readable on any ground.
    line = ["map-ruler-casing", "map-ruler"].map((className) =>
      L.polyline(ends, { pane: PANE, className, interactive: false })
        .addTo(drawing));
    dot(at);
    text = h("span", {});
    label = null;
    status.textContent = "Click the second point.";
  };

  // Stretches the line to a point, with the distance above its middle.
  const stretch = (at) => {
    for (const l of line) l.setLatLngs([toLatLng(start), toLatLng(at)]);
    const middle = toLatLng([(start[0] + at[0]) / 2, (start[1] + at[1]) / 2]);
    text.textContent = formatMiles(distance(start, at));
    if (label) label.setLatLng(middle);
    else {
      label = L.marker(middle, {
        pane: PANE,
        interactive: false,
        keyboard: false,
        // Leaflet stacks markers by their height on the screen; this one stays
        // above the line wherever it is.
        zIndexOffset: 100000,
        icon: L.divIcon({ className: "map-label label-ruler", html: text,
          iconSize: [0, 0] }),
      }).addTo(drawing);
    }
  };

  const onClick = (e) => {
    // The second half of a double click is not another point.
    if (e.originalEvent.detail > 1) return;
    const at = pointAt(e);
    if (!start || done) {
      begin(at);
      return;
    }
    stretch(at);
    dot(at);
    done = true;
    status.textContent = `${formatMiles(distance(start, at))} in a straight `
      + "line. Click to measure again.";
  };
  const onMove = (e) => {
    if (start && !done) stretch(pointAt(e));
  };

  const setOn = (value) => {
    if (value === on) return;
    on = value;
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("btn-neutral", on);
    button.classList.toggle("bg-base-100", !on);
    map.getContainer().classList.toggle("map-measuring", on);
    status.classList.toggle("invisible", !on);
    reset();
    if (on) {
      map.closePopup();
      map.doubleClickZoom.disable();
      drawing.addTo(map);
      map.on({ click: onClick, mousemove: onMove });
      status.textContent = "Click the first point.";
    } else {
      map.doubleClickZoom.enable();
      drawing.remove();
      map.off({ click: onClick, mousemove: onMove });
      status.textContent = "";
    }
  };

  button.addEventListener("click", () => setOn(!on));
  document.addEventListener("keydown", (e) => {
    // Escape in a text box or a dialog belongs to that.
    if (e.key !== "Escape" || e.target.closest?.("input, dialog")) return;
    setOn(false);
  });
}
