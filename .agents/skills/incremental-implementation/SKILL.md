---
name: incremental-implementation
description: Implementa mudancas em fatias verticais pequenas e reversiveis.
---

# incremental-implementation

## Quando usar
- Qualquer mudanca que toque mais de um arquivo.
- Entregas que precisam preservar producao.

## Regras obrigatorias
- Uma fatia deve compilar e ser verificavel.
- Use defaults seguros e feature flags quando houver risco.
- Nao implemente escrita automatica sem aprovacao humana.

## Checklist
- [ ] Mudanca pequena.
- [ ] Contrato preservado.
- [ ] Erros tratados.
- [ ] Teste ou smoke rodado.

## Exemplos Roomix
- Comece agente como read-only antes de tools de escrita.
- Exponha endpoint novo com fallback seguro antes de plugar LLM real.

