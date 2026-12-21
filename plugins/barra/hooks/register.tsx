import { atom, read, update } from 'claude-code'
import type { ElementConstructor, EngineInterface, Register, SvgProps, ThemeSetArgs } from 'claude-code'

import type { Ausente, Botao, Cache, EscolhaDeTema } from '../types'
import {
  CACHE_TTL_MS,
  COMANDO_COM_URL_PRAZO_MS,
  CONTADOR_INTERVALO_MS,
  CONTADOR_PRAZO_MS,
  FERRAMENTA_MOSTRAR_PAINEL,
  FERRAMENTA_NAVEGADOR_DO_APP,
  FONTES_DE_SETTINGS,
  PEDIDOS_INTERVALO_MS,
  argvDesacoplado,
  argvParaMover,
  lerAusente,
  lerBarraJson,
  lerContador,
  lerTema,
  lerTemaDoApp,
  mesclarLigados,
  nivelDoCache,
  ordenarBotoes,
  pluginsLigados,
  relogio,
  rotuloComSelo,
  segundosRestantes,
  TEMA_PADRAO,
  temaOposto,
  textoDoAusente,
  textoDoTema,
} from './logica'
import {
  CICLO_CINTILA,
  ICONES,
  larguraDaCena,
  SVG_ALTURA,
  TEMAS,
  linhaDoCeu,
  modoDoTema,
  pedeMenosMovimento,
  svgDaCena,
} from './ceu'
import type { Modo } from './ceu'
import { svgDoDia } from './fundo-dia'
import { svgDoCeu } from './fundo-noite'
import { CORES_DIA, CORES_NOITE } from './paleta'
import { atenderPedidos } from './pedidos'
import { argvParaAbrirUrl } from './logica'
import {
  ARQUIVO_SESSOES,
  SESSOES_INTERVALO_MS,
  SESSOES_LIMITE,
  aindaFresco,
  jsonDaFerramenta,
  juntarSessoes,
  lerSessoes,
  textoDoArquivo,
} from './sessoes'

// A barra acima do prompt: o relógio do cache de 1 h, o botão de tema, o botão de ausente e os botões que os outros plugins
// declaram no `barra.json`. Só arquivos, os contadores declarados e, uma vez por minuto, a lista de sessões do app para a página.

const SEM_CACHE: Cache = { expiraEm: null, segundos: null }
export const cache = atom({ plugin: 'barra', key: 'cache' } as const, SEM_CACHE)
export const ausente = atom({ plugin: 'barra', key: 'ausente' } as const, null as Ausente | null)
export const trocando = atom({ plugin: 'barra', key: 'trocando' } as const, false)
export const temaEscolhido = atom({ plugin: 'barra', key: 'tema' } as const, TEMA_PADRAO as EscolhaDeTema)
export const trocandoTema = atom({ plugin: 'barra', key: 'trocandoTema' } as const, false)
export const temaDoApp = atom({ plugin: 'barra', key: 'temaDoApp' } as const, true)
export const botoes = atom({ plugin: 'barra', key: 'botoes' } as const, [] as Botao[])
export const selos = atom({ plugin: 'barra', key: 'selos' } as const, {} as Record<string, number | null>)
/** O quadro da cintilação do terminal; `null` = parado (menos movimento pedido). */
export const fase = atom({ plugin: 'barra', key: 'fase' } as const, null as number | null)

const mensagem = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const logar = ($: EngineInterface, texto: string): void => {
  void Promise.resolve($.ui.log(texto)).catch(() => undefined)
}

// O projeto (cwd do session.start): decide qual instalação `project`/`local` vale. Volta a cada session.start.
let projeto: string | null = null
let timers: Array<{ cancel: () => void }> = []
let lendo = false
let gravandoSessoes = false
let erroDasSessoes = ''
let atendendo = false
let geracaoAusente = 0
let geracaoTema = 0
let lendoTema = false
let errosVistos = ''
let semMovimento = false
const PRAZO_DEFAULTS_MS = 3000

