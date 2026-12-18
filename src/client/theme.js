// Light / dark / system theme selector. "System" removes data-theme so that
// daisyUI follows prefers-color-scheme. The choice is a per-browser UI
// preference kept in localStorage.

const KEY = "golarion-theme";
const CHOICES = ["light", "dark", "system"];

function apply(choice) {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
}

function stored() {
  try {
    const v = localStorage.getItem(KEY);
    return CHOICES.includes(v) ? v : "system";
  } catch {
    return "system";
  }
}

export function initTheme() {
  let choice = stored();
  apply(choice);
  const buttons = document.querySelectorAll("[data-theme-choice]");
  const sync = () => {
    for (const b of buttons) {
      const on = b.dataset.themeChoice === choice;
      b.classList.toggle("btn-neutral", on);
      b.setAttribute("aria-pressed", String(on));
    }
  };
  for (const b of buttons) {
    b.addEventListener("click", () => {
      choice = b.dataset.themeChoice;
      apply(choice);
      try {
        localStorage.setItem(KEY, choice);
      } catch {
        // storage may be disabled; the choice still applies for this visit
      }
      sync();
    });
  }
  sync();
}
