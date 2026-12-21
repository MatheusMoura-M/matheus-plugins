import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { TestBody } from 'claude-code/testing'

// HOME temporário em memória: nada toca o ~/.claude real.
const HOME = '/tmp/home-teste'
const KIT = `${HOME}/.claude/matheus-plugins`
const INSTALADOS = `${HOME}/.claude/plugins/installed_plugins.json`
const PROJETO = '/work/projeto'
const ORQ = `${HOME}/.claude/plugins/cache/matheus-plugins/orquestracao/1.0.0`
const CONTAS = `${HOME}/.claude/plugins/cache/matheus-plugins/contas/1.0.0`
const EU = 'local_eu'
const AGORA = Date.UTC(2026, 10, 14, 0, 15)

type Rodada = { exitCode: number; stdout?: string; stderr?: string }
type Opcoes = {
  arquivos?: Record<string, string>
  settings?: Partial<Record<'user' | 'project' | 'local' | 'flag' | 'policy', Record<string, unknown>>>
  contador?: (argv: string[]) => Rodada | 'trava'
  ferramenta?: (tool: string, e: Record<string, unknown>) => { text?: string; isError?: boolean; deny?: string }
  mvFalha?: boolean
  env?: Record<string, string>
}

const BARRA_JSON_ORQ = JSON.stringify({
  botoes: [{ id: 'perguntas', rotulo: 'Perguntas', comando: ['node', '${CLAUDE_PLUGIN_ROOT}/bin/perguntas.mjs', 'pagina', '--abrir'], contador: ['node', '${CLAUDE_PLUGIN_ROOT}/bin/perguntas.mjs', 'contar'], ordem: 20 }],
})
const BARRA_JSON_CONTAS = JSON.stringify({ botoes: [{ id: 'contas', rotulo: 'Contas', icone: '◉', comando: ['node', '${CLAUDE_PLUGIN_ROOT}/bin/contas.mjs'], ordem: 10 }] })
const INSTALADOS_JSON = JSON.stringify({
  version: 2,
  plugins: {
    'orquestracao@matheus-plugins': [{ scope: 'user', installPath: ORQ, version: '1.0.0' }],
    'contas@matheus-plugins': [{ scope: 'project', projectPath: PROJETO, installPath: CONTAS, version: '1.0.0' }],
  },
})

/** A rodada que solta o comando pelo node (`argvDesacoplado`): [node, -e, script, ...comando]. */
const solto = (a: string[]) => a[0] === 'node' && a[1] === '-e' && String(a[2]).includes('detached: true')

function motor(on: On, opc: Opcoes = {}) {
  const arquivos = new Map<string, string>(Object.entries({
    [INSTALADOS]: INSTALADOS_JSON,
    [`${ORQ}/barra.json`]: BARRA_JSON_ORQ,
    [`${CONTAS}/barra.json`]: BARRA_JSON_CONTAS,
    ...opc.arquivos,
  }))
  const settings = opc.settings ?? { user: { enabledPlugins: { 'orquestracao@matheus-plugins': true } }, project: { enabledPlugins: { 'contas@matheus-plugins': true } } }
  const relogio = mock.clock(on, { now: AGORA })
  mock.env(on, { HOME, CLAUDE_CODE_HOST_SESSION_ID: EU, ...opc.env })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String((e as unknown as { message?: string; text?: string }).message ?? (e as unknown as { text?: string }).text))
    return { value: undefined }
  })
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('settings.read', (_, e) => ({ value: (e.source ? settings[e.source] : {}) ?? {} }) as never)
  // No Windows o motor entrega o caminho na forma do sistema (`C:\tmp\home-teste\…`): o fs falso guarda com `/`.
  const n = (p: string) => p.replace(/^[A-Za-z]:(?=[\\/])/, '').replace(/\\/g, '/')
  const filhos = (dir: string) => [...arquivos.keys()].filter(k => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/'))
  on('fs.exists', (_, e) => ({ value: arquivos.has(n(e.path)) || [...arquivos.keys()].some(k => k.startsWith(`${n(e.path)}/`)) }))
  on('fs.list', (_, e) => ({ value: filhos(n(e.path ?? '')).map(k => ({ name: k.slice(n(e.path ?? '').length + 1), kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false })) }))
  on('fs.read', (_, e) => {
    const t = arquivos.get(n(e.path))
    if (t === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: t }
  })
  on('fs.write', (_, e) => {
    arquivos.set(n(e.path), e.text)
    return { value: undefined }
  })
  const rodadas: string[][] = []
  const ok = (r: Rodada) => ({ value: { exitCode: r.exitCode, stdout: r.stdout ?? '', stderr: r.stderr ?? '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    rodadas.push(argv)
    // Mover e apagar vão pelo node (`argvParaMover`, `argvParaApagar`): [node, -e, script, op, ...caminhos].
    if (argv[0] === 'node' && argv[1] === '-e' && (argv[3] === 'mover' || argv[3] === 'apagar')) {
      const [op, de, para] = argv.slice(3) as [string, string, string | undefined]
      if (op === 'apagar') {
        arquivos.delete(de)
        return ok({ exitCode: 0 })
      }
      const t = arquivos.get(de)
      if (opc.mvFalha || t === undefined || para === undefined) return ok({ exitCode: 1, stderr: 'ENOENT' })
      arquivos.delete(de)
      arquivos.set(para, t)
      return ok({ exitCode: 0 })
    }
    if (solto(argv)) return ok({ exitCode: 0 })
    const r = opc.contador?.(argv) ?? { exitCode: 0, stdout: '3\n' }
    if (r === 'trava') throw new Error('timeout')
    return ok(r)
  })
  const chamadas: Array<Record<string, unknown>> = []
  on('tool.call', (_, e) => {
    const entrada = e as unknown as Record<string, unknown>
    chamadas.push(entrada)
    const r = opc.ferramenta?.(e.tool, entrada) ?? { text: 'delivered' }
    if (r.deny !== undefined) return { deny: r.deny }
    return r.isError ? { result: {}, text: r.text, isError: true as const } : { result: {}, text: r.text }
  })
  // O tema do app: cada set guarda a cena (ou `limpo`), e responde como um cliente que desenha.
  const temas: string[] = []
  on('theme.set', (_, e) => {
    temas.push(String((e as unknown as { backdrop?: { scene?: string } }).backdrop?.scene))
    return { value: { isDrawn: true as const, requestId: `tema-${temas.length}` } }
  })
  on('theme.clear', () => {
    temas.push('limpo')
    return { value: { isDrawn: false as const, reason: 'limpo' } } as never
  })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text }
  })

  return { arquivos, relogio, toasts, logs, rodadas, chamadas, prompts, temas }
}

