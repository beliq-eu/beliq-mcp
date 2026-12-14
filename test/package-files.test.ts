import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// The admin mode's setup prompt reads skill/beliq-setup-account/SKILL.md at
// startup, so a package without it does not start in admin mode.

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const { name } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { name: string }

type PackResult = { files: { path: string }[] }

describe('the npm package', () => {
  it('carries both skills', () => {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' })
    // npm 11 prints an array of results, npm 12 (the release job's) an object
    // keyed by package name.
    const parsed = JSON.parse(out) as PackResult[] | Record<string, PackResult>
    const result = Array.isArray(parsed) ? parsed[0] : parsed[name]
    const files = result.files.map((f) => f.path)
    expect(files).toEqual(expect.arrayContaining(['skill/SKILL.md', 'skill/beliq-setup-account/SKILL.md']))
  })
})
