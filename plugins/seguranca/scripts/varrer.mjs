// A parte sem modelo do /seguranca:varrer: escolhe o alvo (repositório inteiro ou intervalo),
// roda segredos, regras da casa, dependências e o mapa da superfície, e separa em lotes o que
// a IA lê no nível pedido. Nunca imprime valor de segredo. Grava só em .seguranca/ e .git/seguranca/.
//
//   node varrer.mjs [leve|medio|forte] [--desde ultima|AAAA-MM-DD|<ref>] [--commits N]  → JSON
//   node varrer.mjs --marcar <nivel> <sha> <relatorio> <escopo>                         → grava a marca
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CATEGORIAS, GITLEAKS_CONFIG, SEM_GITLEAKS, dataDeSaoPaulo, diffCompleto, excluirDoGit, git, lerDiff, tem, trufflehog } from './preparar.mjs'
import { conferirFerramentas } from './ferramentas.mjs'
import { listarArquivos, mapearSuperficie } from './superficie.mjs'
import { rodarRegras } from './regras.mjs'

const NIVEIS = ['leve', 'medio', 'forte']
const LOTE_MAX_ARQUIVOS = 25
const LOTE_MAX_BYTES = 150 * 1024
const LOTES_SEM_CONFIRMAR = 10
const TEXTO = /\.(m?[jt]sx?|cjs|json|ya?ml|toml|html?|liquid|sbn|scriban|graphql|gql|env|vue|svelte|py|go|rb|php|java|kt|cs)$|(^|\/)\.env[^/]*$/i
const NUNCA = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|.*\.min\.js|.*\.map)$/
const MAX_BYTES_ARQUIVO = 300 * 1024
const BUFFER = 256 * 1024 * 1024

