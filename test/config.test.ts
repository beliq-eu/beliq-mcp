import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { loadConfig } from '../src/config.js'

const ADMIN = 'blq_admin_config-test'
const DATA = 'blq_test_config-test'

describe('loadConfig', () => {
  it('refuses an admin key in BELIQ_API_KEY and names the right variable', () => {
    expect(() => loadConfig({ BELIQ_API_KEY: ADMIN })).toThrow(/BELIQ_API_KEY holds an admin key.*BELIQ_ADMIN_API_KEY/)
  })

  it('refuses both keys set', () => {
    expect(() => loadConfig({ BELIQ_API_KEY: DATA, BELIQ_ADMIN_API_KEY: ADMIN })).toThrow(/both set/)
  })

  it('refuses a data key, or a placeholder, in BELIQ_ADMIN_API_KEY', () => {
    expect(() => loadConfig({ BELIQ_ADMIN_API_KEY: 'PASTE_YOUR_BELIQ_ADMIN_API_KEY_HERE' })).toThrow(/does not hold an admin key/)
    expect(() => loadConfig({ BELIQ_ADMIN_API_KEY: DATA })).toThrow(/does not hold an admin key/)
  })

  it('refuses a secret delivery other than file or inline', () => {
    expect(() => loadConfig({ BELIQ_ADMIN_API_KEY: ADMIN, BELIQ_SECRET_DELIVERY: 'chat' })).toThrow(/BELIQ_SECRET_DELIVERY/)
  })

  it('takes an admin key alone as admin mode, with file delivery by default', () => {
    expect(loadConfig({ BELIQ_ADMIN_API_KEY: ADMIN, BELIQ_OUTPUT_DIR: ' /srv/out ' })).toEqual({
      mode: 'admin',
      adminApiKey: ADMIN,
      baseUrl: 'https://api.beliq.eu',
      auth: 'header',
      outputDir: '/srv/out',
      secretDelivery: 'file',
    })
  })

  it('takes a data key alone as document mode, with no document folder', () => {
    expect(loadConfig({ BELIQ_API_KEY: DATA, BELIQ_AUTH: 'bearer' })).toMatchObject({
      mode: 'document',
      apiKey: DATA,
      auth: 'bearer',
      documentDirs: [],
    })
  })

  it('reads the folders of BELIQ_DOCUMENT_DIRS, separated like PATH', () => {
    const a = path.resolve('/srv/invoices')
    const b = path.resolve('/home/someone/Downloads')
    const env = { BELIQ_API_KEY: DATA, BELIQ_DOCUMENT_DIRS: ` ${a} ${path.delimiter}${path.delimiter}${b}` }
    expect(loadConfig(env)).toMatchObject({ documentDirs: [a, b] })
    expect(loadConfig({ BELIQ_API_KEY: DATA, BELIQ_DOCUMENT_DIRS: '' })).toMatchObject({ documentDirs: [] })
  })

  it('refuses a relative folder in BELIQ_DOCUMENT_DIRS', () => {
    expect(() => loadConfig({ BELIQ_API_KEY: DATA, BELIQ_DOCUMENT_DIRS: '~/invoices' })).toThrow(
      /BELIQ_DOCUMENT_DIRS names '~\/invoices', which is not an absolute path/
    )
  })
})

// The built server, started the way a client starts it, stops before it
// connects. Needs `npm run build` first, as CI runs it.
const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js')

describe.skipIf(!existsSync(entry))('the server process', () => {
  const start = (env: Record<string, string>) =>
    spawnSync(process.execPath, [entry], { env: { PATH: process.env.PATH ?? '', ...env }, input: '', encoding: 'utf8', timeout: 10_000 })

  it('exits 1 on an admin key in BELIQ_API_KEY', () => {
    const run = start({ BELIQ_API_KEY: ADMIN })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('Set it in BELIQ_ADMIN_API_KEY instead')
  })

  it('exits 1 with both keys set', () => {
    const run = start({ BELIQ_API_KEY: DATA, BELIQ_ADMIN_API_KEY: ADMIN })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('are both set')
  })
})
