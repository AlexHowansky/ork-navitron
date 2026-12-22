import { initAbout } from "./dialog.js";
import { initDirections } from "./directions.js";
import { $ } from "./dom.js";
import { loadLayers } from "./layers.js";
import { installErrorReporting, log } from "./log.js";
import { createMap, initMapControls } from "./map.js";
import { initRadius } from "./radius.js";
import { initRuler } from "./ruler.js";
import { initSearch } from "./search.js";
import { initTheme } from "./theme.js";
import { showError } from "./toast.js";

installErrorReporting();
initTheme();
initAbout();

function initTabs() {
  const tabs = [...document.querySelectorAll("[role=tab][data-tab]")];
  const select = (name) => {
    for (const t of tabs) {
      const on = t.dataset.tab === name;
      t.classList.toggle("tab-active", on);
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(`#${t.getAttribute("aria-controls")}`).classList.toggle("hidden", !on);
    }
  };
  for (const t of tabs) {
    t.addEventListener("click", () => select(t.dataset.tab));
    t.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const i = tabs.indexOf(t);
      const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length)
        % tabs.length];
      select(next.dataset.tab);
      next.focus();
    });
  }
  return select;
}

const selectTab = initTabs();
const map = createMap();
initMapControls(map);
initRuler(map);
let index = new Map();
initRadius(map, () => index);
const cityAction = initDirections(map, { selectTab });

try {
  ({ index } = await loadLayers(map, { onCityAction: cityAction }));
  initSearch(map, index);
} catch (err) {
  log.error("Could not load the map", err);
  showError(err.message || "The map could not be loaded. Please reload the "
    + "page.");
}
