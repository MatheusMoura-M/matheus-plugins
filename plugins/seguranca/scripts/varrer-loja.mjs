// O /seguranca:varrer-loja: baixa a loja publicada (home, uma PDP, uma PLP e o JS que elas
// carregam), procura segredo e as regras da casa do front nos arquivos, e confere só lendo
// (GET e OPTIONS, sem credencial) se cada API achada responde sem login. Escreve o laudo.
// Nunca imprime valor de segredo nem dado pessoal. Os arquivos baixados ficam numa pasta
// temporária própria, nunca são executados e saem no fim.
//
//   node varrer-loja.mjs <url>  → grava .seguranca/<data>-<host>-loja.md e imprime o resumo em JSON
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { GITLEAKS_CONFIG, SEM_GITLEAKS, dataDeSaoPaulo, excluirDoGit, tem, trufflehog } from './preparar.mjs'

// Ritmo educado (Q46): uma requisição por vez, pausa entre elas, tetos por varredura.
const PAUSA_MS = Number(process.env.SEGURANCA_LOJA_PAUSA_MS ?? 400)
const TEMPO_MAX_MS = 20_000
const MAX_ARQUIVOS = 80
const MAX_BYTES_ARQUIVO = 8 * 1024 * 1024
const MAX_BYTES_TOTAL = 40 * 1024 * 1024
const MAX_BYTES_API = 512 * 1024
const MAX_APIS = 25
const USER_AGENT = 'Mozilla/5.0 (compatible; varredura-de-seguranca)'
const METODOS = new Set(['GET', 'OPTIONS'])
// CDNs da plataforma onde mora o JS da própria loja; o resto de fora é terceiro (GTM, pixel…) e fica fora.
const CDN_DA_PLATAFORMA = /(^|\.)(vtexassets\.com|vteximg\.com\.br|vtexcommercestable\.com\.br|myvtex\.com|fbitsstatic\.net|fbits\.net|wake\.tech)$/

const espera = (ms) => new Promise((ok) => setTimeout(ok, ms))

// A única porta para a rede: método fora de GET/OPTIONS não sai, e nenhuma credencial vai junto.
export async function pedir(url, metodo = 'GET', { maxBytes = MAX_BYTES_ARQUIVO, seguir = true } = {}) {
  if (!METODOS.has(metodo)) throw new Error(`só GET e OPTIONS na loja (pedido: ${metodo})`)
  const r = await fetch(url, {
    method: metodo,
    redirect: seguir ? 'follow' : 'manual',
    credentials: 'omit',
    headers: { 'user-agent': USER_AGENT, accept: '*/*' },
    signal: AbortSignal.timeout(TEMPO_MAX_MS),
  })
  const pedacos = []
  let bytes = 0
  let cortado = false
  if (r.body) {
    const leitor = r.body.getReader()
    for (;;) {
      const { done, value } = await leitor.read()
      if (done) break
      bytes += value.length
      pedacos.push(value)
      if (bytes >= maxBytes) {
        cortado = true
        await leitor.cancel()
        break
      }
    }
  }
  await espera(PAUSA_MS)
  return { status: r.status, url: r.url || url, tipo: r.headers.get('content-type') ?? '', cabecalhos: r.headers, texto: Buffer.concat(pedacos).toString('utf8'), bytes, cortado }
}

// Dado pessoal numa resposta: só o tipo e o campo, nunca o valor.
const EMAIL = /^[^\s@"]{1,64}@[^\s@"]+\.[a-z]{2,}$/i
export function camposPessoais(texto) {
  const achados = new Set()
  let json
  try {
    json = JSON.parse(texto)
  } catch {
    // Fora de JSON, só CPF formatado: e-mail solto numa página é o do SAC, não de cliente.
    if (/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/.test(texto)) achados.add('CPF no texto')
    return [...achados]
  }
  const andar = (v, caminho) => {
    if (Array.isArray(v)) return v.slice(0, 50).forEach((x) => andar(x, `${caminho}[]`))
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        const aqui = caminho ? `${caminho}.${k}` : k
        if (/^(pedidos?|orders?|orderId|orderGroup)$/i.test(k) && x != null && x !== '') achados.add(`pedido em ${aqui}`)
        else andar(x, aqui)
      }
      return
    }
    const chave = caminho.split('.').pop()
    const digitos = String(v ?? '').replace(/\D/g, '')
    if (/cpf|^document(o|Number)?$/i.test(chave) && digitos.length === 11) achados.add(`CPF em ${caminho}`)
    else if (/phone|telefone|celular/i.test(chave) && digitos.length >= 10) achados.add(`telefone em ${caminho}`)
    else if (typeof v === 'string' && EMAIL.test(v)) achados.add(`e-mail em ${caminho}`)
  }
  andar(json, '')
  return [...achados]
}

