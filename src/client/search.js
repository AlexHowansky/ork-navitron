// Place search with live results. Arrow keys move through the results,
// Enter picks one.

import { getJson } from "./api.js";
import { $, h, icon } from "./dom.js";
import { focusFeature } from "./layers.js";
import { showError } from "./toast.js";

const LAYER_ICON = {
  nations: "flag", cities: "city", seas: "water", lakes: "water",
  terrain: "mountain", rivers: "water",
};
const KIND_LABEL = {
  nation: "Nation", capital: "Capital", major: "City", town: "Town",
  sea: "Sea", lake: "Lake", river: "River", mountains: "Mountains",
  hills: "Hills", forest: "Forest", desert: "Desert", swamp: "Swamp",
};

export function initSearch(map, index) {
  const input = $("#search-input");
  const list = $("#search-results");
  const status = $("#search-status");
  let results = [];
  let active = -1;
  let timer;
  let controller;

  const pick = (r) => {
    focusFeature(map, index, r);
  };

  const render = () => {
    list.replaceChildren(...results.map((r, i) =>
      h("li", { role: "option", id: `search-opt-${i}`,
        "aria-selected": String(i === active) },
      h("button", {
        type: "button",
        class: `flex w-full items-center gap-3 ${i === active ? "bg-base-200" : ""}`,
        tabindex: "-1",
        onclick: () => pick(r),
      },
      icon(LAYER_ICON[r.layer] ?? "location-dot", "w-4 text-base-content/60"),
      h("span", { class: "flex-1 text-left" }, r.name),
      h("span", { class: "text-xs text-base-content/60" },
        [KIND_LABEL[r.kind] ?? r.kind, r.detail].filter(Boolean)
          .join(" · "))))));
    input.setAttribute("aria-activedescendant",
      active >= 0 ? `search-opt-${active}` : "");
    input.setAttribute("aria-expanded", String(results.length > 0));
  };

  const run = async (q) => {
    controller?.abort();
    if (!q.trim()) {
      results = [];
      status.textContent = "";
      render();
      return;
    }
    controller = new AbortController();
    try {
      const data = await getJson(`/api/search?q=${encodeURIComponent(q)}`,
        { signal: controller.signal });
      results = data.results;
      active = results.length ? 0 : -1;
      status.textContent = results.length
        ? `${results.length} place${results.length === 1 ? "" : "s"} found`
        : "No places match that name.";
      render();
    } catch (err) {
      if (err.name !== "AbortError") showError(err.message);
    }
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => run(input.value), 180);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && results.length) {
      active = (active + 1) % results.length;
      render();
      e.preventDefault();
    } else if (e.key === "ArrowUp" && results.length) {
      active = (active - 1 + results.length) % results.length;
      render();
      e.preventDefault();
    } else if (e.key === "Enter" && active >= 0) {
      pick(results[active]);
      e.preventDefault();
    }
  });
}
