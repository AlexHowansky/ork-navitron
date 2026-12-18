// A city picker: a text box that filters an alphabetical list of cities.
// It stands in for a <select> because a browser draws <option>s itself and
// cannot show an icon in them; rail stations carry a train icon here.
//
// Keyboard: type to filter, Up and Down move through the list, Enter
// chooses, Escape closes and keeps the city chosen before.

import { h, icon } from "./dom.js";

export function createCityPicker(input, list, stationMark) {
  let cities = [];
  let chosen = null; // the chosen city, or null
  let shown = []; // cities in the open list, in order
  let active = -1;
  let open = false;
  const listeners = [];

  const showChosen = () => {
    input.value = chosen?.name ?? "";
    stationMark.classList.toggle("hidden", !chosen?.station);
  };

  const matches = (query) => {
    const q = query.trim().toLowerCase();
    // Cities are kept in alphabetical order, filtered or not.
    return q ? cities.filter((c) => c.name.toLowerCase().includes(q))
      : cities;
  };

  const optionId = (c) => `${list.id}-${c.id}`;

  const render = () => {
    const rows = shown.map((c, i) => h("li", {
      role: "option",
      id: optionId(c),
      "aria-selected": String(c.id === chosen?.id),
    },
    h("button", {
      type: "button",
      tabindex: "-1",
      class: "flex w-full cursor-pointer items-center gap-2 rounded-field "
        + `px-3 py-1.5 text-sm hover:bg-base-200 ${
          i === active ? "bg-base-200" : ""}`,
      // Keep the focus in the text box while choosing.
      onmousedown: (e) => e.preventDefault(),
      onclick: () => choose(c),
    },
    h("span", { class: "flex-1 text-left" }, c.name),
    c.station
      ? h("span", { class: "text-base-content/60", title: "Rail station" },
        icon("train"), h("span", { class: "sr-only" }, "rail station"))
      : null)));
    if (!shown.length) {
      rows.push(h("li", { class: "px-3 py-2 text-sm text-base-content/60" },
        "No city by that name."));
    }
    list.replaceChildren(...rows);
    const current = shown[active];
    input.setAttribute("aria-activedescendant",
      current ? optionId(current) : "");
    if (current) {
      document.getElementById(optionId(current))
        ?.scrollIntoView({ block: "nearest" });
    }
  };

  const openList = (query = "") => {
    shown = matches(query);
    active = Math.max(0, shown.findIndex((c) => c.id === chosen?.id));
    if (query) active = shown.length ? 0 : -1;
    open = true;
    list.classList.remove("hidden");
    input.setAttribute("aria-expanded", "true");
    render();
  };

  const closeList = () => {
    open = false;
    list.classList.add("hidden");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-activedescendant", "");
  };

  const choose = (c) => {
    const changed = c?.id !== chosen?.id;
    chosen = c;
    showChosen();
    closeList();
    if (changed) for (const fn of listeners) fn(chosen?.id ?? "");
  };

  input.addEventListener("focus", () => input.select());
  input.addEventListener("click", () => { if (!open) openList(); });
  input.addEventListener("input", () => {
    stationMark.classList.add("hidden");
    openList(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { openList(); return; }
      if (!shown.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      active = (active + step + shown.length) % shown.length;
      render();
    } else if (e.key === "Enter" && open) {
      // Choosing a city must not submit the form.
      e.preventDefault();
      if (shown[active]) choose(shown[active]);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      closeList();
      showChosen();
    }
  });
  input.addEventListener("blur", () => {
    // Leaving with an exact name typed chooses it; otherwise the earlier
    // choice stands.
    const typed = input.value.trim().toLowerCase();
    const exact = cities.find((c) => c.name.toLowerCase() === typed);
    if (open) closeList();
    if (exact && exact.id !== chosen?.id) choose(exact);
    else showChosen();
  });

  return {
    setCities(list) {
      cities = [...list].sort((a, b) => a.name.localeCompare(b.name));
      if (chosen) chosen = cities.find((c) => c.id === chosen.id) ?? null;
      showChosen();
    },
    get value() { return chosen?.id ?? ""; },
    set value(id) {
      chosen = cities.find((c) => c.id === id) ?? null;
      showChosen();
    },
    onChange(fn) { listeners.push(fn); },
  };
}
