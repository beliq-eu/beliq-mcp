import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// The admin mode's setup prompt reads skill/beliq-setup-account/SKILL.md at
// startup, so a package without it does not start in admin mode.

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('the npm package', () => {
  it('carries both skills', () => {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' })
    const files = (JSON.parse(out) as { files: { path: string }[] }[])[0].files.map((f) => f.path)
    expect(files).toEqual(expect.arrayContaining(['skill/SKILL.md', 'skill/beliq-setup-account/SKILL.md']))
  })
})
