// The ruler: measures the straight-line distance between two clicked points.

import L from "leaflet";
import { distance, formatMiles } from "../shared/geo.js";
import { $ } from "./dom.js";
import { toLatLng } from "./map.js";
import {
  TOOL_PANE, createTool, pointAt, toolDot, toolLabel,
} from "./tools.js";

export function initRuler(map) {
  const status = $("#ruler-status");
  const drawing = L.layerGroup();
  let start = null;
  let done = false;
  let line = null;
  let label = null;

  const reset = () => {
    drawing.clearLayers();
    start = null;
    done = false;
    label = null;
  };

  const begin = (at) => {
    reset();
    start = at;
    const ends = [toLatLng(at), toLatLng(at)];
    // The casing keeps the line readable on any ground.
    line = ["map-tool-casing", "map-tool-line map-ruler"].map((className) =>
      L.polyline(ends, { pane: TOOL_PANE, className, interactive: false })
        .addTo(drawing));
    toolDot(at).addTo(drawing);
    status.textContent = "Click the second point.";
  };

  // Stretches the line to a point, with the distance above its middle.
  const stretch = (at) => {
    for (const l of line) l.setLatLngs([toLatLng(start), toLatLng(at)]);
    const middle = [(start[0] + at[0]) / 2, (start[1] + at[1]) / 2];
    const text = formatMiles(distance(start, at));
    if (label) label.set(middle, text);
    else {
      label = toolLabel(middle, text);
      label.marker.addTo(drawing);
    }
  };

  createTool(map, {
    button: $("#ruler-toggle"),
    panel: status,
    events: {
      click(e) {
        const at = pointAt(e);
        if (!start || done) {
          begin(at);
          return;
        }
        stretch(at);
        toolDot(at).addTo(drawing);
        done = true;
        status.textContent = `${formatMiles(distance(start, at))} in a `
          + "straight line. Click to measure again.";
      },
      mousemove(e) {
        if (start && !done) stretch(pointAt(e));
      },
    },
    onStart() {
      drawing.addTo(map);
      status.textContent = "Click the first point.";
    },
    onStop() {
      reset();
      drawing.remove();
      status.textContent = "";
    },
  });
}
