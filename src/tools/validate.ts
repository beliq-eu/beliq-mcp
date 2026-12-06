import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ServerDeps } from '../deps.js'
import { validateInputShape, validateOutputShape, type ValidateInput } from '../schema.js'
import { runValidate } from './shared.js'

const description = [
  'Validate an EU electronic invoice and report the verdict together with how deep the check went.',
  'Accepts an invoice XML document (inline via document, or a file via documentPath), or a Factur-X / ZUGFeRD PDF via documentPath. For a PDF the verdict is about the embedded XML: the PDF itself is not checked, and pdfInput says which embedded file was read.',
  'Returns valid, the detected format and profile, the check depth in verificationBadgeLabel, the ruleset versions the check ran, and every error and warning with its rule id, severity, location, and message.',
  'Where beliq recognises a rejected value, such as the unit short form m2 on BR-CL-23, the finding also carries a hint with the codes beliq suggests. Ask the user which code matches what was invoiced before using one.',
  'valid means the document passed the rule packs and schemas beliq runs for its format, in the versions the result names. It does not mean every recipient, validation tool or tax authority accepts it.',
  'Report the check depth beside the verdict, in the words of verificationBadgeLabel. When that field is absent, say the check depth was not stated and name none.',
  'When the result carries franceCtcBlockingRuleIds, lead with them: the API reports those French CTC rule ids as ending a transmission through a French platform, also where valid is true.',
  'beliq validates the document and does not send it: delivery through beliq is in development. Until it is available, transmission (Peppol, plateforme agréée, SDI) and tax-authority reporting stay with your access point; archiving stays with you, and beliq does not operate KSeF submission.',
].join(' ')

export function registerValidate(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'beliq_validate_einvoice',
    {
      title: 'beliq: Validate E-Invoice',
      description,
      inputSchema: validateInputShape,
      outputSchema: validateOutputShape,
      annotations: {
        title: 'beliq: Validate E-Invoice',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, extra) => runValidate(args as ValidateInput, deps, extra.signal)
  )
}
