import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { DocumentInput, ValidationResult } from '@beliq/sdk'
import { registerAllTools } from '../src/tools/register.js'
import { documentFolders } from '../src/documentFolders.js'
import type { BeliqClient } from '../src/deps.js'

// A documentPath goes through the server the way a client's call does, on a
// real filesystem, with the real folder source: BELIQ_DOCUMENT_DIRS as the
// server is given it, and roots as an MCP client answers roots/list.

const here = path.dirname(fileURLToPath(import.meta.url))
const valid = JSON.parse(await readFile(path.join(here, 'fixtures', 'validate-valid.json'), 'utf8')) as ValidationResult
const XML = '<rsm:CrossIndustryInvoice>on-disk</rsm:CrossIndustryInvoice>'

let base: string
let allowed: string
let outside: string
beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'beliq-mcp-paths-'))
  allowed = path.join(base, 'invoices')
  outside = path.join(base, 'invoices-private')
  await mkdir(allowed)
  await mkdir(outside)
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

interface Setup {
  configured?: string[]
  roots?: string[] | Error
}

async function connect({ configured = [], roots }: Setup) {
  const sent: DocumentInput[] = []
  const unused = async (): Promise<never> => {
    throw new Error('unused')
  }
  const client: BeliqClient = {
    livemode: false,
    validate: async (document) => {
      sent.push(document)
      return valid
    },
    parse: unused,
    generate: unused,
    convert: unused,
    me: unused,
  }
  const server = new McpServer({ name: 'beliq-mcp', version: 'test' })
  registerAllTools(server, { client, documentFolders: documentFolders(server.server, configured) })
  const c = new Client({ name: 'test-client', version: 'test' }, { capabilities: roots ? { roots: {} } : {} })
  if (roots) {
    c.setRequestHandler(ListRootsRequestSchema, async () => {
      if (roots instanceof Error) throw roots
      return { roots: roots.map((folder) => ({ uri: pathToFileURL(folder).href })) }
    })
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  const validate = async (documentPath: string) => {
    const res = await c.callTool({ name: 'beliq_validate_einvoice', arguments: { documentPath } })
    const text = (res.content as Array<{ text?: string }>).map((part) => part.text ?? '').join('\n')
    return { isError: res.isError === true, text }
  }
  return { validate, sent, close: () => c.close() }
}

function sentText(document: DocumentInput): string {
  return Buffer.from(document as Uint8Array).toString('utf8')
}

describe('a documentPath inside an allowed folder', () => {
  it('is read from a folder of BELIQ_DOCUMENT_DIRS and its bytes are sent', async () => {
    const file = path.join(allowed, 'invoice.xml')
    await writeFile(file, XML)
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(file)
    expect(res.isError).toBe(false)
    expect(s.sent.map(sentText)).toEqual([XML])
    await s.close()
  })

  it('is read from a root the client lists, in a subfolder of it', async () => {
    await mkdir(path.join(allowed, '2026'))
    const file = path.join(allowed, '2026', 'invoice.xml')
    await writeFile(file, XML)
    const s = await connect({ roots: [allowed] })
    expect((await s.validate(file)).isError).toBe(false)
    expect(s.sent).toHaveLength(1)
    await s.close()
  })

  it('is read when the path runs through a link to a place inside the folder', async () => {
    await writeFile(path.join(allowed, 'invoice.xml'), XML)
    await symlink(path.join(allowed, 'invoice.xml'), path.join(allowed, 'latest.xml'))
    const s = await connect({ configured: [allowed] })
    expect((await s.validate(path.join(allowed, 'latest.xml'))).isError).toBe(false)
    expect(s.sent.map(sentText)).toEqual([XML])
    await s.close()
  })

  it('is read when the allowed folder is itself reached through a link', async () => {
    await writeFile(path.join(allowed, 'invoice.xml'), XML)
    const linked = path.join(base, 'linked-invoices')
    await symlink(allowed, linked)
    const s = await connect({ configured: [linked] })
    expect((await s.validate(path.join(allowed, 'invoice.xml'))).isError).toBe(false)
    await s.close()
  })
})

describe('a documentPath outside every allowed folder is refused before it is read', () => {
  it('in a sibling folder whose name starts like the allowed one', async () => {
    const file = path.join(outside, 'invoice.xml')
    await writeFile(file, XML)
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(file)
    expect(res.isError).toBe(true)
    expect(res.text).toContain(`is outside the folders this server may read: ${allowed}.`)
    expect(res.text).toContain('BELIQ_DOCUMENT_DIRS')
    expect(s.sent).toHaveLength(0)
    await s.close()
  })

  it('named with .. from inside the folder', async () => {
    await writeFile(path.join(outside, 'invoice.xml'), XML)
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(`${allowed}${path.sep}..${path.sep}invoices-private${path.sep}invoice.xml`)
    expect(res.isError).toBe(true)
    expect(res.text).toContain('is outside the folders')
    expect(s.sent).toHaveLength(0)
    await s.close()
  })

  it('through a link inside the folder that points outside it', async () => {
    const target = path.join(outside, 'invoice.xml')
    await writeFile(target, XML)
    await symlink(target, path.join(allowed, 'innocent.xml'))
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(path.join(allowed, 'innocent.xml'))
    expect(res.isError).toBe(true)
    expect(res.text).toContain(`(it resolves to ${target})`)
    expect(s.sent).toHaveLength(0)
    await s.close()
  })

  it('when no folder is allowed at all', async () => {
    const file = path.join(allowed, 'invoice.xml')
    await writeFile(file, XML)
    const s = await connect({})
    const res = await s.validate(file)
    expect(res.isError).toBe(true)
    expect(res.text).toContain('this server may read no folder')
    expect(s.sent).toHaveLength(0)
    await s.close()
  })

  it('through a link outside the folder that points into it', async () => {
    await writeFile(path.join(allowed, 'invoice.xml'), XML)
    await symlink(allowed, path.join(outside, 'shortcut'))
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(path.join(outside, 'shortcut', 'invoice.xml'))
    expect(res.isError).toBe(true)
    expect(res.text).toContain('is outside the folders')
    expect(s.sent).toHaveLength(0)
    await s.close()
  })

  it('with the same answer whether or not the file exists', async () => {
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(path.join(outside, 'no-such-file.xml'))
    expect(res.isError).toBe(true)
    expect(res.text).toContain('is outside the folders')
    await s.close()
  })

  it('when the client declares roots but fails to list them, and says so', async () => {
    const file = path.join(allowed, 'invoice.xml')
    await writeFile(file, XML)
    const s = await connect({ roots: new Error('roots are broken here') })
    const res = await s.validate(file)
    expect(res.isError).toBe(true)
    expect(res.text).toContain("The MCP client's roots could not be listed")
    expect(res.text).toContain('roots are broken here')
    expect(s.sent).toHaveLength(0)
    await s.close()
  })
})

describe('the folders of BELIQ_DOCUMENT_DIRS still count', () => {
  it('when the client lists other roots', async () => {
    const file = path.join(allowed, 'invoice.xml')
    await writeFile(file, XML)
    const s = await connect({ configured: [allowed], roots: [outside] })
    expect((await s.validate(file)).isError).toBe(false)
    await s.close()
  })

  it('when the client fails to list its roots', async () => {
    const file = path.join(allowed, 'invoice.xml')
    await writeFile(file, XML)
    const s = await connect({ configured: [allowed], roots: new Error('roots are broken here') })
    expect((await s.validate(file)).isError).toBe(false)
    await s.close()
  })
})

describe('a file inside an allowed folder', () => {
  it('that does not exist comes back as a read error', async () => {
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(path.join(allowed, 'missing.xml'))
    expect(res.isError).toBe(true)
    expect(res.text).toContain('Could not read the document')
    await s.close()
  })

  it('that is a folder is refused', async () => {
    await mkdir(path.join(allowed, 'sub'))
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(path.join(allowed, 'sub'))
    expect(res.isError).toBe(true)
    expect(res.text).toContain('is not a file')
    await s.close()
  })

  it('that starts like neither XML nor a PDF is refused and none of it sent', async () => {
    const file = path.join(allowed, 'id_ed25519')
    await writeFile(file, '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n')
    const s = await connect({ configured: [allowed] })
    const res = await s.validate(file)
    expect(res.isError).toBe(true)
    expect(res.text).toContain('does not start like an XML document or a PDF, so none of it was sent')
    expect(s.sent).toHaveLength(0)
    await s.close()
  })

  it('that is empty is refused', async () => {
    const file = path.join(allowed, 'empty.xml')
    await writeFile(file, '')
    const s = await connect({ configured: [allowed] })
    expect((await s.validate(file)).isError).toBe(true)
    expect(s.sent).toHaveLength(0)
    await s.close()
  })

  it.each([
    ['a PDF', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(4096, 0x20)])],
    ['XML with a UTF-8 byte order mark and leading white space', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`\r\n  ${XML}`)])],
    ['XML in UTF-16 with its byte order mark', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(XML, 'utf16le')])],
  ])('that is %s is sent whole', async (_kind, bytes) => {
    const file = path.join(allowed, 'document')
    await writeFile(file, bytes)
    const s = await connect({ configured: [allowed] })
    expect((await s.validate(file)).isError).toBe(false)
    expect(Buffer.from(s.sent[0] as Uint8Array).equals(bytes)).toBe(true)
    await s.close()
  })
})
