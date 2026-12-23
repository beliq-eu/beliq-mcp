import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { BeliqApiError } from '@beliq/sdk'
import type {
  AccountInfo,
  ApiErrorCode,
  ConvertResult,
  GenerateInput,
  GenerateResult,
  LostElement,
  LostElementsTruncated,
  ParseResult,
  ValidationResult,
} from '@beliq/sdk'
import { registerAllTools } from '../src/tools/register.js'
import type { BeliqClient } from '../src/deps.js'
import { CONVERT_META_FIELDS, CONVERT_RESULT_FIELDS, GENERATE_META_FIELDS, GENERATE_RESULT_FIELDS } from '../src/schema.js'

// A full MCP round-trip over an in-memory transport. The injected client is a
// fake that RECORDS the arguments it was called with and RETURNS recorded
// fixtures, so each test asserts the real input-mapping (what the SDK was asked
// to do) and the real result-shaping (text + structuredContent), not a mock
// echoing what it was told.

const here = path.dirname(fileURLToPath(import.meta.url))
const load = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(here, 'fixtures', name), 'utf8'))

interface DocCall {
  document: unknown
  options: unknown
}

interface Recorder {
  client: BeliqClient
  validateCalls: DocCall[]
  parseCalls: DocCall[]
  generateCalls: GenerateInput[]
  convertCalls: DocCall[]
}

/** The text line of a document a `blq_test_` key produced. */
const SANDBOX_LINE = 'Made with a test key: a sandbox specimen, marked as one, and not a production invoice.'
const GENERATED_XML = '<rsm:CrossIndustryInvoice>generated</rsm:CrossIndustryInvoice>'
const CONVERTED_XML = '<Invoice>converted</Invoice>'
const GENERATED_VALIDATION = {
  valid: true,
  format: 'cii',
  errors: [],
  warnings: [],
  schematronVersion: 'XRechnung-2.5.0',
  verificationBadge: 'independently-rule-checked',
  verificationBadgeLabel: 'Community-checked',
  driftCheckedAt: '2026-10-10T02:00:00.000Z',
} as unknown as ValidationResult

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])

// The worked example of https://docs.beliq.eu/api-reference/convert/#lostelement-schema
const ENDPOINT_STRIPPED = 'Peppol endpoint stripped (target is not peppol-bis)'
const LOST_ELEMENTS: LostElement[] = [
  {
    path: '/Invoice/{urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2}AccountingSupplierParty/{urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2}Party/cbc:EndpointID',
    value: null,
    reason: ENDPOINT_STRIPPED,
    severity: 'info',
    acceptableLoss: true,
  },
  {
    path: '/Invoice/{urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2}AccountingCustomerParty/{urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2}Party/cbc:EndpointID',
    value: null,
    reason: ENDPOINT_STRIPPED,
    severity: 'info',
    acceptableLoss: true,
  },
]

function startsLikePdf(document: unknown): boolean {
  return document instanceof Uint8Array && Buffer.from(document.subarray(0, 5)).toString('latin1') === '%PDF-'
}

function recordingClient(
  over: { validate?: ValidationResult; generated?: ValidationResult; parse?: ParseResult; livemode?: boolean } = {}
): Recorder {
  const validateCalls: DocCall[] = []
  const parseCalls: DocCall[] = []
  const generateCalls: GenerateInput[] = []
  const convertCalls: DocCall[] = []
  const livemode = over.livemode ?? false
  const client: BeliqClient = {
    livemode,
    async validate(document, options) {
      validateCalls.push({ document, options })
      return over.validate ?? (load('validate-invalid.json') as ValidationResult)
    },
    async parse(document, options) {
      parseCalls.push({ document, options })
      return over.parse ?? (load('parse-result.json') as ParseResult)
    },
    async generate(input): Promise<GenerateResult> {
      generateCalls.push(input)
      if (input.output === 'pdf') {
        return {
          contentType: 'application/pdf',
          bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
          sha256: 'pdf-sha256',
          validationResult: over.generated ?? GENERATED_VALIDATION,
          meta: { schematronVersion: 'XRechnung-2.5.0', pdfKind: 'hybrid', rulesetSha256: 'ruleset-1', livemode },
        }
      }
      return {
        contentType: 'application/xml',
        bytes: Buffer.from(GENERATED_XML, 'utf8'),
        xml: GENERATED_XML,
        sha256: 'xml-sha256',
        validationResult: over.generated ?? GENERATED_VALIDATION,
        meta: { schematronVersion: 'XRechnung-2.5.0', rulesetSha256: 'ruleset-1', livemode },
      }
    },
    async convert(document, options): Promise<ConvertResult> {
      convertCalls.push({ document, options })
      // As the API does: a PDF comes back only for a hybrid PDF source that
      // already is the hybrid target. An XML source gets XML for every target.
      const hybridTarget = options.targetFormat === 'facturx' || options.targetFormat === 'zugferd'
      if (hybridTarget && startsLikePdf(document)) {
        return {
          contentType: 'application/pdf',
          bytes: PDF_BYTES,
          meta: { sourceFormat: 'cii', targetFormat: options.targetFormat, profileDetected: 'en16931', livemode },
        }
      }
      return {
        contentType: 'application/xml',
        bytes: Buffer.from(CONVERTED_XML, 'utf8'),
        meta: {
          sourceFormat: 'cii',
          targetFormat: options.targetFormat,
          lostElementsCount: 2,
          lostElements: LOST_ELEMENTS,
          livemode,
        },
      }
    },
    async me() {
      return { ...(load('account.json') as AccountInfo), livemode }
    },
  }
  return { client, validateCalls, parseCalls, generateCalls, convertCalls }
}

