# Changelog

This file starts at 0.4.1. An earlier version has a heading here only for a
breaking change; the rest of its changes are in the git history between the
version tags (https://github.com/beliq-eu/beliq-mcp/tags). 0.1.0 is on npm
without a tag. Dates are the npm publish date, in UTC.

## 0.8.0 - unreleased

- Breaking: `documentPath` is read only inside an allowed folder, both as
  written and with every link resolved: a root the MCP client shares with the server, or a folder in
  the new variable `BELIQ_DOCUMENT_DIRS` (absolute paths, separated like
  `PATH`). Any other path is refused before the file is opened. Before, the
  server read any file the person running it could read, and sent it to the
  API.
- A `documentPath` file that does not start like XML or a PDF is refused, and
  none of it is sent.
- The MCPB bundle asks for an optional folder of invoice files, which it sets
  in `BELIQ_DOCUMENT_DIRS`.
- The server refuses to start with a relative folder in `BELIQ_DOCUMENT_DIRS`.

## 0.7.1 - 2026-12-14

0.7.0 was tagged but never published: its release run stopped at a test that
read the output of `npm pack --json` in npm 11's shape, and the release job
runs npm 12. 0.7.1 carries 0.7.0's changes and that test's fix.

- Admin mode. With an admin key (`blq_admin_`) in the new variable
  `BELIQ_ADMIN_API_KEY`, the server offers admin tools instead of the
  document tools: `beliq_check_account` (the organization, its plan, and the
  key's expiry, with a warning within 14 days of it), `beliq_get_setup_status`,
  `beliq_list_api_keys`, `beliq_get_api_key`, `beliq_create_api_key` and
  `beliq_revoke_api_key`, and the prompt `beliq_setup_account`. They call the
  Management routes of the API document 0.37.0.
- `beliq_create_api_key` writes the new secret to a file of mode 600 in
  `<BELIQ_OUTPUT_DIR>/secrets/`, a folder of mode 700 with a `.gitignore`, and
  returns the path, not the secret. `BELIQ_SECRET_DELIVERY=inline` returns
  the secret instead.
- The server refuses to start with both `BELIQ_API_KEY` and
  `BELIQ_ADMIN_API_KEY` set, with an admin key in `BELIQ_API_KEY`, or with a
  data key in `BELIQ_ADMIN_API_KEY`.
- A second skill, `skill/beliq-setup-account/SKILL.md`. Both skills now ship
  in the npm package and the MCPB bundle.
- `beliq_check_account` reports a refused key as `403 INVALID_API_KEY`, the
  status and code the API sends. Before, its text said 401.
- `beliq_parse_einvoice` returns its result for a PDF. Since the API added
  `pdfInput` to the parse result, which embedded file the invoice was read
  from, the output schema did not allow the field, and an MCP client refused
  the result with "Structured content does not match the tool's output
  schema". The text summary names the file and says the PDF itself was not
  checked.
- `@beliq/sdk` ^0.7.7.

## 0.6.0 - 2026-12-06

- Breaking: the server needs Node.js 24 or later. `engines.node` and the MCPB
  bundle's `compatibility.runtimes.node` say `>=24`. Before, they said
  `>=20.15`.
- `beliq_validate_einvoice`, and `beliq_generate_einvoice` with
  `xrechnung`, return their result when a finding carries a `hint`. The API
  adds that hint to a BR-CL-23 finding whose unit code is a German short
  form such as `m2`, with the codes beliq suggests for it. Before, the output
  schema did not allow the field, and an MCP client refused the result with
  "Structured content does not match the tool's output schema". The text
  summary adds the hint's text to its finding.
- The `.mcpb` bundle installs the MCP SDK's HTTP-transport dependencies at
  their patched releases (body-parser 2.4.0, hono 4.13.19, @hono/node-server
  2.1.11, qs 6.17.1, fast-uri 3.1.9, ip-address 10.7.6).

## 0.5.1 - 2026-11-21

- The npm and MCP Registry descriptions say that delivery through beliq is in
  development, and that the server validates, parses, generates and converts
  e-invoices. No tool in this server sends an invoice.
- Each release attaches `beliq-mcp-<version>.mcpb`, an MCPB bundle that
  installs the server in Claude Desktop and other MCPB clients. It asks for
  the API key and for how the key is sent.

## 0.5.0 - 2026-11-16

- Breaking: `beliq_convert_einvoice` returns each `lostElements` entry as an
  object with `path`, `value`, `reason`, `severity` and `acceptableLoss`.
  Before, each entry was the string `[object Object]`. When the list would
  pass the API's 6 KB header cap, it holds one `{ "truncated": true }` entry
  with a `reason` instead, and `lostElementsCount` stays the exact count.
- An outage is retried for up to 10 seconds, and each attempt gets up to 45
  seconds, so a tool call ends within 55 seconds, inside the 60-second
  request limit of the MCP TypeScript SDK's client. Before, it was retried 3
  times. When beliq asks for a longer wait, or the API cannot be reached, the
  tool error says beliq is unavailable for now and, when beliq sent a
  `Retry-After`, in how many seconds to try the same call again. Any other
  API error with a `Retry-After`, such as a 429 rate limit, names that wait
  too.
- `beliq_check_account` reports an API it cannot reach as a failed check.
  Before, the call failed with a protocol error.
- When the MCP client cancels a tool call, the call to beliq ends at once,
  also during a wait between retries.
- The `beliq_validate_einvoice` result has `rulesetSupersededOn`: the date
  the authority made the successor of a selected ruleset mandatory. A
  `RULESET_SUPERSEDED` warning names each such ruleset.
- `beliq_validate_einvoice`'s `format` also accepts `fatturapa`, `facturae`,
  `eslog` and `poland_ksef_fa3`.
- `beliq_generate_einvoice` and `beliq_convert_einvoice` refuse an
  `outputPath` that already exists, or whose directory is missing or not
  writable, before they call the API, so such a path no longer uses up a
  document.
- `beliq_check_account` and `beliq_validate_einvoice` return `livemode`.
  The text of `beliq_check_account` says whether the quota is the plan quota
  or a test key's sandbox allowance, and the generate and convert summaries
  say when a test key made the document.
- The tool descriptions say that delivery through beliq is in development,
  and that beliq does not operate KSeF submission.
- package.json declares `mcpName` `io.github.beliq-eu/beliq-mcp`, and the
  release workflow lists each version under that name in the official MCP
  Registry (https://registry.modelcontextprotocol.io).

## 0.4.1 - 2026-10-24

- The description and the text summary of `beliq_convert_einvoice` say which
  PDF comes back when a hybrid PDF is converted to `facturx` or `zugferd`, and
  that a PDF made with a test key is watermarked after any veraPDF check.
- When a validation result carries a France CTC block, the warnings in the
  text summary no longer repeat the API's block message. That entry points at
  the summary's first line, and the warning count is unchanged.
- The tool descriptions say plateforme agréée where they said PDP.

## 0.4.0 - 2026-10-12

- Breaking: `beliq_convert_einvoice` returns an XML source converted to
  `facturx` or `zugferd` as XML inline, with `output` set to `xml`, and needs
  `outputPath` only for a PDF source. Before, it reported `output: pdf` and
  required `outputPath`.
