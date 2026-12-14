// Fails when the vendored openapi.management.json and the Management part of
// the deployed API document differ in any field, enum value, error code or
// description, in either direction. Admin mode calls exactly these
// operations, so an addition is drift as much as a removal.
//
// BELIQ_OPENAPI_PATH reads a local document instead of the deployed one. A
// network failure or a gateway status (502, 503, 504) is a soft pass (warn,
// exit 0) so a hiccup never cries wolf; any other non-2xx answer fails, since
// a moved or broken document would otherwise hide drift.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { compareManagement, extractManagement } from './lib/management-spec.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vendoredPath = join(root, 'openapi.management.json');
const LIVE_URL = 'https://api.beliq.eu/openapi.json';
const SHOWN = 20;

let text;
const local = process.env.BELIQ_OPENAPI_PATH;
if (local) {
  text = readFileSync(local, 'utf8');
} else {
  let res;
  try {
    res = await fetch(LIVE_URL);
  } catch (err) {
    console.warn(`could not reach ${LIVE_URL} (${err.message}); skipping the drift check`);
    process.exit(0);
  }
  if ([502, 503, 504].includes(res.status)) {
    console.warn(`${LIVE_URL} answered ${res.status}; skipping the drift check`);
    process.exit(0);
  }
  if (!res.ok) {
    console.error(`${LIVE_URL} answered ${res.status}, so the drift check cannot run.`);
    process.exit(1);
  }
  text = await res.text();
}

const deployed = extractManagement(JSON.parse(text));
const vendored = JSON.parse(readFileSync(vendoredPath, 'utf8'));
const differences = compareManagement(deployed, vendored);

if (differences.length === 0) {
  console.log(`openapi.management.json matches the Management part of ${deployed.info?.version}`);
  process.exit(0);
}
console.error(
  `openapi.management.json (from ${vendored.info?.version}) and the Management part of ` +
    `${deployed.info?.version} differ at ${differences.length} place(s):\n` +
    differences.slice(0, SHOWN).map((d) => `  - ${d}`).join('\n') +
    (differences.length > SHOWN ? `\n  ...and ${differences.length - SHOWN} more` : '') +
    '\nRun `npm run sync:spec && npm run gen:types`, check the admin tools against the change, ' +
    'and commit the result.',
);
process.exit(1);
