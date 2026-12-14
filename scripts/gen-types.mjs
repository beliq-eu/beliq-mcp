// Regenerates src/generated/management.ts from openapi.management.json. With
// `--check` it fails when the committed file differs from a fresh one: run
// `npm run gen:types` and commit when it complains.
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const spec = join(root, 'openapi.management.json');
const out = join(root, 'src', 'generated', 'management.ts');

function generate(target) {
  execFileSync('npx', ['--no-install', 'openapi-typescript', spec, '-o', target], {
    stdio: ['ignore', 'ignore', 'inherit'],
    cwd: root,
  });
}

if (!process.argv.includes('--check')) {
  generate(out);
  console.log(`wrote ${out}`);
} else {
  const dir = mkdtempSync(join(tmpdir(), 'beliq-mcp-types-'));
  try {
    const tmp = join(dir, 'management.ts');
    generate(tmp);
    if (readFileSync(tmp, 'utf8') !== readFileSync(out, 'utf8')) {
      console.error('src/generated/management.ts is stale. Run `npm run gen:types` and commit the result.');
      process.exit(1);
    }
    console.log('src/generated/management.ts is in sync with openapi.management.json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
