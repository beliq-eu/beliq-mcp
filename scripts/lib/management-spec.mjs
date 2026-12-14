// The part of the beliq API document that admin mode calls: the operations
// tagged Management, with the security schemes they use. beliq-mcp vendors
// this part, not the whole document, because its document tools go through
// @beliq/sdk, which vendors and checks the rest.

export const MANAGEMENT_TAG = 'Management';

/**
 * The Management part of an OpenAPI document. Keeps `info` so the vendored
 * file says which document version it was taken from; `compareManagement`
 * leaves it out, because every change anywhere in the API moves it.
 */
export function extractManagement(spec) {
  const paths = {};
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, op] of Object.entries(item)) {
      if (Array.isArray(op?.tags) && op.tags.includes(MANAGEMENT_TAG)) {
        paths[path] ??= {};
        paths[path][method] = op;
      }
    }
  }
  if (Object.keys(paths).length === 0) {
    throw new Error(`the document has no operation tagged ${MANAGEMENT_TAG}`);
  }
  return {
    openapi: spec.openapi,
    info: spec.info,
    servers: spec.servers,
    security: spec.security,
    tags: (spec.tags ?? []).filter((tag) => tag.name === MANAGEMENT_TAG),
    components: { securitySchemes: spec.components?.securitySchemes ?? {} },
    paths,
  };
}

/** Serialized the way the vendored file is written, so a reformat is never drift. */
export function serialize(part) {
  return JSON.stringify(part, null, 2) + '\n';
}

/**
 * Every JSON pointer where two Management parts differ, in either direction:
 * a field, an enum value, an error code or a description the one has and the
 * other has not, or spells differently. `info` is not compared.
 */
export function compareManagement(a, b) {
  const out = [];
  walk({ ...a, info: undefined }, { ...b, info: undefined }, '', out);
  return out;
}

function walk(x, y, pointer, out) {
  if (isObject(x) && isObject(y)) {
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
      walk(x[key], y[key], `${pointer}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`, out);
    }
    return;
  }
  if (Array.isArray(x) && Array.isArray(y) && x.length === y.length) {
    x.forEach((item, i) => walk(item, y[i], `${pointer}/${i}`, out));
    return;
  }
  if (JSON.stringify(x) !== JSON.stringify(y)) out.push(pointer || '/');
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
