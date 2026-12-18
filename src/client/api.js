// Fetch wrapper: returns parsed JSON, or throws an Error whose message is
// safe and friendly to show to the user.

import { log } from "./log.js";

export async function getJson(path, { signal } = {}) {
  let res;
  try {
    res = await fetch(path, { signal, headers: { Accept: "application/json" } });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    log.warn("Network error", path, err);
    throw new Error("We couldn't reach the server. Check your connection "
      + "and try again.");
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // fall through to the generic message below
  }
  if (!res.ok) {
    log.warn("Request failed", path, res.status, body);
    throw new Error(body?.error
      ?? "Something went wrong. Please try again in a moment.");
  }
  return body;
}
