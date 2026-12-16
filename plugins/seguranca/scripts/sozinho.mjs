#!/usr/bin/env node
// O /seguranca:revisar sem ninguém pedir: roda `claude -p` com o comando, uma vez por sha,
// e diz se houve achado alto. Nunca bloqueia nada sozinho.
//
//   node sozinho.mjs --gancho-claude      PreToolUse do plugin (JSON do Claude Code no stdin)
//   node sozinho.mjs --ligar | --desligar instala ou tira o pre-push do repositório atual
//   node sozinho.mjs                      o pre-push do git (copiado para .git/seguranca/pre-push.mjs)
//
// Só módulos do Node: o --ligar copia este arquivo para dentro do .git, sem o resto do plugin,
// porque a pasta do plugin muda a cada atualização.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MARCA = 'seguranca:pre-push'
const ALTO = /corrigir antes do (merge|deploy)/i
const DISPARA = /\bgh\s+pr\s+create\b|\bgit\s+(?:-C\s+\S+\s+)?push\b/

function git(raiz, ...args) {
  return execFileSync('git', args, { cwd: raiz, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function caminhoNoGit(raiz, rel) {
  const p = git(raiz, 'rev-parse', '--git-path', rel)
  return p.startsWith('/') || /^[A-Za-z]:/.test(p) ? p : join(raiz, p)
}

// O que vale para todas as worktrees do repositório (o hooks/ do git é um só).
function caminhoComum(raiz, rel) {
  return join(git(raiz, 'rev-parse', '--path-format=absolute', '--git-common-dir'), rel)
}

// Onde está o plugin: aqui mesmo, ou o que o --ligar gravou (a cópia do pre-push mora no .git).
// shortcut: se o plugin atualizou depois do --ligar, pega a versão irmã mais nova na pasta do cache; conferir se o Claude Code mudar o layout.
function raizDoPlugin(raiz) {
  const aqui = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
  if (existsSync(join(aqui, 'scripts', 'preparar.mjs'))) return aqui
  const gravada = caminhoComum(raiz, 'seguranca/plugin-root')
  if (!existsSync(gravada)) return null
  const raizGravada = readFileSync(gravada, 'utf8').trim()
  if (existsSync(join(raizGravada, 'scripts', 'preparar.mjs'))) return raizGravada
  const pai = dirname(raizGravada)
  const irmas = existsSync(pai) ? readdirSync(pai).map((n) => join(pai, n)).filter((d) => existsSync(join(d, 'scripts', 'preparar.mjs'))) : []
  return irmas.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null
}

function temGitleaks() {
  return spawnSync('gitleaks', ['version'], { stdio: 'ignore' }).error?.code !== 'ENOENT'
}

// Os jeitos de escrever o caminho do preparar.mjs: no Windows o ${CLAUDE_PLUGIN_ROOT} vem com \ e o
// comando acrescenta /scripts/preparar.mjs, então a regra precisa aceitar \, / e a mistura dos dois.
function caminhosDoPreparar(plugin) {
  const comBarra = join(plugin, 'scripts', 'preparar.mjs')
  return [...new Set([comBarra, `${plugin}/scripts/preparar.mjs`, comBarra.replaceAll('\\', '/')])]
}

// Sem shell: no Windows o shell abre o .mjs pela associação de arquivo (trava) e cola os argumentos
// sem escapar, o que quebra o Bash(node "…":*). O claude do instalador é um .exe e roda direto.
function rodarClaude(raiz, base) {
  const bin = process.env.SEGURANCA_CLAUDE || 'claude'
  const plugin = raizDoPlugin(raiz)
  if (!plugin) return { erro: 'não achei a pasta do plugin; rode /seguranca:ligar-no-repo de novo' }
  // Só o script do plugin roda sem perguntar: a sessão lê código de terceiro, e `node -e` ficaria liberado com Bash(node:*).
  const permitidos = caminhosDoPreparar(plugin).flatMap((p) => [`Bash(node "${p}":*)`, `Bash(node ${p}:*)`])
  const args = ['-p', '--allowedTools', ...permitidos, 'Write', 'Read', 'Agent', 'Grep', 'Glob']
  const ehScript = /\.[cm]?js$/i.test(bin)
  const r = spawnSync(ehScript ? process.execPath : bin, ehScript ? [bin, ...args] : args, {
    cwd: raiz,
    input: `/seguranca:revisar leve --sem-instalar ${base || ''}`.trim(),
    encoding: 'utf8',
    timeout: 10 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.error) return { erro: r.error.code === 'ENOENT' ? 'claude não encontrado no PATH' : r.error.message }
  if (r.status !== 0) return { erro: `claude -p saiu com ${r.status}` }
  return {}
}

export function revisarSozinho(cwd, base) {
  let raiz
  try {
    raiz = git(cwd, 'rev-parse', '--show-toplevel')
  } catch {
    return null // fora de repositório git
  }
  const sha = git(raiz, 'rev-parse', 'HEAD')
  const pasta = caminhoNoGit(raiz, 'seguranca')
  const cache = join(pasta, `revisado-${sha}.json`)
  if (existsSync(cache)) return { ...JSON.parse(readFileSync(cache, 'utf8')), repetido: true }

  mkdirSync(pasta, { recursive: true })
  // Igual ao preparar.mjs (este arquivo não importa nada do plugin): .seguranca/ fora do git.
  const exclude = caminhoNoGit(raiz, 'info/exclude')
  const atual = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
  if (!/^\.seguranca\/$/m.test(atual)) {
    mkdirSync(join(exclude, '..'), { recursive: true })
    writeFileSync(exclude, `${atual}${atual && !atual.endsWith('\n') ? '\n' : ''}.seguranca/\n`)
  }
  const avisos = []
  const avisou = join(pasta, 'avisou-gitleaks')
  if (!temGitleaks() && !existsSync(avisou)) {
    avisos.push('gitleaks não instalado: a revisão segue só com o revisor. Instale com `brew install gitleaks` (Windows: `winget install --id Gitleaks.Gitleaks -e`).')
    writeFileSync(avisou, '')
  }

  const inicio = Date.now()
  const r = rodarClaude(raiz, base)
  if (r.erro) return { sha, erro: r.erro, avisos } // sem cache: tenta de novo no próximo push

  // O preparar.mjs grava .seguranca/estado.json a cada rodada; sem ele, a revisão não aconteceu.
  const arquivoDeEstado = join(raiz, '.seguranca', 'estado.json')
  const estado = existsSync(arquivoDeEstado) ? JSON.parse(readFileSync(arquivoDeEstado, 'utf8')) : null
  if (!estado || estado.em < inicio || estado.shaCompleto !== sha) return { sha, erro: 'a revisão não chegou ao preparo', avisos }
  if (estado.erro) return { sha, erro: estado.erro, avisos }
  let resultado
  if (estado.parar && !estado.segredos?.length) {
    resultado = { sha, alto: false, relatorio: null }
  } else {
    const relatorio = join(raiz, estado.relatorio)
    if (!existsSync(relatorio)) return { sha, erro: 'a revisão não gravou o relatório', avisos }
    resultado = { sha, alto: ALTO.test(readFileSync(relatorio, 'utf8')), relatorio: estado.relatorio }
  }
  writeFileSync(cache, JSON.stringify(resultado))
  return { ...resultado, avisos }
}

function frase(r) {
  if (r.erro) return `seguranca: a revisão não rodou (${r.erro}).`
  const onde = r.relatorio ? ` Relatório: ${r.relatorio}.` : ' Nada de segurança neste diff.'
  return r.alto
    ? `⚠️ seguranca: achado de gravidade alta ou segredo neste push.${onde} Corrija antes do merge, ou diga no PR por que não.`
    : `seguranca: sem achado alto.${onde}`
}

// Desligado por padrão (decisão do operador, 16/12/2026): cada push de commit novo esperaria a revisão e gastaria cota.
// Liga com SEGURANCA_GANCHO_CLAUDE=1 no `env` do ~/.claude/settings.json (ou do .claude/settings.json de um projeto).
function ganchoClaude() {
  if (process.env.SEGURANCA_GANCHO_CLAUDE !== '1') return
  const entrada = JSON.parse(readFileSync(0, 'utf8') || '{}')
  const comando = entrada.tool_input?.command || ''
  if (!DISPARA.test(comando)) return
  const r = revisarSozinho(entrada.cwd || process.cwd())
  if (!r || r.repetido) return
  const texto = [...r.avisos, frase(r)].join('\n')
  // Sem permissionDecision: o comando segue de qualquer jeito.
  const saida = { systemMessage: texto }
  if (r.alto) saida.hookSpecificOutput = { hookEventName: 'PreToolUse', additionalContext: `${texto} Avise o dev antes de seguir.` }
  console.log(JSON.stringify(saida))
}

function perguntarNoTerminal(pergunta) {
  if (!process.stderr.isTTY) return null // saída em pipe: push de dentro de um agente ou de uma GUI
  try {
    const tty = openSync(process.platform === 'win32' ? 'CONIN$' : '/dev/tty', 'r')
    process.stderr.write(pergunta)
    const buf = Buffer.alloc(64)
    const n = readSync(tty, buf, 0, 64, null)
    return buf.toString('utf8', 0, n).trim()
  } catch {
    return null // sem terminal (push de dentro de um agente, de uma GUI): não pergunta
  }
}

function prePush() {
  const r = revisarSozinho(process.cwd())
  if (!r) return 0
  for (const a of r.avisos || []) console.error(a)
  console.error(frase(r))
  if (!r.alto) return 0
  const resposta = perguntarNoTerminal('Seguir com o push mesmo assim? [s/N] ')
  if (resposta === null) return 0
  return /^s/i.test(resposta) ? 0 : 1
}

// O gancho é sh (o Git for Windows também roda) e só chama o Node com a cópia de dentro do .git.
// Sem node ou sem a cópia, sai 0: o gancho nunca bloqueia o push por falta dele.
const GANCHO = `#!/bin/sh
# ${MARCA}: instalado por /seguranca:ligar-no-repo; tire com /seguranca:desligar-do-repo
f="$(git rev-parse --path-format=absolute --git-common-dir)/seguranca/pre-push.mjs"
if [ ! -f "$f" ] || ! command -v node >/dev/null 2>&1; then exit 0; fi
exec node "$f" "$@"
`

function caminhos() {
  const raiz = git(process.cwd(), 'rev-parse', '--show-toplevel')
  return { raiz, gancho: caminhoNoGit(raiz, 'hooks/pre-push'), copia: caminhoComum(raiz, 'seguranca/pre-push.mjs'), plugin: caminhoComum(raiz, 'seguranca/plugin-root') }
}

function ligar() {
  const { raiz, gancho, copia, plugin } = caminhos()
  if (existsSync(gancho) && !readFileSync(gancho, 'utf8').includes(MARCA)) {
    throw new Error(`já existe um pre-push que não é deste plugin (${gancho}); não mexi nele`)
  }
  mkdirSync(join(gancho, '..'), { recursive: true })
  mkdirSync(join(copia, '..'), { recursive: true })
  copyFileSync(fileURLToPath(import.meta.url), copia)
  writeFileSync(plugin, raizDoPlugin(raiz))
  writeFileSync(gancho, GANCHO)
  chmodSync(gancho, 0o755)
  return `ligado: ${gancho}. Cada git push revisa o sha uma vez; git push --no-verify pula.`
}

function desligar() {
  const { gancho, copia, plugin } = caminhos()
  if (!existsSync(gancho)) return 'já estava desligado'
  if (!readFileSync(gancho, 'utf8').includes(MARCA)) throw new Error(`o pre-push de ${gancho} não é deste plugin; não mexi nele`)
  rmSync(gancho)
  rmSync(copia, { force: true })
  rmSync(plugin, { force: true })
  return `desligado: ${gancho} removido`
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const acao = process.argv[2]
  try {
    if (acao === '--gancho-claude') ganchoClaude()
    else if (acao === '--ligar') console.log(ligar())
    else if (acao === '--desligar') console.log(desligar())
    else process.exitCode = prePush() // o git chama com <remoto> <url>
  } catch (erro) {
    console.error(`seguranca: ${erro.message}`)
    // No gancho do Claude e no pre-push, erro nunca trava o comando.
    process.exitCode = acao === '--ligar' || acao === '--desligar' ? 2 : 0
  }
}
