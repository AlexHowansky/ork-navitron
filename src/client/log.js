// Client logging: console output with a consistent prefix, plus reporting of
// uncaught errors to the server (at most five per minute).

const PREFIX = "[navitron]";
const debugOn = new URLSearchParams(location.search).has("debug");
let sent = [];

function report(message, stack) {
  const now = Date.now();
  sent = sent.filter((t) => now - t < 60_000);
  if (sent.length >= 5) return;
  sent.push(now);
  const body = JSON.stringify({
    message: String(message).slice(0, 500),
    stack: stack ? String(stack).slice(0, 2000) : undefined,
    url: location.pathname,
  });
  fetch("/api/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {});
}

export const log = {
  debug: (...args) => debugOn && console.debug(PREFIX, ...args),
  info: (...args) => console.info(PREFIX, ...args),
  warn: (...args) => console.warn(PREFIX, ...args),
  error: (message, err) => {
    console.error(PREFIX, message, err);
    report(`${message}: ${err?.message ?? err ?? ""}`, err?.stack);
  },
};

export function installErrorReporting() {
  window.addEventListener("error", (e) => {
    report(e.message, e.error?.stack);
  });
  window.addEventListener("unhandledrejection", (e) => {
    report(e.reason?.message ?? String(e.reason), e.reason?.stack);
  });
}