// As regras da casa do front, sem modelo. O grupo 1 é o valor: serve para achar, nunca sai daqui.
const REGRAS_DO_FRONT = [
  { regra: 'FRONT-1', tipo: 'appKey/appToken da VTEX', re: /\b(?:x-vtex-api-)?app_?(?:key|token)["']?\s*[:=]\s*["'`]([^"'`\s]{8,})["'`]/gi },
  { regra: 'FRONT-2', tipo: 'Authorization fixo', re: /["']?authorization["']?\s*[:=]\s*["'`](?:Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{12,})["'`]/gi },
  { regra: 'FRONT-3', tipo: 'token tcs_ da Wake', re: /\b(tcs_[A-Za-z0-9_-]{16,})/g },
  { regra: 'FRONT-4', tipo: 'chave secreta de gateway de pagamento', re: /\b((?:sk|rk|ak)_live_[A-Za-z0-9]{16,}|APP_USR-\d{6,}-\d{6}-[a-f0-9]{32}-\d{6,})\b/g },
]

function posicao(texto, indice) {
  const antes = texto.lastIndexOf('\n', indice - 1)
  let linha = 1
  for (let i = texto.indexOf('\n'); i !== -1 && i < indice; i = texto.indexOf('\n', i + 1)) linha++
  return { linha, coluna: indice - antes }
}

// No JS publicado, constante de enum (FORGOT_PASSWORD:"forgotPassword"), âncora ("#log_in"), hash
// sha1/sha256 de build e JSON em base64 (o segmentToken da VTEX: canal, moeda, campanha) não são
// segredo; medido na loja de teste, 7 de 7 candidatos eram isso.
export function pareceIdentificadorOuHash(valor) {
  return /^[#/]?[A-Za-z_.:-]{1,39}$/.test(valor) || /^([a-f0-9]{40}|[a-f0-9]{64})$/i.test(valor) || Buffer.from(valor, 'base64').toString('utf8').startsWith('{"')
}

export function regrasDoFront(texto) {
  const achados = []
  let descartados = 0
  for (const { regra, tipo, re } of REGRAS_DO_FRONT) {
    for (const m of texto.matchAll(re)) {
      if (pareceIdentificadorOuHash(m[1])) descartados++
      else achados.push({ regra, tipo, ...posicao(texto, m.index), fim: m.index + m[0].length })
    }
  }
  return { achados, descartados }
}

const INTERNA = /(^|\.)(localhost|[\w-]*\.(?:internal|local|corp|lan))$|^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|(^|[.-])(homolog|hml|staging|stg|qa|sandbox|dev)([.-]|\d|$)|vtexcommercestable\.com\.br$/i
const PRIVADA = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)|\.(internal|local|corp|lan)$/i
const FIREBASE = /\.(firebaseio\.com|firebasedatabase\.app)$/i

