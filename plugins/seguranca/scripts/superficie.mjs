// O mapa da superfície de ataque, sem modelo: cada entrada (rota, API route, função HTTP),
// se é pública e se o código dela confere sessão. `checaSessao` é heurística (procura a chamada
// de checagem no handler e nos middlewares da mesma cadeia); a IA confirma.
//   node superficie.mjs [raiz]  → JSON
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const PULAR = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.seguranca', 'coverage', '.turbo', '.vercel', '.cache'])
const CODIGO = /\.(m?[jt]sx?|cjs)$/
const SESSAO = /getShopperIdentity|vtexId|getAuthenticatedUser|VtexIdclientAutCookie|getUser\(|getSession\(|getServerSession|\bauth\(\)|verifyIdToken|requireAuth|isAuthenticated|jwt\.verify|currentUser/
const VERBOS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

export function listarArquivos(raiz, limite = 20000) {
  const saida = []
  const pilha = ['']
  while (pilha.length && saida.length < limite) {
    const rel = pilha.pop()
    for (const nome of readdirSync(join(raiz, rel))) {
      if (PULAR.has(nome)) continue
      const caminho = rel ? `${rel}/${nome}` : nome
      const st = statSync(join(raiz, caminho), { throwIfNoEntry: false })
      if (st?.isDirectory()) pilha.push(caminho)
      else if (st?.isFile()) saida.push(caminho)
    }
  }
  return saida.sort()
}

const ler = (raiz, rel) => readFileSync(join(raiz, rel), 'utf8')

function resolverImport(raiz, deArquivo, especificador) {
  const base = join(dirname(deArquivo), especificador)
  const candidatos = [base, ...['.ts', '.js', '.tsx', '.mjs'].map((e) => base + e), ...['index.ts', 'index.js'].map((i) => join(base, i))]
  for (const c of candidatos) {
    if (existsSync(join(raiz, c)) && statSync(join(raiz, c)).isFile()) return c.split(sep).join('/')
  }
  return null
}

function vtexIo(raiz, arquivos) {
  if (!arquivos.includes('node/service.json')) return []
  const rotas = JSON.parse(ler(raiz, 'node/service.json')).routes ?? {}
  const indice = arquivos.find((a) => /^node\/index\.[jt]s$/.test(a))
  const texto = indice ? ler(raiz, indice) : ''
  const imports = new Map()
  for (const m of texto.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    for (const nome of m[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean)) imports.set(nome, resolverImport(raiz, indice, m[2]))
  }
  return Object.entries(rotas).map(([nome, def]) => {
    const bloco = new RegExp(`\\b${nome}\\s*:\\s*method\\(\\s*\\{([\\s\\S]*?)\\}\\s*\\)`).exec(texto)?.[1] ?? ''
    const metodos = []
    const cadeia = []
    for (const m of bloco.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s*:\s*\[([^\]]*)\]/g)) {
      metodos.push(m[1])
      cadeia.push(...m[2].split(',').map((s) => s.trim()).filter(Boolean))
    }
    const arquivosDaCadeia = [...new Set(cadeia.map((mw) => imports.get(mw)).filter(Boolean))]
    return {
      rota: def.path,
      metodos,
      publica: def.public === true,
      checaSessao: arquivosDaCadeia.some((a) => SESSAO.test(ler(raiz, a))),
      handler: imports.get(cadeia.at(-1)) ?? null,
      declaradaEm: 'node/service.json',
    }
  })
}

function next(raiz, arquivos) {
  return arquivos
    .filter((a) => CODIGO.test(a) && (/^(src\/)?pages\/api\//.test(a) || /^(src\/)?app\/(.+\/)?route\.[jt]s$/.test(a)))
    .map((a) => {
      const texto = ler(raiz, a)
      const ehApp = /route\.[jt]s$/.test(a)
      const rota = ehApp
        ? '/' + a.replace(/^(src\/)?app\//, '').replace(/\/?route\.[jt]s$/, '')
        : '/' + a.replace(/^(src\/)?pages\//, '').replace(/\.[^.]+$/, '').replace(/\/index$/, '')
      const metodos = ehApp ? VERBOS.filter((v) => new RegExp(`export\\s+(async\\s+)?(function|const)\\s+${v}\\b`).test(texto)) : ['*']
      return { rota, metodos, publica: true, checaSessao: SESSAO.test(texto), handler: a, declaradaEm: a }
    })
}

function express(raiz, arquivos) {
  const entradas = []
  for (const a of arquivos.filter((f) => CODIGO.test(f) && !/(^|\/)(tests?|__tests__)\//.test(f))) {
    const texto = ler(raiz, a)
    for (const m of texto.matchAll(/\b(app|router|server)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g)) {
      entradas.push({ rota: m[3], metodos: [m[2].toUpperCase()], publica: true, checaSessao: SESSAO.test(texto), handler: a, declaradaEm: a })
    }
  }
  return entradas
}

function supabase(raiz, arquivos) {
  return arquivos
    .filter((a) => /^supabase\/functions\/[^/_][^/]*\/index\.[jt]s$/.test(a))
    .map((a) => ({ rota: `/functions/v1/${a.split('/')[2]}`, metodos: ['*'], publica: true, checaSessao: SESSAO.test(ler(raiz, a)), handler: a, declaradaEm: a }))
}

function cloudFunctions(raiz, arquivos) {
  const entradas = []
  for (const a of arquivos.filter((f) => CODIGO.test(f))) {
    const texto = ler(raiz, a)
    for (const m of texto.matchAll(/exports\.(\w+)\s*=\s*(?:functions\.)?(?:https\.)?(onRequest|onCall)\b|functions\.http\(\s*['"](\w+)['"]/g)) {
      entradas.push({ rota: m[1] ?? m[3], metodos: ['*'], publica: true, checaSessao: SESSAO.test(texto), handler: a, declaradaEm: a })
    }
  }
  return entradas
}

const DETECTORES = { 'vtex-io': vtexIo, next, express, supabase, 'cloud-functions': cloudFunctions }

export function mapearSuperficie(raiz) {
  const arquivos = listarArquivos(raiz)
  const stack = []
  const entradas = []
  for (const [nome, detectar] of Object.entries(DETECTORES)) {
    const achadas = detectar(raiz, arquivos)
    if (achadas.length) {
      stack.push(nome)
      entradas.push(...achadas)
    }
  }
  return { stack, entradas }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const raiz = process.argv[2] ?? process.cwd()
  console.log(JSON.stringify({ raiz: relative(process.cwd(), raiz) || '.', ...mapearSuperficie(raiz) }, null, 2))
}
