# Formato do relatório

O mesmo para `/seguranca:revisar` e `/seguranca:varrer`, no chat e no arquivo. Seções sem conteúdo saem com "nenhum" (não somem), menos "Derrubados" e "Detalhe", que somem vazias.

## Criticidade

| Marca | Nível | Quando |
|---|---|---|
| 🔴 | Crítica | explorável hoje, sem login, com ganho real (dinheiro, benefício, dado de outro cliente, conta) |
| 🟠 | Alta | explorável com login comum, ou segredo exposto no código ou no histórico |
| 🟡 | Média | precisa de uma condição a mais (outro erro, configuração, acesso interno) |
| ⚪ | Baixa | endurecimento: não explora sozinho, mas tira uma barreira |

Confiança (0–10) é outra coluna: gravidade não é certeza.

## Veredito

- **Revisar:** "corrigir antes do merge" quando houver 🔴 ou 🟠 confirmado pelo verificador (médio e forte), ou com confiança ≥ 8 no leve, ou segredo no diff. Senão, "pode seguir".
- **Varrer:** "corrigir antes do próximo deploy" nas mesmas condições (segredo em qualquer lugar, inclusive só no histórico). Senão, "sem urgência".

## Modelo

```markdown
# Segurança · <repositório: nome do remoto origin, senão a pasta> · <revisão|varredura> <nível> · <AAAA-MM-DD>

**Alvo:** <diff de <sha> contra <base> | repositório inteiro em <sha> | desde <sha> (<n> commits)> · <n> arquivos
**Veredito:** <corrigir antes do merge | corrigir antes do próximo deploy | pode seguir | sem urgência>
🔴 <n> críticos · 🟠 <n> altos · 🟡 <n> médios · ⚪ <n> baixos · <n> derrubados

## Achados

Do mais grave ao mais leve, numerados nessa ordem: A1 é o mais grave.

| # | Criticidade | Onde | O que | Regra | Confiança |
|---|---|---|---|---|---|
| A1 | 🔴 Crítica | `arquivo:linha` | <uma linha> | CASA-1 | 9 |

## Superfície de ataque
<!-- só no varrer; no revisar, só as entradas que o diff toca -->

| Rota | Métodos | Pública? | Checa sessão? | Dado pessoal? | Achados |
|---|---|---|---|---|---|
| `/_v/api/...` | POST | sim | **não** | CPF, e-mail | A1 |

"Checa sessão?" vem do mapa sem modelo e é conferido pela IA; diga "não conferido" quando a IA não leu a rota.

## Segredos

| Tipo | Onde | Só no histórico? | Ainda funciona? |
|---|---|---|---|
| generic-api-key | `arquivo:linha` (commit `abc1234`) | não | não verificado |

Nunca o valor. Com segredo: "Troque a credencial no sistema de origem; tirar do código não basta."

## Dependências
<!-- só no varrer -->

| Pacote | Versão | Falha | Gravidade | Corrige em |
|---|---|---|---|---|

## Detalhe dos achados

### A1 · 🔴 <título>
- **Onde:** `arquivo:linha` (e os outros pontos da mesma causa)
- **Regra:** CASA-n ou categoria
- **Como alguém explora:** quem chama o quê, com que dado, e o que ganha
- **Como corrigir:** o passo concreto, citando o padrão que o próprio repositório já usa
- **Variantes:** <só no forte: outros lugares com a mesma causa>

## Derrubados na segunda leitura

| # | O que parecia | Por que não é |
|---|---|---|

## Cobertura

- **Olhado:** <arquivos e áreas lidas pela IA; nº de lotes e de agentes>
- **Sem modelo:** gitleaks <rodou|pulou>, TruffleHog <…>, regras da casa <…>, osv-scanner <…>
- **Fora:** backend de parceiro que não está no repositório; configuração da plataforma (admin, CORS de borda, firewall); <stack não reconhecida, se for o caso>
- **Tempo:** <min:s>
- **Próxima** (só na varredura): `/seguranca:varrer <nível> --desde ultima` parte de `<sha>`
