import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { fakeLogHub, logger } from './helpers.js'

// CI baixa o contrato e passa CONTRACT_OPENAPI; rodando local, usa o checkout irmão do monorepo.
const path = process.env.CONTRACT_OPENAPI ?? new URL('../../loghub/contract/openapi.json', import.meta.url).pathname
if (process.env.CONTRACT_OPENAPI) assert.ok(existsSync(path), `contrato não encontrado em ${path}`)

test('eventos enviados batem com components.schemas.LogEvent do openapi.json', { skip: !existsSync(path) && 'sem contrato' }, async () => {
  const ajv = new Ajv2020({ strict: false, allErrors: true })
  addFormats(ajv)
  // O servidor gera patterns em sintaxe Java: "(?s)" não existe em ECMA-262. Sem ele o pattern
  // "(?s).*\S.*" (não anchored) equivale a "\S", então tirar não muda o que é aceito.
  const contract = readFileSync(path, 'utf8').replaceAll('(?s)', '')
  ajv.addSchema({ ...JSON.parse(contract), $id: 'openapi' })
  const validate = ajv.getSchema('openapi#/components/schemas/LogEvent')
  assert.equal(validate({ environment: 't', level: 'FATAL', message: 'm', timestamp: '2026-01-01T00:00:00Z' }), false)

  const hub = await fakeLogHub()
  const { log, end } = logger({ url: hub.url, apiKey: 'k', environment: 'test', application: 'default' })
  log.trace('trace')
  log.info({ userId: 42, nested: { a: [1, 2] }, traceId: 'abc' }, 'com campos')
  log.error(new Error('boom'))
  log.fatal({ err: new Error('x') })
  log.info('')
  await end()
  await hub.close()

  const events = hub.requests.flatMap((r) => r.events)
  assert.equal(events.length, 5)
  for (const event of events) assert.ok(validate(event), `${JSON.stringify(validate.errors)} em ${JSON.stringify(event)}`)
})
