// As regras da casa sem modelo (regras/casa.yaml), pelo Semgrep ou pelo Opengrep.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REGRAS = fileURLToPath(new URL('../regras/casa.yaml', import.meta.url))

// Só id, arquivo, linha e mensagem: o JSON do motor traz a linha de código, que pode ter segredo.
// O caminho sai sempre com /: no Windows o motor devolve com \, e o varrer o compara com a lista de arquivos do git.
export function resumirRegras(json) {
  return (json.results ?? []).map((a) => ({ regra: a.check_id.split('.').pop(), arquivo: a.path.replaceAll('\\', '/'), linha: a.start.line, mensagem: a.extra?.message ?? '' }))
}

export function rodarRegras(motor, alvos) {
  if (!motor) return { estado: 'pulou: semgrep/opengrep não instalado (brew install semgrep)', achados: [] }
  const existentes = alvos.filter((a) => existsSync(a))
  if (!existentes.length) return { estado: 'rodou', achados: [] }
  const r = spawnSync(motor, ['scan', '--config', REGRAS, '--json', '--metrics=off', '--quiet', ...existentes], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (![0, 1].includes(r.status)) return { estado: `pulou: ${motor} falhou (saída ${r.status})`, achados: [] }
  return { estado: 'rodou', achados: resumirRegras(JSON.parse(r.stdout)) }
}
