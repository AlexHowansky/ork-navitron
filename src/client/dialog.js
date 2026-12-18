// The app's own confirmation dialog, used in place of window.confirm.
// Resolves true only when the named action button is pressed; Escape, the
// close control, Cancel and the backdrop all refuse.

import { $ } from "./dom.js";

export function confirmDialog({ title, message, action }) {
  const dialog = $("#confirm-dialog");
  $("#confirm-title").textContent = title;
  $("#confirm-message").textContent = message;
  const go = $("#confirm-action");
  go.querySelector("span").textContent = action;

  return new Promise((resolve) => {
    let result = false;
    const onGo = () => {
      result = true;
      dialog.close();
    };
    const onClose = () => {
      go.removeEventListener("click", onGo);
      dialog.removeEventListener("close", onClose);
      resolve(result);
    };
    go.addEventListener("click", onGo);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    $("#confirm-cancel").focus();
  });
}

export function initAbout() {
  const dialog = $("#about-dialog");
  $("#about-open").addEventListener("click", () => dialog.showModal());
}
