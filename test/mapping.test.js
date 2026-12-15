import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toLogEvent } from '../dist/index.js'

test('mapeia níveis do pino, fatal vira ERROR', () => {
  const levels = [10, 20, 30, 40, 50, 60].map((level) => toLogEvent({ level, msg: 'x' }, {}).level)
  assert.deepEqual(levels, ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'ERROR'])
})

test('msg, time e campos viram message, timestamp e metadata', () => {
  const event = toLogEvent(
    { level: 30, time: 1767225600000, msg: 'olá', pid: 1, hostname: 'h', traceId: 't-1', userId: 42 },
    { environment: 'dev', application: 'app' },
  )
  assert.deepEqual(event, {
    application: 'app',
    environment: 'dev',
    level: 'INFO',
    message: 'olá',
    timestamp: '2026-01-01T00:00:00.000Z',
    traceId: 't-1',
    metadata: { userId: 42 },
    sdk: event.sdk,
  })
  assert.equal(event.sdk.language, 'node')
})

test('sem msg usa a mensagem do erro; respeita os limites do contrato', () => {
  assert.equal(toLogEvent({ level: 50, err: { message: 'boom' } }, {}).message, 'boom')
  assert.equal(toLogEvent({ level: 30 }, {}).message, '(no message)')
  assert.equal(toLogEvent({ level: 30, msg: 'x'.repeat(20_000) }, {}).message.length, 10_000)
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]))
  assert.equal(Object.keys(toLogEvent({ level: 30, msg: 'm', ...many }, {}).metadata).length, 50)
})
