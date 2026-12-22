// Directions between cities: pickers, travel-mode selector, route drawing
// and the itinerary.

import L from "leaflet";
import { getJson } from "./api.js";
import { confirmDialog } from "./dialog.js";
import { $, h, icon } from "./dom.js";
import { log } from "./log.js";
import { SPEEDS, STRAIGHT_LINE, TRAVEL_HOURS } from "../shared/speeds.js";
import { createCityPicker } from "./citypicker.js";
import { coordsToLatLng, homePadding, toLatLng } from "./map.js";
import { showError } from "./toast.js";

const MEANS_LABEL = { walk: "Walk", horse: "Ride", ship: "Sail",
  train: "Train", airship: "Fly" };
const MEANS_ICON = { walk: "person-walking", horse: "horse", train: "train",
  ship: "ship", airship: "crow" };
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

// Where a travel day ends, in words, and the icon for it.
export function describeStop(stop) {
  switch (stop.kind) {
    case "town": return `Stay in ${stop.name}`;
    case "near": return stop.offMiles < 1 ? `Stay at ${stop.name}`
      : `Stay at ${stop.name}, ${stop.offMiles} mi off the route`;
    case "camp": return stop.pastMiles < 1 ? `Camp outside ${stop.after}`
      : `Camp ${Math.round(stop.pastMiles)} mi past ${stop.after}`;
    case "board": return `Reach ${stop.name}, ${CHANGE_TEXT[stop.change]
      ?? "change"}`;
    default: return `Arrive in ${stop.name}`;
  }
}
// The icon for where a night is spent: a camp, a town, or a large city
// (a capital or major city).
export function nightIcon(stop) {
  if (stop.kind === "camp") return "campground";
  return stop.rank === "capital" || stop.rank === "major"
    ? "hotel" : "house-chimney";
}
const STOP_ICON = { camp: "campground",
  arrive: "flag-checkered", board: "right-left" };

const dayRange = (e) => (e.firstDay === e.lastDay ? `Day ${e.firstDay}`
  : `Days ${e.firstDay}–${e.lastDay}`);

const NARROW = "w-[24rem]";
const WIDE = "w-[42rem]";

const capitalise = (s) => s[0].toUpperCase() + s.slice(1);

const round1 = (n) => Math.round(n * 10) / 10;

