import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SEGREDO_FALSO } from './fixture.mjs'
import { camposPessoais, pareceIdentificadorOuHash, pedir, urlsDeApi } from '../varrer-loja.mjs'

const SCRIPT = fileURLToPath(new URL('../varrer-loja.mjs', import.meta.url))
const CPF_FALSO = ['123', '456', '789', '09'].join('')
const EMAIL_FALSO = ['cliente', 'exemplo.com'].join('@')

function loja() {
  const metodos = []
  const caminhos = []
  const pagina = (corpo) => `<!doctype html><html><head><script src="/static/app.js"></script></head><body>${corpo}</body></html>`
  const rotas = {
    '/': ['text/html', pagina('<a href="/camiseta-azul/p">PDP</a> <a href="/masculino">PLP</a> <a href="https://outro.example/x">fora</a>')],
    '/camiseta-azul/p': ['text/html', pagina('<script src="/static/pdp.js"></script>')],
    '/masculino': ['text/html', pagina('')],
    '/static/app.js': ['application/javascript', `var a=1;const cfg={appToken:"${SEGREDO_FALSO}"};fetch("/api/clientes").then(r=>r.json());fetch("/api/fechada");\n//# sourceMappingURL=app.js.map`],
    '/static/app.js.map': ['application/json', JSON.stringify({ version: 3, sources: ['app.ts'], sourcesContent: ['export const x = 1'] })],
    '/static/pdp.js': ['application/javascript', 'console.log("pdp")'],
    '/api/clientes': ['application/json', JSON.stringify([{ id: 1, cpf: CPF_FALSO, email: EMAIL_FALSO, pedido: { orderId: 'v123' } }])],
  }
  const servidor = createServer((req, res) => {
    metodos.push(req.method)
    caminhos.push(req.url)
    if (req.url === '/api/fechada') return res.writeHead(401).end()
    const r = rotas[req.url.split('?')[0]]
    if (!r) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': r[0] }).end(req.method === 'OPTIONS' ? '' : r[1])
  })
  return new Promise((ok) => servidor.listen(0, '127.0.0.1', () => ok({ servidor, metodos, caminhos, url: `http://127.0.0.1:${servidor.address().port}/` })))
}

function rodar(args, cwd) {
  return new Promise((ok) => {
    const p = spawn('node', [SCRIPT, ...args], { cwd, env: { ...process.env, SEGURANCA_LOJA_PAUSA_MS: '0' } })
    let saida = ''
    let erro = ''
    p.stdout.on('data', (d) => (saida += d))
    p.stderr.on('data', (d) => (erro += d))
    p.on('close', (status) => ok({ status, saida, erro }))
  })
}

test('pedir recusa qualquer método além de GET e OPTIONS', async () => {
  await assert.rejects(pedir('http://127.0.0.1:1/', 'POST'), /só GET e OPTIONS/)
})

test('no JS publicado, constante de enum e hash de build não são segredo; asset não é API', () => {
  assert.ok(pareceIdentificadorOuHash('forgotPassword'))
  assert.ok(pareceIdentificadorOuHash('a'.repeat(64)))
  assert.ok(pareceIdentificadorOuHash('#log_in_password'))
  assert.ok(pareceIdentificadorOuHash(Buffer.from('{"campaigns":null,"channel":"1"}').toString('base64')))
  assert.ok(!pareceIdentificadorOuHash(SEGREDO_FALSO))
  const urls = urlsDeApi('"https://x.vtexassets.com/_v/public/assets/v1/npm/react.js" "/_v/public/vtex.styles-graphql/v1/fonts/abc" "/api/sessions?token=1"', 'https://loja.com')
  assert.deepEqual(urls, ['https://loja.com/api/sessions'])
})

test('camposPessoais dá o campo, nunca o valor', () => {
  const campos = camposPessoais(JSON.stringify({ cliente: { cpf: CPF_FALSO, email: EMAIL_FALSO }, nome: 'x' }))
  assert.deepEqual(campos.sort(), ['CPF em cliente.cpf', 'e-mail em cliente.email'])
  assert.deepEqual(camposPessoais('{"produto":"camiseta"}'), [])
  assert.deepEqual(camposPessoais(`<p>SAC: ${EMAIL_FALSO}</p>`), [], 'e-mail solto em página não é dado de cliente')
})

test('varre a loja: acha a chave no JS e a API sem login, só com GET e OPTIONS', async () => {
  const { servidor, metodos, caminhos, url } = await loja()
  const cwd = mkdtempSync(join(tmpdir(), 'seguranca-loja-'))
  try {
    const { status, saida, erro } = await rodar([url], cwd)
    assert.equal(status, 0, erro)
    assert.equal(erro, '')
    const json = JSON.parse(saida)
    const laudo = readFileSync(join(cwd, json.relatorio), 'utf8')

    assert.deepEqual([...new Set(metodos)].sort(), ['GET', 'OPTIONS'])
    for (const c of ['/camiseta-azul/p', '/masculino', '/static/pdp.js', '/static/app.js.map']) assert.ok(caminhos.includes(c), c)

    const chave = json.achados.find((a) => a.regra === 'FRONT-1')
    assert.ok(chave, 'appToken no JS')
    assert.match(chave.onde, /\/static\/app\.js:1:\d+$/)
    const api = json.apis.find((a) => a.url.endsWith('/api/clientes'))
    assert.equal(api.get, 200)
    assert.deepEqual(api.dadoPessoal.sort(), ['CPF em [].cpf', 'e-mail em [].email', 'pedido em [].pedido'])
    assert.equal(json.apis.find((a) => a.url.endsWith('/api/fechada')).get, 401)
    assert.ok(json.achados.some((a) => a.regra === 'FRONT-API' && a.criticidade === 'critica'))

    assert.match(laudo, /🔴/)
    assert.match(laudo, /devolve CPF, e-mail, pedido sem login/)
    for (const texto of [saida, erro, laudo]) {
      for (const valor of [SEGREDO_FALSO, CPF_FALSO, EMAIL_FALSO]) assert.ok(!texto.includes(valor), `vazou ${valor.slice(0, 3)}…`)
    }
  } finally {
    servidor.close()
  }
})
