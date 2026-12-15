import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import pino from 'pino'

// Roda numa worker thread: no end(), o pino bloqueia a thread principal esperando o transport
// esvaziar, e um servidor na thread principal nunca responderia.
const SERVER = `
const { createServer } = require('node:http')
const { parentPort } = require('node:worker_threads')
let seen = 0
const fail = Number(process.env.FAIL_FIRST ?? 0) // responde 500 nos primeiros N requests
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (fail > seen++) { res.writeHead(500); return res.end() }
    parentPort.postMessage({ url: req.url, key: req.headers['x-api-key'], events: JSON.parse(body) })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"accepted":0,"rejected":[]}')
  })
})
server.listen(0, '127.0.0.1', () => parentPort.postMessage({ port: server.address().port }))
`

/** Servidor HTTP local que guarda cada request recebido em /api/logs. */
export async function fakeLogHub({ failFirst = 0 } = {}) {
  const requests = []
  const worker = new Worker(SERVER, { eval: true, env: { FAIL_FIRST: String(failFirst) } })
  const [{ port }] = await once(worker, 'message')
  worker.on('message', (m) => requests.push(m))
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    // deixa as mensagens pendentes chegarem antes de encerrar
    close: async () => { await new Promise((r) => setTimeout(r, 50)); await worker.terminate() },
  }
}

/** Logger pino com o transport real (worker thread), como a aplicação usa. */
export function logger(options) {
  const transport = pino.transport({ target: new URL('../dist/index.js', import.meta.url).pathname, options })
  const end = async () => {
    // o pino dá unref na worker do transport; sem algo ref'd, o Node 20/22 encerra o loop antes do 'close'
    const keepAlive = setInterval(() => {}, 1000)
    transport.end()
    await once(transport, 'close')
    clearInterval(keepAlive)
  }
  return { log: pino({ level: 'trace' }, transport), end }
}
