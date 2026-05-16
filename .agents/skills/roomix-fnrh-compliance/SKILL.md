---
name: roomix-fnrh-compliance
description: Guia analises de check-in digital e conformidade FNRH.
---

# roomix-fnrh-compliance

## Quando usar
- Check-in digital, FNRH, Cadastur, documento de hospede ou envio compliance.

## Regras obrigatorias
- Nunca expor CPF/documentos brutos.
- Tratar integracao ausente como nao configurada, sem inventar orgao ou status.
- Separar configuracao, fila, envio e erros.

## Checklist
- [ ] Settings FNRH lidas por propertyId autorizado.
- [ ] Dados pessoais mascarados.
- [ ] Status e pendencias claros.
- [ ] Sem acao automatica de envio.

## Exemplos Roomix
- "FNRH esta ok?" deve retornar habilitado, ambiente, Cadastur, status recentes e pendencias.
- Sem estrutura: retornar "nao configurado / estrutura pendente".

