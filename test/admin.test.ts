import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createAdminClient, type AdminErrorCode, type AdminOrg, type CreatedApiKey, type ManagedApiKey, type SetupStatus } from '../src/admin/client.js'
import { registerAdminTools } from '../src/admin/register.js'
import { runCreateApiKey, type AdminDeps } from '../src/admin/run.js'

// A full MCP round trip in admin mode: the real admin client sends real HTTP
// requests to a local server that answers like the management routes, with
// bodies typed against the vendored API document. Each test asserts what the
// API was asked and what the model would see.

const ADMIN_KEY = 'blq_admin_round-trip-key'
const SECRET = 'blq_test_SECRET-that-must-never-reach-the-model'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const DAY = 86_400_000

const KEY: ManagedApiKey = {
  id: '7d2f1c9e-4b1a-4f7e-9a51-0c3c1e2b9f10',
  name: 'ERP export, test',
  kind: 'data',
  mode: 'test',
  isDisabled: false,
  createdAt: '2026-12-14T12:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
  expiresAt: null,
  createdByKeyId: '0b6c8e3a-1f2d-4c5b-8a9e-7d6c5b4a3f21',
}
const CREATED: CreatedApiKey = { ...KEY, secret: SECRET }
const org = (expiresInDays: number): AdminOrg => ({
  org: { id: 'a1b2c3d4-0000-4000-8000-000000000001', name: 'Example GmbH', rulesetChannel: 'latest' },
  plan: { id: 2, name: 'Growth' },
  key: {
    id: '0b6c8e3a-1f2d-4c5b-8a9e-7d6c5b4a3f21',
    kind: 'admin',
    capabilities: ['read', 'writeResources'],
    expiresAt: new Date(NOW + expiresInDays * DAY).toISOString(),
  },
})
const SETUP: SetupStatus = {
  complete: false,
  items: [
    { id: 'dpa', status: 'done', required: true, url: null },
    { id: 'dataKey', status: 'todo', required: true, url: 'https://app.beliq.eu/o/example/api-keys' },
    { id: 'webhook', status: 'human', required: false, url: 'https://app.beliq.eu/o/example/webhooks' },
  ],
}

interface Seen {
  method: string
  url: string
  apiKey: string | undefined
  body: unknown
}
type Reply = { status: number; body: unknown }
type Route = (req: Seen) => Reply | undefined

const ok = (data: unknown, status = 200): Reply => ({ status, body: { success: true, data } })
const fail = (status: number, code: AdminErrorCode, message: string): Reply => ({ status, body: { success: false, error: { code, message } } })

let api: Server | undefined
let seen: Seen[] = []
let tmp: string

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : undefined
}