async function iniciar($: Parameters<TestBody>[0], on: On, opc: Opcoes = {}) {
  const m = motor(on, opc)
  await $.session.start({ cwd: PROJETO, surface: 'desktop', isInteractive: true })
  await m.relogio.settle()
  return m
}

const BARRA = {
  plugin: 'barra',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 120, scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const
const SUPERFICIES = ['terminal', 'desktop'] as const
const montar = ($: Parameters<TestBody>[0], surface: (typeof SUPERFICIES)[number], props: Record<string, unknown> = {}) =>
  $.ui.mount({ ...BARRA, surface, props: { ...BARRA.props, ...props } } as never)
const textos = async (ui: { findAll: (q: object) => Promise<Array<{ text: string }>> }) => (await ui.findAll({})).map(x => x.text).join('\n')
/** A leitura das sessões para a página, que roda em toda sessão: não conta como ação dos pedidos. */
const LEITURA_DO_APP = /list_sessions|get_session/
/** A rodada que move `de` para `para` pelo node (`argvParaMover`). */
const moveu = (a: string[]) => a[0] === 'node' && a[1] === '-e' && a[3] === 'mover'
const turno = (extra: Record<string, unknown> = {}) => ({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer', ...extra }) as never

// ---- cache ----

test('cache: — sem resposta; 60:00 depois de um turno principal; o de subagente não reinicia; conta para baixo', async ($, on) => {
  const m = await iniciar($, on)
  for (const surface of SUPERFICIES) {
    const ui = await montar($, surface)
    expect(await textos(ui)).toMatch(/⧗ —/)
    await ui.unmount()
  }
  await $.turn.complete(turno({ agentId: 'sub' }))
  await m.relogio.settle()
  let ui = await montar($, 'terminal')
  expect(await textos(ui)).toMatch(/⧗ —/)
  await ui.unmount()
  await $.turn.complete(turno())
  await m.relogio.settle()
  for (const surface of SUPERFICIES) {
    const u = await montar($, surface)
    expect(await textos(u)).toMatch(/⧗ 60:00/)
    await u.unmount()
  }
  await m.relogio.advance(61_000)
  ui = await montar($, 'terminal')
  expect(await textos(ui)).toMatch(/⧗ 58:59/)
  await ui.unmount()
  ui = await montar($, 'terminal', { isWorking: true })
  expect(await textos(ui), 'com o turno rodando').toMatch(/⧗ ativo/)
  await ui.unmount()
})

// ---- botões de outros plugins ----

test('botões: os dois plugins ligados aparecem na ordem do barra.json, com o selo do contador', async ($, on) => {
  const m = await iniciar($, on)
  for (const surface of SUPERFICIES) {
    const ui = await montar($, surface)
    const t = await textos(ui)
    expect(t).toMatch(/Ficar ausente/)
    expect(t).toMatch(/Contas/)
    expect(t).toMatch(/Perguntas · 3/)
    expect(t.indexOf('Ficar ausente'), 'os próprios da barra vêm antes').toBeLessThan(t.indexOf('Contas'))
    expect(t.indexOf('Contas'), 'ordem 10 antes da 20').toBeLessThan(t.indexOf('Perguntas'))
    await ui.unmount()
  }
  expect(m.rodadas.some(a => a[0] === 'node' && a[1] === `${ORQ}/bin/perguntas.mjs` && a[2] === 'contar'), 'o contador roda com a raiz trocada').toBe(true)
})

test('botões: plugin desligado numa fonte de maior precedência não aparece', async ($, on) => {
  await iniciar($, on, {
    settings: {
      user: { enabledPlugins: { 'orquestracao@matheus-plugins': true } },
      project: { enabledPlugins: { 'contas@matheus-plugins': true } },
      local: { enabledPlugins: { 'orquestracao@matheus-plugins': false } },
    },
  })
  const ui = await montar($, 'desktop')
  const t = await textos(ui)
  expect(t).toMatch(/Contas/)
  expect(t).not.toMatch(/Perguntas/)
  await ui.unmount()
})

test('botões: instalação de projeto vale só no próprio projeto', async ($, on) => {
  motor(on)
  await $.session.start({ cwd: '/work/outro', surface: 'desktop', isInteractive: true })
  const ui = await montar($, 'desktop')
  const t = await textos(ui)
  expect(t).toMatch(/Perguntas/)
  expect(t).not.toMatch(/Contas/)
  await ui.unmount()
})

test('botões: o clique roda o comando desacoplado, com a raiz trocada', async ($, on) => {
  const m = await iniciar($, on)
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
  const sh = m.rodadas.find(solto)
  expect(sh?.slice(3)).toEqual(['node', `${ORQ}/bin/perguntas.mjs`, 'pagina', '--abrir'])
  expect(m.toasts).toEqual([])
  await ui.unmount()
})

const BARRA_JSON_COM_URL = JSON.stringify({
  botoes: [{ id: 'perguntas', rotulo: 'Perguntas', comando: ['node', '${CLAUDE_PLUGIN_ROOT}/lib/cli.mjs', 'pagina', '--subir'], url: 'http://127.0.0.1:4747', ordem: 20 }],
})

test('botões: com url, espera o comando subir a página e abre no navegador do app', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${ORQ}/barra.json`]: BARRA_JSON_COM_URL } })
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
  expect(m.rodadas).toContainEqual(['node', `${ORQ}/lib/cli.mjs`, 'pagina', '--subir'])
  expect(m.rodadas.find(solto)).toBeUndefined()
  const navegador = m.chamadas.find(c => c.tool === 'mcp__Claude_Browser__preview_start')
  expect(navegador?.url).toBe('http://127.0.0.1:4747')
  expect(m.rodadas.find(a => a[0] === 'open')).toBeUndefined()
  expect(m.toasts).toEqual([])
  await ui.unmount()
})

test('botões: com url, depois de abrir no navegador do app mostra o painel do navegador ao lado da conversa', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${ORQ}/barra.json`]: BARRA_JSON_COM_URL } })
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
  const ferramentas = m.chamadas.map(c => c.tool)
  expect(ferramentas.indexOf('mcp__ccd_view__show_pane')).toBeGreaterThan(ferramentas.indexOf('mcp__Claude_Browser__preview_start'))
  expect(m.chamadas.find(c => c.tool === 'mcp__ccd_view__show_pane')?.pane).toBe('preview')
  await ui.unmount()
})

