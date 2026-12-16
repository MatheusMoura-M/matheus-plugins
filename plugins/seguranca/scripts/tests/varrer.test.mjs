import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { montarFixture, SEGREDO_FALSO } from './fixture.mjs'
import { TEM_GITLEAKS } from './ambiente.mjs'
import { resolverDesde } from '../varrer.mjs'

const SCRIPT = fileURLToPath(new URL('../varrer.mjs', import.meta.url))
const git = (raiz, ...a) => execFileSync('git', a, { cwd: raiz, encoding: 'utf8' }).trim()
const fixture = () => montarFixture(mkdtempSync(join(tmpdir(), 'seguranca-varrer-')))

function varrer(raiz, ...args) {
  // Sem osv-scanner no teste: ele consulta a rede.
  const r = spawnSync('node', [SCRIPT, ...args], { cwd: raiz, encoding: 'utf8', env: { ...process.env, SEGURANCA_SEM_DEPENDENCIAS: '1' } })
  assert.equal(r.status, 0, r.stderr)
  return { saida: r.stdout, json: JSON.parse(r.stdout) }
}

test('resolverDesde: marca por nível, data, ref e commits', () => {
  const raiz = fixture()
  const head = git(raiz, 'rev-parse', 'HEAD')
  const pai = git(raiz, 'rev-parse', 'HEAD~1')
  assert.deepEqual(resolverDesde(raiz, 'ultima', 'medio'), { de: null, aviso: 'sem varredura anterior de nível medio ou maior: varrendo tudo' })

  spawnSync('node', [SCRIPT, '--marcar', 'forte', pai, '.seguranca/x.md', 'repositório inteiro'], { cwd: raiz })
  assert.equal(resolverDesde(raiz, 'ultima', 'medio').de, pai)
  spawnSync('node', [SCRIPT, '--marcar', 'leve', head, '.seguranca/y.md', 'repositório inteiro'], { cwd: raiz })
  assert.equal(resolverDesde(raiz, 'ultima', 'medio').de, pai, 'leve não avança a marca do médio')
  assert.equal(resolverDesde(raiz, 'ultima', 'leve').de, head)

  assert.equal(resolverDesde(raiz, 'HEAD~1', 'medio').de, pai)
  assert.deepEqual(resolverDesde(raiz, '2000-01-01', 'medio'), { de: null, aviso: 'nenhum commit antes de 2000-01-01: varrendo tudo' })
  assert.equal(resolverDesde(raiz, '2030-01-01', 'medio').de, head)
})

test('repositório inteiro: segredo sem valor, mapa, regras e lotes; o forte pede confirmação', () => {
  const raiz = fixture()
  const { saida, json } = varrer(raiz, 'medio')
  assert.equal(json.escopo, 'repositório inteiro')
  assert.ok(!saida.includes(SEGREDO_FALSO))
  if (TEM_GITLEAKS) assert.ok(json.segredos.some((s) => s.arquivo === 'node/clients/clube.ts' && s.linha === 8 && s.tipo === 'credencial-em-constante'))
  assert.ok(json.segredos.every((s) => !('Secret' in s) && !('Match' in s)))
  const clube = json.superficie.entradas.find((e) => e.rota === '/_v/api/clube/authorize')
  assert.equal(clube.checaSessao, false)
  const nosLotes = json.lotes.flatMap((l) => l.arquivos)
  for (const a of ['node/middlewares/clubeAutorizar.ts', 'node/middlewares/parcelas.ts', 'node/clients/clube.ts', 'node/service.json']) assert.ok(nosLotes.includes(a), a)
  assert.equal(json.confirmar, false)
  assert.match(json.relatorio, /^\.seguranca\/\d{4}-\d{2}-\d{2}-[0-9a-f]{7}-varredura-medio\.md$/)
  assert.equal(json.dependencias.estado.startsWith('pulou'), true)

  assert.equal(varrer(raiz, 'forte').json.confirmar, true)
  assert.equal(git(raiz, 'status', '--porcelain'), '')
})

test('leve só manda à IA o que as regras ou o mapa marcaram', () => {
  const raiz = fixture()
  const { json } = varrer(raiz, 'leve')
  const nosLotes = json.lotes.flatMap((l) => l.arquivos)
  assert.ok(nosLotes.includes('node/middlewares/clubeAutorizar.ts'))
  assert.ok(!nosLotes.includes('node/middlewares/parcelas.ts'), nosLotes.join(', '))
})

test('marca feita numa worktree fica no git comum: vale no clone principal e não suja a árvore', () => {
  const raiz = fixture()
  const wt = join(mkdtempSync(join(tmpdir(), 'seguranca-wt-')), 'wt')
  git(raiz, 'worktree', 'add', '-q', wt, '-b', 'outra')
  const head = git(raiz, 'rev-parse', 'HEAD')
  const r = spawnSync('node', [SCRIPT, '--marcar', 'medio', head, '.seguranca/x.md', 'repositório inteiro'], { cwd: wt, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(git(wt, 'status', '--porcelain'), '')
  assert.ok(existsSync(join(raiz, '.git/seguranca/ultima-varredura.json')))
  assert.equal(resolverDesde(raiz, 'ultima', 'medio').de, head)
})

test('intervalo: binário e arquivo grande não vão à IA', () => {
  const raiz = fixture()
  writeFileSync(join(raiz, 'node/middlewares/clubeAutorizar.ts'), '// mudou\n', { flag: 'a' })
  writeFileSync(join(raiz, 'logo.png'), Buffer.alloc(64, 1))
  writeFileSync(join(raiz, 'node/dump.ts'), `// ${'x'.repeat(400 * 1024)}\n`)
  git(raiz, 'add', '.')
  git(raiz, 'commit', '-qm', 'binário e dump')
  const nosLotes = varrer(raiz, 'medio', '--commits', '1').json.lotes.flatMap((l) => l.arquivos)
  assert.ok(nosLotes.includes('node/middlewares/clubeAutorizar.ts'))
  assert.ok(!nosLotes.includes('logo.png') && !nosLotes.includes('node/dump.ts'), nosLotes.join(', '))
})

test('intervalo: só o handler mudou, e o service.json que o declara entra junto', () => {
  const raiz = fixture()
  writeFileSync(join(raiz, 'node/middlewares/clubeAutorizar.ts'), '// mudou\n', { flag: 'a' })
  git(raiz, 'commit', '-qam', 'muda o handler')
  const { json } = varrer(raiz, 'medio', '--commits', '1')
  assert.match(json.escopo, /^desde [0-9a-f]{7}/)
  const nosLotes = json.lotes.flatMap((l) => l.arquivos)
  assert.deepEqual(nosLotes.sort(), ['node/index.ts', 'node/middlewares/clubeAutorizar.ts', 'node/service.json'])
  assert.ok(json.superficie.entradas.length >= 2, 'o mapa continua do repositório inteiro')
})
