import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { BeliqApiError, retryClass } from '@beliq/sdk'
import type { AdminConfig } from '../config.js'
import { callErrorResult, errorResult } from '../tools/shared.js'
import type { AdminClient, AdminErrorCode, CreateApiKeyBody, ManagedApiKey, SetupStatus } from './client.js'
import { SecretFileError, prepareSecretsDir, writeSecretFile } from './secrets.js'

export interface AdminDeps {
  client: AdminClient
  config: Pick<AdminConfig, 'outputDir' | 'secretDelivery'>
  /** The clock the expiry warning reads; a test pins it. */
  now?: () => number
}

/**
 * How long before its expiry `beliq_check_account` warns about an admin key.
 * beliq's own lead time, the same as the expiry mail's; no standard sets one.
 * The warning holds for every lifetime: on a 1-day key it is the fact the
 * agent needs, where the mail goes only to keys of 90 days or more.
 */
export const EXPIRY_WARNING_DAYS = 14
const DAY_MS = 86_400_000
const INVALID_API_KEY: AdminErrorCode = 'INVALID_API_KEY'

const ok = (text: string, structuredContent: Record<string, unknown>): CallToolResult => ({
  content: [{ type: 'text', text }],
  structuredContent,
})

/**
 * A request whose answer never arrived: the 45-second timeout, a cancel, or a
 * connection lost after it opened. The API may still have done the work.
 */
function unanswered(err: unknown): boolean {
  const name = (err as Error | undefined)?.name
  return name === 'TimeoutError' || name === 'AbortError' || (err instanceof TypeError && err.message === 'fetch failed')
}

/**
 * An API or network failure as a tool error, with `ifUnanswered` added when
 * the answer never arrived; anything else is a fault and throws.
 */
async function guarded(run: () => Promise<CallToolResult>, ifUnanswered = ''): Promise<CallToolResult> {
  try {
    return await run()
  } catch (err) {
    const result = callErrorResult(err)
    if (result) return result
    if (unanswered(err)) {
      return errorResult(`beliq did not answer the call: ${(err as Error).message}.${ifUnanswered}`)
    }
    throw err
  }
}

function expiryText(expiresAt: string, now: number): { text: string; days: number; warn: boolean } {
  const left = Date.parse(expiresAt) - now
  const days = Math.floor(left / DAY_MS)
  const when = left <= 0 ? 'already passed' : days >= 1 ? `in ${days} day${days === 1 ? '' : 's'}` : 'in less than a day'
  const warn = left <= EXPIRY_WARNING_DAYS * DAY_MS
  const warning = warn
    ? `\nWarning: this admin key expires within ${EXPIRY_WARNING_DAYS} days. An admin key cannot create another: ask a person of the organization who may create admin keys to create a new one in the beliq dashboard before then, and to set it in BELIQ_ADMIN_API_KEY.`
    : ''
  return { text: `The key expires at ${expiresAt} (${when}).${warning}`, days, warn }
}

/** GET /v1/org: the organization, its plan, and the admin key's capabilities and expiry. */
export async function runAdminCheckAccount(deps: AdminDeps, signal?: AbortSignal): Promise<CallToolResult> {
  try {
    const { org, plan, key } = await deps.client.getOrg(signal)
    const expiry = expiryText(key.expiresAt, (deps.now ?? Date.now)())
    return ok(
      `beliq admin key accepted for the organization ${org.name}. Plan: ${plan.name}. ${expiry.text}`,
      {
        ok: true,
        status: 200,
        organization: org,
        plan,
        key,
        expiresInDays: expiry.days,
        expiryWarning: expiry.warn,
      }
    )
  } catch (err) {
    if (err instanceof BeliqApiError) {
      const message =
        err.code === INVALID_API_KEY
          ? `beliq admin key rejected (${err.status} ${err.code}): ${err.message} An admin key also stops at its expiry. Check the key set in BELIQ_ADMIN_API_KEY.`
          : `Credential check failed (${err.status}${err.code ? ` ${err.code}` : ''}): ${err.message}`
      return ok(message, { ok: false, status: err.status, message })
    }
    if (retryClass(err) === 'budget') {
      const message = `Could not reach the beliq API: ${(err as Error).message}`
      return ok(message, { ok: false, status: 0, message })
    }
    throw err
  }
}

/** The setup item a tool of this server does today. Typed against the API's own item ids. */
const ITEM_WITH_A_TOOL: SetupStatus['items'][number]['id'] = 'dataKey'

