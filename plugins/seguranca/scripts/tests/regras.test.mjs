import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { montarFixture } from './fixture.mjs'
import { temComando } from '../ferramentas.mjs'
import { resumirRegras } from '../regras.mjs'

const REGRAS = fileURLToPath(new URL('../../regras/casa.yaml', import.meta.url))
const motor = ['opengrep', 'semgrep'].find(temComando)

test('regras da casa acham o corpo, o erro cru e a credencial, e poupam a rota que confere sessão', { skip: !motor && 'semgrep/opengrep não instalado' }, () => {
  const raiz = montarFixture(mkdtempSync(join(tmpdir(), 'seguranca-regras-')))
  mkdirSync(join(raiz, 'react'), { recursive: true })
  writeFileSync(join(raiz, 'react/Checkout.tsx'), "export const h = { 'X-VTEX-API-AppKey': process.env.K }\nexport const C = ({ t }) => <div dangerouslySetInnerHTML={{ __html: t }} />\n")
  mkdirSync(join(raiz, 'node/constants'), { recursive: true })
  // constante solta, com o nome terminando em app_key/app_token: o gitleaks não pega esse formato
  writeFileSync(join(raiz, 'node/constants/auth.ts'), `export const LOJA_APP_KEY = '${'k'.repeat(12)}'\nexport const LOJA_APP_TOKEN =\n  '${'t'.repeat(40)}'\nexport const TOKEN_TTL = '3600s'\n`)
  const r = spawnSync(motor, ['scan', '--config', REGRAS, '--json', '--metrics=off', '--quiet', '.'], { cwd: raiz, encoding: 'utf8' })
  assert.ok([0, 1].includes(r.status), r.stderr)
  // Pelo resumirRegras, como o plugin usa: no Windows o motor devolve o caminho com \, e o varrer compara com /.
  const achados = resumirRegras(JSON.parse(r.stdout)).map((a) => `${a.regra} ${a.arquivo}`)
  const tem = (id, arquivo) => assert.ok(achados.includes(`${id} ${arquivo}`), `${id} em ${arquivo}: ${achados.join(', ')}`)
  tem('casa-corpo-sensivel', 'node/middlewares/clubeAutorizar.ts')
  tem('casa-erro-cru', 'node/middlewares/clubeAutorizar.ts')
  tem('casa-credencial-literal', 'node/clients/clube.ts')
  tem('casa-credencial-literal', 'node/constants/auth.ts')
  assert.equal(achados.filter((a) => a === 'casa-credencial-literal node/constants/auth.ts').length, 2, achados.join(', '))
  tem('casa-appkey-front', 'react/Checkout.tsx')
  tem('casa-html-nao-literal', 'react/Checkout.tsx')
  assert.ok(!achados.some((a) => a.endsWith('parcelas.ts')), achados.join(', '))
})