/** Lido uma vez por session.start: a variável `BARRA_SEM_ANIMACAO` e o "Reduzir movimento" do macOS. */
async function lerMovimento($: EngineInterface): Promise<boolean> {
  let saida: string | null = null
  try {
    const r = await $.process.run(['defaults', 'read', 'com.apple.Accessibility', 'ReduceMotionEnabled'], { timeoutMs: PRAZO_DEFAULTS_MS })
    if (r.exitCode === 0) saida = r.stdout
  } catch {
    saida = null
  }

  return pedeMenosMovimento(await $.env.get('BARRA_SEM_ANIMACAO'), saida)
}

const semBarraNoFim = (pasta: string): string => pasta.replace(/[\\/]+$/, '')

/**
 * A pasta de casa: `HOME` (macOS, Linux, Git Bash) ou `USERPROFILE` (Windows, onde o processo do app não tem `HOME`).
 * Sem nenhuma das duas, recusa: o caminho viraria `undefined/.claude/…` relativo à pasta do projeto.
 */
async function pastaDeCasa($: EngineInterface): Promise<string> {
  const casa = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
  if (!casa) throw new Error('sem HOME nem USERPROFILE: não sei onde fica a ~/.claude')

  return semBarraNoFim(casa)
}

/** A pasta de estado do kit (docs/contratos.md). */
const PASTA_DO_KIT = 'matheus-plugins'

async function pastaDoKit($: EngineInterface): Promise<string> {
  const propria = await $.env.get('MATHEUS_PLUGINS_HOME')
  if (propria) return semBarraNoFim(propria)

  return `${await pastaDeCasa($)}/.claude/${PASTA_DO_KIT}`
}

async function pastaClaude($: EngineInterface): Promise<string> {
  const config = await $.env.get('CLAUDE_CONFIG_DIR')

  return config ? semBarraNoFim(config) : `${await pastaDeCasa($)}/.claude`
}

async function lerSeExiste($: EngineInterface, caminho: string): Promise<string | null> {
  if (!(await $.fs.exists(caminho))) return null

  return (await $.fs.read(caminho)) as string
}

/** Um arquivo da pasta do kit, ou null se não existe. */
async function lerDoKit($: EngineInterface, nome: string): Promise<string | null> {
  return lerSeExiste($, `${await pastaDoKit($)}/${nome}`)
}

// ---- ausente ----

async function lerModo($: EngineInterface): Promise<void> {
  const geracao = geracaoAusente
  let valor: Ausente | null = null
  try {
    valor = lerAusente(await lerDoKit($, 'ausente.json'))
  } catch (err) {
    logar($, `ausente.json: ${mensagem(err)}`)
  }
  // Um clique durante a leitura vence: a leitura antiga não escreve por cima.
  if (geracao === geracaoAusente && !(await read($, trocando))) await update($, ausente, () => valor)
}

export async function alternarAusente($: EngineInterface): Promise<void> {
  if (await read($, trocando)) return
  const antes = await read($, ausente)
  const ligando = !(antes?.ligado ?? false)
  await update($, trocando, () => true)
  geracaoAusente++
  try {
    const agora = await $.clock.now()
    await $.fs.write(`${await pastaDoKit($)}/ausente.json`, textoDoAusente(ligando, agora))
    await update($, ausente, () => lerAusente(textoDoAusente(ligando, agora)))
    $.ui.toast(ligando ? 'Modo ausente ligado.' : 'Modo ausente desligado.')
  } catch (err) {
    $.ui.toast(`Não consegui ${ligando ? 'ligar' : 'desligar'} o modo ausente (${mensagem(err)}).`)
  } finally {
    geracaoAusente++
    await update($, trocando, () => false)
  }
}

// ---- tema ----

/** A escolha gravada no `tema.json` (o mesmo que o Painel e o painel de cotas leem e gravam). */
async function lerEscolhaDeTema($: EngineInterface): Promise<void> {
  const geracao = geracaoTema
  let valor: EscolhaDeTema = TEMA_PADRAO
  try {
    valor = lerTema(await lerDoKit($, 'tema.json'))
  } catch (err) {
    logar($, `tema.json: ${mensagem(err)}`)
  }
  // Um clique durante a leitura vence: a leitura antiga não escreve por cima.
  if (geracao === geracaoTema && !(await read($, trocandoTema))) await update($, temaEscolhido, () => valor)
}