const countHours = (n) => `${n} hour${n === 1 ? "" : "s"}`;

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
  const picker = (key) => createCityPicker($(`#route-${key}`),
    $(`#route-${key}-list`), $(`#route-${key}-station`));
  const from = picker("from");
  const to = picker("to");
  const form = $("#directions-form");
  const result = $("#route-result");
  const panel = $("#panel");
  const modeButtons = [...document.querySelectorAll("[data-mode]")];
  let mode = "horse";
  let routeLayer = null;

  const setMode = (m) => {
    mode = m;
    // Each mode starts at its usual Speed, within its own range.
    const speed = $("#route-speed");
    const range = SPEEDS[m];
    Object.assign(speed, { min: range.min, max: range.max, step: range.step });
    speed.value = String(range.default);
    speed.dispatchEvent(new Event("input"));
    // Each mode starts at its usual day, too.
    const hours = $("#route-hours");
    const day = TRAVEL_HOURS[m];
    Object.assign(hours, { min: day.min, max: day.max });
    hours.value = String(day.default);
    hours.dispatchEvent(new Event("input"));
    // An airship never sails, so there is no water travel to avoid.
    $("#route-avoid-water-row").classList.toggle("hidden", m === "airship");
    // Trains keep to their rails; the others start out in their usual way.
    $("#route-straight-row").classList.toggle("hidden",
      !(m in STRAIGHT_LINE));
    $("#route-straight").checked = STRAIGHT_LINE[m] ?? false;
    for (const b of modeButtons) {
      const on = b.dataset.mode === m;
      b.classList.toggle("btn-neutral", on);
      b.setAttribute("aria-pressed", String(on));
    }
  };
  for (const b of modeButtons) {
    b.addEventListener("click", () => {
      if (b.dataset.mode === mode) return;
      setMode(b.dataset.mode);
      recalculate();
    });
  }
  setMode(mode);

  // Trains are offered only while the railways are shown. Hiding them during
  // a train journey goes back to the horse, the mode the app starts in.
  const railBox = $("#layer-rail");
  const syncTrain = () => {
    modeButtons.find((b) => b.dataset.mode === "train")
      .classList.toggle("hidden", !railBox.checked);
    if (!railBox.checked && mode === "train") {
      setMode("horse");
      recalculate();
    }
  };
  railBox.addEventListener("change", syncTrain);
  syncTrain();

  const speedInput = $("#route-speed");
  const speedValue = $("#route-speed-value");
  const showSpeed = () => {
    const ft = Number(speedInput.value);
    speedValue.textContent = `${ft} feet (${ft / 10} mph)`;
  };
  speedInput.addEventListener("input", showSpeed);
  speedInput.addEventListener("change", () => {
    recalculate();
  });
  showSpeed();

  const hoursInput = $("#route-hours");
  const hoursValue = $("#route-hours-value");
  const showHours = () => {
    const n = Number(hoursInput.value);
    hoursValue.textContent = countHours(n);
  };
  hoursInput.addEventListener("input", showHours);
  // A new length of day works the route out again.
  hoursInput.addEventListener("change", () => {
    recalculate();
  });
  showHours();

  getJson("/api/cities").then((data) => {
    from.setCities(data.cities);
    to.setCities(data.cities);
  }).catch((err) => showError(err.message));

  $("#route-swap").addEventListener("click", () => {
    [from.value, to.value] = [to.value, from.value];
    recalculate();
  });

  const clear = () => {
    routeLayer?.remove();
    routeLayer = null;
    result.replaceChildren();
    result.classList.add("hidden");
    panel.classList.replace(WIDE, NARROW);
  };

  // A marker for every place a night is spent: camps in the wild and stays
  // in towns and cities. Nights in the same place share one marker.
  const NIGHT_KINDS = new Set(["camp", "town", "near"]);
  const nightMarkers = (route) => {
    const places = new Map();
    for (const e of route.itinerary) {
      if (e.type !== "travel" || !NIGHT_KINDS.has(e.stop.kind)) continue;
      const key = e.stop.id ?? e.stop.at.join(",");
      if (!places.has(key)) places.set(key, { stop: e.stop, nights: [] });
      places.get(key).nights.push(e.lastDay);
    }
    return [...places.values()].map(({ stop, nights }) => {
      const when = `${nights.length > 1 ? "Nights" : "Night"} `
        + nights.join(", ");
      const says = describeStop(stop);
      const text = `${when}: ${says[0].toLowerCase()}${says.slice(1)}`;
      const camp = stop.kind === "camp";
      return L.marker(toLatLng(stop.at), {
        pane: "route",
        title: text,
        icon: L.divIcon({
          className: `map-night ${camp ? "map-night-camp" : "map-night-stay"}`,
          html: h("span", { "aria-label": text, role: "img" },
            icon(nightIcon(stop))),
          iconSize: camp ? [18, 18] : [20, 20],
        }),
      }).bindPopup(() => h("div", { class: "space-y-1" },
        h("h3", { class: "font-bold" }, when),
        h("p", {}, describeStop(stop))));
    });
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
    routeLayer = L.featureGroup([...parts, ...ends, ...nightMarkers(route)])
      .addTo(map);
    map.flyToBounds(routeLayer.getBounds().pad(0.15),
      { duration: 0.6, ...homePadding() });
  };

  const render = (route) => {
    entries = route.itinerary;
    page = 0;
    const wide = entries.length > 6;
    columns = wide ? 2 : 1;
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
            + (route.straight ? ", in a straight line" : "")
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
      ...(terrain.length
        ? [h("div", { class: "flex flex-wrap gap-1" }, terrain)] : []),
      pager,
      list,
      h("p", { class: "text-xs text-base-content/60" }, route.mode === "airship"
        ? `Flying ${route.straight ? "in a straight line" : "along roads and sea lanes"} `
          + `at ${route.speed / 10} mph, `
          + `${countHours(route.travelHours)} a day.`
        : `${{ walk: `Walking at ${route.speed / 10} mph`,
          horse: `Riding at ${route.speed / 10} mph`,
          train: `Trains at up to ${route.speed / 10} mph, riding to stations `
            + "at 4 mph" }[route.mode]}, `
        + `${countHours(route.travelHours)} a day; ships sail around the clock. `
        + "A day ends "
        + "in a town reached near its end, at a settlement close by, or "
        + "else at a camp."),
    );
    result.classList.remove("hidden");
    fitPages();
  };

  // The day-by-day list, a page at a time: as many days as fit on the
  // screen, so the panel never needs a scrollbar.
  const list = h("ol", { "aria-label": "Day by day" });
  const pager = h("div", { class: "flex items-center justify-between gap-2" });
  let entries = [];
  let pageSize = 0;
  let page = 0;
  let columns = 1;

  const row = (e) => {
    const voyage = e.type === "voyage";
    return h("li", { class: "flex gap-2 rounded-box bg-base-200 p-2" },
      h("span", { class: "flex size-7 shrink-0 items-center justify-center "
        + "rounded-full bg-base-300 text-xs" },
      icon(voyage ? MEANS_ICON[e.means]
        : NIGHT_KINDS.has(e.stop.kind) ? nightIcon(e.stop)
          : STOP_ICON[e.stop.kind] ?? "route")),
      h("div", { class: "min-w-0 text-xs" },
        h("p", {},
          h("span", { class: "font-semibold" }, dayRange(e)),
          ` · ${voyage ? e.meansLabel : MEANS_LABEL[e.means]} `
          + `${Math.round(e.miles)} mi · ${formatHours(e.hours)}`),
        h("p", { class: voyage ? "break-words" : "truncate" }, voyage
          ? `${capitalise(e.from)} to ${e.to}${e.via.length
            ? ` via ${e.via.join(", ")}` : ""}`
          : describeStop(e.stop))));
  };

  const showPage = () => {
    const pages = Math.max(1, Math.ceil(entries.length / pageSize));
    page = Math.min(page, pages - 1);
    const first = page * pageSize;
    const shown = entries.slice(first, first + pageSize);
    // grid-cols-* tracks are minmax(0, 1fr), so a long row wraps inside the
    // panel instead of pushing past it.
    list.className = `grid gap-1 ${columns === 2 ? "grid-cols-2" : "grid-cols-1"}`;
    list.replaceChildren(...shown.map(row));
    if (pages === 1) {
      pager.replaceChildren(h("h3", { class: "text-sm font-semibold" },
        "Day by day"));
      return;
    }
    const range = `${dayRange({ firstDay: shown[0].firstDay,
      lastDay: shown.at(-1).lastDay })} of ${entries.at(-1).lastDay}`;
    pager.replaceChildren(
      h("h3", { class: "text-sm font-semibold" }, `Day by day: ${range}`),
      h("div", { class: "join" },
        h("button", { type: "button", class: "btn btn-xs join-item",
          disabled: page === 0, "aria-label": "Earlier days",
          onclick: () => { page--; showPage(); } }, icon("chevron-left")),
        h("button", { type: "button", class: "btn btn-xs join-item",
          disabled: page === pages - 1, "aria-label": "Later days",
          onclick: () => { page++; showPage(); } }, icon("chevron-right"))));
  };

  // Shrinks the page until the panel fits inside the window.
  const fitPages = () => {
    if (result.classList.contains("hidden")) return;
    // Whole rows only, so the grid never ends with a gap.
    pageSize = Math.ceil(entries.length / columns) * columns;
    showPage();
    // The panel's height is capped, so measure what is inside it.
    const body = panel.firstElementChild;
    const limit = window.innerHeight - 12;
    while (pageSize > columns && body.getBoundingClientRect().bottom > limit) {
      pageSize -= columns;
      showPage();
    }
  };
  window.addEventListener("resize", () => fitPages());

  // Works out the route for what the form shows now. Only the latest
  // request is shown, however the answers arrive.
  let latest = 0;
  async function calculate() {
    const ticket = ++latest;
    const submit = $("#route-submit");
    submit.disabled = true;
    try {
      const params = new URLSearchParams({ from: from.value, to: to.value,
        mode, avoidWater: $("#route-avoid-water").checked ? "1" : "0",
        straight: $("#route-straight").checked ? "1" : "0",
        hours: hoursInput.value, speed: speedInput.value });
      const route = await getJson(`/api/route?${params}`);
      if (ticket !== latest) return;
      log.debug("Route", route);
      render(route);
      draw(route);
    } catch (err) {
      if (ticket !== latest) return;
      // A route for the old choices would mislead: take it away.
      clear();
      showError(err.message);
    } finally {
      if (ticket === latest) submit.disabled = false;
    }
  }

  // Any change to the choices works the route out again, once there is a
  // start and a different destination.
  function recalculate() {
    if (from.value && to.value && from.value !== to.value) calculate();
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!from.value || !to.value) {
      showError("Choose where to start and where to go.");
      return;
    }
    if (from.value === to.value) {
      showError("The start and the destination are the same place.");
      return;
    }
    calculate();
  });

  from.onChange(recalculate);
  to.onChange(recalculate);
  $("#route-avoid-water").addEventListener("change", recalculate);
  $("#route-straight").addEventListener("change", recalculate);

  // Called from city popups.
  return (cityId, end) => {
    selectTab("directions");
    const [target, other] = end === "from" ? [from, to] : [to, from];
    // A city already at the other end: the two ends trade places, so they
    // are never the same.
    if (other.value === cityId) other.value = target.value;
    target.value = cityId;
    recalculate();
  };
}
