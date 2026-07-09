# Plano - FNRH Digital / Conformidade Gov Fase 1

## Fontes Existentes

- UI: `src/App.tsx`, componente `PropertySetup`, aba `compliance`.
- Cliente HTTP: `src/services/fnrhService.ts`.
- Backend: `server/fnrh/fnrhRepository.ts` e exports em `server/fnrh/fnrhService.ts`.
- Rotas: `server.ts`, `/api/properties/:propertyId/fnrh/*`.
- Banco: `fnrh_property_settings`, `fnrh_reservation_status`, `fnrh_submission_logs`.
- Smoke: `scripts/fnrh-smoke.ts`.
- Documentacao: `docs/FNRH_DIGITAL.md`.

## Caminho Seguro

1. Reusar a tabela `fnrh_property_settings`.
2. Adicionar somente colunas necessarias para Fase 1.
3. Migrar valor legado `sandbox` para `homologation`.
4. Manter `production` aceito no schema, mas bloqueado no service.
5. Manter chamadas externas desativadas; teste segue dry-run.
6. Evoluir a aba existente sem nova rota visual.
7. Ampliar smoke FNRH para novos campos, bloqueio de producao, bloqueio de envio automatico e redacao de segredos.

## Riscos E Controles

- Risco: deploy Vercel sem migration aplicada.
  Controle: validar migration local e aplicar migration pelo caminho autorizado antes de publicar codigo schema-dependent.
- Risco: UI habilitar envio automatico sem requisitos.
  Controle: desabilitar no frontend e validar no backend.
- Risco: vazamento de CPF/API key.
  Controle: manter criptografia, mascaramento e smoke de ausencia dos valores crus.
- Risco: modulo paralelo.
  Controle: alterar somente `server/fnrh`, `src/services/fnrhService.ts`, `src/App.tsx` e docs/specs.

## Validacao

- `npm run fnrh:test`
- `npm run lint`
- `npm run build`
- `npm run build:server`
- `npm run agent:security:gate`
- Health check de producao somente depois de migration/deploy prontos.

