import build from 'pino-abstract-transport'
import { readFileSync } from 'node:fs'

export interface LogHubOptions {
  /** URL do LogHub, ex.: `http://localhost:8080` (o path `/api/logs` é adicionado se faltar). */
  url: string
  /** Chave de ingestão da aplicação (`X-API-KEY`); ela identifica a aplicação. */
  apiKey: string
  /** Ambiente dos logs. Padrão: `NODE_ENV` ou `production`. */
  environment?: string
  /** Opcional: se vier, precisa ser o nome da aplicação dona da chave. */
  application?: string
  /** Eventos por request (máx. 1.000). Padrão: 100. */
  batchSize?: number
  /** Tempo máximo, em ms, que um evento espera o lote encher. Padrão: 1.000. */
  flushInterval?: number
  /** Tamanho máximo da fila; o excedente é descartado. Padrão: 10.000. */
  maxQueue?: number
  /** Timeout de cada request, em ms. Padrão: 5.000. */
  timeout?: number
}

export interface LogEvent {
  application?: string
  environment: string
  level: 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'
  message: string
  timestamp: string
  traceId?: string
  metadata?: Record<string, unknown>
  sdk: { language: string; version: string }
}

const MAX_EVENTS = 1000 // limite do servidor por request
const MAX_BYTES = 1024 * 1024 - 1024 // servidor aceita 1 MB por request; folga para "[", "," e "]"
const MAX_MESSAGE = 10_000
const MAX_METADATA_KEYS = 50
const RETRY_DELAYS = [500, 2000] // espera entre tentativas em 5xx ou erro de rede
// pino: hostname e pid são ruído no LogHub; level/time/msg viram campos próprios
const RESERVED = new Set(['level', 'time', 'msg', 'pid', 'hostname', 'traceId', 'trace_id'])

const SDK = {
  language: 'node',
  version: (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version,
}

function level(value: unknown): LogEvent['level'] {
  const n = typeof value === 'number' ? value : 30
  if (n >= 50) return 'ERROR' // error e fatal
  if (n >= 40) return 'WARN'
  if (n >= 30) return 'INFO'
  if (n >= 20) return 'DEBUG'
  return 'TRACE'
}

function timestamp(value: unknown): string {
  const date = typeof value === 'number' || typeof value === 'string' ? new Date(value) : new Date()
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

/** Converte uma linha do pino para o contrato `LogEvent` do LogHub. */
export function toLogEvent(obj: Record<string, unknown>, opts: Pick<LogHubOptions, 'environment' | 'application'>): LogEvent {
  const err = obj.err as { message?: unknown } | undefined
  let message = typeof obj.msg === 'string' && obj.msg.trim() ? obj.msg : String(err?.message ?? '').trim() || '(no message)'
  if (message.length > MAX_MESSAGE) message = message.slice(0, MAX_MESSAGE)

  const metadata: Record<string, unknown> = {}
  let keys = 0
  for (const [key, value] of Object.entries(obj)) {
    if (RESERVED.has(key) || value === undefined) continue
    if (keys++ >= MAX_METADATA_KEYS) break // ponytail: contrato limita a 50 chaves; o resto é cortado
    metadata[key] = value
  }

  const traceId = obj.traceId ?? obj.trace_id
  const event: LogEvent = {
    environment: opts.environment || process.env.NODE_ENV || 'production',
    level: level(obj.level),
    message,
    timestamp: timestamp(obj.time),
    sdk: SDK,
  }
  if (opts.application) event.application = opts.application
  if (typeof traceId === 'string' && traceId) event.traceId = traceId
  if (keys > 0) event.metadata = metadata
  return event
}

function endpoint(url: string): string {
  const base = url.replace(/\/+$/, '')
  return base.endsWith('/api/logs') ? base : `${base}/api/logs`
}

/**
 * Transport do pino. Roda numa worker thread (`pino.transport`), junta os eventos numa fila
 * limitada e manda lotes por tamanho ou por tempo. Nunca lança erro: falhas e descartes só contam.
 */
export default async function loghubTransport(opts: LogHubOptions) {
  const target = endpoint(opts.url)
  const batchSize = Math.min(Math.max(opts.batchSize ?? 100, 1), MAX_EVENTS)
  const flushInterval = opts.flushInterval ?? 1000
  const maxQueue = opts.maxQueue ?? 10_000
  const timeout = opts.timeout ?? 5000

  const queue: string[] = []
  let timer: NodeJS.Timeout | undefined
  let sending: Promise<void> = Promise.resolve()
  let closing = false // no shutdown não há retry: o pino espera o transport por no máximo 10 s
  let inFlight = 0 // eventos já tirados da fila, esperando o envio: também contam para maxQueue

  async function post(body: string) {
    // 5xx (ex.: SQLITE_BUSY no servidor) e erro de rede são passageiros: tenta de novo com espera
    for (let attempt = 0; ; attempt++) {
      let status = 0
      try {
        const res = await fetch(target, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-KEY': opts.apiKey },
          body,
          signal: AbortSignal.timeout(timeout),
        })
        await res.body?.cancel()
        status = res.status
      } catch {
        // fail-safe: rede fora, timeout etc. nunca chegam à aplicação
      }
      if ((status > 0 && status < 500) || closing || attempt >= RETRY_DELAYS.length) return
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]))
    }
  }

  async function sendBatch(events: string[]) {
    let body: string[] = []
    let bytes = 2
    for (const json of events) {
      const size = Buffer.byteLength(json) + 1
      if (size > MAX_BYTES) continue // um evento que nunca cabe
      if (body.length > 0 && bytes + size > MAX_BYTES) {
        await post(`[${body.join(',')}]`)
        body = []
        bytes = 2
      }
      body.push(json)
      bytes += size
    }
    if (body.length > 0) await post(`[${body.join(',')}]`)
  }

  // Envios em série: um lote por vez, na ordem em que os eventos chegaram.
  function flush() {
    clearTimeout(timer)
    timer = undefined
    while (queue.length > 0) {
      const events = queue.splice(0, batchSize)
      inFlight += events.length
      sending = sending.then(() => sendBatch(events)).finally(() => {
        inFlight -= events.length
      })
    }
    return sending
  }

  return build(
    async (source) => {
      for await (const obj of source) {
        try {
          if (queue.length + inFlight >= maxQueue) continue // fila cheia: descarta
          queue.push(JSON.stringify(toLogEvent(obj, opts)))
          if (queue.length >= batchSize) void flush()
          else timer ??= setTimeout(flush, flushInterval)
        } catch {
          // linha que não serializa: ignora
        }
      }
    },
    {
      close: () => {
        closing = true
        return flush()
      },
    },
  )
}