// No diretório comum do git: a marca vale para todas as worktrees e nunca cai na árvore de trabalho.
function caminhoDaMarca(raiz) {
  return join(git('-C', raiz, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim(), 'seguranca', 'ultima-varredura.json')
}

function lerMarcas(raiz) {
  const arquivo = caminhoDaMarca(raiz)
  return existsSync(arquivo) ? JSON.parse(readFileSync(arquivo, 'utf8')) : {}
}

export function marcar(raiz, nivel, sha, relatorio, escopo) {
  const arquivo = caminhoDaMarca(raiz)
  const marcas = lerMarcas(raiz)
  marcas[nivel] = { sha, data: new Date().toISOString(), escopo, relatorio }
  mkdirSync(dirname(arquivo), { recursive: true })
  writeFileSync(arquivo, JSON.stringify(marcas, null, 2))
  return marcas
}

// De onde parte a varredura: null = repositório inteiro.
export function resolverDesde(raiz, valor, nivel) {
  const anterior = process.cwd()
  process.chdir(raiz)
  try {
    if (valor === 'ultima') {
      const marcas = lerMarcas(raiz)
      const candidatas = NIVEIS.slice(NIVEIS.indexOf(nivel)).map((n) => marcas[n]).filter(Boolean)
      const maisRecente = candidatas.sort((a, b) => b.data.localeCompare(a.data))[0]
      return maisRecente ? { de: maisRecente.sha } : { de: null, aviso: `sem varredura anterior de nível ${nivel} ou maior: varrendo tudo` }
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
      const sha = git('rev-list', '-1', `--before=${valor}T00:00:00-03:00`, 'HEAD').trim()
      return sha ? { de: sha } : { de: null, aviso: `nenhum commit antes de ${valor}: varrendo tudo` }
    }
    return { de: git('rev-parse', '--verify', `${valor}^{commit}`).trim() }
  } finally {
    process.chdir(anterior)
  }
}

function lerArgs(argv) {
  const args = { nivel: 'medio', desde: null }
  for (let i = 0; i < argv.length; i++) {
    if (NIVEIS.includes(argv[i])) args.nivel = argv[i]
    else if (argv[i] === '--desde') args.desde = argv[++i]
    else if (argv[i] === '--commits') args.desde = `HEAD~${Number(argv[++i])}`
    else throw new Error(`argumento desconhecido: ${argv[i]}`)
  }
  return args
}

// shortcut: o gitleaks lê o valor para achar; aqui só tipo, arquivo, linha e commit saem do processo.
function rodarGitleaks(modo, alvo, extra = []) {
  const r = spawnSync('gitleaks', [modo, alvo, ...extra, ...GITLEAKS_CONFIG, '--no-banner', '--report-format', 'json', '--report-path', '-', '--exit-code', '0', '-l', 'error'], { encoding: 'utf8', maxBuffer: BUFFER })
  if (r.status !== 0) throw new Error(`gitleaks ${modo} falhou (saída ${r.status})`)
  return JSON.parse(r.stdout || '[]').map((v) => ({ ferramenta: 'gitleaks', tipo: v.RuleID, arquivo: v.File, linha: v.StartLine, commit: v.Commit ? v.Commit.slice(0, 7) : null }))
}

function segredos({ de, nivel, inteiro, comGitleaks, arquivos }) {
  const achados = []
  if (comGitleaks) {
    if (inteiro) {
      achados.push(...rodarGitleaks('dir', '.').map((a) => ({ ...a, soNoHistorico: false })))
      if (nivel !== 'leve') {
        const atuais = new Set(achados.map((a) => `${a.tipo} ${a.arquivo}`))
        for (const h of rodarGitleaks('git', '.')) {
          if (!atuais.has(`${h.tipo} ${h.arquivo}`)) achados.push({ ...h, soNoHistorico: true })
        }
      }
    } else {
      achados.push(...rodarGitleaks('git', '.', [`--log-opts=${de}..HEAD`]).map((a) => ({ ...a, soNoHistorico: false })))
    }
  }
  const truffle = nivel === 'leve' ? { estado: 'pulou: só no médio e no forte', achados: [] } : trufflehog(inteiro ? ['.'] : arquivos)
  achados.push(...truffle.achados)
  return { achados, gitleaks: comGitleaks ? 'rodou' : SEM_GITLEAKS, trufflehog: truffle.estado }
}

function corrigeEm(vuln, nome) {
  for (const af of vuln.affected ?? []) {
    if (af.package?.name !== nome) continue
    for (const range of af.ranges ?? []) for (const ev of range.events ?? []) if (ev.fixed) return ev.fixed
  }
  return null
}

function dependencias(nivel) {
  if (process.env.SEGURANCA_SEM_DEPENDENCIAS) return { estado: 'pulou: desligado por SEGURANCA_SEM_DEPENDENCIAS', achados: [] }
  if (!tem('osv-scanner')) return { estado: 'pulou: osv-scanner não instalado (brew install osv-scanner)', achados: [] }
  const r = spawnSync('osv-scanner', ['scan', 'source', '--format', 'json', '-r', '.'], { encoding: 'utf8', maxBuffer: BUFFER })
  if (!r.stdout.trim().startsWith('{')) return { estado: `pulou: osv-scanner falhou (saída ${r.status})`, achados: [] }
  const achados = []
  for (const resultado of JSON.parse(r.stdout).results ?? []) {
    for (const p of resultado.packages ?? []) {
      for (const v of p.vulnerabilities ?? []) {
        const gravidade = (v.database_specific?.severity ?? 'DESCONHECIDA').toUpperCase()
        if (nivel === 'leve' && !['HIGH', 'CRITICAL'].includes(gravidade)) continue
        achados.push({ pacote: p.package.name, versao: p.package.version, falha: v.id, resumo: v.summary ?? '', gravidade, corrigeEm: corrigeEm(v, p.package.name) })
      }
    }
  }
  return { estado: 'rodou', achados }
}

function sensiveis(arquivos) {
  return arquivos.filter((a) => {
    if (CATEGORIAS.some((c) => c.caminho?.test(a))) return true
    const texto = readFileSync(a, 'utf8')
    return CATEGORIAS.some((c) => c.texto && texto.split('\n').some((l) => c.texto.test(l)))
  })
}

function area(arquivo, handlers) {
  if (handlers.has(arquivo) || /(^|\/)(middlewares?|routes?|pages\/api|api|functions)\//.test(arquivo)) return 'rotas'
  if (/(^|\/)(manifest|service|settings|next\.config|vercel|firebase|vtex)\b|\.env|\.(json|ya?ml|toml)$/.test(arquivo)) return 'configuração'
  if (/\.(tsx|jsx|vue|svelte|html?|liquid|sbn|scriban)$|(^|\/)(react|components|templates)\//.test(arquivo)) return 'front'
  if (/(^|\/)(clients?|services?|lib|integrations?)\//.test(arquivo)) return 'clientes de API'
  return 'outros'
}

function emLotes(arquivos, handlers) {
  const porArea = new Map()
  for (const a of arquivos) {
    const nome = area(a, handlers)
    if (!porArea.has(nome)) porArea.set(nome, [])
    porArea.get(nome).push(a)
  }
  const lotes = []
  for (const [nome, lista] of porArea) {
    let atual = { area: nome, arquivos: [], bytes: 0 }
    for (const a of lista) {
      const bytes = statSync(a).size
      if (atual.arquivos.length && (atual.arquivos.length >= LOTE_MAX_ARQUIVOS || atual.bytes + bytes > LOTE_MAX_BYTES)) {
        lotes.push(atual)
        atual = { area: nome, arquivos: [], bytes: 0 }
      }
      atual.arquivos.push(a)
      atual.bytes += bytes
    }
    if (atual.arquivos.length) lotes.push(atual)
  }
  return lotes.map(({ area: a, arquivos: lista }) => ({ area: a, arquivos: lista }))
}

function varrer(argv) {
  const { nivel, desde } = lerArgs(argv)
  const raiz = git('rev-parse', '--show-toplevel').trim()
  process.chdir(raiz)
  excluirDoGit()

  const ferramentas = conferirFerramentas()
  const avisos = []
  let de = null
  if (desde) {
    const r = resolverDesde(raiz, desde, nivel)
    de = r.de
    if (r.aviso) avisos.push(r.aviso)
  }
  const sha = git('rev-parse', '--short', 'HEAD').trim()
  const inteiro = de === null
  const superficie = mapearSuperficie(raiz)

  let alvo
  if (inteiro) {
    alvo = listarArquivos(raiz).filter((a) => TEXTO.test(a) && !NUNCA.test(a) && statSync(a).size <= MAX_BYTES_ARQUIVO)
  } else {
    alvo = [...new Set(lerDiff(diffCompleto(de)).map((l) => l.arquivo))].filter((a) => existsSync(a) && TEXTO.test(a) && !NUNCA.test(a) && statSync(a).size <= MAX_BYTES_ARQUIVO)
    // O handler mudou mas a rota que o declara, não: ela entra para a IA ver se é pública.
    for (const e of superficie.entradas) {
      if (e.handler && alvo.includes(e.handler)) {
        for (const extra of [e.declaradaEm, ...listarArquivos(raiz).filter((a) => /^node\/index\.[jt]s$/.test(a))]) {
          if (extra && !alvo.includes(extra)) alvo.push(extra)
        }
      }
    }
  }

  const comGitleaks = ferramentas.find((f) => f.nome === 'gitleaks').instalada
  const motor = ferramentas.find((f) => f.nome === 'semgrep').comando
  const seg = segredos({ de, nivel, inteiro, comGitleaks, arquivos: alvo })
  const reg = rodarRegras(motor, inteiro ? ['.'] : alvo)
  const dep = dependencias(nivel)

  const handlers = new Set(superficie.entradas.map((e) => e.handler).filter(Boolean))
  const abertas = superficie.entradas.filter((e) => e.publica && !e.checaSessao).map((e) => e.handler).filter(Boolean)
  const marcados = new Set([...reg.achados.map((a) => a.arquivo), ...abertas, ...seg.achados.filter((s) => !s.soNoHistorico).map((s) => s.arquivo)])
  let paraIA
  if (nivel === 'leve') {
    paraIA = alvo.filter((a) => marcados.has(a))
  } else if (inteiro) {
    const declaracoes = new Set(superficie.entradas.map((e) => e.declaradaEm))
    if (!superficie.stack.length) avisos.push('stack não reconhecida: lido por palavra-chave')
    paraIA = alvo.filter((a) => handlers.has(a) || declaracoes.has(a) || marcados.has(a) || sensiveis([a]).length)
  } else {
    paraIA = alvo
  }
  const lotes = emLotes([...new Set(paraIA)].sort(), handlers)

  return {
    nivel,
    escopo: inteiro ? 'repositório inteiro' : `desde ${de.slice(0, 7)}`,
    alvo: { de, ate: git('rev-parse', 'HEAD').trim(), arquivos: alvo.length },
    sha,
    avisos,
    ferramentas: ferramentas.map(({ nome, instalada, instalar }) => ({ nome, instalada, instalar })),
    segredos: seg.achados,
    gitleaks: seg.gitleaks,
    trufflehog: seg.trufflehog,
    regras: reg.achados,
    regrasEstado: reg.estado,
    dependencias: dep,
    superficie,
    lotes,
    confirmar: nivel === 'forte' || (nivel === 'medio' && lotes.length > LOTES_SEM_CONFIRMAR),
    relatorio: `.seguranca/${dataDeSaoPaulo()}-${sha}-varredura-${nivel}.md`,
    marcaAnterior: lerMarcas(raiz)[nivel] ?? null,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const argv = process.argv.slice(2)
    if (argv[0] === '--marcar') {
      const [, nivel, sha, relatorio, escopo] = argv
      if (!NIVEIS.includes(nivel)) throw new Error(`nível inválido: ${nivel}`)
      console.log(JSON.stringify(marcar(git('rev-parse', '--show-toplevel').trim(), nivel, sha, relatorio, escopo), null, 2))
    } else {
      console.log(JSON.stringify(varrer(argv), null, 2))
    }
  } catch (erro) {
    console.error(`seguranca: ${erro.message}`)
    process.exit(2)
  }
}