export async function alternarTema($: EngineInterface): Promise<void> {
  if (await read($, trocandoTema)) return
  const novo = temaOposto(await read($, temaEscolhido))
  await update($, trocandoTema, () => true)
  geracaoTema++
  try {
    await $.fs.write(`${await pastaDoKit($)}/tema.json`, textoDoTema(novo, await $.clock.now()))
    await update($, temaEscolhido, () => novo)
    await aplicarTema($)
  } catch (err) {
    $.ui.toast(`Não consegui gravar o tema ${novo} (${mensagem(err)}).`)
  } finally {
    geracaoTema++
    await update($, trocandoTema, () => false)
  }
}

// ---- tema do app: o céu atrás da conversa e a paleta, seguindo o botão de tema ----

/** De quanto em quanto tempo o `tema.json` e o `tema-do-app.json` são relidos: a escolha feita numa página chega em até 2 s. */
export const TEMA_INTERVALO_MS = 2000

/** As cenas que o hook do `Backdrop` desenha. */
export const CENAS: Record<Modo, string> = { noite: 'noite-do-kit', dia: 'dia-do-kit' }

/** O vidro fosco dos painéis herda a cor da paleta (sem `tint`). */
const VIDRO = { blur: 14, opacity: 0.55 }
/** De dia o vidro desfoca menos: as nuvens atrás dos painéis continuam com contorno. */
const VIDRO_DIA = { blur: 4, opacity: 0.55 }
const LOOKS: Record<Modo, ThemeSetArgs> = {
  noite: { colors: CORES_NOITE.theme, backdrop: { scene: CENAS.noite, glass: VIDRO } },
  dia: { colors: CORES_DIA.theme, backdrop: { scene: CENAS.dia, glass: VIDRO_DIA } },
}

// Montados uma vez por carga: as cadentes da noite sorteiam lugar e ritmo a cada carga.
const FUNDOS: Record<string, { source: string; alt: string }> = {
  [CENAS.noite]: {
    source: svgDoCeu(),
    alt: 'Céu noturno com via láctea, galáxias e estrelas piscando, estrelas cadentes de vez em quando e um planeta azul nascendo no rodapé',
  },
  [CENAS.dia]: { source: svgDoDia(), alt: 'Céu azul de dia com nuvens andando devagar e um sol enorme nascendo no rodapé' },
}

/** O que esta sessão aplicou: `null` antes da primeira vez (nada a limpar), `desligado` depois de limpar ou de nascer desligada. */
let aplicado: Modo | 'desligado' | null = null
let avisouSemDesenho = false

/** Aplica o tema que os átomos pedem, só quando muda. Limpa só depois de ter aplicado: não apaga o tema de outro plugin ao abrir. */
async function aplicarTema($: EngineInterface): Promise<void> {
  const pedido: Modo | 'desligado' = (await read($, temaDoApp)) ? modoDoTema(await read($, temaEscolhido)) : 'desligado'
  if (pedido === aplicado) return
  const antes = aplicado
  aplicado = pedido
  try {
    if (pedido === 'desligado') {
      if (antes !== null) await $.theme.clear()
      return
    }
    const r = await $.theme.set(LOOKS[pedido])
    // No terminal o tema não se desenha: avisa no log uma vez só.
    if (!r.isDrawn && !avisouSemDesenho) {
      avisouSemDesenho = true
      logar($, `tema do app: ${r.reason}`)
    }
  } catch (err) {
    aplicado = antes
    logar($, `tema do app: ${mensagem(err)}`)
  }
}

