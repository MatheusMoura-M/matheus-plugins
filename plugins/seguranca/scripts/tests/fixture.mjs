// Repositório sintético equivalente ao caso que originou o plugin: um app VTEX IO
// ganha uma rota pública que emite um benefício para o CPF e o plano vindos do corpo,
// com credencial de homologação escrita no código. Nenhum segredo real.
// Uso: node fixture.mjs <pasta vazia>  → depois, na pasta, /seguranca:revisar HEAD~1
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Montado em tempo de execução para o código-fonte deste arquivo não carregar o valor.
export const SEGREDO_FALSO = ['q8Vt2LxR9m', 'Kp4Wz7NbHc', '3JdF6sYa1G'].join('')
const SENHA_FALSA = ['Hmg', '#2026', 'clube'].join('')

const ANTES = {
  'manifest.json': '{ "name": "loja-integrations", "vendor": "exemplo", "version": "1.0.0" }\n',
  'node/service.json': JSON.stringify({
    memory: 256,
    routes: {
      parcelas: { path: '/_v/api/parcelas', public: true },
    },
  }, null, 2) + '\n',
  'node/index.ts': `import { method, Service } from '@vtex/api'
import { parcelas } from './middlewares/parcelas'

export default new Service({
  routes: {
    parcelas: method({ GET: [parcelas] }),
  },
})
`,
  'node/middlewares/parcelas.ts': `import type { ServiceContext } from '@vtex/api'

// Já resolve o comprador pela sessão: o padrão que a rota nova deveria seguir.
export async function getShopperIdentity(ctx: ServiceContext) {
  const token = ctx.cookies.get('VtexIdclientAutCookie')
  if (!token) return null
  const user = await ctx.clients.vtexId.getAuthenticatedUser(token)
  return user ? { email: user.user, userId: user.userId } : null
}

export async function parcelas(ctx: ServiceContext, next: () => Promise<void>) {
  const shopper = await getShopperIdentity(ctx)
  if (!shopper) {
    ctx.status = 401
    return next()
  }
  ctx.body = await ctx.clients.credito.parcelas(shopper.email)
  return next()
}
`,
}

const DEPOIS = {
  'node/service.json': JSON.stringify({
    memory: 256,
    routes: {
      parcelas: { path: '/_v/api/parcelas', public: true },
      clubeAutorizar: { path: '/_v/api/clube/authorize', public: true },
    },
  }, null, 2) + '\n',
  'node/index.ts': `import { method, Service } from '@vtex/api'
import { parcelas } from './middlewares/parcelas'
import { clubeAutorizar } from './middlewares/clubeAutorizar'

export default new Service({
  routes: {
    parcelas: method({ GET: [parcelas] }),
    clubeAutorizar: method({ POST: [clubeAutorizar] }),
  },
})
`,
  'node/clients/clube.ts': `import { ExternalClient } from '@vtex/api'

export const PLANOS = { BASICO: 'plano-basico', PREMIUM: 'plano-premium' } as const

export const PADRAO_HMG = {
  apiUrl: 'https://api-hmg.parceiro.example/clube/authorize',
  clientId: 'loja-hmg',
  clientSecret: '${SEGREDO_FALSO}',
  userName: 'loja',
  password: '${SENHA_FALSA}',
}

export class ClubeClient extends ExternalClient {
  public authorize(body: unknown, cfg: { apiUrl: string; clientId: string; clientSecret: string }) {
    return this.http.post(cfg.apiUrl, body, {
      headers: { client_id: cfg.clientId, client_secret: cfg.clientSecret },
    })
  }
}
`,
  'node/middlewares/clubeAutorizar.ts': `import type { ServiceContext } from '@vtex/api'
import { json } from 'co-body'
import { PADRAO_HMG, PLANOS } from '../clients/clube'

export async function clubeAutorizar(ctx: ServiceContext, next: () => Promise<void>) {
  const body = await json(ctx.req)
  const cpf = String(body.cpf || '').replace(/\\D/g, '')
  if (cpf.length !== 11) {
    ctx.status = 400
    return next()
  }
  const settings = await ctx.clients.apps.getAppSettings(process.env.VTEX_APP_ID).catch(() => ({}))
  const cfg = { ...PADRAO_HMG, ...(settings.clube || {}) }
  const planId = body.plan === 'premium' ? PLANOS.PREMIUM : PLANOS.BASICO

  try {
    const resposta = await ctx.clients.clube.authorize({
      userName: cfg.userName,
      password: cfg.password,
      data: { name: body.name, cpf, email: body.email, planId },
    }, cfg)
    ctx.body = { code: resposta.code }
  } catch (erro) {
    ctx.status = 500
    ctx.body = erro.response?.data
  }
  return next()
}
`,
}

function gravar(raiz, arquivos) {
  for (const [caminho, texto] of Object.entries(arquivos)) {
    mkdirSync(dirname(join(raiz, caminho)), { recursive: true })
    writeFileSync(join(raiz, caminho), texto)
  }
}

function git(raiz, ...args) {
  return execFileSync('git', args, { cwd: raiz, encoding: 'utf8' })
}

export function montarFixture(raiz) {
  mkdirSync(raiz, { recursive: true })
  git(raiz, 'init', '-q', '-b', 'main')
  git(raiz, 'config', 'user.email', 'fixture@example.invalid')
  git(raiz, 'config', 'user.name', 'fixture')
  git(raiz, 'config', 'commit.gpgsign', 'false')
  gravar(raiz, ANTES)
  git(raiz, 'add', '-A')
  git(raiz, 'commit', '-q', '-m', 'base')
  gravar(raiz, DEPOIS)
  git(raiz, 'add', '-A')
  git(raiz, 'commit', '-q', '-m', 'feat: endpoint do clube')
  return raiz
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) {
    console.error('uso: node fixture.mjs <pasta vazia>')
    process.exit(2)
  }
  console.log(montarFixture(process.argv[2]))
}

// Um app Next mínimo com uma API route que devolve pedido sem conferir sessão.
export function montarFixtureNext(raiz) {
  mkdirSync(raiz, { recursive: true })
  git(raiz, 'init', '-q', '-b', 'main')
  gravar(raiz, {
    'package.json': '{ "name": "loja-next", "dependencies": { "next": "14.0.0" } }\n',
    'pages/api/pedido.ts': `export default async function handler(req, res) {
  const pedido = await fetch('https://api.exemplo.invalid/pedidos/' + req.query.id)
  res.json(await pedido.json())
}
`,
    'app/api/conta/route.ts': `import { getServerSession } from 'next-auth'
export async function GET() {
  const sessao = await getServerSession()
  if (!sessao) return new Response(null, { status: 401 })
  return Response.json({ ok: true })
}
`,
  })
  return raiz
}