async function connect(client: BeliqClient): Promise<Client> {
  const server = new McpServer({ name: 'beliq-mcp', version: 'test' })
  registerAllTools(server, { client, documentFolders: async () => ({ folders: [tmpDir] }) })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'test-client', version: 'test' })
  await Promise.all([server.connect(serverTransport), c.connect(clientTransport)])
  // A client that has listed the tools checks each structured result against the tool's
  // advertised outputSchema, as MCP clients do. Without this, a field the schema forbids passes.
  await c.listTools()
  return c
}

function textOf(res: Awaited<ReturnType<Client['callTool']>>): string {
  return (res.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? '').join('\n')
}

const MINIMAL_INVOICE = {
  number: 'INV-2026-001',
  issueDate: '2026-01-15',
  currencyCode: 'EUR',
  seller: { name: 'Seller GmbH', address: { city: 'Berlin', postalCode: '10115', countryCode: 'DE' } },
  buyer: { name: 'Buyer GmbH', address: { city: 'Munich', postalCode: '80331', countryCode: 'DE' } },
  lines: [
    {
      description: 'Consulting',
      quantity: 10,
      unitCode: 'HUR',
      unitPrice: 100,
      lineTotal: 1000,
      vatRate: 19,
      vatCategoryCode: 'S',
    },
  ],
  totalNetAmount: 1000,
  totalTaxAmount: 190,
  totalGrossAmount: 1190,
}

let tmpDir: string
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'beliq-mcp-'))
})
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