// Mostrar o painel é um extra: se o app recusar ou não tiver a ferramenta, a página já abriu no navegador do app e fica lá.
for (const [caso, resposta] of [
  ['recusa', { deny: 'Not run' }],
  ['erro', { isError: true, text: 'no window' }],
  ['ausência', 'lança'],
] as const) {
  test(`botões: com url, ${caso} ao mostrar o painel não abre outro navegador nem avisa`, async ($, on) => {
    const m = await iniciar($, on, {
      arquivos: { [`${ORQ}/barra.json`]: BARRA_JSON_COM_URL },
      env: { OS: 'Windows_NT' },
      ferramenta: tool => {
        if (tool !== 'mcp__ccd_view__show_pane') return { text: 'ok' }
        if (resposta === 'lança') throw new Error('no tool named mcp__ccd_view__show_pane')
        return resposta
      },
    })
    const ui = await montar($, 'desktop')
    await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
    expect(m.rodadas.find(a => a[0] === 'explorer.exe')).toBeUndefined()
    expect(m.toasts).toEqual([])
    await ui.unmount()
  })
}

test('botões: com url e sem o navegador do app (terminal), abre no navegador do sistema', async ($, on) => {
  const m = await iniciar($, on, {
    arquivos: { [`${ORQ}/barra.json`]: BARRA_JSON_COM_URL },
    ferramenta: tool => {
      if (tool === 'mcp__Claude_Browser__preview_start') throw new Error('no tool named mcp__Claude_Browser__preview_start')
      return { text: 'ok' }
    },
  })
  const ui = await montar($, 'terminal')
  await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
  expect(m.rodadas).toContainEqual(['open', 'http://127.0.0.1:4747'])
  expect(m.toasts).toEqual([])
  await ui.unmount()
})

