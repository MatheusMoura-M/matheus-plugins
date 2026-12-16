# Regras da casa

O que o revisor cobra além das categorias gerais. Cada regra violada é achado, com o código da regra.

- **CASA-1 · Rota que importa exige sessão.** Rota `public: true` no `service.json` (VTEX IO), API route ou endpoint que chama terceiro, move dinheiro ou benefício, ou lê ou grava dado de cliente exige sessão conferida no servidor: `VtexIdclientAutCookie` validado (`getShopperIdentity`, `vtexId`, `getAuthenticatedUser`) ou o equivalente da plataforma. Procure no repositório o padrão de login que ele já usa e cite-o na correção.
- **CASA-2 · Identidade e preço vêm do servidor.** Dado pessoal (CPF, e-mail, telefone), plano, preço, desconto e identificador de conta saem do perfil ou da sessão no servidor, nunca do corpo, da query ou do header da requisição.
- **CASA-3 · Dono e elegibilidade no servidor.** Quem pode (assinante ativo, pedido pago, dono da conta ou do recurso) se confere no servidor, não no front.
- **CASA-4 · Credencial nunca no código.** Nem como default, nem de homologação. Vem de settings ou segredo, e a falta de credencial dá 500.
- **CASA-5 · Erro de terceiro não vai cru ao navegador.** Nada de repassar `error.response.data`, stack ou mensagem do parceiro.
- **CASA-6 · Front sem chave nem URL interna.** Em React, Scriban ou Liquid, nenhuma URL de API interna ou admin e nenhuma `appKey`/`appToken`.
