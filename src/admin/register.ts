import { readFileSync } from 'node:fs'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { CreateApiKeyBody } from './client.js'
import {
  runAdminCheckAccount,
  runCreateApiKey,
  runGetApiKey,
  runGetSetupStatus,
  runListApiKeys,
  runRevokeApiKey,
  type AdminDeps,
} from './run.js'

// The modes the API takes for a new data key, checked against the vendored
// spec in both directions: a mode added or dropped there fails the typecheck.
const MODES = ['live', 'test'] as const satisfies readonly CreateApiKeyBody['mode'][]
type MissingMode = Exclude<CreateApiKeyBody['mode'], (typeof MODES)[number]>
const everyMode: [MissingMode] extends [never] ? true : never = true
void everyMode

/** The setup skill, which is also the setup prompt's text. Shipped in the package and the bundle. */
const SETUP_SKILL = new URL('../../skill/beliq-setup-account/SKILL.md', import.meta.url)

/** The skill without its frontmatter. */
export function setupPromptText(): string {
  return readFileSync(SETUP_SKILL, 'utf8').replace(/^---\n[\s\S]*?\n---\n+/, '')
}

// No admin tool reaches past beliq's own API.
const read = (title: string): ToolAnnotations => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
})

const keyId = { id: z.string().uuid().describe('The key id, as beliq_list_api_keys gives it.') }

/** Register the admin tools and the setup prompt. The document tools are never registered beside them. */
export function registerAdminTools(server: McpServer, deps: AdminDeps): void {
  server.registerTool(
    'beliq_check_account',
    {
      title: 'beliq: Check Admin Key',
      description:
        'Verify the configured beliq admin key and report the organization, its plan, what the key may do, and when the key expires, with a warning inside 14 days of that. Calls GET /v1/org.',
      inputSchema: {},
      annotations: read('beliq: Check Admin Key'),
    },
    async (_args, extra) => runAdminCheckAccount(deps, extra.signal)
  )

  server.registerTool(
    'beliq_get_setup_status',
    {
      title: 'beliq: Get Setup Status',
      description:
        "Read the organization's setup checklist from GET /v1/setup: each item is done, todo, or human (a person does it in the beliq dashboard, at the link given), and required or optional. Read it first, and again after each change. Ask the user whether an optional item applies before acting on it.",
      inputSchema: {},
      annotations: read('beliq: Get Setup Status'),
    },
    async (_args, extra) => runGetSetupStatus(deps, extra.signal)
  )

  registerKeyTools(server, deps)
  registerSetupPrompt(server)
}

function registerKeyTools(server: McpServer, deps: AdminDeps): void {
  server.registerTool(
    'beliq_list_api_keys',
    {
      title: 'beliq: List API Keys',
      description: "List the organization's API keys, data and admin, without their secrets.",
      inputSchema: {},
      annotations: read('beliq: List API Keys'),
    },
    async (_args, extra) => runListApiKeys(deps, extra.signal)
  )

  server.registerTool(
    'beliq_get_api_key',
    {
      title: 'beliq: Get API Key',
      description: 'Read one API key of the organization, without its secret.',
      inputSchema: keyId,
      annotations: read('beliq: Get API Key'),
    },
    async (args, extra) => runGetApiKey(args.id, deps, extra.signal)
  )

  server.registerTool(
    'beliq_create_api_key',
    {
      title: 'beliq: Create API Key',
      description:
        'Create a data API key, live or test, for the document routes. The secret goes to a file only this user can read, and the result gives its path, not the secret. Ask the user for the name and whether the key is live or test first. A test key never bills, and the documents it makes are sandbox specimens. Calling it again creates a second key.',
      inputSchema: {
        name: z.string().min(1).describe('A name that says where the key will be used, such as "ERP export, test".'),
        mode: z.enum(MODES).describe('live, or test for a blq_test_ sandbox key.'),
      },
      annotations: {
        title: 'beliq: Create API Key',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args, extra) => runCreateApiKey(args, deps, extra.signal)
  )

  server.registerTool(
    'beliq_revoke_api_key',
    {
      title: 'beliq: Revoke API Key',
      description:
        'Revoke a data API key that an admin key created. Every program using it stops working. A key created in the dashboard, and an admin key, are managed in the dashboard only. Confirm the key with the user before revoking it.',
      inputSchema: keyId,
      annotations: {
        title: 'beliq: Revoke API Key',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, extra) => runRevokeApiKey(args.id, deps, extra.signal)
  )
}

function registerSetupPrompt(server: McpServer): void {
  const promptText = setupPromptText()
  server.registerPrompt(
    'beliq_setup_account',
    {
      title: 'beliq: Set Up Account',
      description:
        'Set up a beliq organization with the admin key: read the setup status, ask what applies, create what the tools can, and hand the rest to a person.',
    },
    () => ({ messages: [{ role: 'user', content: { type: 'text', text: promptText } }] })
  )
}
