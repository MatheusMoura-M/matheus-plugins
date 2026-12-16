---
description: Liga o pre-push do git neste repositório — cada git push roda a revisão de segurança uma vez por sha; achado alto pergunta se segue; git push --no-verify pula.
---

Rode `node "${CLAUDE_PLUGIN_ROOT}/scripts/sozinho.mjs" --ligar` na raiz deste repositório e mostre a saída ao dev. Se ele disser que já existe um pre-push de outra origem, não mexa nele: explique que o dev precisa juntar os dois à mão ou usar só o gancho do Claude Code. Diga também que, depois de atualizar o plugin, rodar este comando de novo atualiza a cópia do gancho.
