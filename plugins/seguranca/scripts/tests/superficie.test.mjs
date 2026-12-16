import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { montarFixture, montarFixtureNext } from './fixture.mjs'
import { mapearSuperficie } from '../superficie.mjs'

const novo = () => mkdtempSync(join(tmpdir(), 'seguranca-sup-'))

test('VTEX IO: a rota nova sai pública e sem sessão; a antiga, com sessão', () => {
  const { stack, entradas } = mapearSuperficie(montarFixture(novo()))
  assert.deepEqual(stack, ['vtex-io'])
  const clube = entradas.find((e) => e.rota === '/_v/api/clube/authorize')
  assert.deepEqual(
    { publica: clube.publica, checaSessao: clube.checaSessao, metodos: clube.metodos, handler: clube.handler, declaradaEm: clube.declaradaEm },
    { publica: true, checaSessao: false, metodos: ['POST'], handler: 'node/middlewares/clubeAutorizar.ts', declaradaEm: 'node/service.json' },
  )
  assert.equal(entradas.find((e) => e.rota === '/_v/api/parcelas').checaSessao, true)
})

test('Next: API routes de pages e de app, com e sem sessão', () => {
  const { stack, entradas } = mapearSuperficie(montarFixtureNext(novo()))
  assert.deepEqual(stack, ['next'])
  const pedido = entradas.find((e) => e.handler === 'pages/api/pedido.ts')
  assert.equal(pedido.rota, '/api/pedido')
  assert.equal(pedido.checaSessao, false)
  const conta = entradas.find((e) => e.handler === 'app/api/conta/route.ts')
  assert.deepEqual([conta.rota, conta.metodos, conta.checaSessao], ['/api/conta', ['GET'], true])
})

test('Express e stack não reconhecida', () => {
  const raiz = novo()
  writeFileSync(join(raiz, 'server.js'), "const app = require('express')()\napp.post('/cupom', (req, res) => res.json({}))\n")
  const express = mapearSuperficie(raiz)
  assert.deepEqual(express.stack, ['express'])
  assert.deepEqual(express.entradas.map((e) => [e.rota, e.metodos]), [['/cupom', ['POST']]])

  const vazio = novo()
  writeFileSync(join(vazio, 'README.md'), '# nada\n')
  assert.deepEqual(mapearSuperficie(vazio), { stack: [], entradas: [] })
})
