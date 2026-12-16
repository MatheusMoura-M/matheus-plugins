// Quais ferramentas de varredura existem na máquina e como instalar as que faltam.
//   node ferramentas.mjs [plataforma]  → JSON
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Sem shell, para valer no Windows também.
export function temComando(nome) {
  return spawnSync(nome, ['--version'], { stdio: 'ignore' }).error?.code !== 'ENOENT'
}

// shortcut: no Windows, `winget install <nome>` busca pelo nome; ids exatos não foram conferidos num Windows.
const FERRAMENTAS = [
  { nome: 'gitleaks', para: 'chave, token e senha no código e no histórico', win: 'winget install gitleaks' },
  { nome: 'trufflehog', para: 'diz se a chave vazada ainda funciona', win: 'winget install trufflehog' },
  { nome: 'semgrep', alternativas: ['opengrep'], para: 'regras da casa sem modelo', win: 'pip install semgrep' },
  { nome: 'osv-scanner', para: 'dependência com falha conhecida', win: 'winget install osv-scanner' },
]

export function conferirFerramentas(plataforma = process.platform) {
  return FERRAMENTAS.map(({ nome, alternativas = [], para, win }) => {
    const achada = [nome, ...alternativas].find(temComando)
    return {
      nome,
      instalada: Boolean(achada),
      comando: achada ?? null,
      para,
      instalar: plataforma === 'win32' ? win : `brew install ${nome}`,
    }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(conferirFerramentas(process.argv[2]), null, 2))
}
