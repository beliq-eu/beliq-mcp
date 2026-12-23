#!/usr/bin/env node
// On stdio, stdout carries the JSON-RPC protocol. All diagnostics MUST go to
// stderr; a stray console.log anywhere reachable from the running server
// corrupts the protocol stream.
import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createAdminClient } from './admin/client.js'
import { registerAdminTools } from './admin/register.js'
import { createClient } from './client.js'
import { loadConfig } from './config.js'
import { documentFolders } from './documentFolders.js'
import { registerAllTools } from './tools/register.js'

const require = createRequire(import.meta.url)
const { version } = require('../package.json') as { version: string }

async function main(): Promise<void> {
  let config
  try {
    config = loadConfig()
  } catch (err) {
    console.error(`[beliq-mcp] ${(err as Error).message}`)
    process.exit(1)
  }

  const server = new McpServer({ name: 'beliq-mcp', version })
  // One kind of tool per process: the admin tools never share a server with
  // the document tools, which read invoices from strangers.
  if (config.mode === 'admin') {
    registerAdminTools(server, { client: createAdminClient(config), config })
  } else {
    registerAllTools(server, {
      client: createClient(config),
      documentFolders: documentFolders(server.server, config.documentDirs),
    })
  }

  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error(`[beliq-mcp] v${version} ready on stdio, ${config.mode} mode (base ${config.baseUrl})`)
}

main().catch((err) => {
  console.error('[beliq-mcp] fatal:', err)
  process.exit(1)
})