// URLs de API no texto: absolutas que parecem API e relativas em /api, /_v ou /graphql. Sem query nem fragmento.
export function urlsDeApi(texto, origem) {
  const achadas = new Map()
  const guardar = (bruta) => {
    if (/[${}\s]/.test(bruta)) return
    let u
    try {
      u = new URL(bruta, origem)
    } catch {
      return
    }
    if (!/^https?:$/.test(u.protocol)) return
    const parece = FIREBASE.test(u.hostname) || /^api[.-]/i.test(u.hostname) || /\/(api|_v|graphql)(\/|$)/i.test(u.pathname)
    // Asset estático (JS, CSS, fonte, imagem) mora em /_v/public/assets e afins: não é API.
    if (!parece || /\.(m?js|css|map|woff2?|ttf|otf|eot|png|jpe?g|gif|svg|webp|avif|ico)$/i.test(u.pathname) || /\/(assets|fonts?)\//i.test(u.pathname)) return
    const limpa = FIREBASE.test(u.hostname) ? `${u.origin}/.json` : `${u.origin}${u.pathname}`
    achadas.set(limpa, u.hostname)
  }
  for (const m of texto.matchAll(/https?:\/\/[^\s"'`<>()\\]+/g)) guardar(m[0])
  for (const m of texto.matchAll(/["'`](\/(?:api|_v|graphql)(?:\/[^\s"'`<>()\\]*)?)["'`]/gi)) guardar(m[1])
  return [...achadas.keys()]
}

function mesmoSite(host, lojaHost) {
  const raiz = (h) => h.split('.').slice(/\.com\.br$|\.net\.br$|\.org\.br$/.test(h) ? -3 : -2).join('.')
  return host === lojaHost || raiz(host) === raiz(lojaHost) || CDN_DA_PLATAFORMA.test(host)
}

function scriptsDoHtml(html, base) {
  const srcs = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1])
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0]
    if (/rel\s*=\s*["']modulepreload["']/i.test(tag) || (/rel\s*=\s*["']preload["']/i.test(tag) && /as\s*=\s*["']script["']/i.test(tag))) {
      const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)
      if (href) srcs.push(href[1])
    }
  }
  return srcs.map((s) => absoluta(s, base)).filter(Boolean)
}

function absoluta(s, base) {
  try {
    return new URL(s.replace(/&amp;/g, '&'), base).href
  } catch {
    return null
  }
}

// Uma PDP e uma PLP pelos links da home: VTEX/FastStore termina em /p, Wake usa /produto/.
const NAO_E_PLP = /login|conta|account|checkout|cart|carrinho|api|_v|wishlist|favoritos|institucional|atendimento|blog|busca|search/i
export function pdpEPlp(html, base) {
  const origem = new URL(base).origin
  const links = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#]+)["']/gi)].map((m) => absoluta(m[1], base)).filter((u) => u && new URL(u).origin === origem)
  const caminho = (u) => new URL(u).pathname
  const pdp = links.find((u) => /\/p\/?$|\/produto\//.test(caminho(u)))
  const plp = links.find((u) => {
    const p = caminho(u)
    return p.split('/').filter(Boolean).length === 1 && !/\.\w{2,4}$/.test(p) && !NAO_E_PLP.test(p) && u !== pdp
  })
  return [pdp, plp].filter(Boolean)
}

async function baixar(url) {
  const inicio = Date.now()
  const loja = new URL(url)
  const pasta = mkdtempSync(join(tmpdir(), 'seguranca-loja-'))
  const arquivos = [] // { arquivo, url, tipo }
  const cobertura = { paginas: [], scripts: 0, mapas: 0, terceiros: new Set(), falhas: [], tetos: [] }
  let total = 0

  const guardar = async (alvo, tipo) => {
    if (arquivos.length >= MAX_ARQUIVOS) return cobertura.tetos.push(`teto de ${MAX_ARQUIVOS} arquivos`), null
    if (total >= MAX_BYTES_TOTAL) return cobertura.tetos.push(`teto de ${MAX_BYTES_TOTAL / 1024 / 1024} MB`), null
    let r
    try {
      r = await pedir(alvo)
    } catch (erro) {
      cobertura.falhas.push(`${alvo}: ${erro.name === 'TimeoutError' ? 'sem resposta' : erro.message}`)
      return null
    }
    if (r.status >= 400) return cobertura.falhas.push(`${alvo}: ${r.status}`), null
    if (r.cortado) cobertura.tetos.push(`${alvo} cortado em ${MAX_BYTES_ARQUIVO / 1024 / 1024} MB`)
    total += r.bytes
    const arquivo = join(pasta, `${String(arquivos.length).padStart(3, '0')}.${tipo}`)
    writeFileSync(arquivo, r.texto)
    arquivos.push({ arquivo, url: alvo, tipo })
    return r
  }

  const fila = []
  const vistos = new Set()
  const enfileirar = (u) => {
    if (!u || vistos.has(u)) return
    const host = new URL(u).hostname
    if (!mesmoSite(host, loja.hostname)) return cobertura.terceiros.add(host)
    vistos.add(u)
    fila.push(u)
  }

  const home = await guardar(url, 'html')
  if (!home) throw new Error(`a home não respondeu: ${cobertura.falhas.join('; ')}`)
  cobertura.paginas.push(url)
  scriptsDoHtml(home.texto, home.url).forEach(enfileirar)
  for (const pagina of pdpEPlp(home.texto, home.url)) {
    const r = await guardar(pagina, 'html')
    if (!r) continue
    cobertura.paginas.push(pagina)
    scriptsDoHtml(r.texto, r.url).forEach(enfileirar)
  }

  while (fila.length) {
    const alvo = fila.shift()
    const mapa = /\.map(\?|$)/.test(new URL(alvo).pathname)
    const r = await guardar(alvo, mapa ? 'map' : 'js')
    if (!r || mapa) {
      if (r) cobertura.mapas++
      continue
    }
    cobertura.scripts++
    const ref = /\/[/*][#@]\s*sourceMappingURL=([^\s*'"]+)/.exec(r.texto)?.[1]
    if (ref && !ref.startsWith('data:')) enfileirar(absoluta(ref, alvo))
    // Chunks do Next.js (FastStore) que o JS cita mas o HTML não carrega.
    for (const m of r.texto.matchAll(/["'](?:\/?_next\/)?(static\/chunks\/[\w\-./[\]%]+\.js)["']/g)) enfileirar(absoluta(`/_next/${m[1]}`, url))
  }
  return { pasta, arquivos, cobertura, inicio }
}

function gitleaksNaPasta(pasta) {
  if (!tem('gitleaks')) return { estado: SEM_GITLEAKS, achados: [], descartados: 0 }
  const r = spawnSync('gitleaks', ['dir', pasta, ...GITLEAKS_CONFIG, '--no-banner', '--report-format', 'json', '--report-path', '-', '--exit-code', '0', '-l', 'error'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (r.status !== 0) return { estado: `pulou: gitleaks falhou (saída ${r.status})`, achados: [], descartados: 0 }
  // Só tipo e lugar saem daqui; Secret e Match ficam no processo.
  const todos = JSON.parse(r.stdout || '[]')
  const achados = todos.filter((v) => !pareceIdentificadorOuHash(v.Secret ?? '')).map((v) => ({ tipo: v.RuleID, arquivo: basename(v.File), linha: v.StartLine, coluna: v.StartColumn, fimColuna: v.EndColumn }))
  return { estado: 'rodou', achados, descartados: todos.length - achados.length }
}

async function conferirApis(urls, loja, cobertura) {
  const apis = []
  for (const url of urls) {
    const host = new URL(url).hostname
    if (PRIVADA.test(host) && host !== loja.hostname) {
      apis.push({ url, pulou: 'endereço interno: não sai da sua máquina para lá' })
      continue
    }
    if (apis.filter((a) => !a.pulou).length >= MAX_APIS) {
      cobertura.tetos.push(`teto de ${MAX_APIS} APIs conferidas`)
      break
    }
    const api = { url, interna: INTERNA.test(host) && host !== loja.hostname }
    try {
      const g = await pedir(FIREBASE.test(host) ? `${url}?shallow=true` : url, 'GET', { maxBytes: MAX_BYTES_API, seguir: false })
      api.get = g.status
      api.tipo = g.tipo.split(';')[0]
      api.dadoPessoal = g.status >= 200 && g.status < 300 && !/javascript|css|font|image/i.test(g.tipo) ? camposPessoais(g.texto) : []
      api.firebaseAberto = FIREBASE.test(host) && g.status === 200 && !/^\s*(null)?\s*$/.test(g.texto)
    } catch (erro) {
      api.get = erro.name === 'TimeoutError' ? 'sem resposta' : 'falhou'
      api.dadoPessoal = []
    }
    try {
      const o = await pedir(url, 'OPTIONS', { maxBytes: 1024, seguir: false })
      api.options = o.status
      api.cors = o.cabecalhos.get('access-control-allow-origin') ?? null
    } catch {
      api.options = 'falhou'
    }
    apis.push(api)
  }
  return apis
}

const ROTULO = { critica: '🔴 Crítica', alta: '🟠 Alta', media: '🟡 Média', baixa: '⚪ Baixa' }
const ORDEM = ['critica', 'alta', 'media', 'baixa']
const DETALHE = {
  segredo: {
    explora: 'qualquer visitante abre o JS da loja no navegador, copia a credencial e chama a API dona dela com o acesso que ela dá',
    corrige: 'troque a credencial no sistema de origem (tirar do bundle não basta: o JS antigo fica em cache e em CDN) e mova a chamada para o servidor (rota do VTEX IO, API route do Next, BFF), que lê a credencial de settings ou segredo',
  },
  'FRONT-API': {
    explora: 'qualquer pessoa chama a URL com GET, sem login, e lê o dado de clientes da loja',
    corrige: 'exija sessão conferida no servidor (no VTEX IO, `VtexIdclientAutCookie` validado; na Wake, o token do cliente) e devolva só os dados do dono da sessão',
  },
  'FRONT-FIREBASE': {
    explora: 'qualquer pessoa lê o banco inteiro do Firebase pela URL pública, sem login',
    corrige: 'feche as regras do Realtime Database (`.read` só com `auth` e dono do dado) e confira no console do Firebase',
  },
  'FRONT-URL': {
    explora: 'a URL mostra um backend de homologação ou interno; respondendo, vira porta de entrada sem as proteções da produção',
    corrige: 'tire a URL do bundle (a variável de ambiente do build de produção não deve apontar para homologação) e feche o backend interno à internet',
  },
}

export function montarAchados({ segredosFront, gitleaks, truffle, apis, onde }) {
  const achados = []
  for (const s of segredosFront) achados.push({ criticidade: 'alta', onde: onde(s), oQue: `${s.tipo} no JS publicado`, regra: s.regra, confianca: 8, detalhe: 'segredo' })
  for (const g of gitleaks) {
    const mesmo = segredosFront.some((s) => s.arquivo === g.arquivo && s.linha === g.linha && g.coluna <= s.fim - s.inicioDaLinha && g.fimColuna >= s.coluna)
    if (!mesmo) achados.push({ criticidade: 'alta', onde: onde(g), oQue: `segredo (${g.tipo}) no JS publicado`, regra: g.tipo, confianca: 7, detalhe: 'segredo' })
  }
  for (const t of truffle) achados.push({ criticidade: 'critica', onde: onde(t), oQue: `${t.tipo} no JS publicado`, regra: 'trufflehog', confianca: 10, detalhe: 'segredo' })
  for (const a of apis) {
    if (a.firebaseAberto) achados.push({ criticidade: 'critica', onde: a.url, oQue: 'Firebase com regra aberta: lê sem login', regra: 'FRONT-FIREBASE', confianca: 9, detalhe: 'FRONT-FIREBASE' })
    else if (a.dadoPessoal?.length) achados.push({ criticidade: 'critica', onde: a.url, oQue: `devolve ${tiposPessoais(a.dadoPessoal)} sem login (${a.dadoPessoal.join(', ')})`, regra: 'FRONT-API', confianca: 9, detalhe: 'FRONT-API' })
    if (a.interna) achados.push({ criticidade: typeof a.get === 'number' && a.get < 300 ? 'media' : 'baixa', onde: a.url, oQue: `URL de API interna ou de homologação no JS${a.pulou ? ' (não conferida: endereço interno)' : ''}`, regra: 'FRONT-URL', confianca: 6, detalhe: 'FRONT-URL' })
  }
  achados.sort((x, y) => ORDEM.indexOf(x.criticidade) - ORDEM.indexOf(y.criticidade) || y.confianca - x.confianca)
  return achados.map((a, i) => ({ id: `A${i + 1}`, ...a }))
}

const tiposPessoais = (campos) => [...new Set(campos.map((c) => c.split(/ em | no /)[0]))].join(', ')

function laudo({ url, achados, segredos, apis, cobertura, estados, minutos }) {
  const conta = (c) => achados.filter((a) => a.criticidade === c).length
  const urgente = conta('critica') + conta('alta') > 0
  const linhas = [
    `# Segurança · ${new URL(url).host} · varredura da loja · ${dataDeSaoPaulo()}`,
    '',
    `**Alvo:** ${url} publicada · ${cobertura.paginas.length} páginas, ${cobertura.scripts} scripts, ${cobertura.mapas} source maps · ${apis.filter((a) => !a.pulou).length} APIs conferidas sem login`,
    `**Veredito:** ${urgente ? 'corrigir antes do próximo deploy' : 'sem urgência'}`,
    `🔴 ${conta('critica')} críticos · 🟠 ${conta('alta')} altos · 🟡 ${conta('media')} médios · ⚪ ${conta('baixa')} baixos`,
    '',
    '## Achados',
    '',
  ]
  if (achados.length) {
    linhas.push('| # | Criticidade | Onde | O que | Regra | Confiança |', '|---|---|---|---|---|---|')
    for (const a of achados) linhas.push(`| ${a.id} | ${ROTULO[a.criticidade]} | \`${a.onde}\` | ${a.oQue} | ${a.regra} | ${a.confianca} |`)
  } else linhas.push('nenhum')

  linhas.push('', '## APIs conferidas sem login', '', 'Só GET e OPTIONS, sem cookie nem credencial. Dado pessoal: o tipo e o campo, nunca o valor.', '')
  if (apis.length) {
    linhas.push('| URL | GET | OPTIONS | CORS | Dado pessoal? | Achados |', '|---|---|---|---|---|---|')
    for (const a of apis) {
      const ids = achados.filter((x) => x.onde === a.url).map((x) => x.id).join(', ') || '—'
      if (a.pulou) linhas.push(`| \`${a.url}\` | não conferida: ${a.pulou} | — | — | — | ${ids} |`)
      else linhas.push(`| \`${a.url}\` | ${a.get} | ${a.options} | ${a.cors ?? '—'} | ${a.dadoPessoal.length ? `**${tiposPessoais(a.dadoPessoal)}** (${a.dadoPessoal.join(', ')})` : 'não'} | ${ids} |`)
    }
  } else linhas.push('nenhum')

  linhas.push('', '## Segredos', '')
  if (segredos.length) {
    linhas.push('| Tipo | Onde | Ainda funciona? |', '|---|---|---|')
    for (const s of segredos) linhas.push(`| ${s.tipo} | \`${s.onde}\` | ${s.funciona} |`)
    linhas.push('', 'Nunca o valor. Troque a credencial no sistema de origem; tirar do bundle não basta.')
  } else linhas.push('nenhum')

  if (achados.length) {
    linhas.push('', '## Detalhe dos achados')
    for (const a of achados) {
      const d = DETALHE[a.detalhe]
      linhas.push('', `### ${a.id} · ${ROTULO[a.criticidade].split(' ')[0]} ${a.oQue}`, `- **Onde:** \`${a.onde}\``, `- **Regra:** ${a.regra}`, `- **Como alguém explora:** ${d.explora}`, `- **Como corrigir:** ${d.corrige}`)
    }
  }

  const terceiros = [...cobertura.terceiros]
  linhas.push(
    '',
    '## Cobertura',
    '',
    `- **Olhado:** ${cobertura.paginas.map((p) => `\`${p}\``).join(', ')}; ${cobertura.scripts} scripts e ${cobertura.mapas} source maps da loja e da CDN da plataforma`,
    `- **Sem modelo:** gitleaks ${estados.gitleaks}, TruffleHog ${estados.trufflehog}, regras da casa do front (FRONT-1 a 4, URL interna, API sem login, Firebase) rodaram; ${estados.descartados} candidatos a segredo descartados (constante de código, hash de build ou JSON em base64)`,
    `- **Fora:** o que só aparece com login, carrinho ou checkout; POST/PUT/DELETE (nunca enviados); backend que o JS não cita; scripts de terceiros${terceiros.length ? ` (${terceiros.length} hosts: ${terceiros.slice(0, 8).join(', ')}${terceiros.length > 8 ? '…' : ''})` : ''}`,
  )
  if (cobertura.tetos.length) linhas.push(`- **Tetos:** ${[...new Set(cobertura.tetos)].join('; ')}`)
  if (cobertura.falhas.length) linhas.push(`- **Não baixou:** ${cobertura.falhas.slice(0, 10).join('; ')}`)
  linhas.push(`- **Tempo:** ${minutos}`, '')
  return { texto: linhas.join('\n'), veredito: urgente ? 'corrigir antes do próximo deploy' : 'sem urgência' }
}

export async function varrerLoja(url) {
  const loja = new URL(url)
  if (!/^https?:$/.test(loja.protocol)) throw new Error('passe a URL da loja com http(s)://')
  const { pasta, arquivos, cobertura, inicio } = await baixar(loja.href)
  try {
    const porArquivo = new Map(arquivos.map((a) => [basename(a.arquivo), a]))
    const onde = (x) => `${porArquivo.get(x.arquivo)?.url ?? x.arquivo}:${x.linha}${x.coluna ? `:${x.coluna}` : ''}`

    const segredosFront = []
    let descartados = 0
    const urls = new Set()
    for (const a of arquivos) {
      const texto = readFileSync(a.arquivo, 'utf8')
      const front = regrasDoFront(texto)
      descartados += front.descartados
      for (const s of front.achados) segredosFront.push({ ...s, arquivo: basename(a.arquivo), inicioDaLinha: texto.lastIndexOf('\n', s.fim - 1) + 1 })
      if (a.tipo !== 'map') urlsDeApi(texto, loja.origin).forEach((u) => urls.add(u))
    }
    const gl = gitleaksNaPasta(pasta)
    const tf = trufflehog([pasta])
    const truffle = tf.achados.map((t) => ({ ...t, arquivo: basename(t.arquivo) }))
    const apis = await conferirApis([...urls], loja, cobertura)

    const achados = montarAchados({ segredosFront, gitleaks: gl.achados, truffle, apis, onde })
    const segredos = achados.filter((a) => a.detalhe === 'segredo').map((a) => ({ tipo: a.oQue.replace(' no JS publicado', ''), onde: a.onde, funciona: a.regra === 'trufflehog' ? '**sim** (TruffleHog)' : 'não verificado' }))
    const s = Math.round((Date.now() - inicio) / 1000)
    const { texto, veredito } = laudo({ url: loja.href, achados, segredos, apis, cobertura, estados: { gitleaks: gl.estado, trufflehog: tf.estado, descartados: descartados + gl.descartados }, minutos: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` })

    // Fora de repositório git, a pasta .seguranca fica só na pasta atual.
    if (spawnSync('git', ['rev-parse', '--git-dir'], { stdio: 'ignore' }).status === 0) excluirDoGit()
    mkdirSync('.seguranca', { recursive: true })
    const relatorio = join('.seguranca', `${dataDeSaoPaulo()}-${loja.hostname}-loja.md`)
    writeFileSync(relatorio, texto)
    return {
      relatorio,
      veredito,
      achados: achados.map(({ id, criticidade, onde: o, oQue, regra, confianca }) => ({ id, criticidade, onde: o, oQue, regra, confianca })),
      apis,
      paginas: cobertura.paginas,
      scripts: cobertura.scripts,
      mapas: cobertura.mapas,
      gitleaks: gl.estado,
      trufflehog: tf.estado,
    }
  } finally {
    rmSync(pasta, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.argv[2]) throw new Error('uso: varrer-loja.mjs <url da loja>')
    console.log(JSON.stringify(await varrerLoja(process.argv[2]), null, 2))
  } catch (erro) {
    console.error(`seguranca: ${erro.message}`)
    process.exit(2)
  }
}
