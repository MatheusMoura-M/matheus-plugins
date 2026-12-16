# `seguranca`: revisão e varredura de segurança

Trazido do [`ichikawa-plugins`](https://github.com/ichikawacraice/ichikawa-plugins/tree/main/plugins/seguranca) (MIT, de ichikawacraice), com os ajustes para o Windows. Revisão de segurança que roda na sua máquina, em qualquer repositório (GitHub, Bitbucket ou o git da Wake). Não gasta CI, não comenta nada no repositório do cliente e nunca executa o código dele.

**Em um minuto**

- `/seguranca:revisar`: lê o diff da sua branch antes do PR. Também pode rodar sozinho antes de `git push` e `gh pr create`, se você ligar o gancho (vem desligado).
- `/seguranca:varrer`: lê o repositório inteiro, ou só o que mudou desde a última varredura, uma data ou N commits.
- `/seguranca:varrer-loja <url>`: olha a loja publicada, o JS que vai para o navegador, e confere só lendo se as APIs citadas respondem sem login.
- Três níveis: `leve` (barato), `medio` (o padrão) e `forte` (no detalhe, com Opus).
- O relatório sai no chat e em `.seguranca/` dentro do repositório, com tabelas de achados por criticidade (🔴🟠🟡⚪), superfície de ataque, segredos e dependências. Nunca mostra o valor de um segredo.

**Nesta página:** [Instalar](#instalar-uma-vez-por-máquina) · [Os comandos](#os-comandos) · [Usar no seu PR](#usar-no-seu-pr) · [Varrer o repositório](#varrer-o-repositório) · [Varrer a loja publicada](#varrer-a-loja-publicada) · [Os níveis](#os-níveis) · [Ganchos](#rodar-sozinho-ganchos) · [Ler o resultado](#ler-o-resultado) · [Regras da casa](#as-regras-da-casa-o-que-ele-cobra) · [O que ele não pega](#o-que-ele-não-pega) · [Manter](#manter-o-plugin)

## Por que existe

Em 2026, uma rota do clube de fidelidade de um cliente foi ao ar pública e sem login. Qualquer pessoa ativava o benefício para qualquer CPF e ainda escolhia o plano Premium. Os testes passaram, a loja funcionava e ninguém viu.

Um revisor automático, sem nenhuma pista, acha esse problema em 20 segundos no diff do PR que o criou. Este plugin faz essa revisão em todo PR.

## Instalar (uma vez por máquina)

```bash
claude plugin marketplace add MatheusMoura-M/matheus-plugins
claude plugin install seguranca@matheus-plugins
```

Quem instalou o do marketplace do Ichikawa (`seguranca@ichikawa-plugins`) desinstala aquele: os dois juntos rodam o gancho duas vezes.

Na primeira rodada, o comando confere as ferramentas abaixo e pergunta uma vez se pode instalar as que faltam. Para instalar à mão:

```bash
brew install gitleaks trufflehog semgrep osv-scanner
```

No Windows (ids conferidos com `winget search` em 16/12/2026):

```powershell
winget install --id Gitleaks.Gitleaks -e
winget install --id Google.OSVScanner -e
pip install semgrep
```

O TruffleHog não está no winget: baixe o `trufflehog_<versão>_windows_amd64.tar.gz` das [releases](https://github.com/trufflesecurity/trufflehog/releases) e ponha o `trufflehog.exe` numa pasta do PATH. Os scripts e os ganchos são Node, que o Claude Code já traz, e valem em macOS, Linux e Windows.

**Sem o gitleaks, o segredo não é tirado do `.diff` local** (`.seguranca/<sha>.diff`, fora do git) que o revisor lê: ele continua proibido de copiar o valor, mas a garantia passa a ser só dele. Instale o gitleaks.

| Ferramenta | Para quê | Sem ela |
|---|---|---|
| gitleaks | chave, token e senha no código e no histórico | a busca de segredo pula; a IA ainda lê |
| TruffleHog | diz se a chave vazada ainda funciona | pula a verificação |
| Semgrep (ou Opengrep) | as regras da casa sem gastar modelo | pula as regras |
| osv-scanner | dependência com falha conhecida | pula a seção de dependências |

## Os comandos

| Comando | O que olha | Quando |
|---|---|---|
| `/seguranca:revisar [nível] [base]` | o diff da sua branch | antes de abrir o PR (e sozinho, se ligar os ganchos) |
| `/seguranca:varrer [nível] [escopo]` | o repositório inteiro, ou o que mudou num intervalo | ao entrar num projeto, antes de um deploy importante, de tempos em tempos |
| `/seguranca:varrer-loja <url>` | a loja publicada: o HTML e o JS que vão para o navegador | depois de um deploy, ao assumir uma loja |

O nível padrão de `revisar` e `varrer` é `medio`. O `varrer-loja` não tem nível: não usa modelo.

## Usar no seu PR

Na pasta do repositório, com a sua branch:

```
/seguranca:revisar                       # médio; base: origin/develop, senão origin/main, senão origin/master
/seguranca:revisar leve                  # rápido e barato
/seguranca:revisar forte origin/main     # tudo com Opus, contra outra base
```

Entra no diff o que a branch tem desde que saiu da base: commits, mudanças ainda não commitadas e arquivos novos fora do git. Arquivos `*.lock` ficam de fora.

O que ele faz:
1. Procura **chave, token e senha** no que você mudou (gitleaks; TruffleHog se estiver instalado, só com chave que ainda funciona). Sem gitleaks, avisa e segue só com o revisor.
2. Confere se o diff **toca algo sensível**: rota, `service.json`, chamada de API, login, sessão, cookie, CPF, settings, template com chamada de API. Se não toca, diz "nada de segurança neste diff" e termina, sem gastar modelo.
3. Se toca, um revisor (Sonnet) lê o diff com as **regras da casa** e aponta só o que tem confiança alta (≥ 7 de 10).
4. Cada achado passa por uma segunda leitura (Opus), que confirma ou descarta o alarme e dá a linha exata e a correção.

Os dois revisores só leem: não rodam teste, build nem script do repositório, e tratam o texto do código como dado, não como instrução.

Leva de 20 segundos a 2 minutos e gasta a sua cota do Claude, não dinheiro.

## Varrer o repositório

```
/seguranca:varrer                        # médio, repositório inteiro
/seguranca:varrer forte                  # tudo, no detalhe (pede confirmação antes)
/seguranca:varrer leve --desde ultima    # só o que mudou desde a última varredura
/seguranca:varrer medio --desde 2026-12-01
/seguranca:varrer medio --commits 20
```

| Escopo | De onde parte |
|---|---|
| (nenhum) | o repositório inteiro |
| `--desde ultima` | o commit da última varredura de nível igual ou maior; sem nenhuma, varre tudo |
| `--desde AAAA-MM-DD` | o último commit antes dessa data |
| `--desde <sha ou branch>` | esse ponto |
| `--commits N` | os últimos N commits |

A marca de cada varredura fica na sua cópia, em `.git/seguranca/ultima-varredura.json` (uma por nível), e o relatório traz o commit: quem pegar o seu relatório usa `--desde <sha>`. Um leve não avança a marca do médio nem a do forte.

Com escopo, o mapa da superfície e as dependências continuam do repositório inteiro (são baratos), e a IA lê os arquivos que mudaram mais a declaração da rota de um handler que mudou.

## Varrer a loja publicada

```
/seguranca:varrer-loja https://www.minhaloja.com.br
```

O `revisar` e o `varrer` leem o repositório. O que vaza de verdade é o que vai para o navegador: uma chave que entra no bundle por variável de ambiente no build não aparece no repositório, mas qualquer visitante a lê no JS publicado.

O que ele faz, sem modelo:
1. Baixa a home, uma PDP e uma PLP achadas pelos links, e o JS que elas carregam: scripts, chunks do Next.js (FastStore) e os source maps públicos. JS de terceiros (GTM, pixels) fica fora; o da CDN da plataforma (VTEX, Wake) entra.
2. Procura segredo nos arquivos com o gitleaks e o TruffleHog (que diz se a chave ainda funciona) e as regras da casa do front: `appKey`/`appToken` e `X-VTEX-API-AppKey` (FRONT-1), `Authorization` fixo (FRONT-2), token `tcs_` da Wake (FRONT-3), chave secreta de gateway de pagamento (FRONT-4) e URL de API interna ou de homologação (FRONT-URL).
   No JS publicado, constante de código (`FORGOT_PASSWORD:"forgotPassword"`), hash de build e JSON em base64 (o `segmentToken` da VTEX) não contam como segredo; a Cobertura diz quantos candidatos saíram assim.
3. Para cada URL de API achada no JS, confere **só lendo**: um GET e um OPTIONS sem cookie nem credencial, e anota o status, o CORS e se o corpo traz CPF, e-mail, telefone ou pedido (FRONT-API). Firebase com regra aberta também sai aqui (FRONT-FIREBASE). A query string da URL achada não vai junto, e endereço interno (localhost, rede privada) não é chamado.
4. Grava o laudo em `.seguranca/AAAA-MM-DD-<host>-loja.md`, no mesmo formato do `varrer`, com a tabela das APIs conferidas no lugar da superfície.

Regras que ele não quebra:
- Só GET e OPTIONS na loja. Nada de POST, formulário, login ou carrinho.
- Uma requisição por vez, com pausa; teto de 80 arquivos, 40 MB e 25 APIs por varredura; User-Agent genérico.
- O valor do segredo e o dado pessoal que uma API devolver nunca aparecem: o laudo diz "devolve CPF sem login" e o campo, não o valor.
- Os arquivos baixados ficam numa pasta temporária própria, nunca são executados e saem no fim.

Rode só em loja sua, da Wicomm, ou com autorização do cliente.

## Os níveis

| | Leve | Médio | Forte |
|---|---|---|---|
| Para quê | dia a dia, ganchos | o padrão | projeto novo, antes de algo importante |
| Segredos | gitleaks no alvo | + histórico inteiro do git + TruffleHog (a chave ainda funciona?) | igual ao médio |
| Regras da casa sem modelo | sim | sim | sim |
| Mapa da superfície | sim | sim | sim |
| Dependências | só falha alta e crítica | todas | todas |
| IA | Sonnet só no que as regras, o mapa ou a triagem marcaram | Sonnet em toda entrada e no que é sensível, um agente por lote em paralelo; Opus confirma | mapa de contexto (Opus), Opus por lote, Opus confirma e caça as variantes de cada achado |
| Configuração | só pelas regras | CORS, cookies, cabeçalhos, policies, settings | + o que falha aberto |
| Lógica de negócio | — | dono do recurso, elegibilidade | + cupom e benefício duplos, webhook, preço e desconto, corrida |
| Custo | segundos a 1 min, pouco token | minutos | o maior; pede confirmação antes |

O médio também pede confirmação quando passa de 10 lotes (cerca de 250 arquivos). No `revisar`, o leve não tem a segunda leitura: o achado sai marcado "(não confirmado)".

## Rodar sozinho (ganchos)

Os dois ganchos vêm **desligados**: nada roda sem você pedir.

**No Claude Code, desligado por padrão.** No plugin original do Ichikawa ele vem ligado; aqui ele só roda com a variável `SEGURANCA_GANCHO_CLAUDE=1`, porque cada push de commit novo esperaria a revisão e gastaria cota. Para ligar em todos os projetos, ponha no `~/.claude/settings.json` (num projeto só, no `.claude/settings.json` dele) e reabra a sessão:

```json
{
  "env": { "SEGURANCA_GANCHO_CLAUDE": "1" }
}
```

Ligado: quando o Claude vai rodar `gh pr create` ou `git push` (pela ferramenta Bash ou pela PowerShell), o plugin roda o `/seguranca:revisar leve` antes, com a base padrão. O comando **segue de qualquer jeito**: o gancho só mostra o resultado e, se houver achado alto ou segredo, avisa você e o Claude. Roda uma vez por commit: o segundo push do mesmo commit não repete. O primeiro push de um commit novo espera a revisão, de 20 segundos a 2 minutos.

**No `git push` do terminal, opcional por repositório:**

```
/seguranca:ligar-no-repo      # põe o pre-push neste repositório
/seguranca:desligar-do-repo   # tira
```

- Cada `git push` revisa o commit uma vez. Achado alto pergunta no terminal se segue; sem terminal (push de um agente ou de um app), só avisa e segue.
- `git push --no-verify` pula a revisão.
- Já tem um pre-push seu? O comando não mexe nele e avisa.
- Depois de atualizar o plugin, rode `/seguranca:ligar-no-repo` de novo para atualizar a cópia do gancho.

Se a revisão não rodar (sem base, `claude` fora do PATH, login vencido), o gancho avisa e não guarda nada: tenta de novo no próximo push.

O gancho chama o `claude` do PATH (no Windows, `~/.local/bin/claude.exe`), que tem login próprio, separado do app desktop. O aviso `claude -p saiu com 1` costuma ser esse login vencido: rode `claude` num terminal e entre de novo. O gancho roda o `claude` sem shell; um `SEGURANCA_CLAUDE` terminado em `.mjs` ou `.js` roda pelo node. O que ele guarda fica em `.git/seguranca/`, fora do repositório.

## Ler o resultado

O relatório sai inteiro no chat e fica em `.seguranca/AAAA-MM-DD-<sha>-<revisao|varredura>-<nível>.md`. O modelo completo está em [`formato.md`](formato.md):

- **Cabeçalho:** alvo, veredito e a contagem por criticidade.
- **Achados:** tabela com criticidade, onde, o quê, regra e confiança.
- **Superfície de ataque:** cada rota, se é pública, se confere login e se toca dado pessoal.
- **Segredos:** tipo, onde, se está só no histórico, se ainda funciona. Nunca o valor.
- **Dependências** (só na varredura): pacote, falha, gravidade, versão que corrige.
- **Detalhe de cada achado:** como alguém explora e como corrigir, com o padrão do próprio repositório; no forte, as variantes.
- **Derrubados**, e **Cobertura:** o que foi lido, o que rodou, o que ficou fora, o tempo e de onde parte a próxima varredura.

| Criticidade | Quando |
|---|---|
| 🔴 Crítica | explorável hoje, sem login, com ganho real |
| 🟠 Alta | explorável com login comum, ou segredo exposto |
| 🟡 Média | precisa de uma condição a mais |
| ⚪ Baixa | endurecimento |

A confiança (0 a 10) é outra coluna: gravidade não é certeza. Com 🔴 ou 🟠, o veredito é "corrigir antes do merge" (revisão) ou "corrigir antes do próximo deploy" (varredura).

A pasta `.seguranca/` entra no `.git/info/exclude` da sua cópia: fica fora do git sem mudar o `.gitignore` do projeto. A pasta entra no `.git/info/exclude` da sua cópia: fica fora do git sem mudar o `.gitignore` do projeto. Valor de segredo nunca aparece: só o tipo e onde está.

**Achado alto que você discorda:** escreva o porquê na descrição do PR. Não apague o relatório.

## As regras da casa (o que ele cobra)

O texto que o revisor lê está em [`regras.md`](regras.md).

- Rota que chama outro sistema, move dinheiro ou benefício, ou lê ou grava dado de cliente **exige login conferido no servidor**. No VTEX IO, rota `public: true` sem checar o `VtexIdclientAutCookie` é achado.
- **CPF, e-mail, plano, preço e desconto vêm da sessão ou do perfil**, nunca do que o navegador manda.
- **Quem pode** (assinante ativo, pedido pago, dono da conta) se confere no servidor, nunca só no front.
- **Nenhuma credencial no código**, nem de homologação. Ela vem de settings ou segredo.
- **Erro de outro sistema não vai cru para o navegador.**
- **No front (React, Scriban, Liquid), nada de `appKey`, `appToken` ou URL de API interna.**

## O que ele NÃO pega

- Backend que não está no repositório: a API de um parceiro que não confere o login do lado dela.
- Configuração da plataforma (permissões no admin, CORS, firewall).
- Dependência vulnerável: para isso, use o Dependabot ou o `osv-scanner`.
- Garantia: ele reduz o risco, não substitui revisão de quem conhece a regra de negócio.

## Achou chave no histórico?

Tirar do código não basta: quem tem acesso ao repositório lê o histórico. **Troque a credencial** no sistema de origem e avise quem cuida da integração.

## Manter o plugin

- No Windows, os testes que precisam do gitleaks pulam ou deixam de conferir o segredo quando ele não está instalado (como os das regras pulam sem o Semgrep), e o PATH "só com git e node" usa as pastas dos dois no lugar do symlink, que pede administrador.
- Testes da parte sem modelo (preparo, ferramentas, regras da casa, mapa da superfície, alvo e lotes do varrer, ganchos com um `claude` falso, pre-push num remoto local, e o `varrer-loja` contra uma loja falsa num servidor local que registra os métodos recebidos): `node --test plugins/seguranca/scripts/tests/*.test.mjs`. As regras pulam sem Semgrep.
- As regras da casa sem modelo estão em [`regras/casa.yaml`](regras/casa.yaml); a rota pública sem sessão sai do mapa (`scripts/superficie.mjs`).
- O gitleaks roda com a configuração do plugin ([`regras/gitleaks.toml`](regras/gitleaks.toml): as regras padrão mais credencial em constante) e com `--ignore-gitleaks-allow`. O `.gitleaks.toml` e os comentários `gitleaks:allow` do repositório analisado não escondem segredo da revisão.
- Nos ganchos, o `claude -p` sem ninguém olhando só pode rodar o `preparar.mjs` do plugin, não qualquer `node`. O pre-push e a marca do `varrer` ficam no diretório comum do git: valem para todas as worktrees.
- **Teste de regressão (com modelo, antes de mudar prompt ou regra):** monte o repositório sintético do caso que originou o plugin e rode a revisão nele. Tem de achar a rota sem sessão (`CASA-1`) e o plano vindo do corpo (`CASA-2`).

  ```bash
  node plugins/seguranca/scripts/tests/fixture.mjs /tmp/fixture-seguranca
  cd /tmp/fixture-seguranca
  claude -p "/seguranca:revisar HEAD~1" --plugin-dir <matheus-plugins>/plugins/seguranca \
    --allowedTools "Bash(node:*)" Write Read Agent Grep Glob
  ```
  Quem tem acesso ao repositório do caso real roda o mesmo sobre o commit que criou a rota, com a base no pai dele.
