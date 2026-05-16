---
name: roomix-product-context
description: Mantem agentes alinhados ao dominio Roomix de hotelaria e propriedades.
---

# roomix-product-context

## Quando usar
- Qualquer tarefa que toque produto, dominio ou UX da Roomix.

## Regras obrigatorias
- Tratar Roomix como SaaS multi-tenant de hotelaria.
- Entidades comuns: conta, propriedade, usuario, reserva, hospede, quarto/unidade, tarifa, disponibilidade, FNRH, integracao, automacao.
- Nao inventar regra de negocio sem verificar codigo/docs.

## Checklist
- [ ] Entidades existentes conferidas.
- [ ] Linguagem simples para operadores hoteleiros.
- [ ] Read-only vs escrita claro.

## Exemplos Roomix
- "Pendencia" deve virar acao operacional clara.
- "Saude da configuracao" considera quartos, tarifas, disponibilidade e check-in.

