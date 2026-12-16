// A parte sem modelo do /seguranca:revisar: diff contra a base, segredos (gitleaks e,
// se houver, TruffleHog), triagem e o diff com os segredos tirados, que o revisor lê.
// Nunca imprime valor de segredo. Só lê o repositório; grava apenas em .seguranca/.
//
//   node preparar.mjs [leve|medio|forte] [base]  → JSON com o resumo (stdout)
//   node preparar.mjs --conferir <md>   → tira do relatório o segredo que o gitleaks reconhece
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { conferirFerramentas } from './ferramentas.mjs'
import { rodarRegras } from './regras.mjs'

const PASTA = '.seguranca'
const FORA_DO_DIFF = [':(exclude)*.lock', ':(exclude)*-lock.json', ':(exclude)*-lock.yaml', `:(exclude)${PASTA}`]

// Triagem barata do brief: o que não bate aqui não vai ao modelo.
export const CATEGORIAS = [
  { categoria: 'rota', caminho: /(^|\/)(node|middlewares?|routes?)\/|(^|\/)service\.json$|(^|\/)(pages|app)\/api\// },
  { categoria: 'chamadas e sessão', texto: /\bfetch\s*\(|\baxios\b|graphql|\bgql\b|auth|session|token|cookie|shopper|vtexid|login/i },
  { categoria: 'dado pessoal', texto: /\bcpf\b/i },
  { categoria: 'configuração', caminho: /settings|(^|\/)\.env|manifest/i, texto: /\bsettings\b|process\.env/i },
  { categoria: 'template com chamada de API', texto: /(\{\{|\{%).*(\/api\/|fetch|https?:\/\/)/i },
]
const MAX_POR_CATEGORIA = 5

// Configuração do plugin e sem gitleaks:allow: o repositório analisado não decide o que a busca ignora.
export const GITLEAKS_CONFIG = ['--config', fileURLToPath(new URL('../regras/gitleaks.toml', import.meta.url)), '--ignore-gitleaks-allow']

// quotePath=false: nome com acento sai como é, não entre aspas e escapado.
export function git(...args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

// Sem shell, para valer no Windows também.
export function tem(cmd) {
  return spawnSync(cmd, ['--version'], { stdio: 'ignore' }).error?.code !== 'ENOENT'
}

export const SEM_GITLEAKS = 'pulou: gitleaks não instalado (brew install gitleaks; no Windows, winget install --id Gitleaks.Gitleaks -e); a revisão segue só com o revisor'

// Cada linha do diff com arquivo, tipo (' ', '+', '-') e a linha no arquivo (nova para ' ' e '+', velha para '-').
export function lerDiff(texto) {
  const linhas = []
  let arquivo = null
  let velha = 0
  let nova = 0
  texto.split('\n').forEach((t, i) => {
    const base = { linhaDoDiff: i + 1, texto: t }
    if (t.startsWith('diff --git ')) {
      arquivo = t.split(' b/').pop()
    } else if (t.startsWith('+++ ')) {
      if (t !== '+++ /dev/null') arquivo = t.slice(6).replace(/\t$/, '') // o git põe TAB depois de nome com espaço
    } else if (t.startsWith('--- ')) {
      // cabeçalho
    } else if (t.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(t)
      if (m) [velha, nova] = [Number(m[1]), Number(m[2])]
    } else if (arquivo && (t[0] === '+' || t[0] === '-' || t[0] === ' ')) {
      if (t[0] === '-') {
        linhas.push({ ...base, arquivo, tipo: '-', linha: velha++ })
      } else {
        linhas.push({ ...base, arquivo, tipo: t[0], linha: nova++ })
        if (t[0] === ' ') velha++
      }
    }
  })
  return linhas
}

export function triagem(linhas) {
  const achados = []
  for (const { categoria, caminho, texto } of CATEGORIAS) {
    const onde = []
    const vistos = new Set()
    for (const l of linhas) {
      if (l.tipo === ' ') continue
      const bate = (caminho && caminho.test(l.arquivo)) || (texto && texto.test(l.texto.slice(1)))
      const chave = caminho && caminho.test(l.arquivo) ? l.arquivo : `${l.arquivo}:${l.linha}`
      if (bate && !vistos.has(chave)) {
        vistos.add(chave)
        onde.push(`${l.arquivo}:${l.linha}`)
      }
    }
    if (onde.length) achados.push({ categoria, onde: onde.slice(0, MAX_POR_CATEGORIA), total: onde.length })
  }
  return achados
}

// Uso interno: o valor (`Secret`) só serve para tirar do texto, nunca sai do processo.
export function gitleaks(texto) {
  const r = spawnSync(
    'gitleaks',
    ['stdin', ...GITLEAKS_CONFIG, '--no-banner', '--report-format', 'json', '--report-path', '-', '--exit-code', '0', '-l', 'error'],
    { input: texto, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  )
  if (r.status !== 0) throw new Error(`gitleaks falhou (saída ${r.status}): ${r.stderr.trim().slice(0, 300)}`)
  return JSON.parse(r.stdout || '[]')
}

export function tirar(texto, achados) {
  let limpo = texto
  for (const { Secret, RuleID } of achados) if (Secret) limpo = limpo.split(Secret).join(`[segredo removido: ${RuleID}]`)
  return limpo
}

export function trufflehog(arquivos) {
  if (!tem('trufflehog')) return { estado: 'pulou: trufflehog não instalado (brew install trufflehog)', achados: [] }
  const existentes = arquivos.filter((a) => existsSync(a))
  if (!existentes.length) return { estado: 'rodou', achados: [] }
  const r = spawnSync('trufflehog', ['filesystem', '--results=verified', '--json', '--no-update', ...existentes], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (r.status !== 0) return { estado: `pulou: trufflehog falhou (saída ${r.status})`, achados: [] }
  const achados = r.stdout
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l))
    .map((a) => ({
      ferramenta: 'trufflehog',
      tipo: `${a.DetectorName} (verificada: ainda funciona)`,
      arquivo: a.SourceMetadata?.Data?.Filesystem?.file ?? '?',
      linha: a.SourceMetadata?.Data?.Filesystem?.line ?? null,
    }))
  return { estado: 'rodou', achados }
}

function baseDoDiff(pedida) {
  if (pedida) return pedida
  for (const ref of ['origin/develop', 'origin/main', 'origin/master']) {
    if (spawnSync('git', ['rev-parse', '--verify', '-q', ref]).status === 0) return ref
  }
  throw new Error('sem base: passe uma (ex.: /seguranca:revisar origin/main)')
}

export function dataDeSaoPaulo() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
}

export function excluirDoGit() {
  const exclude = git('rev-parse', '--git-path', 'info/exclude').trim()
  const atual = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
  if (!/^\.seguranca\/$/m.test(atual)) {
    mkdirSync(dirname(exclude), { recursive: true })
    appendFileSync(exclude, `${atual && !atual.endsWith('\n') ? '\n' : ''}${PASTA}/\n`)
  }
}

export function diffCompleto(mergeBase) {
  // Commits da branch + o que ainda não foi commitado + arquivo novo ainda fora do git.
  let diff = git('diff', '--no-color', '--no-ext-diff', mergeBase, '--', '.', ...FORA_DO_DIFF)
  const novos = git('ls-files', '--others', '--exclude-standard', '--', '.', ...FORA_DO_DIFF).split('\n').filter(Boolean)
  for (const arquivo of novos) {
    diff += spawnSync('git', ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-index', '/dev/null', arquivo], { encoding: 'utf8' }).stdout
  }
  return diff
}

function revisar(nivel, pedida) {
  const comGitleaks = tem('gitleaks')
  const raiz = git('rev-parse', '--show-toplevel').trim()
  process.chdir(raiz)
  excluirDoGit()

  const base = baseDoDiff(pedida)
  const mergeBase = git('merge-base', base, 'HEAD').trim()
  const sha = git('rev-parse', '--short', 'HEAD').trim()
  const diff = diffCompleto(mergeBase)
  const linhas = lerDiff(diff)
  const arquivos = [...new Set(linhas.map((l) => l.arquivo))]
  const resumo = { base, mergeBase, sha, arquivos: arquivos.length }

  if (!diff.trim()) return { ...resumo, nivel, parar: true, motivo: 'diff vazio', triagem: [], regras: [], segredos: [] }

  const vazados = comGitleaks ? gitleaks(diff) : []
  const porLinha = new Map(linhas.map((l) => [l.linhaDoDiff, l]))
  const segredos = vazados
    .map((v) => ({ v, l: porLinha.get(v.StartLine) }))
    .filter(({ l }) => l && l.tipo === '+') // o que a branch remove não é vazamento novo
    .map(({ v, l }) => ({ ferramenta: 'gitleaks', tipo: v.RuleID, arquivo: l.arquivo, linha: l.linha }))
  const truffle = trufflehog(arquivos)
  segredos.push(...truffle.achados)

  const tri = triagem(linhas)
  const motor = conferirFerramentas().find((f) => f.nome === 'semgrep').comando
  const reg = rodarRegras(motor, arquivos)
  const relatorio = `${PASTA}/${dataDeSaoPaulo()}-${sha}-revisao-${nivel}.md`
  const comum = { ...resumo, nivel, relatorio, triagem: tri, regras: reg.achados, regrasEstado: reg.estado, segredos, gitleaks: comGitleaks ? 'rodou' : SEM_GITLEAKS, trufflehog: truffle.estado }
  if (!tri.length && !reg.achados.length) {
    return { ...comum, parar: true, motivo: segredos.length ? 'só segredos; nada mais de segurança neste diff' : 'nada de segurança neste diff' }
  }

  mkdirSync(PASTA, { recursive: true })
  const caminhoDoDiff = `${PASTA}/${sha}.diff`
  writeFileSync(caminhoDoDiff, tirar(diff, vazados))
  return { ...comum, parar: false, diff: caminhoDoDiff }
}

function conferir(arquivo) {
  if (!tem('gitleaks')) return { arquivo, removidos: 0, gitleaks: SEM_GITLEAKS }
  const texto = readFileSync(arquivo, 'utf8')
  const achados = gitleaks(texto)
  if (achados.length) writeFileSync(arquivo, tirar(texto, achados).replace(/\[segredo removido: [^\]]+\]/g, '[segredo removido]'))
  return { arquivo, removidos: achados.length }
}

// O resultado da última rodada, para o gancho (sozinho.mjs) saber se a revisão rodou, parou ou falhou.
function gravarEstado(estado) {
  try {
    const raiz = git('rev-parse', '--show-toplevel').trim()
    process.chdir(raiz)
    excluirDoGit()
    mkdirSync(PASTA, { recursive: true })
    writeFileSync(join(PASTA, 'estado.json'), JSON.stringify({ ...estado, shaCompleto: git('rev-parse', 'HEAD').trim(), em: Date.now() }))
  } catch {
    // fora de repositório git: não há onde gravar
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2).filter((x) => x !== '--sem-instalar')
  const nivel = ['leve', 'medio', 'forte'].includes(argv[0]) ? argv.shift() : 'medio'
  const [a, b] = argv
  try {
    const saida = a === '--conferir' ? conferir(b) : revisar(nivel, a)
    if (a !== '--conferir') gravarEstado(saida)
    console.log(JSON.stringify(saida, null, 2))
  } catch (erro) {
    if (a !== '--conferir') gravarEstado({ erro: erro.message })
    console.error(`seguranca: ${erro.message}`)
    process.exit(2)
  }
}
