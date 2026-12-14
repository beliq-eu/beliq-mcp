// Starts the server from an unpacked MCPB bundle the way the manifest tells a
// client to, and checks that it lists the same tools as the build in dist/,
// and that both skills are in the bundle. The manifest offers only a data key,
// so a bundle user gets document mode; the admin run only proves the bundle's
// files are complete enough for admin mode, whose prompt reads the setup skill.
// Unpack the bundle outside this repo: inside it, Node would resolve a
// dependency the bundle lacks from this repo's node_modules, and the check
// would pass on a broken bundle.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const bundleDir = process.argv[2]
if (!bundleDir) {
  console.error('usage: node scripts/smoke-mcpb.mjs <unpacked bundle directory>')
  process.exit(2)
}

// Any key of the right kind: listing tools and reading the prompt make no API call.
const MODES = {
  document: { BELIQ_API_KEY: 'smoke-test-key' },
  admin: { BELIQ_ADMIN_API_KEY: 'blq_admin_smoke-test-key' },
}

async function listing(command, args, keys) {
  const env = { PATH: process.env.PATH ?? '', ...keys }
  const client = new Client({ name: 'mcpb-smoke', version: '0.0.0' })
  await client.connect(new StdioClientTransport({ command, args, env, stderr: 'inherit' }))
  try {
    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name).sort()
    if (client.getServerCapabilities()?.prompts) {
      const { prompts } = await client.listPrompts()
      for (const p of prompts) {
        await client.getPrompt({ name: p.name })
        names.push(`prompt:${p.name}`)
      }
    }
    return names
  } finally {
    await client.close()
  }
}

for (const skill of ['skill/SKILL.md', 'skill/beliq-setup-account/SKILL.md']) {
  if (!existsSync(path.join(bundleDir, skill))) {
    console.error(`the bundle has no ${skill}`)
    process.exit(1)
  }
}

const manifest = JSON.parse(readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'))
const { command, args } = manifest.server.mcp_config
if (command !== 'node') throw new Error(`manifest runs ${command}, this check knows only node`)
const bundledArgs = args.map((a) => a.replaceAll('${__dirname}', path.resolve(bundleDir)))

for (const [mode, keys] of Object.entries(MODES)) {
  const bundled = await listing(process.execPath, bundledArgs, keys)
  const built = await listing(process.execPath, [path.resolve('dist/index.js')], keys)
  if (bundled.length === 0 || JSON.stringify(bundled) !== JSON.stringify(built)) {
    console.error(`${mode} mode: bundle lists [${bundled.join(', ')}], dist/ lists [${built.join(', ')}]`)
    process.exit(1)
  }
  console.log(`${mode} mode: the bundle lists the ${bundled.length} entries of dist/: ${bundled.join(', ')}`)
}
