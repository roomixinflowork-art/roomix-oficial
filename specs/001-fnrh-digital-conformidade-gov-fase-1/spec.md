# FNRH Digital / Conformidade Gov - Fase 1

## Objetivo

Transformar a aba existente de FNRH Digital na configuracao da propriedade em uma configuracao operacional clara, segura e verificavel, sem criar modulo paralelo e sem ativar integracao oficial falsa.

## Escopo Da Fase 1

- Evoluir a aba existente `Compliance / FNRH Digital` no Roomix SaaS.
- Persistir configuracao FNRH por propriedade usando a tabela existente `fnrh_property_settings`.
- Usar API version interna `v2` e `api_doc_version` configuravel.
- Substituir ambiente operacional por `disabled`, `manual_assisted`, `homologation` e `production`, mantendo producao bloqueada nesta fase.
- Adicionar modo de operacao: `checklist_only`, `precheckin_roomix`, `automatic_integration`, `manual_fallback`.
- Exibir card de status, checklist visual, progresso e acoes humanas explicitas.
- Bloquear envio automatico sem configuracao minima.
- Manter monitor, logs sanitizados e dry-run ja existentes.

## Fora De Escopo

- Chamada real para API oficial FNRH.
- Endpoint oficial FNRH definitivo.
- Link/QR Code Roomix ou Gov.
- Formulario publico de pre-check-in.
- Fila real de envio automatico em producao.
- Redesign geral do SaaS ou alteracao no Item 10 de tema.

## Dados Sensiveis

- CPF do responsavel permanece criptografado e retorna apenas mascarado.
- Token/chave API permanece criptografado e nunca retorna ao frontend.
- Identificador de usuario API nao deve ser logado como segredo.
- Logs continuam com payload sanitizado e sem documento completo, CPF, token, cookie, authorization ou payload oficial bruto.
- Nenhum dado FNRH pode atravessar tenant/propriedade sem autorizacao backend.

## Requisitos Funcionais

- RF-001: API version padrao deve ser `v2`.
- RF-002: `api_doc_version` deve existir e ser configuravel, com default `2.3`.
- RF-003: Ambientes exibidos devem ser Desativado, Manual / Assistido, Homologacao e Producao.
- RF-004: Producao deve continuar bloqueada ate liberacao futura explicita.
- RF-005: Modo de operacao deve ser persistido por propriedade.
- RF-006: Card lateral deve mostrar modo, Cadastur, responsavel, credenciais, envio automatico, ultimo teste, ultimo envio aceito e pendencias criticas.
- RF-007: Checklist deve mostrar progresso, status de cada item e acao humana.
- RF-008: Habilitar envio automatico deve falhar no backend se ambiente, modo, Cadastur, responsavel, CPF ou API key estiverem incompletos.
- RF-009: Teste de configuracao deve continuar dry-run e registrar log sanitizado.
- RF-010: Mensagens genericas de acao humana devem ser substituidas por acao, responsavel e bloqueio claros.

## Criterios De Aceite

- CA-001: Cliente entende se a propriedade esta nao configurada, bloqueada, pronta para homologacao ou operando em modo manual.
- CA-002: Suporte Roomix consegue identificar quem deve agir e qual dado falta.
- CA-003: Envio automatico nao pode ser ativado sem requisitos minimos.
- CA-004: CPF e API key nao aparecem completos em GET, PATCH, monitor, logs ou modal.
- CA-005: Monitor e logs continuam property-scoped.
- CA-006: `npm run fnrh:test`, `npm run lint`, `npm run build`, `npm run build:server` e `npm run agent:security:gate` passam antes de merge/deploy.

