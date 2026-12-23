import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { ParseResult } from '@beliq/sdk'
import { registerAllTools } from '../src/tools/register.js'
import type { BeliqClient } from '../src/deps.js'

// The parse result of a PDF carries pdfInput. A client that has listed the
// tools checks each structured result against the tool's outputSchema, so an
// undeclared field fails the call.

const here = path.dirname(fileURLToPath(import.meta.url))
const parsed = JSON.parse(readFileSync(path.join(here, 'fixtures', 'parse-result.json'), 'utf8')) as ParseResult
const unused = async (): Promise<never> => {
  throw new Error('unused')
}

describe('a parse of a PDF', () => {
  it('passes pdfInput on and says the PDF was not checked', async () => {
    const answer = {
      ...parsed,
      pdfInput: { containerChecked: false, attachmentName: 'factur-x.xml', attachmentFoundBy: 'associated-file', attachmentCandidates: 1 },
    } as ParseResult
    const client: BeliqClient = { livemode: false, parse: async () => answer, validate: unused, generate: unused, convert: unused, me: unused }
    const server = new McpServer({ name: 'beliq-mcp', version: 'test' })
    registerAllTools(server, { client, documentFolders: async () => ({ folders: [] }) })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const c = new Client({ name: 'test-client', version: 'test' })
    await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
    await c.listTools()

    const res = await c.callTool({ name: 'beliq_parse_einvoice', arguments: { document: '<x/>' } })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toMatchObject({ pdfInput: answer.pdfInput })
    const text = (res.content as { text: string }[]).map((x) => x.text).join('\n')
    expect(text).toContain(
      'PDF input: the invoice was read from the embedded XML "factur-x.xml" (found by associated-file). The PDF itself was not checked.'
    )
    await c.close()
  })
})
