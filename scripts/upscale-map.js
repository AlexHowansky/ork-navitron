// Enlarges the satellite image four times with Real-ESRGAN and cuts it into
// tiles, so the map can be zoomed in further.
//
//   bun scripts/upscale-map.js
//
// Reads data/satellite.jpg, which it never changes, and writes data/tiles/.
// Does nothing when the tiles there were already made from that image.
// The model is downloaded once into data/models/ and runs on this computer:
// the image is not sent anywhere. Needs ImageMagick 7.

import { existsSync, mkdirSync, renameSync, rmSync, statSync }
  from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { tilesAreCurrent } from "../src/server/underlay.js";
import { MAP_HEIGHT, MAP_WIDTH } from "../src/shared/geo.js";
import {
  SATELLITE_BOUNDS, SATELLITE_IMAGE, TILES, TILES_DIR,
} from "../src/shared/satellite.js";

const ROOT = join(import.meta.dir, "..");

// An ONNX export of the official realesr-general-x4v3 weights (BSD-3-Clause).
const MODEL = {
  file: "data/models/realesr-general-x4v3.onnx",
  url: "https://huggingface.co/jonathanst29/tinier-upscale-models/resolve/"
    + "main/realesr-general-x4v3.onnx",
  sha256: "924ebad6532777303582d4ce7811849b88869231a3ae7093e0f21200249df8d5",
};
const SCALE = 4;
// The image goes through the model in blocks of this many pixels a side,
// each with a margin that is thrown away so that no seams show.
const BLOCK = 384;
const MARGIN = 24;
const WEBP_QUALITY = "85";

const log = (message, extra = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), level: "info",
    message, ...extra }));

// A problem the user can put right: shown without a stack trace.
class UpscaleError extends Error {}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

async function magick(args, problem, stdin) {
  let run;
  try {
    run = Bun.spawn(["magick", ...args], {
      // Several run at once, so each keeps to one thread.
      env: { ...process.env, MAGICK_THREAD_LIMIT: "1" },
      stdin: stdin ?? "ignore", stdout: "pipe", stderr: "ignore",
    });
  } catch {
    throw new UpscaleError("ImageMagick is needed to upscale the map: "
      + "install it so that the `magick` command works, then try again.");
  }
  const out = await new Response(run.stdout).bytes();
  if (await run.exited !== 0) throw new UpscaleError(problem);
  return out;
}

async function readImage() {
  const path = join(ROOT, SATELLITE_IMAGE);
  if (!existsSync(path)) {
    throw new UpscaleError(`The satellite image ${SATELLITE_IMAGE} is `
      + "missing. It is copyrighted, so it does not come with this project: "
      + "README.md explains how to supply your own copy.");
  }
  const { size, mtimeMs } = statSync(path);
  const unreadable = `${SATELLITE_IMAGE} could not be read as an image.`;
  const [w, h] = new TextDecoder().decode(await magick(
    ["identify", "-format", "%w %h", path], unreadable))
    .trim().split(" ").map(Number);
  const rgb = await magick([path, "-colorspace", "sRGB", "-type", "TrueColor",
    "-depth", "8", "rgb:-"], unreadable);
  if (rgb.length !== w * h * 3) throw new UpscaleError(unreadable);
  return { w, h, rgb, source: { size, mtimeMs } };
}