describe('beliq MCP server (in-memory round-trip)', () => {
  it('advertises exactly the validate, parse, generate, convert, and check-account tools', async () => {
    const { client } = recordingClient()
    const c = await connect(client)
    const { tools } = await c.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'beliq_check_account',
      'beliq_convert_einvoice',
      'beliq_generate_einvoice',
      'beliq_parse_einvoice',
      'beliq_validate_einvoice',
    ])
    await c.close()
  })

  it('maps inline document + options onto the validate call and shapes the result', async () => {
    const { client, validateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_validate_einvoice',
      arguments: { document: '<rsm:CrossIndustryInvoice/>', format: 'cii', franceCtc: true },
    })

    expect(res.isError).toBeFalsy()
    expect(validateCalls).toHaveLength(1)
    expect(validateCalls[0].document).toBe('<rsm:CrossIndustryInvoice/>')
    expect(validateCalls[0].options).toEqual({ format: 'cii', franceCtc: true, signal: expect.any(AbortSignal) })

    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.valid).toBe(false)
    expect(sc.format).toBe('cii')
    expect(sc.livemode).toBe(false)
    expect(sc.errorCount).toBe(1)
    expect(sc.warningCount).toBe(1)
    expect((sc.errors as Array<{ ruleId: string }>)[0].ruleId).toBe('BR-DE-15')

    const text = textOf(res)
    expect(text).toContain('INVALID')
    expect(text).toContain('BR-DE-15')
    await c.close()
  })

  // The engine's hint for a German unit short form, as API document 0.34.0 shapes it.
  const UNIT_HINT = {
    value: 'm2',
    candidates: [{ code: 'MTK', name: 'square metre' }],
    text: 'The unit code "m2" is not on the UN/ECE Recommendation 20 and 21 code list. Suggested code for the German short form "m2": MTK (square metre).',
  }
  const HINTED_FINDING = {
    ruleId: 'BR-CL-23',
    severity: 'warning',
    message: '[BR-CL-23]-Unit code MUST be coded according to the UN/ECE Recommendation 20 with Rec 21 extension',
    hint: UNIT_HINT,
  }

  it('passes a finding hint on in the structured result and appends its text to the finding', async () => {
    const base = load('validate-invalid.json') as ValidationResult
    const answer = { ...base, warnings: [...base.warnings, HINTED_FINDING] } as ValidationResult
    const c = await connect(recordingClient({ validate: answer }).client)
    const res = await c.callTool({ name: 'beliq_validate_einvoice', arguments: { document: '<x/>' } })
    expect(res.isError).toBeFalsy()
    const sc = res.structuredContent as { warnings: Array<{ hint?: unknown }> }
    expect(sc.warnings.at(-1)?.hint).toEqual(UNIT_HINT)
    expect(textOf(res)).toContain(`- BR-CL-23 (warning): ${HINTED_FINDING.message} Hint: ${UNIT_HINT.text}`)
    await c.close()
  })

  it('passes a finding hint on in the validationResult of a generated document', async () => {
    // xrechnung answers 200 with BR-CL-23 as a warning, so the hint rides on a successful generate.
    const generated = { ...GENERATED_VALIDATION, warnings: [HINTED_FINDING] } as unknown as ValidationResult
    const c = await connect(recordingClient({ generated }).client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { invoice: MINIMAL_INVOICE, standard: 'xrechnung' },
    })
    expect(res.isError).toBeFalsy()
    const sc = res.structuredContent as { validationResult: { warnings: Array<{ hint?: unknown }> } }
    expect(sc.validationResult.warnings[0].hint).toEqual(UNIT_HINT)
    await c.close()
  })

  // The live-validate-* fixtures are answers of the live API, recorded on
  // 2026-10-11 at document version 0.15.0 and stored as they came.
  it.each([
    'live-validate-authority.json',
    'live-validate-schema.json',
    'live-validate-nobadge.json',
    'live-validate-france-previous.json',
    'live-validate-france-latest.json',
  ])('passes every field of %s on in the structured result', async (name) => {
    const answer = load(name) as ValidationResult
    const c = await connect(recordingClient({ validate: answer }).client)
    const res = await c.callTool({ name: 'beliq_validate_einvoice', arguments: { document: '<x/>' } })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toEqual({
      ...answer,
      livemode: false,
      errorCount: answer.errors.length,
      warningCount: answer.warnings.length,
    })
    await c.close()
  })

  it('returns a France CTC block as a normal result that leads with it', async () => {
    const answer = load('live-validate-france-previous.json') as ValidationResult
    const c = await connect(recordingClient({ validate: answer }).client)
    const res = await c.callTool({ name: 'beliq_validate_einvoice', arguments: { document: '<x/>' } })
    expect(res.isError).toBeFalsy()
    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.valid).toBe(true)
    expect(sc.franceCtcBlockingRuleIds).toEqual(answer.franceCtcBlockingRuleIds)
    expect(textOf(res).split('\n')[0]).toContain(answer.franceCtcBlockingRuleIds?.join(', '))
    expect(textOf(res).split('\n')[1]).toMatch(/^Validation: VALID \(Authority-checked\)/)
    await c.close()
  })

  it('passes pdfInput on and says in the text that the PDF was not checked', async () => {
    const answer = {
      ...(load('live-validate-authority.json') as ValidationResult),
      pdfInput: { containerChecked: false, attachmentFoundBy: 'embedded-file', attachmentCandidates: 1 },
    } as ValidationResult
    const c = await connect(recordingClient({ validate: answer }).client)
    const res = await c.callTool({ name: 'beliq_validate_einvoice', arguments: { document: '<x/>' } })
    expect((res.structuredContent as Record<string, unknown>).pdfInput).toEqual(answer.pdfInput)
    expect(textOf(res)).toContain('(found by embedded-file). The PDF itself was not checked.')
    await c.close()
  })

  it('reads documentPath from disk and forwards the file bytes to validate', async () => {
    const { client, validateCalls } = recordingClient()
    const c = await connect(client)
    const xml = '<rsm:CrossIndustryInvoice>on-disk</rsm:CrossIndustryInvoice>'
    const filePath = path.join(tmpDir, 'invoice.xml')
    await writeFile(filePath, xml, 'utf8')

    const res = await c.callTool({
      name: 'beliq_validate_einvoice',
      arguments: { documentPath: filePath },
    })

    expect(res.isError).toBeFalsy()
    expect(validateCalls).toHaveLength(1)
    const sent = validateCalls[0].document
    expect(Buffer.isBuffer(sent)).toBe(true)
    expect(Buffer.from(sent as Uint8Array).toString('utf8')).toBe(xml)
    await c.close()
  })

  it('rejects a validate call that supplies neither document nor documentPath', async () => {
    const { client, validateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({ name: 'beliq_validate_einvoice', arguments: {} })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/exactly one of document/i)
    expect(validateCalls).toHaveLength(0)
    await c.close()
  })

  it('rejects a validate input that violates the schema (unknown format)', async () => {
    const { client } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_validate_einvoice',
      arguments: { document: '<x/>', format: 'bogus' },
    })
    expect(res.isError).toBe(true)
    await c.close()
  })

  it('parses an inline document and returns the structured invoice', async () => {
    const { client, parseCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_parse_einvoice',
      arguments: { document: '<rsm:CrossIndustryInvoice/>', format: 'cii' },
    })

    expect(res.isError).toBeFalsy()
    expect(parseCalls).toHaveLength(1)
    expect(parseCalls[0].document).toBe('<rsm:CrossIndustryInvoice/>')
    expect(parseCalls[0].options).toEqual({ format: 'cii', signal: expect.any(AbortSignal) })

    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.format).toBe('cii')
    expect(sc.profileDetected).toBe('xrechnung')
    expect((sc.invoice as { number: string }).number).toBe('INV-2026-001')

    expect(textOf(res)).toContain('Parsed a cii')
    expect(textOf(res)).toContain('INV-2026-001')
    await c.close()
  })

  it('passes the parse warnings and the other fields of the API result on', async () => {
    const warnings = load('live-parse-warnings.json') as ParseResult['warnings']
    const answer = {
      ...(load('parse-result.json') as ParseResult),
      profileUrn: 'urn:cen.eu:en16931:2017',
      warnings,
    } as ParseResult
    const c = await connect(recordingClient({ parse: answer }).client)
    const res = await c.callTool({ name: 'beliq_parse_einvoice', arguments: { document: '<x/>' } })
    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toEqual(answer)
    expect(textOf(res)).toContain('- PARSE_NOT_RETURNED: ')
    await c.close()
  })

  it('passes the whole verdict of a generate on, with its check depth in the text', async () => {
    const c = await connect(recordingClient({ livemode: true }).client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', invoice: MINIMAL_INVOICE },
    })
    const sc = res.structuredContent as { validationResult: Record<string, unknown> }
    expect(sc.validationResult).toEqual(GENERATED_VALIDATION)
    expect(textOf(res).split('\n')[0]).toBe(
      'Generated a xrechnung xml document, checked against Schematron XRechnung-2.5.0, Community-checked. Document sha256 xml-sha256; verdict VALID.'
    )
    await c.close()
  })

  it('generates XML inline and defaults verify to true', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', invoice: MINIMAL_INVOICE },
    })

    expect(res.isError).toBeFalsy()
    expect(generateCalls).toHaveLength(1)
    expect(generateCalls[0].standard).toBe('xrechnung')
    expect(generateCalls[0].output).toBe('xml')
    expect(generateCalls[0].verify).toBe(true)
    // Always sealed so the seal (sha256 + verdict) is available to cite.
    expect(generateCalls[0].seal).toBe(true)
    expect(generateCalls[0].invoice.number).toBe('INV-2026-001')

    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.output).toBe('xml')
    expect(sc.xml).toBe(GENERATED_XML)
    expect(sc.outputPath).toBeUndefined()
    expect(sc.sha256).toBe('xml-sha256')
    expect(sc.rulesetSha256).toBe('ruleset-1')
    expect(sc.livemode).toBe(false)
    expect((sc.validationResult as { valid: boolean }).valid).toBe(true)
    expect(textOf(res)).toContain(GENERATED_XML)
    expect(textOf(res)).toContain('sha256 xml-sha256')
    await c.close()
  })

  it('preserves invoice fields not in the schema shape (passthrough)', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: {
        standard: 'xrechnung',
        invoice: { ...MINIMAL_INVOICE, dueDate: '2026-02-15', buyerReference: 'PO-42' },
      },
    })

    expect(res.isError).toBeFalsy()
    const sent = generateCalls[0].invoice as unknown as Record<string, unknown>
    expect(sent.dueDate).toBe('2026-02-15')
    expect(sent.buyerReference).toBe('PO-42')
    await c.close()
  })

  it('writes a generated PDF to outputPath and reports the path', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const outPath = path.join(tmpDir, 'invoice.pdf')
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'facturx', output: 'pdf', outputPath: outPath, invoice: MINIMAL_INVOICE },
    })

    expect(res.isError).toBeFalsy()
    expect(generateCalls[0].output).toBe('pdf')

    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.output).toBe('pdf')
    expect(sc.outputPath).toBe(outPath)
    expect(sc.bytesWritten).toBe(5)
    expect(sc.xml).toBeUndefined()

    const written = await readFile(outPath)
    expect(written.length).toBe(5)
    expect(written[0]).toBe(0x25) // '%', the start of a PDF header
    expect(textOf(res)).toContain('Written to')
    await c.close()
  })

  // PDF output on an XML-only standard is a hard 400 unless the request names a
  // visual to render, and the tool exposes no other way to ask for one.
  it('asks for the default visual on PDF output and for none on XML', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: {
        standard: 'xrechnung',
        output: 'pdf',
        outputPath: path.join(tmpDir, 'visual.pdf'),
        invoice: MINIMAL_INVOICE,
      },
    })
    await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', invoice: MINIMAL_INVOICE },
    })

    expect(generateCalls).toHaveLength(2)
    expect(generateCalls[0].template).toBe('standard')
    expect(generateCalls[1].template).toBeUndefined()
    await c.close()
  })

  // The pairing check covers the hybrid family only. xrechnung's own table holds
  // just 'xrechnung', so an unguarded check would refuse a call the SDK makes
  // fine by dropping the profile, as the field description promises.
  it('does not refuse facturxProfile outside the Factur-X / ZUGFeRD family', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', facturxProfile: 'en16931', invoice: MINIMAL_INVOICE },
    })
    expect(res.isError).toBeFalsy()
    expect(generateCalls).toHaveLength(1)
    await c.close()
  })

  it('refuses extended-ctc-fr on zugferd before calling the API, naming the legal profiles', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: {
        standard: 'zugferd',
        output: 'pdf',
        outputPath: path.join(tmpDir, 'ctc.pdf'),
        facturxProfile: 'extended-ctc-fr',
        invoice: MINIMAL_INVOICE,
      },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('basicwl, en16931, extended')
    expect(generateCalls).toHaveLength(0)
    await c.close()
  })

  it('passes extended-ctc-fr through on facturx', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: {
        standard: 'facturx',
        output: 'pdf',
        outputPath: path.join(tmpDir, 'ctc-fx.pdf'),
        facturxProfile: 'extended-ctc-fr',
        invoice: MINIMAL_INVOICE,
      },
    })
    expect(res.isError).toBeFalsy()
    expect(generateCalls[0].facturxProfile).toBe('extended-ctc-fr')
    await c.close()
  })

  it('rejects a PDF generate that omits outputPath, before calling the API', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'facturx', output: 'pdf', invoice: MINIMAL_INVOICE },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/outputPath/)
    expect(generateCalls).toHaveLength(0)
    await c.close()
  })

  it('refuses an existing file at outputPath before calling the API', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const outPath = path.join(tmpDir, 'exists.xml')
    await writeFile(outPath, 'keep me', 'utf8')

    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', outputPath: outPath, invoice: MINIMAL_INVOICE },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/already exists/)
    // A generate is a paid call: a path that cannot be written must not cost a document.
    expect(generateCalls).toHaveLength(0)
    // The existing file is left untouched.
    expect(await readFile(outPath, 'utf8')).toBe('keep me')
    await c.close()
  })

  it('refuses an outputPath whose directory is missing before calling the API', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', outputPath: path.join(tmpDir, 'missing', 'inv.xml'), invoice: MINIMAL_INVOICE },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/Cannot write to the directory of outputPath/)
    expect(generateCalls).toHaveLength(0)
    await c.close()
  })

  it('says in the text that a test key generated a sandbox specimen', async () => {
    const { client } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', invoice: MINIMAL_INVOICE },
    })
    expect(textOf(res).split('\n')[0]).toContain(SANDBOX_LINE)
    await c.close()
  })

  it('generates for a national XSD standard, which the API accepts', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'fatturapa', invoice: MINIMAL_INVOICE },
    })
    expect(res.isError).toBeFalsy()
    expect(generateCalls).toHaveLength(1)
    expect(generateCalls[0]).toMatchObject({ standard: 'fatturapa' })
    await c.close()
  })

  it('rejects a generate for a standard the API does not accept', async () => {
    const { client, generateCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'sdi_messaggio', invoice: MINIMAL_INVOICE },
    })
    expect(res.isError).toBe(true)
    expect(generateCalls).toHaveLength(0)
    await c.close()
  })

  it('surfaces an API error from generate as a tool error the model can act on', async () => {
    const client: BeliqClient = {
      livemode: false,
      validate: async () => load('validate-invalid.json') as ValidationResult,
      parse: async () => load('parse-result.json') as ParseResult,
      me: async () => load('account.json') as AccountInfo,
      convert: async () => {
        throw new Error('unused')
      },
      generate: async () => {
        throw new BeliqApiError('Invoice failed validation', { status: 422, code: 'INVALID_INVOICE' })
      },
    }
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', invoice: MINIMAL_INVOICE },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/422/)
    expect(textOf(res)).toMatch(/INVALID_INVOICE/)
    await c.close()
  })

  it('converts an inline document to an XML target and reports lost elements inline', async () => {
    const { client, convertCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { document: '<rsm:CrossIndustryInvoice/>', targetFormat: 'ubl', sourceFormat: 'cii' },
    })

    expect(res.isError).toBeFalsy()
    expect(convertCalls).toHaveLength(1)
    expect(convertCalls[0].document).toBe('<rsm:CrossIndustryInvoice/>')
    expect(convertCalls[0].options).toMatchObject({ targetFormat: 'ubl', sourceFormat: 'cii' })

    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.output).toBe('xml')
    expect(sc.targetFormat).toBe('ubl')
    expect(sc.xml).toBe(CONVERTED_XML)
    expect(sc.lostElementsCount).toBe(2)
    expect(sc.lostElements).toEqual(LOST_ELEMENTS)
    expect(sc.outputPath).toBeUndefined()

    const text = textOf(res)
    expect(text).toContain('Converted cii to ubl')
    expect(text).toContain('The engine recorded 2 source elements with no target equivalent.')
    expect(text).toContain(CONVERTED_XML)
    await c.close()
  })

  it('writes the PDF a hybrid PDF source comes back as to outputPath', async () => {
    const { client, convertCalls } = recordingClient()
    const c = await connect(client)
    const srcPath = path.join(tmpDir, 'src.pdf')
    await writeFile(srcPath, PDF_BYTES)
    const outPath = path.join(tmpDir, 'converted.pdf')
    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { documentPath: srcPath, targetFormat: 'facturx', outputPath: outPath },
    })

    expect(res.isError).toBeFalsy()
    expect(convertCalls[0].options).toMatchObject({ targetFormat: 'facturx' })

    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.output).toBe('pdf')
    expect(sc.outputPath).toBe(outPath)
    expect(sc.bytesWritten).toBe(5)
    expect(sc.xml).toBeUndefined()

    const written = await readFile(outPath)
    expect(written.length).toBe(5)
    expect(written[0]).toBe(0x25) // '%', the start of a PDF header
    expect(textOf(res)).toContain('Written to')
    await c.close()
  })

  it('returns the XML an XML source converted to zugferd comes back as, with no outputPath', async () => {
    const { client, convertCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { document: '<Invoice/>', targetFormat: 'zugferd' },
    })
    expect(res.isError).toBeFalsy()
    expect(convertCalls).toHaveLength(1)
    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.output).toBe('xml')
    expect(sc.contentType).toBe('application/xml')
    expect(sc.xml).toBe(CONVERTED_XML)
    await c.close()
  })

  it('refuses an existing file at outputPath before calling convert', async () => {
    const { client, convertCalls } = recordingClient()
    const c = await connect(client)
    const outPath = path.join(tmpDir, 'exists-converted.xml')
    await writeFile(outPath, 'keep me', 'utf8')

    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { document: '<rsm:CrossIndustryInvoice/>', targetFormat: 'ubl', outputPath: outPath },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/already exists/)
    expect(convertCalls).toHaveLength(0)
    expect(await readFile(outPath, 'utf8')).toBe('keep me')
    await c.close()
  })

  it('says in the text that a test key converted a sandbox specimen', async () => {
    const { client } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { document: '<rsm:CrossIndustryInvoice/>', targetFormat: 'ubl' },
    })
    expect(textOf(res).split('\n')[0]).toContain(SANDBOX_LINE)
    await c.close()
  })

  it('rejects a PDF source for a hybrid target that omits outputPath, before calling the API', async () => {
    const { client, convertCalls } = recordingClient()
    const c = await connect(client)
    const srcPath = path.join(tmpDir, 'src.pdf')
    await writeFile(srcPath, PDF_BYTES)
    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { documentPath: srcPath, targetFormat: 'zugferd' },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toMatch(/outputPath/)
    expect(convertCalls).toHaveLength(0)
    await c.close()
  })

  it('lists the failed rules of a document the API refused to convert', async () => {
    const refused = load('validate-invalid.json') as ValidationResult
    const client: BeliqClient = {
      ...recordingClient().client,
      convert: async () => {
        throw new BeliqApiError('The converted document failed validation', {
          status: 422,
          code: 'CONVERSION_OUTPUT_INVALID',
          details: { validationResult: refused },
        })
      },
    }
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { document: '<Invoice/>', targetFormat: 'ubl' },
    })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toContain('beliq API error 422 (CONVERSION_OUTPUT_INVALID)')
    expect(textOf(res)).toContain('- BR-DE-15 (error)')
    await c.close()
  })

  it('rejects a convert to a target the API\'s convert enum does not carry', async () => {
    const { client, convertCalls } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({
      name: 'beliq_convert_einvoice',
      arguments: { document: '<Invoice/>', targetFormat: 'fatturapa' },
    })
    expect(res.isError).toBe(true)
    expect(convertCalls).toHaveLength(0)
    await c.close()
  })

  it('check_account reports a valid key with plan and quota', async () => {
    const { client } = recordingClient()
    const c = await connect(client)
    const res = await c.callTool({ name: 'beliq_check_account', arguments: {} })
    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.ok).toBe(true)
    expect(sc.status).toBe(200)
    expect(sc.plan).toBe('Growth')
    expect(sc.livemode).toBe(false)
    expect(textOf(res)).toContain('9863 remaining')
    expect(textOf(res)).toContain('Test key: the quota is the sandbox allowance')
    await c.close()
  })

  it('check_account says a live key spends the plan quota', async () => {
    const { client } = recordingClient({ livemode: true })
    const c = await connect(client)
    const res = await c.callTool({ name: 'beliq_check_account', arguments: {} })
    expect((res.structuredContent as Record<string, unknown>).livemode).toBe(true)
    expect(textOf(res)).toContain('Live key: the quota is the plan quota.')
    await c.close()
  })

  it('check_account reports a refused key as ok:false with the 403 and its code', async () => {
    const client: BeliqClient = {
      livemode: true,
      validate: async () => {
        throw new Error('unused')
      },
      parse: async () => {
        throw new Error('unused')
      },
      generate: async () => {
        throw new Error('unused')
      },
      convert: async () => {
        throw new Error('unused')
      },
      me: async () => {
        throw new BeliqApiError('The provided API key is invalid or has been revoked.', { status: 403, code: 'INVALID_API_KEY' satisfies ApiErrorCode })
      },
    }
    const c = await connect(client)
    const res = await c.callTool({ name: 'beliq_check_account', arguments: {} })
    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.ok).toBe(false)
    expect(sc.status).toBe(403)
    // A key the API refused has no mode the API vouched for.
    expect(sc).not.toHaveProperty('livemode')
    expect(textOf(res)).toContain('rejected (403 INVALID_API_KEY)')
    await c.close()
  })
})