test('botões: no Windows, sem o navegador do app, abre pelo explorer.exe (não há open)', async ($, on) => {
  const m = await iniciar($, on, {
    arquivos: { [`${ORQ}/barra.json`]: BARRA_JSON_COM_URL },
    env: { OS: 'Windows_NT' },
    ferramenta: tool => {
      if (tool === 'mcp__Claude_Browser__preview_start') throw new Error('no tool named mcp__Claude_Browser__preview_start')
      return { text: 'ok' }
    },
  })
  const ui = await montar($, 'terminal')
  await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
  expect(m.rodadas).toContainEqual(['explorer.exe', 'http://127.0.0.1:4747'])
  expect(m.rodadas.find(a => a[0] === 'open')).toBeUndefined()
  await ui.unmount()
})

// No app em auto mode, o preview_start chamado pelo código do mod volta recusado ("Not run: in auto mode …"); outra
// recusa ou erro do app dá no mesmo. A página abre no navegador do sistema, sem toast.
for (const [caso, resposta] of [
  ['recusa', { deny: "PreToolUse:mcp__Claude_Browser__preview_start hook error: Not run: in auto mode Claude Desktop doesn't run this tool when a plugin's own code calls it. Have Claude make the call." }],
  ['erro', { isError: true, text: 'preview pane unavailable' }],
] as const) {
  test(`botões: com url, ${caso} do navegador do app abre no navegador do sistema, sem toast`, async ($, on) => {
    const m = await iniciar($, on, {
      arquivos: { [`${ORQ}/barra.json`]: BARRA_JSON_COM_URL },
      env: { OS: 'Windows_NT' },
      ferramenta: tool => (tool === 'mcp__Claude_Browser__preview_start' ? resposta : { text: 'ok' }),
    })
    const ui = await montar($, 'desktop')
    await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
    expect(m.chamadas.find(c => c.tool === 'mcp__Claude_Browser__preview_start')?.url).toBe('http://127.0.0.1:4747')
    expect(m.rodadas).toContainEqual(['explorer.exe', 'http://127.0.0.1:4747'])
    expect(m.chamadas.find(c => c.tool === 'mcp__ccd_view__show_pane')).toBeUndefined()
    expect(m.toasts).toEqual([])
    await ui.unmount()
  })
}

test('botões: com url, comando que falha não abre navegador e avisa', async ($, on) => {
  const m = await iniciar($, on, {
    arquivos: { [`${ORQ}/barra.json`]: BARRA_JSON_COM_URL },
    contador: argv => (argv.includes('--subir') ? { exitCode: 1, stderr: 'porta ocupada' } : { exitCode: 0, stdout: '3' }),
  })
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'orquestracao@matheus-plugins/perguntas' })
  expect(m.chamadas.find(c => c.tool === 'mcp__Claude_Browser__preview_start')).toBeUndefined()
  expect(m.toasts.join('\n')).toMatch(/porta ocupada/)
  await ui.unmount()
})

test('botões: contador que falha ou trava fica sem selo, e o botão segue', async ($, on) => {
  await iniciar($, on, { contador: () => 'trava' })
  const ui = await montar($, 'terminal')
  const t = await textos(ui)
  expect(t).toMatch(/Perguntas/)
  expect(t).not.toMatch(/Perguntas ·/)
  await ui.unmount()
})

test('botões: o contador roda de novo só depois de 30 s', async ($, on) => {
  const m = await iniciar($, on)
  const contagens = () => m.rodadas.filter(a => a[2] === 'contar').length
  const antes = contagens()
  await m.relogio.advance(29_000)
  expect(contagens()).toBe(antes)
  await m.relogio.advance(1_000)
  expect(contagens()).toBe(antes + 1)
})

// ---- ausente ----

test('ausente: o clique liga gravando o contrato, e o seguinte desliga', async ($, on) => {
  const m = await iniciar($, on)
  for (const surface of SUPERFICIES) {
    const ui = await montar($, surface)
    expect(await textos(ui)).toMatch(/Ficar ausente/)
    await ui.unmount()
  }
  let ui = await montar($, 'desktop')
  await ui.press({ key: 'ausente' })
  await ui.unmount()
  expect(JSON.parse(m.arquivos.get(`${KIT}/ausente.json`) as string)).toEqual({ ligado: true, desde: '2026-11-13T21:15:00-03:00', por: 'barra' })
  ui = await montar($, 'desktop')
  expect(await textos(ui)).toMatch(/Estou de volta/)
  await ui.press({ key: 'ausente' })
  await ui.unmount()
  expect(JSON.parse(m.arquivos.get(`${KIT}/ausente.json`) as string).ligado).toBe(false)
  ui = await montar($, 'terminal')
  expect(await textos(ui)).toMatch(/Ficar ausente/)
  await ui.unmount()
})

