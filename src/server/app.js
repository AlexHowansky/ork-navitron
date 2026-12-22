// The HTTP request handler: API routes, static files and security headers.
// It is built from its dependencies so tests can run it without a socket.

import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { LAYERS } from "./db.js";
import { log } from "./log.js";
import { createGround } from "./ground.js";
import { findRoute, RouteError } from "./routing.js";
import { SPEEDS, TRAVEL_HOURS, validSpeed } from "../shared/speeds.js";
import { MODES } from "./travel.js";

export const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), "
    + "payment=(), usb=()",
};

const MAX_QUERY_LENGTH = 80;
const MAX_LOG_BYTES = 4096;
const MAX_ID_LENGTH = 40;
const ID_PATTERN = /^[a-z0-9-]+$/;
const TILE_PATTERN = /^\/underlay\/tiles\/(\d)\/(\d{1,2})\/(\d{1,2})\.webp$/;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// A fixed-window rate limiter per client address.
export function rateLimiter({ limit, windowMs }) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start >= windowMs) {
      hits.set(key, { start: now, count: 1 });
      if (hits.size > 10000) {
        for (const [k, v] of hits) {
          if (now - v.start >= windowMs) hits.delete(k);
        }
      }
      return true;
    }
    entry.count++;
    return entry.count <= limit;
  };
}

// Turns free text into a safe FTS5 prefix query: letters and digits only,
// each word quoted, at most five words.
export function ftsQuery(text) {
  const words = text.normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, 5).map((w) => `"${w}"*`).join(" ");
}

function json(body, status = 200, extra = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...extra },
  });
}

function listFiles(dir) {
  const files = new Map();
  if (!existsSync(dir)) return files;
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else files.set("/" + relative(dir, full).split(sep).join("/"), full);
    }
  };
  walk(dir);
  return files;
}

