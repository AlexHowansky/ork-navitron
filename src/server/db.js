// Read-only access to data/golarion.sqlite. Every query is a prepared
// statement with bound parameters.

import { Database } from "bun:sqlite";

export const LAYERS = ["land", "nations", "cities", "seas", "lakes",
  "terrain", "rivers", "roads", "rail"];

export function openDatabase(path) {
  const db = new Database(path, { readonly: true, strict: true });

  const layerQuery = db.prepare(`SELECT id, kind, name, props, geometry,
    label_x, label_y FROM features WHERE layer = $layer ORDER BY sort, id`);
  const searchQuery = db.prepare(`SELECT f.id, f.layer, f.kind, f.name,
      f.props, f.label_x, f.label_y, f.min_x, f.min_y, f.max_x, f.max_y
    FROM features_fts JOIN features f ON f.id = features_fts.fid
    WHERE features_fts MATCH $match
    ORDER BY rank, f.sort DESC LIMIT $limit`);
  const nodesQuery = db.prepare(
    "SELECT id, name, nation, rank, x, y, station FROM nodes ORDER BY name",
  );
  const edgesQuery = db.prepare(
    "SELECT id, a, b, kind, miles, terrain, geometry FROM edges",
  );

  function toFeature(row) {
    const props = JSON.parse(row.props);
    props.id = row.id;
    props.kind = row.kind;
    if (row.name) props.name = row.name;
    if (row.label_x !== null) props.label = [row.label_x, row.label_y];
    return { type: "Feature", properties: props,
      geometry: JSON.parse(row.geometry) };
  }

  return {
    layer(name) {
      return {
        type: "FeatureCollection",
        features: layerQuery.all({ layer: name }).map(toFeature),
      };
    },
    search(match, limit) {
      return searchQuery.all({ match, limit }).map((r) => ({
        id: r.id,
        layer: r.layer,
        kind: r.kind,
        name: r.name,
        detail: JSON.parse(r.props).nation ?? null,
        label: r.label_x === null ? null : [r.label_x, r.label_y],
        bounds: [r.min_x, r.min_y, r.max_x, r.max_y],
      }));
    },
    nodes() {
      return nodesQuery.all().map((n) => ({ ...n, station: !!n.station }));
    },
    edges() {
      return edgesQuery.all().map((e) => ({
        ...e,
        terrain: JSON.parse(e.terrain),
        geometry: JSON.parse(e.geometry),
      }));
    },
    close() {
      db.close();
    },
  };
}