test('ausente: o arquivo gravado por outra sessão aparece na leitura de 30 s', async ($, on) => {
  const m = await iniciar($, on)
  m.arquivos.set(`${KIT}/ausente.json`, '{"ligado": true, "desde": "2026-11-13T20:00:00-03:00", "por": "orquestracao"}')
  await m.relogio.advance(30_000)
  const ui = await montar($, 'desktop')
  expect(await textos(ui)).toMatch(/Estou de volta/)
  await ui.unmount()
})

test('ausente: MATHEUS_PLUGINS_HOME troca a pasta', async ($, on) => {
  const m = await iniciar($, on, { env: { MATHEUS_PLUGINS_HOME: '/tmp/outra/' } })
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'ausente' })
  await ui.unmount()
  expect(m.arquivos.has('/tmp/outra/ausente.json')).toBe(true)
})

// No Windows o motor entrega o caminho com `\`: o teste compara com `/`, para valer nos dois sistemas.
const comBarra = (p: string) => p.replace(/\\/g, '/')

test('ausente: sem HOME (Windows), a pasta sai do USERPROFILE', async ($, on) => {
  const m = await iniciar($, on, { env: { HOME: '', USERPROFILE: 'C:\\Users\\x' } })
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'ausente' })
  await ui.unmount()
  const gravados = [...m.arquivos.keys()].map(comBarra)
  expect(gravados.some(k => k.endsWith('/Users/x/.claude/matheus-plugins/ausente.json'))).toBe(true)
  expect(gravados.some(k => k.includes('undefined'))).toBe(false)
})

test('ausente: sem HOME nem USERPROFILE, não grava em undefined/ e avisa no log', async ($, on) => {
  const m = await iniciar($, on, { env: { HOME: '', USERPROFILE: '' } })
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'ausente' })
  await ui.unmount()
  expect([...m.arquivos.keys()].map(comBarra).some(k => k.includes('undefined'))).toBe(false)
  expect(m.logs.some(l => l.includes('sem HOME nem USERPROFILE'))).toBe(true)
})

// ---- pedidos da página ----

const pedido = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ tipo: 'responder', sessao: 'local_outra', texto: 'Pode apagar.', criadoEm: new Date(AGORA - 60_000).toISOString(), ...extra })

test('pedidos: responder a outra sessão manda send_message e apaga o pedido', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${KIT}/pedidos/p1.json`]: pedido() } })
  await m.relogio.advance(5_000)
  const envio = m.chamadas.find(c => c.tool === 'mcp__ccd_session_mgmt__send_message')
  expect(envio?.session_id).toBe('local_outra')
  expect(envio?.message).toBe('Pode apagar.')
  expect(m.rodadas.some(a => moveu(a) && a[5] === `${KIT}/pedidos/tomados/p1.json`), 'tomou por rename').toBe(true)
  expect([...m.arquivos.keys()].filter(k => k.includes('/pedidos/'))).toEqual([])
})

test('pedidos: responder à própria sessão vira prompt, sem send_message', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${KIT}/pedidos/p1.json`]: pedido({ sessao: EU }) } })
  await m.relogio.advance(5_000)
  expect(m.prompts).toEqual(['Pode apagar.'])
  expect(m.chamadas.some(c => c.tool === 'mcp__ccd_session_mgmt__send_message')).toBe(false)
})

