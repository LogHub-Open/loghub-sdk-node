import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { fakeLogHub, logger } from './helpers.js'

test('manda lotes por tamanho e o resto no fechamento, com a X-API-KEY', async () => {
  const hub = await fakeLogHub()
  const { log, end } = logger({ url: hub.url, apiKey: 'k1', batchSize: 3, flushInterval: 60_000 })
  for (let i = 0; i < 7; i++) log.info({ i }, `m${i}`)
  await end()
  await hub.close()

  assert.deepEqual(hub.requests.map((r) => r.events.length), [3, 3, 1])
  assert.ok(hub.requests.every((r) => r.url === '/api/logs' && r.key === 'k1'))
  assert.deepEqual(hub.requests.flatMap((r) => r.events.map((e) => e.message)), ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6'])
})

test('manda o lote incompleto quando o intervalo passa', async () => {
  const hub = await fakeLogHub()
  const { log, end } = logger({ url: `${hub.url}/api/logs/`, apiKey: 'k', flushInterval: 100 })
  log.warn('a')
  log.warn('b')
  await sleep(600)
  assert.deepEqual(hub.requests.map((r) => r.events.length), [2])
  await end()
  await hub.close()
})

test('descarta o excedente quando a fila enche', async () => {
  const hub = await fakeLogHub()
  const { log, end } = logger({ url: hub.url, apiKey: 'k', maxQueue: 5, flushInterval: 60_000 })
  for (let i = 0; i < 20; i++) log.info(`m${i}`)
  await end()
  await hub.close()
  assert.equal(hub.requests.flatMap((r) => r.events).length, 5)
})

test('tenta de novo quando o servidor responde 5xx', async () => {
  const hub = await fakeLogHub({ failFirst: 1 })
  const { log, end } = logger({ url: hub.url, apiKey: 'k', flushInterval: 50 })
  log.info('depois do 500')
  await sleep(1200) // envia pelo intervalo, leva 500, espera 500 ms e tenta de novo
  await end()
  await hub.close()
  assert.deepEqual(hub.requests.flatMap((r) => r.events.map((e) => e.message)), ['depois do 500'])
})

test('nunca lança nem trava com o servidor fora do ar', async () => {
  const { log, end } = logger({ url: 'http://127.0.0.1:1', apiKey: 'k', timeout: 500 })
  for (let i = 0; i < 10; i++) log.error(new Error('boom'))
  await end()
})
