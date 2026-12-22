// Reads the outlines in PathfinderWiki's mapping-data repository. It is kept
// with Kart (https://kartproject.org): every shape is a small MessagePack
// file holding a GeoPackage geometry. Pure functions, used by
// scripts/import-cities.js. The files come from the internet, so anything
// that does not read as expected is refused rather than guessed at.

const TAR_BLOCK = 512;
const GEOMETRY_EXT = 0x47; // "G", Kart's code for a geometry
const ENVELOPE_BYTES = [0, 32, 48, 48, 64];
const MAX_DEPTH = 16;

// The files of a tar archive as [path, bytes], without its top folder.
export function* readTar(bytes) {
  const text = new TextDecoder();
  const field = (at, length) =>
    text.decode(bytes.subarray(at, at + length)).split("\0")[0].trim();
  for (let p = 0; p + TAR_BLOCK <= bytes.length && bytes[p];) {
    const size = Number.parseInt(field(p + 124, 12) || "0", 8);
    if (!Number.isInteger(size) || size < 0) {
      throw new Error("The archive is damaged.");
    }
    const type = bytes[p + 156];
    const prefix = field(p + 345, 155);
    const path = (prefix ? `${prefix}/` : "") + field(p, 100);
    const start = p + TAR_BLOCK;
    if (start + size > bytes.length) throw new Error("The archive is cut off.");
    if (type === 0 || type === 0x30) {
      yield [path.slice(path.indexOf("/") + 1),
        bytes.subarray(start, start + size)];
    }
    p = start + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
}

// A MessagePack value. Extension values become { ext, data }.
export function unpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const text = new TextDecoder();
  let p = 0;
  const take = (n) => {
    if (p + n > bytes.length) throw new Error("A record is cut off.");
    p += n;
    return p - n;
  };
  const uint = (n) => {
    const at = take(n);
    if (n === 1) return view.getUint8(at);
    return n === 2 ? view.getUint16(at) : view.getUint32(at);
  };
  const data = (n) => {
    const at = take(n);
    return bytes.subarray(at, at + n);
  };
  const string = (n) => text.decode(data(n));
  const ext = (n) => ({ ext: uint(1), data: data(n) });
  const list = (n, depth) => {
    const out = [];
    for (let i = 0; i < n; i++) out.push(read(depth + 1));
    return out;
  };
  const map = (n, depth) => {
    const out = new Map();
    for (let i = 0; i < n; i++) {
      const key = read(depth + 1);
      out.set(key, read(depth + 1));
    }
    return out;
  };
  function read(depth) {
    if (depth > MAX_DEPTH) throw new Error("A record is nested too deeply.");
    const c = uint(1);
    if (c < 0x80) return c;
    if (c < 0x90) return map(c & 15, depth);
    if (c < 0xa0) return list(c & 15, depth);
    if (c < 0xc0) return string(c & 31);
    if (c >= 0xe0) return c - 256;
    switch (c) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: case 0xc5: case 0xc6: return data(uint(1 << (c - 0xc4)));
      case 0xc7: case 0xc8: case 0xc9: return ext(uint(1 << (c - 0xc7)));
      case 0xca: return view.getFloat32(take(4));
      case 0xcb: return view.getFloat64(take(8));
      case 0xcc: case 0xcd: case 0xce: return uint(1 << (c - 0xcc));
      case 0xcf: return Number(view.getBigUint64(take(8)));
      case 0xd0: return view.getInt8(take(1));
      case 0xd1: return view.getInt16(take(2));
      case 0xd2: return view.getInt32(take(4));
      case 0xd3: return Number(view.getBigInt64(take(8)));
      case 0xd4: case 0xd5: case 0xd6: case 0xd7: case 0xd8:
        return ext(1 << (c - 0xd4));
      case 0xd9: case 0xda: case 0xdb: return string(uint(1 << (c - 0xd9)));
      case 0xdc: case 0xdd: return list(uint(c === 0xdc ? 2 : 4), depth);
      case 0xde: case 0xdf: return map(uint(c === 0xde ? 2 : 4), depth);
      default: throw new Error("A record cannot be read.");
    }
  }
  return read(0);
}

// The polygons of a GeoPackage geometry, each [outer, ...holes]. Points and
// lines are left out.
export function readPolygons(bytes) {
  if (bytes[0] !== 0x47 || bytes[1] !== 0x50) {
    throw new Error("A shape cannot be read.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const envelope = ENVELOPE_BYTES[(bytes[3] >> 1) & 7];
  if (envelope === undefined) throw new Error("A shape cannot be read.");
  let p = 8 + envelope;
  const polygons = [];
  function geometry(depth) {
    if (depth > MAX_DEPTH) throw new Error("A shape is nested too deeply.");
    const little = view.getUint8(p++) === 1;
    const uint = () => { p += 4; return view.getUint32(p - 4, little); };
    const number = () => { p += 8; return view.getFloat64(p - 8, little); };
    const type = uint();
    const extra = [0, 1, 1, 2][Math.floor(type / 1000) % 4];
    const point = () => {
      const at = [number(), number()];
      p += 8 * extra;
      return at;
    };
    const many = (read) => {
      const out = [];
      for (let n = uint(); n > 0; n--) out.push(read());
      return out;
    };
    switch (type % 1000) {
      case 1: point(); break;
      case 2: many(point); break;
      case 3: polygons.push(many(() => many(point))); break;
      case 4: case 5: case 6: case 7: many(() => geometry(depth + 1)); break;
      default: throw new Error("A shape is of an unknown kind.");
    }
  }
  // Reading past the end throws a RangeError, so a cut-off shape is refused.
  geometry(0);
  return polygons.filter((rings) => rings[0]?.length > 3);
}

// All polygons of some layers of the repository, by layer, from its archive.
export function readLayers(tar, layers) {
  const out = Object.fromEntries(layers.map((l) => [l, []]));
  for (const [path, bytes] of readTar(tar)) {
    const [layer, dataset, folder] = path.split("/");
    if (!layers.includes(layer) || dataset !== ".table-dataset"
      || folder !== "feature") continue;
    const values = unpack(bytes)?.[1];
    const shape = Array.isArray(values)
      && values.find((v) => v?.ext === GEOMETRY_EXT);
    if (shape) out[layer].push(...readPolygons(shape.data));
  }
  return out;
}