test('pedidos: outra sessão tomou antes (mv falha): nada é enviado', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${KIT}/pedidos/p1.json`]: pedido() }, mvFalha: true })
  await m.relogio.advance(5_000)
  expect(m.chamadas.filter(c => !LEITURA_DO_APP.test(String(c.tool))).length).toBe(0)
  expect(m.prompts.length).toBe(0)
})

test('pedidos: vencido ou inválido vai para falhos com o motivo, sem executar', async ($, on) => {
  const m = await iniciar($, on, {
    arquivos: {
      [`${KIT}/pedidos/velho.json`]: pedido({ criadoEm: new Date(AGORA - 31 * 60_000).toISOString() }),
      [`${KIT}/pedidos/ruim.json`]: pedido({ tipo: 'apagar' }),
    },
  })
  await m.relogio.advance(5_000)
  expect(m.chamadas.filter(c => !LEITURA_DO_APP.test(String(c.tool))).length).toBe(0)
  expect(JSON.parse(m.arquivos.get(`${KIT}/pedidos/falhos/velho.json`) as string).motivo).toBe('vencido (mais de 30 min)')
  expect(JSON.parse(m.arquivos.get(`${KIT}/pedidos/falhos/ruim.json`) as string).motivo).toMatch(/tipo desconhecido/)
  expect(m.arquivos.has(`${KIT}/pedidos/tomados/velho.json`)).toBe(false)
})

test('pedidos: envio recusado vai para falhos com o texto do app', async ($, on) => {
  const m = await iniciar($, on, {
    arquivos: { [`${KIT}/pedidos/p1.json`]: pedido() },
    ferramenta: () => ({ isError: true, text: 'session not found' }),
  })
  await m.relogio.advance(5_000)
  expect(JSON.parse(m.arquivos.get(`${KIT}/pedidos/falhos/p1.json`) as string).motivo).toBe('session not found')
})

test('pedidos: abrir-sessao chama open_session_in com focus ("self" quando é a própria)', async ($, on) => {
  const criadoEm = new Date(AGORA - 1000).toISOString()
  const m = await iniciar($, on, {
    arquivos: {
      [`${KIT}/pedidos/a.json`]: JSON.stringify({ tipo: 'abrir-sessao', sessao: 'local_outra', criadoEm }),
      [`${KIT}/pedidos/b.json`]: JSON.stringify({ tipo: 'abrir-sessao', sessao: EU, criadoEm }),
    },
  })
  await m.relogio.advance(5_000)
  const aberturas = m.chamadas.filter(c => c.tool === 'mcp__ccd_window__open_session_in').map(c => `${c.session_id}:${c.target}`)
  expect(aberturas.sort()).toEqual(['local_outra:focus', 'self:focus'])
})

test('pedidos: sem a pasta não lê nada além de conferir que ela não existe', async ($, on) => {
  const m = await iniciar($, on)
  const antes = m.rodadas.length
  await m.relogio.advance(5_000)
  expect(m.rodadas.filter(moveu).length).toBe(0)
  expect(m.rodadas.length).toBe(antes)
})

// ---- sessões para a página ----

const ARQ_SESSOES = `${KIT}/sessoes-do-app.json`
const LISTA = JSON.stringify([
  { sessionId: 'local_f7', title: 'KIT-F7 · Entregues', cwd: `${PROJETO}/.claude/worktrees/w`, isRunning: true, prNumber: 9, prState: 'OPEN', lastActivityAt: new Date(AGORA - 180_000).toISOString(), link: 'claude://x/local_f7', group: null },
  { sessionId: EU, title: 'repetida' },
])
const EU_JSON = JSON.stringify({ sessionId: EU, title: 'KIT-F8 · Painel', cwd: PROJETO, originCwd: PROJETO, isRunning: true, model: 'x' })
const ferramentaDoApp = (tool: string) => {
  if (tool === 'mcp__ccd_session_mgmt__list_sessions') return { text: LISTA }
  if (tool === 'mcp__ccd_session_mgmt__get_session') return { text: EU_JSON }
  return { text: 'ok' }
}
const lidas = (m: { chamadas: Array<Record<string, unknown>> }) => m.chamadas.filter(c => c.tool === 'mcp__ccd_session_mgmt__list_sessions').length

test('sessões: a barra não tem mais o botão Sessões nem o pane', async ($, on) => {
  await iniciar($, on, { ferramenta: ferramentaDoApp })
  for (const surface of SUPERFICIES) {
    const ui = await montar($, surface)
    expect(await textos(ui)).not.toMatch(/Sessões/)
    await ui.unmount()
  }
})

test('sessões: ao abrir e a cada 60 s grava sessoes-do-app.json com a própria sessão primeiro, atômico', async ($, on) => {
  const m = await iniciar($, on, { ferramenta: ferramentaDoApp })
  expect(lidas(m)).toBe(1)
  const gravado = JSON.parse(m.arquivos.get(ARQ_SESSOES) as string)
  expect(gravado.lidoEm).toBe(new Date(AGORA).toISOString())
  expect(gravado.por).toBe(EU)
  expect(gravado.sessoes.map((s: { sessionId: string }) => s.sessionId)).toEqual([EU, 'local_f7'])
  expect(gravado.sessoes[1]).toMatchObject({ isRunning: true, prNumber: 9, prState: 'OPEN', link: 'claude://x/local_f7' })
  expect(gravado.sessoes[1].group).toBeUndefined()
  expect(m.rodadas.some(a => moveu(a) && String(a[4]).endsWith('.tmp') && a[5] === ARQ_SESSOES)).toBe(true)
  expect([...m.arquivos.keys()].some(k => k.endsWith('.tmp'))).toBe(false)
  await m.relogio.advance(61_000)
  expect(lidas(m)).toBe(2)
})

test('sessões: outra sessão gravou há menos de 50 s: não lê o app de novo', async ($, on) => {
  const recente = JSON.stringify({ lidoEm: new Date(AGORA - 20_000).toISOString(), por: 'local_outra', sessoes: [] })
  const m = await iniciar($, on, { ferramenta: ferramentaDoApp, arquivos: { [ARQ_SESSOES]: recente } })
  expect(lidas(m)).toBe(0)
  expect(m.arquivos.get(ARQ_SESSOES)).toBe(recente)
})

test('sessões: a lista do app falhou: o arquivo antigo fica e o erro vai ao log uma vez', async ($, on) => {
  const velho = JSON.stringify({ lidoEm: new Date(AGORA - 10 * 60_000).toISOString(), por: 'x', sessoes: [] })
  const m = await iniciar($, on, { ferramenta: t => (t === 'mcp__ccd_session_mgmt__list_sessions' ? { isError: true, text: 'app fora' } : { text: '{}' }), arquivos: { [ARQ_SESSOES]: velho } })
  await m.relogio.advance(61_000)
  expect(lidas(m)).toBe(2)
  expect(m.arquivos.get(ARQ_SESSOES)).toBe(velho)
  expect(m.logs.filter(l => /sessões: app fora/.test(l))).toHaveLength(1)
})

// ---- céu ----

const estrelas = async (ui: { findAll: (q: object) => Promise<Array<{ text: string }>> }) =>
  (await ui.findAll({ type: 'Text' })).map(x => x.text).find(t => /[·✦⋆]/.test(t) && !/⧗/.test(t)) ?? ''

const CLARO = { [`${KIT}/tema.json`]: '{"tema": "claro", "em": "2026-11-13T09:00:00-03:00", "por": "painel"}' }

test('céu: tema claro gravado — fundo azul, cena do sol entre o relógio e os botões no desktop, nuvens no terminal', async ($, on) => {
  await iniciar($, on, { arquivos: CLARO })
  for (const surface of SUPERFICIES) {
    const ui = await montar($, surface)
    const raiz = (await ui.findAll({ type: 'Box' }))[0]
    expect(raiz?.props.backgroundColor).toBe('#74b6ef')
    const svg = await ui.find({ type: 'Svg' })
    if (surface === 'desktop') {
      expect(String(svg?.props.source)).toMatch(/radialGradient id="sol"/)
      expect((await ui.find({ key: 'ceu' }))?.props.position, 'o app não pinta Svg em camada').toBeUndefined()
      const t = await textos(ui)
      expect(t.indexOf('Contas'), 'a cena vem depois dos botões').toBeGreaterThan(-1)
    } else {
      expect(svg).toBeUndefined()
      expect((await textos(ui))).toMatch(/☁/)
    }
    expect(await ui.find({ type: 'Button', text: /^☾$/ }), 'no claro, a lua leva ao escuro').toBeDefined()
    expect(await ui.find({ type: 'Button', text: /◌ Ficar ausente/ })).toBeDefined()
    await ui.unmount()
  }
})

const ESCUROS: Array<[string, Record<string, string>]> = [
  ['sem tema.json', {}],
  ['com o ausente ligado', { [`${KIT}/ausente.json`]: '{"ligado": true}' }],
  ['com tema.json ilegível', { [`${KIT}/tema.json`]: 'lixo' }],
]
for (const [caso, arquivos] of ESCUROS) {
  test(`céu: ${caso} é o escuro — fundo do painel, lua no desktop, estrelas no terminal`, async ($, on) => {
    await iniciar($, on, { arquivos })
    for (const surface of SUPERFICIES) {
      const ui = await montar($, surface)
      expect((await ui.findAll({ type: 'Box' }))[0]?.props.backgroundColor).toBe('#020a1c')
      if (surface === 'desktop') expect(String((await ui.find({ type: 'Svg' }))?.props.source)).toMatch(/mask id="crescente"/)
      else expect(await estrelas(ui)).toMatch(/[·✦⋆]/)
      expect(await ui.find({ type: 'Button', text: /^☀$/ }), 'no escuro, o sol leva ao claro').toBeDefined()
      await ui.unmount()
    }
  })
}

test('tema: o clique troca na hora e grava o tema.json; o seguinte volta', async ($, on) => {
  const m = await iniciar($, on)
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'tema' })
  await m.relogio.settle()
  expect(JSON.parse(m.arquivos.get(`${KIT}/tema.json`) as string)).toEqual({ tema: 'claro', em: '2026-11-13T21:15:00-03:00', por: 'barra' })
  expect((await ui.findAll({ type: 'Box' }))[0]?.props.backgroundColor).toBe('#74b6ef')
  await ui.press({ key: 'tema' })
  await m.relogio.settle()
  expect(JSON.parse(m.arquivos.get(`${KIT}/tema.json`) as string).tema).toBe('escuro')
  expect((await ui.findAll({ type: 'Box' }))[0]?.props.backgroundColor).toBe('#020a1c')
  await ui.unmount()
})

test('tema: a escolha feita numa página aparece na leitura de 2 s', async ($, on) => {
  const m = await iniciar($, on)
  const ui = await montar($, 'desktop')
  m.arquivos.set(`${KIT}/tema.json`, '{"tema": "claro"}')
  await m.relogio.advance(2_000)
  expect((await ui.findAll({ type: 'Box' }))[0]?.props.backgroundColor).toBe('#74b6ef')
  await ui.unmount()
})

test('tema: MATHEUS_PLUGINS_HOME troca a pasta', async ($, on) => {
  const m = await iniciar($, on, { env: { MATHEUS_PLUGINS_HOME: '/tmp/outra' } })
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'tema' })
  await m.relogio.settle()
  expect(m.arquivos.has('/tmp/outra/tema.json')).toBe(true)
  await ui.unmount()
})

test('ícones: todo botão abre com um glifo — o do barra.json, ou o padrão', async ($, on) => {
  await iniciar($, on)
  const ui = await montar($, 'desktop')
  const t = await textos(ui)
  expect(t).toMatch(/◉ Contas/)
  expect(t).toMatch(/✦ Perguntas · 3/)
  await ui.unmount()
})

test('céu: no terminal as estrelas cintilam a cada segundo; com BARRA_SEM_ANIMACAO ficam paradas', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${KIT}/ausente.json`]: '{"ligado": true}' } })
  const ui = await montar($, 'terminal')
  const vistos = new Set<string>()
  for (let i = 0; i < 4; i++) {
    vistos.add(await estrelas(ui))
    await m.relogio.advance(1000)
  }
  expect(vistos.size).toBeGreaterThan(1)
  await ui.unmount()
})

