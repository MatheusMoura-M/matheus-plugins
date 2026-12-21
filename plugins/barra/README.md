# barra

A barra acima do prompt do Claude Code (app desktop e terminal). Mostra:

- **Cache**: quanto falta do cache de 1 h desde a última resposta da conversa principal (`⧗ 42:10`), âmbar aos 20 min e etiqueta vermelha aos 10.
- **Tema**: botão só com ícone que troca entre claro e escuro, gravando `~/.claude/matheus-plugins/tema.json` — a mesma escolha do Painel e do painel de contas.
- **Ausente**: botão que liga e desliga o modo ausente, gravando `~/.claude/matheus-plugins/ausente.json` (`$MATHEUS_PLUGINS_HOME` troca a pasta).
- **Botões de outros plugins**: de cada plugin instalado e ligado neste projeto, lê o `barra.json` da raiz e mostra os botões, na ordem.
- **Sessões para a página**: a cada 60 s grava `~/.claude/matheus-plugins/sessoes-do-app.json` com a lista de sessões do app (`list_sessions`, que só o app enxerga), para a seção Sessões da página do kit. Se outra sessão gravou há menos de 50 s, não lê de novo. É interface do mod: nada entra no contexto do modelo.
- **Pedidos da página**: a cada 5 s confere `~/.claude/matheus-plugins/pedidos/` e executa o que a página de perguntas pediu (abrir uma sessão, responder a uma sessão).

Só lê arquivos, roda os contadores declarados e lê `list_sessions` no máximo uma vez por minuto entre todas as sessões abertas.

## Tema (escuro e claro, pelo botão)

- **Só o botão decide**: o ícone mostra para onde vai (`☀` leva ao claro, `☾` ao escuro). O clique troca na hora e grava o `tema.json`; a escolha feita numa página chega na leitura de 2 s. Sem escolha (ou arquivo ilegível), o escuro. Nem a hora nem o modo ausente mudam o tema.
- **Escuro (noite)**: fundo azul-marinho `#020a1c`, estrelas que cintilam e a lua crescente à direita, no lugar do sol (a paleta do painel, com o planeta azul).
- **Claro (dia)**: o céu da paleta de dia do Painel (ICH-F21: `#74b6ef` → `#d6ebfb`, texto `#0b1f3a`), o sol com brilho e raios à direita e nuvens paradas ao fundo.
- **Tema do app** (Claude desktop e mobile): o céu da página atrás da conversa — à noite a via láctea, galáxias, estrelas que piscam, cadentes de lugar e ritmo sorteados e o planeta; de dia o céu azul, nuvens pequenas e o sol — com a paleta do app puxada para cada céu (de dia, o destaque do app vira o azul bebê das páginas, com texto marinho). Segue o botão de tema e vem **ligado**. Liga e desliga pela gaveta de temas (botão do canto esquerdo do topo) do Painel e do painel de contas, que gravam `~/.claude/matheus-plugins/tema-do-app.json`; a barra relê a cada 2 s. Se o app não forçar o modo da paleta, os painéis seguem o claro/escuro do sistema e só o fundo segue o botão.
- **Ícones**: todo botão abre com um glifo (`☀`/`☾` do tema, `↩ Estou de volta`, `◌ Ficar ausente`, `◫ Painel`, `◉ Contas`); outro plugin escolhe o dele pelo `icone` do `barra.json`, e sem ele vem `✦`.
- **Desktop**: o fundo da barra é a cor lisa do céu. O relógio do cache fica à esquerda, os botões encostados à direita e, entre eles, a cena em SVG (26 px, a altura de um botão) com o sol ou a lua na ponta direita colado nos botões; janela estreita demais fica sem cena. O app não pinta SVG numa caixa em camada (`position="absolute"`, medido no ICH-F22) nem SVG com `alt` vazio, por isso a cena vai em fluxo e sempre com texto alternativo. As nuvens do dia são paradas; só as estrelas cintilam. A animação é CSS do SVG e para com o "Reduzir movimento" do sistema.
- **Terminal**: a linha de estrelas (`· ✦ ⋆`, cintilando pelo relógio de 1 s) ou de nuvens (`☁`, com `☀` na ponta) atrás dos botões, e os rótulos na cor do tema.
- **Relógio do cache**: na cor do tema; aos 20 min fica âmbar, aos 10 vira etiqueta vermelha (sem moldura, para a barra não mudar de altura).
- **Menos movimento**: `BARRA_SEM_ANIMACAO=1` no ambiente, ou o "Reduzir movimento" do macOS (lido ao abrir a sessão), deixam o céu parado.
- Os botões do desktop são nativos do app e se pintam sozinhos; o mod não muda a cor nem o tamanho deles.

## Contrato `barra.json` (resumo)

1. Fica na raiz do plugin, ao lado de `.claude-plugin/`: `{ "botoes": [ … ] }`.
2. Cada botão: `id`, `rotulo`, `comando` (argv, sem shell), `ordem` (menor à esquerda); `icone` (um glifo), `dica`, `contador` e `url` são opcionais.
3. `${CLAUDE_PLUGIN_ROOT}` em qualquer argumento vira a pasta do plugin dono.
4. O clique roda o `comando` desacoplado; a barra não espera. Com `url` (só página local), espera o `comando`, abre a página no navegador do app e já mostra o painel do navegador ao lado da conversa (se o app não mostrar, a página fica na aba do navegador, sem aviso); no terminal, ou quando o app recusa (em auto mode o app não roda a ferramenta que o código de um plugin chama) ou falha, no navegador do sistema, sem aviso.
5. `contador` imprime um inteiro, mostrado como selo (`◫ Painel · 3`), rodado no máximo a cada 30 s com prazo de 3 s.

O contrato completo está em [`docs/contratos.md`](../../docs/contratos.md).

## Testes

```sh
claude plugin test plugins/barra
```

Pede o Claude Code 2.1.325 ou mais novo (`claude --version`): antes disso o motor não tem o `$.theme`, e os testes que usam o tema falham com `no loaded plugin provides $.theme`. Atualize com `claude update`.
