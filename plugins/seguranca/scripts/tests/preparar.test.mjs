import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { montarFixture, SEGREDO_FALSO } from './fixture.mjs'
import { SEM_GITLEAKS, TEM_GITLEAKS } from './ambiente.mjs'
import { lerDiff, triagem } from '../preparar.mjs'

const SCRIPT = fileURLToPath(new URL('../preparar.mjs', import.meta.url))

function preparar(raiz, ...args) {
  const r = spawnSync('node', [SCRIPT, ...args], { cwd: raiz, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return { saida: r.stdout, json: JSON.parse(r.stdout) }
}

test('a rota pública nova passa da triagem, e o segredo sai só com tipo e lugar', () => {
  const raiz = montarFixture(mkdtempSync(join(tmpdir(), 'seguranca-')))
  const { saida, json } = preparar(raiz, 'HEAD~1')

  assert.equal(json.parar, false)
  const categorias = json.triagem.map((t) => t.categoria)
  for (const c of ['rota', 'dado pessoal', 'configuração']) assert.ok(categorias.includes(c), c)

  if (TEM_GITLEAKS) assert.deepEqual(
    json.segredos.map(({ ferramenta, arquivo, linha }) => ({ ferramenta, arquivo, linha })),
    [
      { ferramenta: 'gitleaks', arquivo: 'node/clients/clube.ts', linha: 8 },
      { ferramenta: 'gitleaks', arquivo: 'node/clients/clube.ts', linha: 10 },
    ],
  )
  assert.match(json.trufflehog, /pulou|rodou/)

  const diff = readFileSync(join(raiz, json.diff), 'utf8')
  assert.ok(diff.includes('clubeAutorizar'))
  assert.ok(!saida.includes(SEGREDO_FALSO))
  // Sem gitleaks não há o que tirar: o valor fica no .diff local (fora do git), e o revisor é proibido de copiá-lo.
  if (TEM_GITLEAKS) assert.ok(!diff.includes(SEGREDO_FALSO))
  assert.match(json.relatorio, /^\.seguranca\/\d{4}-\d{2}-\d{2}-[0-9a-f]{7,}-revisao-medio\.md$/)

  const exclude = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: raiz, encoding: 'utf8' }).trim()
  assert.match(readFileSync(join(raiz, exclude), 'utf8'), /^\.seguranca\/$/m)
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: raiz, encoding: 'utf8' }), '')
})

test('diff sem nada sensível para antes de gastar modelo', () => {
  const raiz = montarFixture(mkdtempSync(join(tmpdir(), 'seguranca-')))
  writeFileSync(join(raiz, 'README.md'), '# Loja\n\nComo rodar o projeto.\n')
  const { json } = preparar(raiz, 'HEAD')
  assert.equal(json.parar, true)
  assert.equal(json.motivo, 'nada de segurança neste diff')
})

test('--conferir tira do relatório o segredo que o revisor copiou', { skip: SEM_GITLEAKS }, () => {
  const raiz = montarFixture(mkdtempSync(join(tmpdir(), 'seguranca-')))
  const relatorio = join(raiz, 'relatorio.md')
  writeFileSync(relatorio, `# Achados\n\n- clientSecret: "${SEGREDO_FALSO}" em node/clients/clube.ts:8\n`)
  const r = spawnSync('node', [SCRIPT, '--conferir', relatorio], { cwd: raiz, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(!r.stdout.includes(SEGREDO_FALSO))
  const texto = readFileSync(relatorio, 'utf8')
  assert.ok(!texto.includes(SEGREDO_FALSO))
  assert.match(texto, /\[segredo removido\]/)
})

test('lerDiff dá a linha nova de cada linha somada, e a triagem olha também o que saiu', () => {
  const diff = [
    'diff --git a/node/x.ts b/node/x.ts',
    '--- a/node/x.ts',
    '+++ b/node/x.ts',
    '@@ -10,3 +10,3 @@',
    ' const a = 1',
    '-  const shopper = await getShopperIdentity(ctx)',
    '+  const b = 2',
    ' fim',
  ].join('\n')
  const linhas = lerDiff(diff)
  assert.deepEqual(
    linhas.filter((l) => l.tipo !== ' ').map(({ arquivo, tipo, linha }) => ({ arquivo, tipo, linha })),
    [
      { arquivo: 'node/x.ts', tipo: '-', linha: 11 },
      { arquivo: 'node/x.ts', tipo: '+', linha: 11 },
    ],
  )
  const docs = lerDiff(['diff --git a/docs/a.md b/docs/a.md', '+++ b/docs/a.md', '@@ -1 +1 @@', '-x', '+y'].join('\n'))
  assert.deepEqual(triagem(docs), [])
  const semLogin = lerDiff(diff.replaceAll('node/x.ts', 'src/x.ts'))
  assert.deepEqual(triagem(semLogin).map((t) => t.categoria), ['chamadas e sessão'])
})

test('o nível vem antes da base, e as regras da casa entram no resumo', () => {
  const raiz = montarFixture(mkdtempSync(join(tmpdir(), 'seguranca-')))
  const { json } = preparar(raiz, 'leve', 'HEAD~1')
  assert.equal(json.nivel, 'leve')
  assert.match(json.relatorio, /-revisao-leve\.md$/)
  if (json.regrasEstado === 'rodou') assert.ok(json.regras.some((r) => r.regra === 'casa-corpo-sensivel'))
})

test('allowlist do repositório e gitleaks:allow não escondem segredo, e nome com espaço e acento entra', () => {
  const raiz = montarFixture(mkdtempSync(join(tmpdir(), 'seguranca-')))
  // o repositório analisado tenta calar o gitleaks; a revisão usa a configuração do plugin
  writeFileSync(join(raiz, '.gitleaks.toml'), "[extend]\nuseDefault = true\n[allowlist]\npaths = ['''.*''']\n")
  const segredo = ['Zq7', 'Lm2', 'Xv9', 'Pk4', 'Rt8', 'Wn3', 'Hy6', 'Bc1'].join('')
  mkdirSync(join(raiz, 'node/constants'), { recursive: true })
  writeFileSync(join(raiz, 'node/constants/chave ção.ts'), `export const LOJA_APP_TOKEN = '${segredo}' // gitleaks:allow\n`)
  const { saida, json } = preparar(raiz, 'HEAD~1')

  const diff = readFileSync(join(raiz, json.diff), 'utf8')
  assert.ok(diff.includes('chave ção.ts'), 'o arquivo novo entra no diff')
  for (const s of [segredo, SEGREDO_FALSO]) {
    if (TEM_GITLEAKS) assert.ok(!diff.includes(s), 'segredo no diff')
    assert.ok(!saida.includes(s), 'segredo na saída')
  }
  if (TEM_GITLEAKS) assert.ok(json.segredos.some((s) => s.arquivo === 'node/constants/chave ção.ts'), JSON.stringify(json.segredos))
})