test('céu: menos movimento pedido deixa as estrelas paradas e o SVG sem animação', async ($, on) => {
  const m = await iniciar($, on, { env: { BARRA_SEM_ANIMACAO: '1' }, arquivos: { [`${KIT}/ausente.json`]: '{"ligado": true}' } })
  const ui = await montar($, 'terminal')
  const antes = await estrelas(ui)
  await m.relogio.advance(3000)
  expect(await estrelas(ui)).toBe(antes)
  await ui.unmount()
  const d = await montar($, 'desktop')
  expect(String((await d.find({ type: 'Svg' }))?.props.source)).not.toMatch(/animation/)
  await d.unmount()
})

test('céu: o "Reduzir movimento" do macOS também para', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${KIT}/ausente.json`]: '{"ligado": true}' }, contador: argv => (argv[0] === 'defaults' ? { exitCode: 0, stdout: '1\n' } : { exitCode: 0, stdout: '3\n' }) })
  const ui = await montar($, 'terminal')
  const antes = await estrelas(ui)
  await m.relogio.advance(2000)
  expect(await estrelas(ui)).toBe(antes)
  await ui.unmount()
})

// ---- tema do app ----

test('tema do app: ligado por padrão no escuro — a noite ao abrir, o dia no clique do tema, sem repetir', async ($, on) => {
  const m = await iniciar($, on)
  expect(m.temas).toEqual(['noite-do-kit'])
  await m.relogio.advance(10_000)
  expect(m.temas, 'a leitura de 2 s não reaplica o mesmo').toEqual(['noite-do-kit'])
  const ui = await montar($, 'desktop')
  await ui.press({ key: 'tema' })
  await m.relogio.settle()
  expect(m.temas).toEqual(['noite-do-kit', 'dia-do-kit'])
  await ui.unmount()
})

test('tema do app: a barra não tem o botão; desligado por uma página, limpa em 2 s; religado, volta', async ($, on) => {
  const m = await iniciar($, on)
  const ui = await montar($, 'desktop')
  expect(await ui.find({ key: 'tema-do-app' }), 'o liga/desliga fica nas páginas').toBeUndefined()
  expect(await ui.find({ type: 'Svg' }), 'a cena da barra segue').toBeDefined()
  m.arquivos.set(`${KIT}/tema-do-app.json`, '{"ligado": false, "por": "painel"}')
  await m.relogio.advance(2_000)
  expect(m.temas).toEqual(['noite-do-kit', 'limpo'])
  await ui.press({ key: 'tema' })
  await m.relogio.settle()
  expect(m.temas, 'desligado, o clique do tema não aplica nada').toEqual(['noite-do-kit', 'limpo'])
  m.arquivos.set(`${KIT}/tema-do-app.json`, '{"ligado": true, "por": "cotas"}')
  await m.relogio.advance(2_000)
  expect(m.temas).toEqual(['noite-do-kit', 'limpo', 'dia-do-kit'])
  await ui.unmount()
})

test('tema do app: desligado no arquivo, abre sem aplicar nem limpar; ligado por outra sessão, aplica em 2 s', async ($, on) => {
  const m = await iniciar($, on, { arquivos: { [`${KIT}/tema-do-app.json`]: '{"ligado": false}' } })
  expect(m.temas, 'não apaga o tema de outro plugin ao abrir').toEqual([])
  m.arquivos.set(`${KIT}/tema-do-app.json`, '{"ligado": true}')
  await m.relogio.advance(2_000)
  expect(m.temas).toEqual(['noite-do-kit'])
})

test('tema do app: o fundo desenha só as cenas da barra', async ($, on) => {
  await iniciar($, on)
  for (const [cena, marca] of [['noite-do-kit', /id="planeta"|via|galax/i], ['dia-do-kit', /id="sol"/]] as const) {
    const ui = await $.ui.mount({ plugin: 'barra', component: 'Backdrop', surface: 'desktop', props: { scene: cena, plugin: 'barra', glass: { blur: 14, opacity: 0.55 } } } as never)
    const svg = await ui.find({ type: 'Svg' })
    expect(String(svg?.props.source)).toMatch(marca)
    expect(String(svg?.props.source).length).toBeLessThanOrEqual(131_072)
    await ui.unmount()
  }
})
