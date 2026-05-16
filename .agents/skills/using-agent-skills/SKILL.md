---
name: using-agent-skills
description: Escolhe e combina skills de engenharia antes de iniciar trabalho no Roomix.
---

# using-agent-skills

## Quando usar
- No inicio de uma tarefa de codigo.
- Quando a tarefa envolve seguranca, UI, API, regras de negocio ou arquitetura.

## Regras obrigatorias
- Leia o codigo existente antes de propor mudancas.
- Ative a menor combinacao de skills que cobre o risco real.
- Em Roomix, sempre considere multi-tenant, autorizacao e dados sensiveis.

## Checklist
- [ ] Identifique tipo de tarefa: spec, plano, build, teste, review ou documentacao.
- [ ] Inclua skills Roomix quando houver propriedade, reserva, hospede, pagamento ou integracao.
- [ ] Defina evidencia de verificacao antes de encerrar.

## Exemplos Roomix
- Novo endpoint de reservas: use api-and-interface-design, security-and-hardening e roomix-multitenant-security.
- Novo widget visual: use frontend-ui-engineering e roomix-agent-ui.

