import { BeliqApiError } from '@beliq/sdk'
import type { AdminConfig } from '../config.js'
import { TIMEOUT_MS } from '../client.js'
import type { operations } from '../generated/management.js'

// The shapes below come from src/generated/management.ts, which
// `npm run gen:types` writes from openapi.management.json, the Management part
// of the deployed API document. None is typed here by hand.

type Body<Op extends keyof operations, Status extends keyof operations[Op]['responses']> =
  operations[Op]['responses'][Status] extends { content: { 'application/json': infer B } } ? B : never
type Data<Op extends keyof operations, Status extends keyof operations[Op]['responses']> = NonNullable<
  Body<Op, Status> extends { data?: infer D } ? D : never
>

export type AdminOrg = Data<'getAdminOrg', 200>
export type SetupStatus = Data<'getSetupStatus', 200>
export type ManagedApiKey = Data<'getApiKey', 200>
export type ManagedApiKeyList = Data<'listApiKeys', 200>
export type CreatedApiKey = Data<'createApiKey', 201>
export type CreateApiKeyBody = NonNullable<operations['createApiKey']['requestBody']>['content']['application/json']
export type AdminErrorCode = NonNullable<Body<'getAdminOrg', 403> extends { error?: infer E } ? E : never>['code']

/**
 * The calls admin mode makes. A test injects a fake with the same shape, or
 * points the real client at a local HTTP server.
 */
export interface AdminClient {
  getOrg(signal?: AbortSignal): Promise<AdminOrg>
  getSetup(signal?: AbortSignal): Promise<SetupStatus>
  listKeys(signal?: AbortSignal): Promise<ManagedApiKeyList>
  getKey(id: string, signal?: AbortSignal): Promise<ManagedApiKey>
  createKey(body: CreateApiKeyBody, signal?: AbortSignal): Promise<CreatedApiKey>
  revokeKey(id: string, signal?: AbortSignal): Promise<ManagedApiKey>
}

function retryAfter(headers: Headers): number | undefined {
  const value = headers.get('retry-after')
  return value && /^\d+$/.test(value) ? Number(value) : undefined
}

/**
 * One request per call, and no retry: a create that timed out may still have
 * made a key, so repeating it is the model's choice after a list, never this
 * client's. A failure throws the SDK's BeliqApiError, so the tools report it
 * the way the document tools do.
 */
export function createAdminClient(config: Pick<AdminConfig, 'adminApiKey' | 'baseUrl' | 'auth'>): AdminClient {
  const authHeader: Record<string, string> =
    config.auth === 'bearer' ? { Authorization: `Bearer ${config.adminApiKey}` } : { 'X-API-Key': config.adminApiKey }

  async function call<T>(method: string, path: string, signal?: AbortSignal, body?: unknown): Promise<T> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const res = await fetch(`${config.baseUrl}${path}`, {
      method,
      headers: { Accept: 'application/json', ...authHeader, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      // fetch keeps X-API-Key across a redirect to another host; the management routes never redirect.
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    const text = await res.text()
    let parsed: { success?: boolean; data?: T; error?: { code?: string; message?: string } } | undefined
    try {
      parsed = text ? JSON.parse(text) : undefined
    } catch {
      parsed = undefined
    }
    if (!res.ok || !parsed?.success || parsed.data === undefined) {
      throw new BeliqApiError(parsed?.error?.message ?? `HTTP ${res.status}`, {
        status: res.status,
        code: parsed?.error?.code,
        retryAfterSeconds: retryAfter(res.headers),
      })
    }
    return parsed.data
  }

  const keyPath = (id: string) => `/v1/api-keys/${encodeURIComponent(id)}`
  return {
    getOrg: (signal) => call<AdminOrg>('GET', '/v1/org', signal),
    getSetup: (signal) => call<SetupStatus>('GET', '/v1/setup', signal),
    listKeys: (signal) => call<ManagedApiKeyList>('GET', '/v1/api-keys', signal),
    getKey: (id, signal) => call<ManagedApiKey>('GET', keyPath(id), signal),
    createKey: (body, signal) => call<CreatedApiKey>('POST', '/v1/api-keys', signal, body),
    revokeKey: (id, signal) => call<ManagedApiKey>('DELETE', keyPath(id), signal),
  }
}