describe('a lost-elements list past the header cap', () => {
  it('passes on the truncation entry with the exact count', async () => {
    const truncated: LostElementsTruncated = {
      truncated: true,
      reason: 'Audit list exceeded 6144 bytes (412 entries); see X-Lost-Elements-Count for the exact count.',
    }
    const client: BeliqClient = {
      ...recordingClient().client,
      convert: async () => ({
        contentType: 'application/xml',
        bytes: Buffer.from(CONVERTED_XML, 'utf8'),
        meta: { sourceFormat: 'ubl', targetFormat: 'cii', lostElementsCount: 412, lostElements: [truncated] },
      }),
    }
    const c = await connect(client)
    const res = await c.callTool({ name: 'beliq_convert_einvoice', arguments: { document: '<x/>', targetFormat: 'cii' } })

    expect(res.isError).toBeFalsy()
    const sc = res.structuredContent as Record<string, unknown>
    expect(sc.lostElementsCount).toBe(412)
    expect(sc.lostElements).toEqual([truncated])
    expect(textOf(res)).toContain('The engine recorded 412 source elements with no target equivalent.')
    await c.close()
  })
})

describe('the generate and convert field maps', () => {
  it('pass on every field they place, for a result that carries all of them', async () => {
    const meta = { sourceFormat: 'cii', targetFormat: 'ubl', profileDetected: 'en16931', lostElementsCount: 1, lostElements: LOST_ELEMENTS.slice(0, 1), conversionTools: 'tool 1.0', livemode: false }
    const client: BeliqClient = {
      ...recordingClient().client,
      convert: async () => ({ contentType: 'application/xml', bytes: Buffer.from(CONVERTED_XML, 'utf8'), meta }),
      generate: async () => ({
        contentType: 'application/xml',
        bytes: Buffer.from(GENERATED_XML, 'utf8'),
        xml: GENERATED_XML,
        sha256: 'h',
        validationResult: GENERATED_VALIDATION,
        meta: { schematronVersion: 's', pdfKind: 'hybrid', outputEnvelope: 'xml', rulesetSha256: 'r', livemode: true },
      }),
    }
    const c = await connect(client)
    const placed = (map: Record<string, unknown>): string[] =>
      Object.values(map).filter((v): v is string => typeof v === 'string')

    const conv = await c.callTool({ name: 'beliq_convert_einvoice', arguments: { document: '<x/>', targetFormat: 'ubl' } })
    const convSc = conv.structuredContent as Record<string, unknown>
    for (const key of [...placed(CONVERT_RESULT_FIELDS), ...placed(CONVERT_META_FIELDS)]) {
      expect(convSc[key], key).toBeDefined()
    }
    expect(convSc).toMatchObject(meta)

    const gen = await c.callTool({
      name: 'beliq_generate_einvoice',
      arguments: { standard: 'xrechnung', invoice: MINIMAL_INVOICE },
    })
    const genSc = gen.structuredContent as Record<string, unknown>
    for (const key of [...placed(GENERATE_RESULT_FIELDS), ...placed(GENERATE_META_FIELDS)]) {
      expect(genSc[key], key).toBeDefined()
    }
    await c.close()
  })
})

