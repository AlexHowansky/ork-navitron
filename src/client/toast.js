// Short-lived messages in a daisyUI toast.

import { $, h, icon } from "./dom.js";

export function showError(message) {
  const box = $("#toasts");
  const alert = h("div", { role: "alert", class: "alert alert-error" },
    icon("circle-exclamation"), h("span", {}, message));
  box.append(alert);
  setTimeout(() => alert.remove(), 6000);
}