async function loadModel() {
  const path = join(ROOT, MODEL.file);
  const matches = (bytes) =>
    new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
      === MODEL.sha256;
  if (!existsSync(path) || !matches(await Bun.file(path).bytes())) {
    log("Downloading the upscaling model", { file: MODEL.file });
    let bytes;
    try {
      const res = await fetch(MODEL.url);
      if (!res.ok) throw new Error(`status ${res.status}`);
      bytes = await res.bytes();
    } catch (err) {
      throw new UpscaleError("The upscaling model could not be downloaded "
        + `(${err.message}). Check your connection and try again.`);
    }
    if (!matches(bytes)) {
      throw new UpscaleError("The upscaling model that was downloaded is not "
        + "the one expected, so it was not used.");
    }
    mkdirSync(dirname(path), { recursive: true });
    await Bun.write(path, bytes);
  }
  let ort;
  try {
    ort = await import("onnxruntime-node");
  } catch {
    throw new UpscaleError("The upscaler is not installed. Run `bun install` "
      + "and try again.");
  }
  const session = await ort.InferenceSession.create(path,
    { executionProviders: ["cpu"] });
  return async (data, w, h) => {
    const input = new ort.Tensor("float32", data, [1, 3, h, w]);
    const out = await session.run({ [session.inputNames[0]]: input });
    return out[session.outputNames[0]].data;
  };
}

// Runs the whole image through the model, block by block.
async function enlarge({ w, h, rgb }, model) {
  const W = w * SCALE;
  const big = new Uint8Array(W * h * SCALE * 3);
  const total = Math.ceil(w / BLOCK) * Math.ceil(h / BLOCK);
  let done = 0;
  for (let y0 = 0; y0 < h; y0 += BLOCK) {
    for (let x0 = 0; x0 < w; x0 += BLOCK) {
      const bw = Math.min(BLOCK, w - x0);
      const bh = Math.min(BLOCK, h - y0);
      const iw = bw + 2 * MARGIN;
      const ih = bh + 2 * MARGIN;
      const n = iw * ih;
      const data = new Float32Array(n * 3);
      for (let y = 0, p = 0; y < ih; y++) {
        const row = clamp(y0 + y - MARGIN, 0, h - 1) * w;
        for (let x = 0; x < iw; x++, p++) {
          const from = (row + clamp(x0 + x - MARGIN, 0, w - 1)) * 3;
          for (let c = 0; c < 3; c++) data[c * n + p] = rgb[from + c] / 255;
        }
      }
      const out = await model(data, iw, ih);
      const ow = iw * SCALE;
      const plane = n * SCALE * SCALE;
      for (let y = 0; y < bh * SCALE; y++) {
        let from = (y + MARGIN * SCALE) * ow + MARGIN * SCALE;
        let to = ((y0 * SCALE + y) * W + x0 * SCALE) * 3;
        for (let x = 0; x < bw * SCALE; x++, from++) {
          for (let c = 0; c < 3; c++) {
            big[to++] = clamp(Math.round(out[c * plane + from] * 255), 0, 255);
          }
        }
      }
      done++;
      if (done % 10 === 0 || done === total) {
        log("Upscaling", { done, of: total });
      }
    }
  }
  return { w: W, h: h * SCALE, rgb: big };
}

// One tile of the closest level, as RGBA: clear where there is no image.
function cutTile({ w, h, rgb }, tx, ty) {
  const [[x0, y0], [x1, y1]] = SATELLITE_BOUNDS;
  const { pixels, miles } = TILES;
  const step = miles / pixels;
  const tile = new Uint8Array(pixels * pixels * 4);
  for (let j = 0, p = 0; j < pixels; j++) {
    const my = ty * miles + (j + 0.5) * step;
    const v = (my - y0) / (y1 - y0) * h - 0.5;
    const top = clamp(Math.floor(v), 0, h - 2);
    const fy = clamp(v - top, 0, 1);
    for (let i = 0; i < pixels; i++, p += 4) {
      const mx = tx * miles + (i + 0.5) * step;
      if (mx < Math.max(0, x0) || mx > Math.min(MAP_WIDTH, x1)
        || my < Math.max(0, y0) || my > Math.min(MAP_HEIGHT, y1)) continue;
      const u = (mx - x0) / (x1 - x0) * w - 0.5;
      const left = clamp(Math.floor(u), 0, w - 2);
      const fx = clamp(u - left, 0, 1);
      const a = (top * w + left) * 3;
      const b = a + w * 3;
      for (let c = 0; c < 3; c++) {
        tile[p + c] = Math.round(
          (rgb[a + c] * (1 - fx) + rgb[a + 3 + c] * fx) * (1 - fy)
          + (rgb[b + c] * (1 - fx) + rgb[b + 3 + c] * fx) * fy);
      }
      tile[p + 3] = 255;
    }
  }
  return tile;
}