/** O liga/desliga do tema do app fica nas páginas do kit (Painel e contas), que gravam o `tema-do-app.json`. */
async function lerTemaDoAppGravado($: EngineInterface): Promise<void> {
  let valor = true
  try {
    valor = lerTemaDoApp(await lerDoKit($, 'tema-do-app.json'))
  } catch (err) {
    logar($, `tema-do-app.json: ${mensagem(err)}`)
  }
  await update($, temaDoApp, () => valor)
}

/** A leitura de 2 s: as duas escolhas gravadas e o tema do app que elas pedem. */
export async function lerTemas($: EngineInterface): Promise<void> {
  if (lendoTema) return
  lendoTema = true
  try {
    await lerEscolhaDeTema($)
    await lerTemaDoAppGravado($)
    await aplicarTema($)
  } finally {
    lendoTema = false
  }
}

// ---- descoberta dos botões ----

/** Os plugins instalados e ligados neste projeto e os botões dos `barra.json` deles. */
export async function descobrir($: EngineInterface): Promise<{ botoes: Botao[]; erros: string[] }> {
  const erros: string[] = []
  let instalados: unknown = null
  try {
    const texto = await lerSeExiste($, `${await pastaClaude($)}/plugins/installed_plugins.json`)
    instalados = texto === null ? null : JSON.parse(texto)
  } catch (err) {
    erros.push(`installed_plugins.json: ${mensagem(err)}`)
  }
  const camadas = await Promise.all(
    FONTES_DE_SETTINGS.map(source => $.settings.read({ key: 'enabledPlugins', source }).catch(() => undefined)),
  )
  const achados: Botao[] = []
  for (const plugin of pluginsLigados(instalados, mesclarLigados(camadas), projeto)) {
    try {
      const texto = await lerSeExiste($, `${plugin.raiz}/barra.json`)
      if (texto === null) continue
      const lido = lerBarraJson(texto, plugin)
      achados.push(...lido.botoes)
      erros.push(...lido.erros)
    } catch (err) {
      erros.push(`${plugin.id}: barra.json: ${mensagem(err)}`)
    }
  }

  return { botoes: ordenarBotoes(achados), erros }
}

async function contar($: EngineInterface, b: Botao): Promise<number | null> {
  if (!b.contador) return null
  try {
    return lerContador(await $.process.run(b.contador, { timeoutMs: CONTADOR_PRAZO_MS, env: { CLAUDE_PLUGIN_ROOT: b.raiz } }))
  } catch {
    return null
  }
}

/** A leitura de 30 s: o ausente, os botões e os contadores. Uma por vez. O tema tem a sua, de 2 s (`lerTemas`). */
export async function ler($: EngineInterface): Promise<void> {
  if (lendo) return
  lendo = true
  try {
    await lerModo($)
    const achado = await descobrir($)
    await update($, botoes, () => achado.botoes)
    const juntos = achado.erros.join('\n')
    if (juntos !== errosVistos) {
      errosVistos = juntos
      for (const e of achado.erros) logar($, e)
    }
    const contados = await Promise.all(achado.botoes.map(async b => [b.chave, await contar($, b)] as const))
    await update($, selos, () => Object.fromEntries(contados))
  } catch (err) {
    logar($, `leitura: ${mensagem(err)}`)
  } finally {
    lendo = false
  }
}

/**
 * O `preview_start` abre a página numa aba do navegador do app, mas não traz o painel para a tela: com ele fechado, a
 * página ficava escondida. Mostrar o painel é um extra: recusa, erro ou app sem a ferramenta deixam a página onde abriu.
 */
async function mostrarPainelDoNavegador($: EngineInterface): Promise<void> {
  try {
    await $.tool.call({ tool: FERRAMENTA_MOSTRAR_PAINEL, pane: 'preview' } as never)
  } catch {
    // sem a ferramenta (fora do app): nada a mostrar
  }
}

/**
 * Abre a página no painel de navegador do app e traz o painel para a tela. Sem a ferramenta (o terminal, ou o app sem o
 * painel), recusada (o app em auto mode não roda ferramenta que o código de um plugin chama) ou com erro, cai no
 * navegador do sistema.
 */
