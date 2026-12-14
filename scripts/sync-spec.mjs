// Refreshes openapi.management.json, the Management part of the beliq API
// document. Reads the file BELIQ_OPENAPI_PATH names when that is set, and the
// deployed document otherwise. Run `npm run gen:types` after it and commit both.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractManagement, serialize } from './lib/management-spec.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dest = join(root, 'openapi.management.json');
const local = process.env.BELIQ_OPENAPI_PATH;
const LIVE_URL = 'https://api.beliq.eu/openapi.json';

let text;
if (local) {
  text = readFileSync(local, 'utf8');
} else {
  const res = await fetch(LIVE_URL);
  if (!res.ok) throw new Error(`fetch ${LIVE_URL} failed: ${res.status}`);
  text = await res.text();
}
const part = extractManagement(JSON.parse(text));
writeFileSync(dest, serialize(part));
console.log(`synced the Management part of ${part.info?.version} from ${local ?? LIVE_URL}`);
