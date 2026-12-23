import path from 'node:path'
import { DEFAULT_BASE_URL } from '@beliq/sdk'

/** The prefix of an admin key, which manages an organization and cannot run a document route. */
export const ADMIN_KEY_PREFIX = 'blq_admin_'

interface Common {
  baseUrl: string
  /** How the key is sent to beliq: X-API-Key (default) or Authorization: Bearer. */
  auth: 'header' | 'bearer'
}

/** The document server: validate, parse, generate, convert, with a data key. */
export interface DocumentConfig extends Common {
  mode: 'document'
  apiKey: string
  /** Folders a documentPath may name besides the client's roots, from BELIQ_DOCUMENT_DIRS. */
  documentDirs: string[]
}

/**
 * The admin server: the organization's setup and its data keys, with an admin
 * key. A new key's secret goes to a file under outputDir, or into the tool
 * result when the person who set the server up chose `inline`.
 */
export interface AdminConfig extends Common {
  mode: 'admin'
  adminApiKey: string
  outputDir?: string
  secretDelivery: 'file' | 'inline'
}

export type Config = DocumentConfig | AdminConfig

/**
 * Build the typed config from the environment. Throws, so the server stops
 * before it connects, when no key is set, when both are, or when a key is in
 * the variable of the other kind.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.BELIQ_API_KEY?.trim()
  const adminApiKey = env.BELIQ_ADMIN_API_KEY?.trim()
  const baseUrl = (env.BELIQ_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '')
  const auth = env.BELIQ_AUTH?.trim().toLowerCase() === 'bearer' ? 'bearer' : 'header'

  if (apiKey && adminApiKey) {
    throw new Error(
      'BELIQ_API_KEY and BELIQ_ADMIN_API_KEY are both set. Set one: the admin key runs in a server entry of its own, never in the same client project as the document server.'
    )
  }
  if (apiKey?.startsWith(ADMIN_KEY_PREFIX)) {
    throw new Error(
      `BELIQ_API_KEY holds an admin key (${ADMIN_KEY_PREFIX}). Set it in BELIQ_ADMIN_API_KEY instead, in a server entry of its own.`
    )
  }
  if (adminApiKey) return adminConfig(adminApiKey, env, { baseUrl, auth })
  if (!apiKey) {
    throw new Error(
      'BELIQ_API_KEY is required. Create a key in the beliq dashboard under API Keys and set it in the MCP server env. For the admin tools, set an admin key in BELIQ_ADMIN_API_KEY instead.'
    )
  }
  return { mode: 'document', apiKey, baseUrl, auth, documentDirs: documentDirs(env) }
}

/** BELIQ_DOCUMENT_DIRS lists absolute folders, separated like PATH: by `:`, or `;` on Windows. */
function documentDirs(env: NodeJS.ProcessEnv): string[] {
  const dirs = (env.BELIQ_DOCUMENT_DIRS ?? '')
    .split(path.delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0)
  const relative = dirs.find((dir) => !path.isAbsolute(dir))
  if (relative) {
    throw new Error(
      `BELIQ_DOCUMENT_DIRS names '${relative}', which is not an absolute path. List absolute folders, separated by '${path.delimiter}'.`
    )
  }
  return dirs
}

function adminConfig(adminApiKey: string, env: NodeJS.ProcessEnv, common: Common): AdminConfig {
  if (!adminApiKey.startsWith(ADMIN_KEY_PREFIX)) {
    throw new Error(
      `BELIQ_ADMIN_API_KEY does not hold an admin key: it does not start with ${ADMIN_KEY_PREFIX}. Put the admin key from the beliq dashboard there.`
    )
  }
  const delivery = env.BELIQ_SECRET_DELIVERY?.trim().toLowerCase() || 'file'
  if (delivery !== 'file' && delivery !== 'inline') {
    throw new Error(`BELIQ_SECRET_DELIVERY is '${delivery}'. Use file (the default) or inline.`)
  }
  const outputDir = env.BELIQ_OUTPUT_DIR?.trim() || undefined
  return { mode: 'admin', adminApiKey, ...common, outputDir, secretDelivery: delivery }
}