async function abrirNoApp($: EngineInterface, url: string): Promise<void> {
  let r: { text?: string; isError?: boolean; deny?: string } | undefined
  try {
    r = (await $.tool.call({ tool: FERRAMENTA_NAVEGADOR_DO_APP, url } as never)) as typeof r
  } catch {
    r = undefined
  }
  if (r !== undefined && r.deny === undefined && !r.isError) return void (await mostrarPainelDoNavegador($))
  // O motor não diz o sistema; o Windows põe `OS=Windows_NT` no ambiente de todo processo.
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  await $.process.run(argvParaAbrirUrl(url, windows), { timeoutMs: CONTADOR_PRAZO_MS })
}

export async function clicar($: EngineInterface, b: Botao): Promise<void> {
  try {
    // Com `url`, o comando sobe a página e a barra espera ele terminar para abrir no navegador do app.
    const argv = b.url ? b.comando : argvDesacoplado(b.comando)
    const prazo = b.url ? COMANDO_COM_URL_PRAZO_MS : CONTADOR_PRAZO_MS
    const r = await $.process.run(argv, { timeoutMs: prazo, env: { CLAUDE_PLUGIN_ROOT: b.raiz } })
    if (r.exitCode !== 0) return void $.ui.toast(`Não consegui rodar "${b.rotulo}" (${r.stderr.trim() || `saída ${r.exitCode}`}).`)
    if (b.url) await abrirNoApp($, b.url)
  } catch (err) {
    $.ui.toast(`Não consegui rodar "${b.rotulo}" (${mensagem(err)}).`)
  }
}

// ---- sessões para a página ----
// Interface do mod, fora da conversa: nada entra no contexto do modelo. Só o app enxerga `list_sessions`; a página do kit
// lê o arquivo que sai daqui.

type Resposta = { text?: string; isError?: boolean; deny?: string }

async function chamar($: EngineInterface, chamada: Record<string, unknown>): Promise<Resposta> {
  return (await $.tool.call(chamada as never)) as Resposta
}

/**
 * Grava `sessoes-do-app.json`: a lista do app e a própria sessão (que a lista não traz). Pula quando outra sessão gravou há
 * menos de 50 s. Gravação atômica (escreve ao lado e renomeia). Falha não apaga o arquivo: a página mostra a idade.
 */
export async function gravarSessoes($: EngineInterface): Promise<void> {
  if (gravandoSessoes) return
  gravandoSessoes = true
  try {
    const base = await pastaDoKit($)
    const destino = `${base}/${ARQUIVO_SESSOES}`
    if (aindaFresco(await lerSeExiste($, destino), await $.clock.now())) return
    const [lista, eu] = await Promise.all([
      chamar($, { tool: 'mcp__ccd_session_mgmt__list_sessions', limit: SESSOES_LIMITE }),
      chamar($, { tool: 'mcp__ccd_session_mgmt__get_session', session_id: 'self' }).catch(() => ({}) as Resposta),
    ])
    const bruto = jsonDaFerramenta(lista)
    if (lista.deny !== undefined || lista.isError || !Array.isArray(bruto)) throw new Error(lista.deny || lista.text || 'a lista de sessões falhou')
    const propria = lerSessoes(jsonDaFerramenta(eu))
    const temp = `${destino}.${propria[0]?.sessionId ?? 'barra'}.tmp`
    await $.fs.write(temp, textoDoArquivo(juntarSessoes(propria, lerSessoes(bruto)), await $.clock.now(), propria[0]?.sessionId ?? null))
    const r = await $.process.run(argvParaMover(temp, destino), { timeoutMs: CONTADOR_PRAZO_MS })
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `o rename saiu com ${r.exitCode}`)
    erroDasSessoes = ''
  } catch (err) {
    // O mesmo erro a cada minuto vai ao log uma vez só.
    const m = mensagem(err)
    if (m !== erroDasSessoes) logar($, `sessões: ${m}`)
    erroDasSessoes = m
  } finally {
    gravandoSessoes = false
  }
}

// ---- relógios ----