async function startApi(route: Route): Promise<string> {
  api = createServer((req, res) => {
    void body(req).then((b) => {
      const s: Seen = { method: req.method ?? '', url: req.url ?? '', apiKey: req.headers['x-api-key'] as string | undefined, body: b }
      seen.push(s)
      const reply = route(s) ?? fail(404, 'NOT_FOUND', 'No such route.')
      res.writeHead(reply.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => api!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(api.address() as AddressInfo).port}`
}

const managementRoutes =
  (expiresInDays = 30): Route =>
  (s) => {
    if (s.method === 'GET' && s.url === '/v1/org') return ok(org(expiresInDays))
    if (s.method === 'GET' && s.url === '/v1/setup') return ok(SETUP)
    if (s.method === 'GET' && s.url === '/v1/api-keys') return ok([KEY])
    if (s.method === 'POST' && s.url === '/v1/api-keys') return ok(CREATED, 201)
    if (s.method === 'GET' && s.url === `/v1/api-keys/${KEY.id}`) return ok(KEY)
    if (s.method === 'DELETE' && s.url === `/v1/api-keys/${KEY.id}`) return ok({ ...KEY, revokedAt: '2026-12-14T12:05:00.000Z' })
    return undefined
  }

async function connect(baseUrl: string, config: AdminDeps['config']): Promise<Client> {
  const server = new McpServer({ name: 'beliq-mcp', version: 'test' })
  const client = createAdminClient({ adminApiKey: ADMIN_KEY, baseUrl, auth: 'header' })
  registerAdminTools(server, { client, config, now: () => NOW })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'test-client', version: 'test' })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  return c
}

const textOf = (res: Awaited<ReturnType<Client['callTool']>>): string =>
  (res.content as { type: string; text: string }[]).map((c) => c.text).join('\n')

beforeEach(async () => {
  seen = []
  tmp = await mkdtemp(path.join(os.tmpdir(), 'beliq-mcp-admin-'))
})
afterEach(async () => {
  await new Promise<void>((resolve) => (api ? api.close(() => resolve()) : resolve()))
  api = undefined
  await rm(tmp, { recursive: true, force: true })
})

describe('admin mode (in-memory round trip over real HTTP)', () => {
  it('lists the admin tools and the setup prompt, and no document tool', async () => {
    const c = await connect(await startApi(managementRoutes()), { outputDir: tmp, secretDelivery: 'file' })
    const { tools } = await c.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'beliq_check_account',
      'beliq_create_api_key',
      'beliq_get_api_key',
      'beliq_get_setup_status',
      'beliq_list_api_keys',
      'beliq_revoke_api_key',
    ])
    for (const t of tools) expect(t.annotations?.openWorldHint, t.name).toBe(false)
    expect(tools.find((t) => t.name === 'beliq_revoke_api_key')?.annotations?.destructiveHint).toBe(true)
    const reads = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort()
    expect(reads).toEqual(['beliq_check_account', 'beliq_get_api_key', 'beliq_get_setup_status', 'beliq_list_api_keys'])
    const { prompts } = await c.listPrompts()
    expect(prompts.map((p) => p.name)).toEqual(['beliq_setup_account'])
    await c.close()
  })

  it('the setup prompt is the setup skill without its frontmatter', async () => {
    const c = await connect(await startApi(managementRoutes()), { outputDir: tmp, secretDelivery: 'file' })
    const prompt = await c.getPrompt({ name: 'beliq_setup_account' })
    const text = (prompt.messages[0].content as { text: string }).text
    expect(text.startsWith('# beliq: set up an organization')).toBe(true)
    expect(text).not.toContain('name: beliq-setup-account')
    await c.close()
  })

  it('check_account reads GET /v1/org with the admin key and warns inside 14 days of expiry', async () => {
    const c = await connect(await startApi(managementRoutes(3)), { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_check_account', arguments: {} })
    expect(seen).toEqual([{ method: 'GET', url: '/v1/org', apiKey: ADMIN_KEY, body: undefined }])
    expect(res.structuredContent).toMatchObject({ ok: true, expiresInDays: 3, expiryWarning: true })
    expect(textOf(res)).toContain('Example GmbH')
    expect(textOf(res)).toContain('in 3 days')
    expect(textOf(res)).toMatch(/Warning: this admin key expires within 14 days/)
    await c.close()
  })

  it('check_account gives no warning for a key with more than 14 days left', async () => {
    const c = await connect(await startApi(managementRoutes(30)), { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_check_account', arguments: {} })
    expect(res.structuredContent).toMatchObject({ ok: true, expiresInDays: 30, expiryWarning: false })
    expect(textOf(res)).not.toContain('Warning')
    await c.close()
  })

  it('check_account reports a refused admin key as ok:false with the 403 and its code', async () => {
    const baseUrl = await startApi(() => fail(403, 'INVALID_API_KEY', 'The provided API key is invalid or has been revoked.'))
    const c = await connect(baseUrl, { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_check_account', arguments: {} })
    expect(res.structuredContent).toMatchObject({ ok: false, status: 403 })
    expect(textOf(res)).toContain('rejected (403 INVALID_API_KEY)')
    expect(textOf(res)).toContain('BELIQ_ADMIN_API_KEY')
    await c.close()
  })

  it('get_setup_status gives each open item with its next step and link', async () => {
    const c = await connect(await startApi(managementRoutes()), { outputDir: tmp, secretDelivery: 'file' })
    const text = textOf(await c.callTool({ name: 'beliq_get_setup_status', arguments: {} }))
    expect(text).toContain('Setup not complete')
    expect(text).toContain('- dataKey (required): todo. beliq_create_api_key does this.')
    expect(text).toContain('- webhook (optional): human. A person does this in the beliq dashboard: https://app.beliq.eu/o/example/webhooks.')
    await c.close()
  })

  it('a revoke the API refuses comes back as a tool error with its code', async () => {
    const baseUrl = await startApi((s) =>
      s.method === 'DELETE' ? fail(403, 'KEY_MANAGED_IN_DASHBOARD', 'Manage this key in the dashboard.') : undefined
    )
    const c = await connect(baseUrl, { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_revoke_api_key', arguments: { id: KEY.id } })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('KEY_MANAGED_IN_DASHBOARD')
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([`DELETE /v1/api-keys/${KEY.id}`])
    await c.close()
  })
})

describe('creating a data key in file mode', () => {
  it('sends the name and mode, writes the secret to a 600 file in a 700 folder, and keeps it out of the result', async () => {
    const c = await connect(await startApi(managementRoutes()), { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_create_api_key', arguments: { name: KEY.name, mode: 'test' } })

    expect(res.isError).toBeFalsy()
    expect(seen).toEqual([{ method: 'POST', url: '/v1/api-keys', apiKey: ADMIN_KEY, body: { name: KEY.name, mode: 'test' } }])
    expect(JSON.stringify(res)).not.toContain(SECRET)

    const dir = path.join(tmp, 'secrets')
    const file = path.join(dir, `${KEY.id}.key`)
    expect(res.structuredContent).toMatchObject({ secretFile: file, key: { id: KEY.id } })
    expect(await readFile(file, 'utf8')).toBe(`${SECRET}\n`)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    expect(await readFile(path.join(dir, '.gitignore'), 'utf8')).toBe('*\n')
    await c.close()
  })

  it('never overwrites a secret file, and revokes the key whose secret it could not write', async () => {
    const dir = path.join(tmp, 'secrets')
    await mkdir(dir, { mode: 0o700 })
    const file = path.join(dir, `${KEY.id}.key`)
    await writeFile(file, 'the earlier secret\n', { mode: 0o600 })

    const c = await connect(await startApi(managementRoutes()), { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_create_api_key', arguments: { name: KEY.name, mode: 'test' } })

    expect(res.isError).toBe(true)
    expect(JSON.stringify(res)).not.toContain(SECRET)
    expect(textOf(res)).toContain('has been revoked')
    expect(await readFile(file, 'utf8')).toBe('the earlier secret\n')
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['POST /v1/api-keys', `DELETE /v1/api-keys/${KEY.id}`])
    await c.close()
  })

  it.skipIf(process.platform === 'win32')('takes a BELIQ_OUTPUT_DIR reached through a link', async () => {
    const real = path.join(tmp, 'real')
    await mkdir(real)
    const link = path.join(tmp, 'link')
    await symlink(real, link)
    const c = await connect(await startApi(managementRoutes()), { outputDir: link, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_create_api_key', arguments: { name: KEY.name, mode: 'test' } })
    expect(res.isError).toBeFalsy()
    expect(await readFile(path.join(real, 'secrets', `${KEY.id}.key`), 'utf8')).toBe(`${SECRET}\n`)
    await c.close()
  })

  it('creates no key when BELIQ_OUTPUT_DIR is not set', async () => {
    const c = await connect(await startApi(managementRoutes()), { outputDir: undefined, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_create_api_key', arguments: { name: KEY.name, mode: 'test' } })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('BELIQ_OUTPUT_DIR is not set')
    expect(seen).toEqual([])
    await c.close()
  })

  it.skipIf(process.platform === 'win32')('creates no key when the secrets folder can be read by others', async () => {
    const dir = path.join(tmp, 'secrets')
    await mkdir(dir)
    await chmod(dir, 0o755)
    const c = await connect(await startApi(managementRoutes()), { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_create_api_key', arguments: { name: KEY.name, mode: 'test' } })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('needs 700')
    expect(seen).toEqual([])
    expect(await readdir(dir)).toEqual([])
    await c.close()
  })

  it('returns the secret in the result only when BELIQ_SECRET_DELIVERY is inline', async () => {
    const c = await connect(await startApi(managementRoutes()), { outputDir: undefined, secretDelivery: 'inline' })
    const res = await c.callTool({ name: 'beliq_create_api_key', arguments: { name: KEY.name, mode: 'live' } })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toMatchObject({ secret: SECRET })
    await c.close()
  })
})

describe('a create whose answer never arrives', () => {
  it('says the key may exist and to list the keys before trying again', async () => {
    // The API takes the request and never answers, and the call is cancelled.
    api = createServer((req) => {
      req.resume()
    })
    await new Promise<void>((resolve) => api!.listen(0, '127.0.0.1', resolve))
    const baseUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
    const client = createAdminClient({ adminApiKey: ADMIN_KEY, baseUrl, auth: 'header' })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 100)
    const res = await runCreateApiKey({ name: KEY.name, mode: 'test' }, { client, config: { outputDir: tmp, secretDelivery: 'file' } }, controller.signal)
    api.closeAllConnections()
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('call beliq_list_api_keys before trying again')
  })
})

describe('a redirect from the API', () => {
  it('is not followed, so the admin key never reaches another host', async () => {
    let elsewhereSaw: string | undefined = 'not called'
    const elsewhere = createServer((req, res) => {
      elsewhereSaw = req.headers['x-api-key'] as string | undefined
      res.end('{}')
    })
    await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
    const target = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/v1/org`
    api = createServer((_req, res) => {
      res.writeHead(302, { Location: target })
      res.end()
    })
    await new Promise<void>((resolve) => api!.listen(0, '127.0.0.1', resolve))
    const c = await connect(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, { outputDir: tmp, secretDelivery: 'file' })
    const res = await c.callTool({ name: 'beliq_check_account', arguments: {} })
    await new Promise<void>((resolve) => elsewhere.close(() => resolve()))
    expect(elsewhereSaw).toBe('not called')
    expect(res.isError ?? (res.structuredContent as { ok?: boolean }).ok === false).toBe(true)
    await c.close()
  })
})