export function createApp({ db, graph, distDir, underlay,
  routesPerMinute = 60 }) {
  const layerCache = new Map();
  const cities = graph
    ? [...graph.nodes.values()].map(({ id, name, nation, rank, station }) =>
      ({ id, name, nation, rank, station }))
      .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  // Reads the map's shapes, so it waits for the first straight line.
  let ground;
  const groundAt = (at) => (ground ??= createGround(db))(at);
  const routeLimit = rateLimiter({ limit: routesPerMinute,
    windowMs: 60_000 });
  const logLimit = rateLimiter({ limit: 10, windowMs: 60_000 });
  let staticFiles = listFiles(distDir);

  function staticResponse(pathname) {
    const key = pathname === "/" ? "/index.html" : pathname;
    const path = staticFiles.get(key);
    if (!path) return null;
    const file = Bun.file(path);
    const immutable = /-[a-z0-9]{8,}\.\w+$/.test(key);
    return new Response(file, {
      headers: {
        "Content-Type": file.type,
        "Cache-Control": immutable
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      },
    });
  }

  async function api(req, url, ip) {
    const path = url.pathname;
    const method = req.method;

    if (path.startsWith("/api/layers/") && method === "GET") {
      const name = path.slice("/api/layers/".length);
      if (!LAYERS.includes(name)) {
        throw new HttpError(404, "That map layer doesn't exist.");
      }
      if (!layerCache.has(name)) layerCache.set(name, db.layer(name));
      return json(layerCache.get(name), 200,
        { "Cache-Control": "public, max-age=300" });
    }

    if (path === "/api/search" && method === "GET") {
      const q = url.searchParams.get("q") ?? "";
      if (q.length > MAX_QUERY_LENGTH) {
        throw new HttpError(400, "That search is too long. Try a shorter "
          + "name.");
      }
      const match = ftsQuery(q);
      return json({ results: match ? db.search(match, 10) : [] });
    }

    if (path === "/api/cities" && method === "GET") {
      return json({ cities });
    }

    if (path === "/api/route" && method === "GET") {
      if (!routeLimit(ip)) {
        throw new HttpError(429, "Too many route requests. Please wait a "
          + "minute and try again.");
      }
      const from = url.searchParams.get("from") ?? "";
      const to = url.searchParams.get("to") ?? "";
      const mode = url.searchParams.get("mode") ?? "";
      for (const id of [from, to]) {
        if (!id || id.length > MAX_ID_LENGTH || !ID_PATTERN.test(id)) {
          throw new HttpError(400, "Choose a start and a destination from "
            + "the list.");
        }
      }
      if (!Object.hasOwn(MODES, mode)) {
        throw new HttpError(400, "Choose walking, horseback, train or "
          + "airship.");
      }
      const avoid = url.searchParams.get("avoidWater") ?? "0";
      if (avoid !== "0" && avoid !== "1") {
        throw new HttpError(400, "The water travel choice wasn't "
          + "understood. Reload the page and try again.");
      }
      // Without a choice, each mode goes its usual way.
      const straight = url.searchParams.get("straight");
      if (straight !== null && straight !== "0" && straight !== "1") {
        throw new HttpError(400, "The straight line choice wasn't "
          + "understood. Reload the page and try again.");
      }
      const range = TRAVEL_HOURS[mode];
      const hoursText = url.searchParams.get("hours");
      const travelHours = hoursText === null ? undefined : Number(hoursText);
      if (hoursText !== null && (!/^\d{1,2}$/.test(hoursText)
        || travelHours < range.min || travelHours > range.max)) {
        throw new HttpError(400, `Choose between ${range.min} and `
          + `${range.max} hours of travel a day.`);
      }
      const speedText = url.searchParams.get("speed");
      const speed = speedText === null ? undefined : Number(speedText);
      if (speedText !== null && (!/^\d{1,4}$/.test(speedText)
        || !validSpeed(mode, speed))) {
        const s = SPEEDS[mode];
        throw new HttpError(400, `Choose a Speed from ${s.min} to ${s.max} `
          + `feet, in steps of ${s.step}.`);
      }
      return json(findRoute(graph, from, to, mode,
        { avoidWater: avoid === "1", groundAt, travelHours, speed,
          straight: straight === null ? undefined : straight === "1" }));
    }

    if (path === "/api/underlay" && method === "GET") {
      // 204 tells the client there is no underlay, without an error.
      if (!underlay) return new Response(null, { status: 204 });
      return json(underlay.layer);
    }

    if (path === "/api/log" && method === "POST") {
      if (!logLimit(ip)) return new Response(null, { status: 204 });
      const text = await req.text();
      if (text.length > MAX_LOG_BYTES) {
        throw new HttpError(413, "That report is too large.");
      }
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        throw new HttpError(400, "That report could not be read.");
      }
      const clip = (v, n) => (typeof v === "string" ? v.slice(0, n) : undefined);
      log.warn("Client error", {
        source: "client", ip,
        message: clip(body?.message, 500),
        stack: clip(body?.stack, 2000),
        page: clip(body?.url, 200),
      });
      return new Response(null, { status: 204 });
    }

    throw new HttpError(404, "Nothing is here.");
  }

  // Only the one image in use and its tiles are served, never their
  // neighbours on disk: a tile's path is rebuilt from three numbers.
  function underlayPath(pathname) {
    if (!underlay) return null;
    if (pathname === underlay.layer.url) return underlay.file;
    const tile = underlay.tilesDir && TILE_PATTERN.exec(pathname);
    if (!tile) return null;
    const [, z, x, y] = tile;
    return join(underlay.tilesDir, z, x, `${y}.webp`);
  }

  function underlayFile(pathname) {
    const path = underlayPath(pathname);
    if (!path || !existsSync(path)) return null;
    const file = Bun.file(path);
    return new Response(file, {
      headers: { "Content-Type": file.type,
        "Cache-Control": "public, max-age=3600" },
    });
  }

  async function handle(req, server) {
    const started = performance.now();
    const requestId = crypto.randomUUID().slice(0, 8);
    const url = new URL(req.url);
    const ip = server?.requestIP?.(req)?.address ?? "local";
    let res;
    try {
      if (url.pathname.startsWith("/api/")) {
        res = await api(req, url, ip);
      } else if (req.method !== "GET" && req.method !== "HEAD") {
        res = json({ error: "That action isn't allowed here." }, 405);
      } else if (url.pathname.startsWith("/underlay/")) {
        res = underlayFile(url.pathname)
          ?? json({ error: "That image doesn't exist." }, 404);
      } else {
        res = staticResponse(url.pathname)
          ?? json({ error: "That page doesn't exist." }, 404);
      }
    } catch (err) {
      if (err instanceof HttpError || err instanceof RouteError) {
        res = json({ error: err.message }, err.status);
      } else {
        log.error("Request failed", { requestId, path: url.pathname, err });
        res = json({ error: "Something went wrong on our side. Please try "
          + "again in a moment." }, 500);
      }
    }
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      res.headers.set(k, v);
    }
    res.headers.set("X-Request-Id", requestId);
    let level = "debug";
    if (res.status >= 500) level = "error";
    else if (url.pathname.startsWith("/api/")) level = "info";
    log[level]("Request", {
      requestId, method: req.method, path: url.pathname,
      status: res.status, ms: Math.round(performance.now() - started),
    });
    return res;
  }

  return {
    handle,
    refreshStatic() {
      staticFiles = listFiles(distDir);
    },
  };
}