async function tique($: EngineInterface): Promise<void> {
  if (!semMovimento) await update($, fase, f => ((f ?? 0) + 1) % CICLO_CINTILA)
  const c = await read($, cache)
  if (c.expiraEm === null) return
  const segundos = segundosRestantes(c.expiraEm, await $.clock.now())
  if (segundos !== c.segundos) await update($, cache, x => ({ ...x, segundos }))
}

async function vezDosPedidos($: EngineInterface): Promise<void> {
  if (atendendo) return
  atendendo = true
  try {
    await atenderPedidos($, await pastaDoKit($), (await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')) || undefined)
  } catch (err) {
    logar($, `pedidos: ${mensagem(err)}`)
  } finally {
    atendendo = false
  }
}

function iniciarRelogios($: EngineInterface): void {
  for (const t of timers) t.cancel()
  timers = [
    $.clock.every(1000, () => void tique($).catch(() => undefined)),
    $.clock.every(TEMA_INTERVALO_MS, () => void lerTemas($).catch(() => undefined)),
    $.clock.every(CONTADOR_INTERVALO_MS, () => void ler($)),
    $.clock.every(PEDIDOS_INTERVALO_MS, () => void vezDosPedidos($)),
    $.clock.every(SESSOES_INTERVALO_MS, () => void gravarSessoes($)),
  ]
}

// ---- o desenho ----

const ROTULO_AUSENTE = (a: Ausente | null, mudando: boolean): string =>
  mudando ? `${ICONES.gravando} Gravando…` : a?.ligado ? `${ICONES.ausenteLigado} Estou de volta` : `${ICONES.ausenteDesligado} Ficar ausente`

/** O rótulo de um botão de plugin: o ícone do `barra.json` (ou o padrão), o rótulo e o selo. */
const rotuloDoBotao = (b: Botao, selo: number | null | undefined): string =>
  `${b.icone ?? ICONES.padrao} ${rotuloComSelo(b.rotulo, selo)}`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    projeto = e.cwd ?? null
    aplicado = null
    avisouSemDesenho = false
    semMovimento = await lerMovimento($)
    await update($, fase, f => (semMovimento ? null : (f ?? 0)))
    iniciarRelogios($)
    await lerTemas($)
    await ler($)
    void vezDosPedidos($)
    void gravarSessoes($)

    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if ((e as { agentId?: string }).agentId) return r
    const agora = await $.clock.now()
    await update($, cache, () => ({ expiraEm: agora + CACHE_TTL_MS, segundos: Math.ceil(CACHE_TTL_MS / 1000) }))

    return r
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const tabela = $.ui.resolve(e)
    const { Box, Text, Button } = tabela
    // O desktop (e o mobile/vscode) tem `Svg`: o céu vai desenhado e a cintilação é CSS do próprio app.
    // O terminal não tem: estrelas em caracteres, cintilando pelo relógio de 1 s. Decide pela superfície: a tabela do
    // terminal responde `'Svg' in` com um marcador vazio.
    const Svg = e.surface === 'terminal' ? null : ((tabela as { Svg?: ElementConstructor<SvgProps> }).Svg ?? null)
    const c = await read($, cache)
    const a = await read($, ausente)
    const mudando = await read($, trocando)
    const lista = await read($, botoes)
    const s = await read($, selos)
    const quadro = Svg ? null : await read($, fase)
    // O céu segue só a escolha do botão de tema (o `tema.json`); sem escolha, o escuro.
    const escolha = await read($, temaEscolhido)
    const modo = modoDoTema(escolha)
    const tema = TEMAS[modo]
    const nivel = nivelDoCache(c.segundos, e.props.isWorking)
    const texto = `⧗ ${e.props.isWorking ? 'ativo' : relogio(c.segundos)}`
    // No terminal o rótulo leva a cor do tema; no desktop o botão é nativo e se pinta sozinho (cor de texto ignorada).
    const rotulo = (chave: string, t: string) => (Svg ? t : <Text key={chave} color={tema.texto}>{t}</Text>)
    const rotuloAusente = ROTULO_AUSENTE(a, mudando)
    // O botão de tema mostra só o ícone de para onde vai: o sol leva ao claro, a lua ao escuro.
    const rotuloTema = (await read($, trocandoTema)) ? ICONES.gravando : escolha === 'claro' ? ICONES.paraEscuro : ICONES.paraClaro
    const rotulos = lista.map(b => rotuloDoBotao(b, s[b.chave]))
    const relogioDoCache =
      nivel === 'alerta' || nivel === 'venceu' ? (
        <Text key="cache" inverse bold color="error">{` ${texto} `}</Text>
      ) : (
        <Text key="cache" bold color={nivel === 'aviso' ? tema.aviso : tema.texto}>
          {texto}
        </Text>
      )
    // Sempre o secundário: o primário do desktop pinta com o tom do texto mais forte do tema (no dia, o azul-marinho
    // #1f3a5f), e o mod não escolhe a cor do botão. O secundário é translúcido e deixa o céu aparecer: de dia, azul
    // bebê com o texto marinho, como o primário das páginas; de noite, escuro.
    const variante = 'secondary'
    const botoesDaBarra = [
      <Button key="tema" variant={variante} onPress={() => void alternarTema($)}>
        {rotulo('r-tema', rotuloTema)}
      </Button>,
      <Button key="ausente" variant={variante} onPress={() => void alternarAusente($)}>
        {rotulo('r-ausente', rotuloAusente)}
      </Button>,
      ...lista.map((b, i) => (
        <Button key={b.chave} variant={variante} onPress={() => void clicar($, b)}>
          {rotulo(`r-${b.chave}`, rotulos[i] ?? b.rotulo)}
        </Button>
      )),
    ]

    // Desktop: relógio à esquerda, a cena em fluxo no meio (o app não pinta Svg em camada) com o sol ou o planeta na
    // ponta direita e 50 px de céu antes dos botões, e os botões encostados à direita. Sem `overflow`/`flexWrap`: com
    // eles o app deixava de pintar a cena.
    if (Svg) {
      const largura = larguraDaCena(e.props.bodyColumns, texto, [rotuloTema, rotuloAusente, ...rotulos])

      return (
        <Box key={`barra-${modo}`} flexDirection="row" alignItems="center" columnGap={1} paddingX={1} paddingY="xs" backgroundColor={tema.fundo}>
          {relogioDoCache}
          <Box key="ceu" flexGrow={1} flexDirection="row" justifyContent="flex-end">
            {largura ? <Svg source={svgDaCena(modo, largura, semMovimento)} alt={modo === 'noite' ? 'Céu estrelado com a lua' : 'Céu com o sol'} width={largura} height={SVG_ALTURA} /> : null}
          </Box>
          {botoesDaBarra}
        </Box>
      )
    }

    // Terminal: a linha de estrelas ou nuvens em camada atrás de tudo, como antes.
    return (
      <Box key={`barra-${modo}`} flexDirection="row" flexWrap="wrap" columnGap={1} alignItems="center" paddingX={1} backgroundColor={tema.fundo} overflow="hidden">
        <Box key="ceu" position="absolute" top={0} left={0}>
          <Text color={tema.detalheTerminal} wrap="truncate-end">
            {linhaDoCeu(modo, e.props.bodyColumns, quadro)}
          </Text>
        </Box>
        {relogioDoCache}
        {botoesDaBarra}
      </Box>
    )
  })

  on('ui.render', { component: 'Backdrop' }, ($, e, next) => {
    // Só as cenas da barra: o fundo de outro plugin segue para quem o desenha.
    const fundo = FUNDOS[e.props.scene]
    if (!fundo) return next(e)
    // O fundo só se pede no desktop e no mobile, que têm `Svg`; a tabela é a união de todas as superfícies.
    const Svg = ($.ui.resolve(e) as { Svg?: ElementConstructor<SvgProps> }).Svg
    if (!Svg) return next(e)

    return <Svg source={fundo.source} alt={fundo.alt} isInteractive />
  })
}
