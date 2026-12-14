import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
// @ts-expect-error: a plain .mjs script with no type declarations
import { compareManagement, extractManagement, serialize } from '../scripts/lib/management-spec.mjs'

// The drift job compares the vendored Management part with the deployed one.
// These pin what it counts as a difference, offline, on the vendored file.

const here = path.dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(path.join(here, '..', 'openapi.management.json'), 'utf8')
// JSON.parse gives the document untyped, as the drift script reads it.
const vendored = () => JSON.parse(raw)
type Spec = ReturnType<typeof vendored>
const created = (spec: Spec) => spec.paths['/v1/api-keys'].post.responses['201'].content['application/json'].schema.properties.data

describe('the vendored Management part', () => {
  it('is exactly what extraction makes of it, serialized as the sync writes it', () => {
    expect(serialize(extractManagement(vendored()))).toBe(raw)
  })

  it('holds the six management operations and nothing else', () => {
    const ops = Object.entries(vendored().paths).flatMap(([p, item]) => Object.keys(item as object).map((m) => `${m.toUpperCase()} ${p}`))
    expect(ops.sort()).toEqual([
      'DELETE /v1/api-keys/{id}',
      'GET /v1/api-keys',
      'GET /v1/api-keys/{id}',
      'GET /v1/org',
      'GET /v1/setup',
      'POST /v1/api-keys',
    ])
  })
})

describe('compareManagement', () => {
  it('finds no difference between equal parts, whatever their document versions', () => {
    const other = vendored()
    other.info.version = '9.9.9'
    expect(compareManagement(vendored(), other)).toEqual([])
  })

  it('finds a field the deployed part dropped and one it added', () => {
    const deployed = vendored()
    delete created(deployed).properties.secret
    created(deployed).properties.secretHint = { type: 'string' }
    const found = compareManagement(deployed, vendored())
    expect(found).toContain('/paths/~1v1~1api-keys/post/responses/201/content/application~1json/schema/properties/data/properties/secret')
    expect(found).toContain('/paths/~1v1~1api-keys/post/responses/201/content/application~1json/schema/properties/data/properties/secretHint')
  })

  it('finds a new error code and a changed description', () => {
    const deployed = vendored()
    const op = deployed.paths['/v1/org'].get
    op.summary = 'Something else.'
    op.responses['403'].content['application/json'].schema.properties.error.properties.code.anyOf.push({ type: 'string', enum: ['NEW_CODE'] })
    const found = compareManagement(deployed, vendored())
    expect(found).toContain('/paths/~1v1~1org/get/summary')
    expect(found.some((p: string) => p.startsWith('/paths/~1v1~1org/get/responses/403/'))).toBe(true)
  })
})
