// O que os testes precisam saber da máquina: se o gitleaks existe e como montar um PATH só com git e node.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import { temComando } from '../ferramentas.mjs'

export const TEM_GITLEAKS = temComando('gitleaks')
// Para o `skip` do node:test: o motivo quando falta, false quando tem.
export const SEM_GITLEAKS = !TEM_GITLEAKS && 'gitleaks não instalado'

// PATH em que só git e node existem, para simular a máquina sem as ferramentas.
// No Windows o symlink pede privilégio de administrador: usa as pastas do git e do node no lugar.
export function pathSoComGitENode() {
  if (process.platform === 'win32') {
    const git = execFileSync('where.exe', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim()
    return { path: [dirname(git), dirname(process.execPath)].join(delimiter), node: process.execPath }
  }
  const bin = join(mkdtempSync(join(tmpdir(), 'seguranca-path-')), 'bin')
  mkdirSync(bin)
  for (const cmd of ['git', 'node']) symlinkSync(execFileSync('which', [cmd], { encoding: 'utf8' }).trim(), join(bin, cmd))
  return { path: bin, node: join(bin, 'node') }
}
