// Directions between cities: pickers, travel-mode selector, route drawing
// and the itinerary.

import L from "leaflet";
import { getJson } from "./api.js";
import { confirmDialog } from "./dialog.js";
import { $, h, icon } from "./dom.js";
import { log } from "./log.js";
import { coordsToLatLng, homePadding, toLatLng } from "./map.js";
import { showError } from "./toast.js";

const MEANS_ICON = { walk: "person-walking", horse: "horse", train: "train",
  ship: "ship" };
const TERRAIN_LABEL = { plains: "Open land", hills: "Hills", forest: "Forest",
  desert: "Desert", swamp: "Swamp", mountains: "Mountains", sea: "Sea" };
// What a change of travel at a stop means, in words.
const CHANGE_TEXT = { ship: "take ship", train: "board the train",
  horse: "ride on", walk: "walk on" };

// "Almas", "Almas and Cassomir", "Ostenso (take ship), Absalom and Oppara".
export function describeStops(stops) {
  const names = stops.map((s) => (s.change && CHANGE_TEXT[s.change]
    ? `${s.name} (${CHANGE_TEXT[s.change]})` : s.name));
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const RANK_ORDER = { capital: 0, major: 1, town: 2 };
const NARROW = "w-[24rem]";
const WIDE = "w-[42rem]";

const round1 = (n) => Math.round(n * 10) / 10;

export function formatHours(hours) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours >= 100) return `${Math.round(hours)} h`;
  const whole = Math.floor(hours);
  const mins = Math.round((hours - whole) * 60);
  return mins ? `${whole} h ${mins} min` : `${whole} h`;
}

export function formatDays(days) {
  if (days < 1) return "Under a day";
  const d = round1(days);
  return `${d} day${d === 1 ? "" : "s"}`;
}

export function initDirections(map, { selectTab }) {
  const from = $("#route-from");
  const to = $("#route-to");
  const form = $("#directions-form");
  const result = $("#route-result");
  const panel = $("#panel");
  const modeButtons = [...document.querySelectorAll("[data-mode]")];
  let mode = "horse";
  let routeLayer = null;
  let cities = [];

  const setMode = (m) => {
    mode = m;
    for (const b of modeButtons) {
      const on = b.dataset.mode === m;
      b.classList.toggle("btn-neutral", on);
      b.setAttribute("aria-pressed", String(on));
    }
  };
  for (const b of modeButtons) {
    b.addEventListener("click", () => setMode(b.dataset.mode));
  }
  setMode(mode);

  getJson("/api/cities").then((data) => {
    cities = data.cities;
    const sorted = [...cities].sort((a, b) =>
      (RANK_ORDER[a.rank] - RANK_ORDER[b.rank]) || a.name.localeCompare(b.name));
    for (const select of [from, to]) {
      const groups = {
        capital: h("optgroup", { label: "Capitals" }),
        major: h("optgroup", { label: "Major cities" }),
        town: h("optgroup", { label: "Towns" }),
      };
      for (const c of sorted) {
        groups[c.rank]?.append(h("option", { value: c.id },
          c.station ? `${c.name} (rail station)` : c.name));
      }
      select.append(...Object.values(groups));
    }
  }).catch((err) => showError(err.message));

  $("#route-swap").addEventListener("click", () => {
    [from.value, to.value] = [to.value, from.value];
  });

  const clear = () => {
    routeLayer?.remove();
    routeLayer = null;
    result.replaceChildren();
    result.classList.add("hidden");
    panel.classList.replace(WIDE, NARROW);
  };

  const draw = (route) => {
    routeLayer?.remove();
    const parts = route.legs.map((leg) => L.polyline(
      leg.geometry.map(coordsToLatLng),
      { pane: "route", className: `map-route map-route-${leg.means}`,
        interactive: false },
    ));
    const ends = [route.from, route.to].map((p) => L.circleMarker(
      toLatLng(p.at),
      { pane: "route", radius: 7, className: "map-route-end",
        interactive: false },
    ));
    routeLayer = L.featureGroup([...parts, ...ends]).addTo(map);
    map.flyToBounds(routeLayer.getBounds().pad(0.15),
      { duration: 0.6, ...homePadding() });
  };

  const render = (route) => {
    const wide = route.steps.length > 4;
    panel.classList.replace(wide ? NARROW : WIDE, wide ? WIDE : NARROW);
    const terrain = Object.entries(route.terrain)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => h("span", { class: "badge badge-sm badge-ghost" },
        `${TERRAIN_LABEL[k] ?? k} ${Math.round(v)} mi`));
    result.replaceChildren(
      h("div", { class: "flex items-start justify-between gap-3" },
        h("div", {},
          h("p", { class: "text-sm text-base-content/70" },
            `${route.modeLabel}: ${route.from.name} to ${route.to.name}`
            + (route.avoidWater ? ", over land" : "")),
          route.stops?.length
            ? h("p", { class: "text-sm" }, "Via ",
              h("span", { class: "font-semibold" }, describeStops(route.stops)))
            : null,
          h("p", { class: "text-2xl font-bold" }, formatDays(route.days)),
          h("p", { class: "text-sm" },
            `${Math.round(route.miles)} miles, ${formatHours(route.hours)} `
            + "on the move")),
        h("button", { type: "button", class: "btn btn-sm btn-ghost",
          onclick: async () => {
            const ok = await confirmDialog({
              title: "Clear this route?",
              message: `The route from ${route.from.name} to `
                + `${route.to.name} and its itinerary will be removed from `
                + "the map.",
              action: "Clear route",
            });
            if (ok) clear();
          } }, icon("xmark"), "Clear route")),
      h("div", { class: "flex flex-wrap gap-1" }, terrain),
      h("ol", { class: `grid gap-2 ${wide ? "grid-cols-2" : "grid-cols-1"}`,
        "aria-label": "Itinerary" },
      route.steps.map((s, i) => h("li", {
        class: "flex gap-3 rounded-box bg-base-200 p-2" },
      h("span", { class: "flex size-8 shrink-0 items-center justify-center "
        + "rounded-full bg-base-300" }, icon(MEANS_ICON[s.means] ?? "route")),
      h("div", { class: "min-w-0 text-sm" },
        h("p", { class: "font-semibold" },
          `${i + 1}. ${s.meansLabel} ${s.from} to ${s.to}`),
        s.via.length
          ? h("p", { class: "text-xs text-base-content/70" },
            `via ${s.via.join(", ")}`)
          : null,
        h("p", { class: "text-xs" },
          `${Math.round(s.miles)} mi · ${formatHours(s.hours)} · `
          + `${formatDays(s.days).toLowerCase()}`))))),
      h("p", { class: "text-xs text-base-content/60" },
        "Estimates assume 8 hours of walking or riding a day, ships sailing "
        + "around the clock and trains running 16 hours a day."),
    );
    result.classList.remove("hidden");
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!from.value || !to.value) {
      showError("Choose where to start and where to go.");
      return;
    }
    if (from.value === to.value) {
      showError("The start and the destination are the same place.");
      return;
    }
    const submit = $("#route-submit");
    submit.disabled = true;
    try {
      const params = new URLSearchParams({ from: from.value, to: to.value,
        mode, avoidWater: $("#route-avoid-water").checked ? "1" : "0" });
      const route = await getJson(`/api/route?${params}`);
      log.debug("Route", route);
      render(route);
      draw(route);
    } catch (err) {
      showError(err.message);
    } finally {
      submit.disabled = false;
    }
  });

  // Called from city popups.
  return (cityId, end) => {
    selectTab("directions");
    (end === "from" ? from : to).value = cityId;
  };
}