/** A client whose every call hands over the signal it got, then waits for that signal to abort. */
function hangingClient(): { client: BeliqClient; received: Promise<AbortSignal | undefined> } {
  let deliver: (signal: AbortSignal | undefined) => void = () => {}
  const received = new Promise<AbortSignal | undefined>((resolve) => (deliver = resolve))
  const hang = async (signal: AbortSignal | undefined): Promise<never> => {
    deliver(signal)
    if (!signal) throw new Error('the call got no signal')
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  }
  const client: BeliqClient = {
    livemode: false,
    validate: (_document, options) => hang(options?.signal),
    parse: (_document, options) => hang(options?.signal),
    generate: (_input, options) => hang(options?.signal),
    convert: (_document, options) => hang(options.signal),
    me: (options) => hang(options?.signal),
  }
  return { client, received }
}

describe('a tool call the host cancels', () => {
  it.each([
    ['beliq_validate_einvoice', { document: '<x/>' }],
    ['beliq_parse_einvoice', { document: '<x/>' }],
    ['beliq_generate_einvoice', { standard: 'xrechnung', invoice: MINIMAL_INVOICE }],
    ['beliq_convert_einvoice', { document: '<x/>', targetFormat: 'ubl' }],
    ['beliq_check_account', {}],
  ])('%s aborts the SDK call', async (name, args) => {
    const { client, received } = hangingClient()
    const c = await connect(client)
    const host = new AbortController()
    const call = c.callTool({ name, arguments: args }, undefined, { signal: host.signal }).then(
      () => 'answered',
      () => 'cancelled'
    )
    const signal = await received
    expect(signal?.aborted).toBe(false)
    host.abort('the host gave up')
    expect(await call).toBe('cancelled')
    await vi.waitFor(() => expect(signal?.aborted).toBe(true))
    await c.close()
  })
})
