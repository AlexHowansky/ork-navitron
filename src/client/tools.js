// What the map tools (ruler, radius) share. A tool is switched on and off by
// its button, and only one is on at a time. While one is on, clicks on the
// map go to it instead of opening popups (see .map-measuring in styles.css),
// and Escape switches it off.

import L from "leaflet";
import { MAP_HEIGHT, MAP_WIDTH } from "../shared/geo.js";
import { h } from "./dom.js";
import { fromLatLng, toLatLng } from "./map.js";

export const TOOL_PANE = "tools";
const clamp = (n, max) => Math.min(Math.max(n, 0), max);

// The place under the pointer, kept on the map.
export const pointAt = (e) => {
  const [x, y] = fromLatLng(e.latlng);
  return [clamp(x, MAP_WIDTH), clamp(y, MAP_HEIGHT)];
};

export const toolDot = (at) => L.circleMarker(toLatLng(at), {
  pane: TOOL_PANE, radius: 5, className: "map-tool-dot", interactive: false,
});

// A label just above a point of the drawing.
export function toolLabel(at, text) {
  const span = h("span", {}, text);
  const marker = L.marker(toLatLng(at), {
    pane: TOOL_PANE,
    interactive: false,
    keyboard: false,
    // Leaflet stacks markers by their height on the screen; this one stays
    // above the lines wherever it is.
    zIndexOffset: 100000,
    icon: L.divIcon({ className: "map-label label-tool", html: span,
      iconSize: [0, 0] }),
  });
  return {
    marker,
    set(place, words) {
      marker.setLatLng(toLatLng(place));
      span.textContent = words;
    },
  };
}

let current = null; // the tool that is on, or null

// `panel` is shown while the tool is on. `onStart` and `onStop` set the tool
// up and clear it; `events` are the map events it listens to.
export function createTool(map, { button, panel, events, onStart, onStop }) {
  const click = (e) => {
    // The second half of a double click is not another click.
    if (e.originalEvent.detail <= 1) events.click(e);
  };
  const handlers = { ...events, click };

  const show = (on) => {
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("btn-neutral", on);
    button.classList.toggle("bg-base-100", !on);
    map.getContainer().classList.toggle("map-measuring", on);
    panel.classList.toggle("invisible", !on);
  };

  const tool = {
    start() {
      current?.stop();
      current = tool;
      show(true);
      map.closePopup();
      map.doubleClickZoom.disable();
      map.on(handlers);
      onStart();
    },
    stop() {
      current = null;
      show(false);
      map.doubleClickZoom.enable();
      map.off(handlers);
      onStop();
    },
  };

  button.addEventListener("click", () => {
    if (current === tool) tool.stop();
    else tool.start();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || current !== tool) return;
    // Escape in a dialog or another text box belongs to that.
    if (e.target.closest?.("input, dialog") && !panel.contains(e.target)) {
      return;
    }
    tool.stop();
  });
}
