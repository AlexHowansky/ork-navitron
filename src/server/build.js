// Bundles the client (HTML, JS, Tailwind CSS, fonts) into dist/.
// The server serves dist/ itself so that every response carries the security
// headers, which Bun's HTML-import routes cannot add.

import tailwind from "bun-plugin-tailwind";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { log } from "./log.js";

const ROOT = join(import.meta.dir, "..", "..");
export const DIST = join(ROOT, "dist");

export async function buildClient({ production = false } = {}) {
  const started = performance.now();
  rmSync(DIST, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(ROOT, "src", "client", "index.html")],
    outdir: DIST,
    plugins: [tailwind],
    minify: production,
    sourcemap: production ? "none" : "linked",
    target: "browser",
  });
  if (!result.success) {
    for (const message of result.logs) {
      log.error("Client build error", { detail: String(message) });
    }
    throw new Error("Client build failed");
  }
  log.info("Client built", {
    files: result.outputs.length,
    ms: Math.round(performance.now() - started),
  });
}

if (import.meta.main) {
  await buildClient({ production: process.env.NODE_ENV === "production" });
}
