# loghub-sdk-node

[`@loghub-open/pino`](https://www.npmjs.com/package/@loghub-open/pino): transport do [pino](https://getpino.io)
que envia os logs para um [LogHub](https://github.com/LogHub-Open/loghub) self-hosted.

Ainda não tem um LogHub no ar? Veja o
[guia de self-hosting](https://github.com/LogHub-Open/loghub/blob/main/docs/self-hosting.md). O
[guia de integração](https://github.com/LogHub-Open/loghub/blob/main/docs/integracao.md) descreve o
contrato do evento e os outros SDKs.

## Instalação

```bash
npm install @loghub-open/pino
```

## Uso

```js
import pino from 'pino'

export const logger = pino({
  transport: {
    target: '@loghub-open/pino',
    options: { url: process.env.LOGHUB_URL, apiKey: process.env.LOGHUB_API_KEY },
  },
})
```

Para continuar vendo os logs no terminal, use `targets` com mais de um destino:

```js
transport: {
  targets: [
    { target: 'pino-pretty' },
    { target: '@loghub-open/pino', options: { url: process.env.LOGHUB_URL, apiKey: process.env.LOGHUB_API_KEY } },
  ],
}
```

A chave identifica a aplicação. A chave da aplicação `default` aparece uma única vez no log do
container no primeiro boot (`docker logs <container>`); as outras são criadas na tela
**Aplicações** da UI.

| Opção | Padrão | |
|---|---|---|
| `url` | — | URL do LogHub, ex.: `http://localhost:8080` (`/api/logs` é adicionado se faltar) |
| `apiKey` | — | Chave de ingestão da aplicação (`X-API-KEY`) |
| `environment` | `NODE_ENV` ou `production` | Ambiente dos logs |
| `application` | — | Opcional; se vier, precisa ser o nome da aplicação dona da chave |
| `batchSize` | `100` | Eventos por request (máx. 1.000; cada request fica abaixo de 1 MB) |
| `flushInterval` | `1000` | Tempo máximo, em ms, que um evento espera o lote encher |
| `maxQueue` | `10000` | Tamanho máximo da fila; o excedente é descartado |
| `timeout` | `5000` | Timeout de cada request, em ms |

## Como funciona

- Roda numa worker thread (`pino.transport`): a aplicação nunca espera a rede.
- Junta os eventos e manda um lote quando enche (`batchSize`) ou quando passa `flushInterval`.
- Fail-safe: nunca lança erro. Servidor fora do ar, timeout ou fila cheia só descartam eventos.
- No encerramento (`transport.end()` ou fim do processo), manda o que ficou na fila.

Mapeamento para o contrato do LogHub:

| pino | LogHub |
|---|---|
| `level` 10/20/30/40/50/60 | `TRACE`/`DEBUG`/`INFO`/`WARN`/`ERROR`/`ERROR` |
| `msg` (ou `err.message`) | `message` (até 10.000 caracteres) |
| `time` | `timestamp` (ISO 8601) |
| `traceId` ou `trace_id` | `traceId` |
| demais campos (sem `pid` e `hostname`) | `metadata` (até 50 chaves) |

## Desenvolvimento

```bash
npm install
npm test   # build + testes; valida contra ../loghub/contract/openapi.json se existir
```

O CI baixa o `contract/openapi.json` do monorepo e valida os eventos enviados contra
`components.schemas.LogEvent`.

## Publicar uma versão (mantenedores)

Um push de tag `v*` (ex.: `git tag v0.2.0 && git push origin v0.2.0`) roda o workflow `Publish`,
que usa a versão da tag, roda os testes e prepara a versão no npm por
[staged publishing](https://docs.npmjs.com/staged-publishing), autenticado por
[trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC). Não há token no
repositório. A versão só vai ao ar quando um mantenedor aprova com 2FA no npmjs.com, na página do
pacote.

A primeira versão (0.1.0) foi publicada à mão, porque o trusted publisher só pode ser configurado
num pacote que já existe.

## Licença

[MIT](LICENSE)