function setupLine(item: SetupStatus['items'][number]): string {
  const head = `- ${item.id} (${item.required ? 'required' : 'optional'}): ${item.status}`
  if (item.status === 'done') return head
  if (item.status === 'human') {
    return `${head}. A person does this in the beliq dashboard${item.url ? `: ${item.url}` : ''}.`
  }
  if (item.id === ITEM_WITH_A_TOOL) return `${head}. beliq_create_api_key does this.`
  return `${head}. No tool of this server does this; a person does it in the beliq dashboard${item.url ? `: ${item.url}` : ''}.`
}

/** GET /v1/setup: the organization's checklist. */
export function runGetSetupStatus(deps: AdminDeps, signal?: AbortSignal): Promise<CallToolResult> {
  return guarded(async () => {
    const status = await deps.client.getSetup(signal)
    const head = status.complete
      ? 'Setup complete: every required item is done.'
      : 'Setup not complete: a required item is not done.'
    return ok([head, ...status.items.map(setupLine)].join('\n'), { ...status })
  })
}

function keyLine(key: ManagedApiKey): string {
  const state = key.revokedAt
    ? `revoked ${key.revokedAt}`
    : key.isDisabled
      ? 'disabled'
      : key.expiresAt
        ? `expires ${key.expiresAt}`
        : 'no expiry'
  const made = key.createdByKeyId ? `, created by admin key ${key.createdByKeyId}` : ''
  return `- ${key.name}: ${key.kind} key${key.mode ? `, ${key.mode}` : ''}, id ${key.id}, ${state}, last used ${key.lastUsedAt ?? 'never'}${made}`
}

/** GET /v1/api-keys: every key of the organization, without secrets. */
export function runListApiKeys(deps: AdminDeps, signal?: AbortSignal): Promise<CallToolResult> {
  return guarded(async () => {
    const keys = await deps.client.listKeys(signal)
    const text = keys.length ? [`${keys.length} API key(s):`, ...keys.map(keyLine)].join('\n') : 'The organization has no API keys.'
    return ok(text, { keys })
  })
}

/** GET /v1/api-keys/{id}: one key, without its secret. */
export function runGetApiKey(id: string, deps: AdminDeps, signal?: AbortSignal): Promise<CallToolResult> {
  return guarded(async () => {
    const key = await deps.client.getKey(id, signal)
    return ok(keyLine(key), { key })
  })
}

/** DELETE /v1/api-keys/{id}: revoke a data key an admin key created. */
export function runRevokeApiKey(id: string, deps: AdminDeps, signal?: AbortSignal): Promise<CallToolResult> {
  return guarded(async () => {
    const key = await deps.client.revokeKey(id, signal)
    return ok(`Revoked. ${keyLine(key)}`, { key })
  })
}

/**
 * POST /v1/api-keys, then the secret into a file, so it never enters the
 * model's context. The folder is checked before the key exists; a key whose
 * secret could not be written is revoked at once, since nobody can use it.
 */
export async function runCreateApiKey(
  input: CreateApiKeyBody,
  deps: AdminDeps,
  signal?: AbortSignal
): Promise<CallToolResult> {
  const inline = deps.config.secretDelivery === 'inline'
  let dir: string | undefined
  if (!inline) {
    try {
      dir = await prepareSecretsDir(deps.config.outputDir)
    } catch (err) {
      if (err instanceof SecretFileError) return errorResult(err.message)
      return errorResult(`Could not prepare the folder for the secret: ${(err as Error).message}`)
    }
  }
  return guarded(async () => {
    const { secret, ...key } = await deps.client.createKey({ name: input.name, mode: input.mode }, signal)
    if (inline) {
      return ok(
        `Created. ${keyLine(key)}\nSecret (shown once; BELIQ_SECRET_DELIVERY is inline): ${secret}`,
        { key, secret }
      )
    }
    let secretFile: string
    try {
      secretFile = await writeSecretFile(dir as string, key.id, secret)
    } catch (err) {
      const revoked = await deps.client.revokeKey(key.id).then(
        () => 'It has been revoked, since nobody can use it.',
        () => `Revoking it failed too: revoke key ${key.id} with beliq_revoke_api_key.`
      )
      return errorResult(`The key was created, but its secret could not be written: ${(err as Error).message} ${revoked}`)
    }
    return ok(
      `Created. ${keyLine(key)}\nThe secret is in ${secretFile}, readable by this user only. It is not in this result. Tell the person the path; do not read the file into the conversation.`,
      { key, secretFile }
    )
  }, ' The key may have been created all the same, with its secret lost: call beliq_list_api_keys before trying again, and revoke a key of that name made just now.')
}