// Draws a tile at half size into its quarter of the tile one level out.
function shrinkInto(parent, tile, tx, ty) {
  const n = TILES.pixels;
  const half = n / 2;
  for (let j = 0; j < half; j++) {
    let to = ((j + (ty % 2) * half) * n + (tx % 2) * half) * 4;
    for (let i = 0; i < half; i++, to += 4) {
      const a = (j * 2 * n + i * 2) * 4;
      const four = [a, a + 4, a + n * 4, a + n * 4 + 4];
      const alpha = four.reduce((s, q) => s + tile[q + 3], 0);
      if (!alpha) continue;
      for (let c = 0; c < 3; c++) {
        parent[to + c] = Math.round(
          four.reduce((s, q) => s + tile[q + c] * tile[q + 3], 0) / alpha);
      }
      parent[to + 3] = Math.round(alpha / 4);
    }
  }
}

async function writeTiles(big, dir) {
  const { pixels, miles, levels } = TILES;
  const workers = Math.max(1, Math.min(8, availableParallelism() - 1));
  let tiles = null; // of the level in hand; the closest is cut as it goes
  let count = 0;
  for (let z = levels - 1; z >= 0; z--) {
    const across = miles * 2 ** (levels - 1 - z);
    const cols = Math.ceil(MAP_WIDTH / across);
    const rows = Math.ceil(MAP_HEIGHT / across);
    const parents = new Map();
    let next = 0;
    const work = async () => {
      while (next < cols * rows) {
        const tx = next % cols;
        const ty = Math.floor(next++ / cols);
        const tile = tiles?.get(`${tx}/${ty}`) ?? cutTile(big, tx, ty);
        const key = `${tx >> 1}/${ty >> 1}`;
        if (!parents.has(key)) {
          parents.set(key, new Uint8Array(pixels * pixels * 4));
        }
        shrinkInto(parents.get(key), tile, tx, ty);
        const folder = join(dir, String(z), String(tx));
        mkdirSync(folder, { recursive: true });
        await magick(["-size", `${pixels}x${pixels}`, "-depth", "8", "rgba:-",
          "-quality", WEBP_QUALITY, `webp:${join(folder, `${ty}.webp`)}`],
        "A map tile could not be written. Check that there is room on the "
          + "disk and that ImageMagick can write WebP images.", tile);
        count++;
      }
    };
    await Promise.all(Array.from({ length: workers }, work));
    tiles = parents;
    log("Wrote tiles", { tileLevel: z, tiles: cols * rows });
  }
  return count;
}

async function main() {
  if (tilesAreCurrent(ROOT)) {
    log("The satellite image is already upscaled: nothing to do. To upscale "
      + "it again, delete the folder first", { folder: TILES_DIR });
    return;
  }
  const image = await readImage();
  log("Read satellite image", { image: SATELLITE_IMAGE,
    size: `${image.w}x${image.h}` });
  const big = await enlarge(image, await loadModel());
  // Built to one side, so a run that fails leaves the old tiles as they were.
  const dir = join(ROOT, TILES_DIR);
  const temp = `${dir}.tmp`;
  rmSync(temp, { recursive: true, force: true });
  const tiles = await writeTiles(big, temp);
  await Bun.write(join(temp, "meta.json"), JSON.stringify(
    { source: image.source, bounds: SATELLITE_BOUNDS, tiles: TILES }));
  rmSync(dir, { recursive: true, force: true });
  renameSync(temp, dir);
  log("Done: restart the server to see it", { folder: TILES_DIR, tiles });
}

try {
  await main();
} catch (err) {
  if (!(err instanceof UpscaleError)) throw err;
  console.error(err.message);
  process.exit(1);
}
