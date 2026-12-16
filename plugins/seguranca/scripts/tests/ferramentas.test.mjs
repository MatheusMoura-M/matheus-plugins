import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { conferirFerramentas } from '../ferramentas.mjs'

const SCRIPT = fileURLToPath(new URL('../ferramentas.mjs', import.meta.url))

function pathSoComGitENode() {
  const bin = join(mkdtempSync(join(tmpdir(), 'seguranca-ferr-')), 'bin')
  mkdirSync(bin)
  for (const cmd of ['git', 'node']) symlinkSync(execFileSync('which', [cmd], { encoding: 'utf8' }).trim(), join(bin, cmd))
  return bin
}

test('sem nada instalado, cada ferramenta sai com o comando de instalar da plataforma', () => {
  const bin = pathSoComGitENode()
  const r = spawnSync(join(bin, 'node'), [SCRIPT, 'darwin'], { encoding: 'utf8', env: { ...process.env, PATH: bin } })
  assert.equal(r.status, 0, r.stderr)
  const lista = JSON.parse(r.stdout)
  assert.deepEqual(lista.map((f) => [f.nome, f.instalada, f.instalar]), [
    ['gitleaks', false, 'brew install gitleaks'],
    ['trufflehog', false, 'brew install trufflehog'],
    ['semgrep', false, 'brew install semgrep'],
    ['osv-scanner', false, 'brew install osv-scanner'],
  ])
  const win = JSON.parse(spawnSync(join(bin, 'node'), [SCRIPT, 'win32'], { encoding: 'utf8', env: { ...process.env, PATH: bin } }).stdout)
  assert.match(win.find((f) => f.nome === 'gitleaks').instalar, /^winget install/)
  assert.match(win.find((f) => f.nome === 'semgrep').instalar, /pip install semgrep/)
})

test('com o PATH da máquina, o gitleaks instalado aparece como instalado', () => {
  assert.equal(conferirFerramentas('darwin').find((f) => f.nome === 'gitleaks').instalada, true)
})
