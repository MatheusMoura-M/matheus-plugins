import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { conferirFerramentas } from '../ferramentas.mjs'
import { pathSoComGitENode, SEM_GITLEAKS } from './ambiente.mjs'

const SCRIPT = fileURLToPath(new URL('../ferramentas.mjs', import.meta.url))

test('sem nada instalado, cada ferramenta sai com o comando de instalar da plataforma', () => {
  const { path, node } = pathSoComGitENode()
  const r = spawnSync(node, [SCRIPT, 'darwin'], { encoding: 'utf8', env: { ...process.env, PATH: path } })
  assert.equal(r.status, 0, r.stderr)
  const lista = JSON.parse(r.stdout)
  assert.deepEqual(lista.map((f) => [f.nome, f.instalada, f.instalar]), [
    ['gitleaks', false, 'brew install gitleaks'],
    ['trufflehog', false, 'brew install trufflehog'],
    ['semgrep', false, 'brew install semgrep'],
    ['osv-scanner', false, 'brew install osv-scanner'],
  ])
  const win = JSON.parse(spawnSync(node, [SCRIPT, 'win32'], { encoding: 'utf8', env: { ...process.env, PATH: path } }).stdout)
  assert.match(win.find((f) => f.nome === 'gitleaks').instalar, /^winget install/)
  assert.match(win.find((f) => f.nome === 'semgrep').instalar, /pip install semgrep/)
})

test('com o PATH da máquina, o gitleaks instalado aparece como instalado', { skip: SEM_GITLEAKS }, () => {
  assert.equal(conferirFerramentas('darwin').find((f) => f.nome === 'gitleaks').instalada, true)
})
