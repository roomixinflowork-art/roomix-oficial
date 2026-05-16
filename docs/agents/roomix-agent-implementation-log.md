# Roomix Agent — Implementation Log

Ultima atualizacao: 2026-05-15

Status: camada Roomix Agent consolidada em modo read-only, com escrita controlada apenas para logs, auditoria, feedback e recomendacoes internas.

## 1. Visao geral

A camada Roomix Agent e o conjunto de interfaces, orquestracao backend, agentes internos, tools read-only e diagnosticos operacionais que ajudam o time Roomix a entender propriedades, riscos, configuracoes e proximos passos sem alterar dados de producao.

| Componente | Papel atual | Estado |
| --- | --- | --- |
| Agent Widget | Chat flutuante dentro do sistema, envia contexto da tela para `/api/agent/chat` e renderiza respostas em blocos curtos. | Implementado |
| Agent Orchestrator | Valida usuario, escolhe agente, aplica matriz de permissoes, executa tools read-only, sanitiza contexto e registra logs. | Implementado |
| Agent Center | Area interna para `SUPER_ADMIN_ROOMIX` acompanhar saude operacional, seguranca, runs, recomendacoes, cobertura e provider LLM. | Implementado |
| Property Ops Analyst | Agente de diagnostico operacional de propriedades. | Implementado |
| Security Auditor | Agente interno para auditoria de seguranca, isolamento multi-tenant e dados sensiveis. | Implementado |
| Module Coverage | Matriz de cobertura dos agentes por modulo real da Roomix. | Implementado |
| Recommendations | Persistencia interna de recomendacoes geradas por agentes/tools, com status controlado. | Implementado |
| Security Gate | Script de CI/local para detectar regressao de auth, tenant guard, tools e secrets. | Implementado |
| Tools read-only | Funcoes server-side que leem dados reais autorizados e retornam diagnosticos seguros. | Implementado por modulo |

## 2. Arquitetura atual

Fluxo principal:

```text
Frontend Widget / Agent Center
→ /api/agent/chat
→ Agent Orchestrator
→ Agent Registry
→ Tools read-only
→ Repositories/stores
→ Logs/auditoria/recomendacoes
```

| Camada | Responsabilidade |
| --- | --- |
| Frontend Widget | Captura mensagem, route, contexto selecionado e exibe resposta estruturada, suggested prompts e action suggestions sem executar escrita. |
| Agent Center | Consome endpoints internos `/api/agents/center/*` e endpoints de recomendacoes para diagnosticos administrativos. |
| `/api/agent/chat` | Entrada principal do widget; valida schema, autenticacao, contexto e forca `readOnly: true`. |
| Agent Orchestrator | Seleciona agente, monta contexto minimo, filtra tools permitidas, executa tools e chama provider LLM ou fallback deterministico. |
| Agent Registry | Define agentes, roles permitidas, matriz de permissoes e tools por agente. |
| Tools read-only | Executam diagnosticos por propriedade ou auditoria interna com guard de acesso. |
| Repositories/stores | Leem dados reais de propriedades, reservas, tarifas, usuarios, booking engine, pagamentos, inventario e outros modulos. |
| Logs/auditoria | Registram conversas, mensagens, runs, tool calls, auditoria e eventos internos seguros. |
| Recommendations | Armazena recomendacoes internas deduplicadas, com status `open`, `in_review`, `resolved` ou `dismissed`. |

## 3. Seguranca e regras globais

Checklist global:

- [x] Tudo permanece read-only por padrao.
- [x] Agent Center e endpoints internos globais exigem `SUPER_ADMIN_ROOMIX`.
- [x] `propertyId`, `accountId`, `reservationId`, dados de hospede, pagamento, usuario e integracao nunca devem ser confiados do frontend.
- [x] Acesso a propriedade passa por guard backend, como `assertUserPropertyAccess` ou equivalente.
- [x] Tools de agente sao registradas em matriz de permissoes.
- [x] `roomix_client_assistant` nao pode usar tools internas/admin.
- [x] Contexto enviado ao LLM e minimo, agregado e sanitizado.
- [x] Secrets, tokens, cookies, senhas, hashes, credenciais de gateway e payloads brutos nao devem ir para frontend, logs ou LLM.
- [x] Security Gate deve passar antes de considerar pronta qualquer mudanca em rota/API/tool/repository sensivel.
- [x] Acoes destrutivas, criticas ou de escrita real exigem aprovacao humana e ainda nao foram implementadas.
- [x] Erros para frontend devem ser seguros, sem stack trace sensivel.

## 4. Skills instaladas no Codex

Skills obrigatorias para evoluir a camada Roomix Agent:

- `using-agent-skills`
- `spec-driven-development`
- `planning-and-task-breakdown`
- `incremental-implementation`
- `test-driven-development`
- `api-and-interface-design`
- `security-and-hardening`
- `context-engineering`
- `source-driven-development`
- `doubt-driven-development`
- `frontend-ui-engineering`
- `browser-testing-with-devtools`
- `debugging-and-error-recovery`
- `code-review-and-quality`
- `performance-optimization`
- `ci-cd-and-automation`
- `documentation-and-adrs`
- `shipping-and-launch`
- `git-workflow-and-versioning`

Workflow obrigatorio para novas entregas:

```text
/spec → /plan → /build → /test → /review → /ship
```

## 5. Modulos ja implementados

| Modulo | Tool principal | Status de cobertura | Read-only? | Agent Center? | Module Coverage? | Smoke? | Limitacoes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Agent Widget | `/api/agent/chat` | Good | Sim | N/A | Sim, indireto | `agent-widget-ux-smoke` | Renderiza propostas e prompts, mas nao executa acoes reais. |
| Agent Orchestrator | `executeAgentTool` / orquestracao | Good | Sim | Indireto | Sim | `agent-orchestrator-smoke` | Pode operar em fallback deterministico quando nao ha LLM configurado. |
| Agent Center | `/api/agents/center/*` | Good | Sim | Sim | Sim | `agent-center-smoke` | Somente `SUPER_ADMIN_ROOMIX`; nao executa automacoes. |
| Security Auditor | `getTenantIsolationReport` | Good | Sim | Sim | Sim | `agent-security-smoke` | Auditoria conservadora; alguns pontos podem ser inconclusivos sem teste dedicado. |
| Security Gate | `scripts/agent-security-gate.ts` | Good | Sim | Card/status | Sim | `agent:security:gate`, `agent:security:gate:self-test` | Analise heuristica; allowlist deve ser pequena e justificada. |
| Recommendations | `agent_recommendations` / repository | Good | Escrita controlada interna | Sim | Sim | `agent-recommendations-smoke` | Recomendacoes sao internas; nao enviam mensagens nem criam tarefas externas. |
| Module Coverage | `getModuleCoverageReport` | Good | Sim | Sim | Sim | `agent-module-coverage-smoke` | Matriz depende de evidencias de codigo, tools e smokes. |
| `users_permissions` | `getPropertyUsersPermissionsHealth` | Good | Sim | Sim | Sim | `agent-users-permissions-smoke` | E-mails mascarados; sem edicao de usuarios/permissoes. |
| `booking_engine/readiness` | `getBookingEngineReadinessHealth` | Good | Sim | Sim | Sim | `agent-booking-engine-smoke` | Nao mede funil publico real nem publica alteracoes. |
| `availability/reservation_calendar` | `getAvailabilityCoverageHealth` | Good | Sim | Sim | Sim | `agent-availability-smoke` | Disponibilidade e inferida por inventario, reservas, tarifas e sinais existentes. |
| `rooms_units/housekeeping` | `getRoomInventoryHealth` | Good | Sim | Sim | Sim | `agent-room-inventory-smoke` | Profundidade de housekeeping depende dos campos existentes no modelo. |
| `payments/financial_health/direct_booking_checkout` | `getPaymentsFinancialHealth` | Good | Sim | Sim | Sim | `agent-payments-financial-smoke` | Nao faz conciliacao financeira profunda, webhook health completo ou cobranca real. |
| Rate coverage | `getRateCoverageHealth` | Good | Sim | Sim, via saude da propriedade | Sim | `agent-rate-coverage-smoke` | Analisa cobertura e lacunas, nao estrategia tarifaria completa. |
| Property Ops Analyst | Composicao de tools operacionais | Good | Sim | Sim, via analises | Sim | Smokes por modulo + `agent-orchestrator-smoke` | Diagnostico e recomendacao; sem mutacoes. |

## 6. Tools existentes

| Tool | Para que serve | Observacoes de seguranca |
| --- | --- | --- |
| `getPropertyOverview` | Resume identificacao, status, conta, reservas, configuracoes e sinais principais da propriedade. | Filtra por propriedade autorizada e retorna dados agregados/seguros. |
| `getPropertyUsageScore` | Calcula score operacional com setup, uso e riscos. | Nao penaliza cegamente modulos indisponiveis. |
| `getPropertyConfigurationHealth` | Analisa saude de configuracao por area: perfil, quartos, tarifas, disponibilidade, usuarios, FNRH, pagamentos e outros sinais. | Retorna evidencias e recomendacoes sem payload bruto. |
| `getReservationsHealth` | Analisa reservas recentes/futuras, chegadas, saidas, status, inconsistencias e riscos operacionais. | Dados pessoais de hospedes sao reduzidos ou mascarados. |
| `getFNRHComplianceStatus` | Avalia disponibilidade/status de check-in digital e FNRH quando o projeto possui estrutura. | Se nao houver estrutura suficiente, retorna pendente/indisponivel sem inventar integracao. |
| `getTenantIsolationReport` | Audita rotas, tools, queries, guardas e riscos de IDOR/tenant isolation. | Apenas `SUPER_ADMIN_ROOMIX`. Nao deve expor secrets ou codigo bruto sensivel. |
| `createFollowUpRecommendation` | Gera e pode persistir recomendacao interna para CS/time Roomix. | Nao envia mensagem real. Deduplica recomendacoes abertas. |
| `getRateCoverageHealth` | Analisa cobertura de tarifas nos proximos 30/60/90 dias, lacunas e impactos. | Diferencia tarifa existente de cobertura completa. |
| `getPropertyUsersPermissionsHealth` | Analisa usuarios, roles, acessos, responsaveis operacionais e riscos de permissao. | E-mails mascarados; usuarios comuns recebem somente agregado permitido ou bloqueio. |
| `getBookingEngineReadinessHealth` | Avalia prontidao da Booking Engine/Roomix Direct para venda direta. | Nao publica, nao ativa e nao altera configuracao. |
| `getAvailabilityCoverageHealth` | Analisa disponibilidade/calendario, datas vendaveis, sold out, conflitos e impacto de tarifas. | Nao cria reserva, nao altera disponibilidade e nao retorna PII completa. |
| `getRoomInventoryHealth` | Analisa inventario fisico, room types, housekeeping, manutencao e riscos de atribuicao. | Nao altera quartos, room types, limpeza, manutencao ou reservas. |
| `getPaymentsFinancialHealth` | Analisa pagamentos, checkout direto, metodos, gateways, politicas e sinais financeiros de reservas. | Nunca retorna credenciais, tokens, chaves, dados bancarios completos, cartao ou payload bruto de gateway. |

## 7. Agent Center

Secoes atuais do Agent Center:

- Saude operacional.
- Seguranca.
- Recomendacoes.
- Execucoes/runs dos agentes.
- Module Coverage.
- Security Gate.
- Provider LLM.
- Usuarios e permissoes.
- Booking Engine.
- Disponibilidade e calendario.
- Inventario e housekeeping.
- Pagamentos e checkout.

Recursos atuais:

- Listagem de propriedades com score operacional, nivel, riscos e proximo passo.
- Detalhe de propriedade em painel/modal com diagnosticos por area.
- Botao de analise read-only da propriedade.
- Botao de auditoria de seguranca read-only para `SUPER_ADMIN_ROOMIX`.
- Historico de agent runs com tools chamadas e erro seguro.
- Recomendacoes persistidas com filtros, detalhe, copia de mensagem sugerida e mudanca de status interna.
- Card do Security Gate com status do relatorio local quando disponivel.
- Card/status de provider LLM com metadata segura.

## 8. Provider LLM

Variavel principal:

```bash
ROOMIX_AGENT_LLM_PROVIDER=openai|anthropic|gemini|minimax|mock
```

OpenAI:

```bash
OPENAI_API_KEY=
OPENAI_MODEL=
ROOMIX_OPENAI_API_KEY=
ROOMIX_OPENAI_MODEL=
```

Anthropic/Claude:

```bash
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=
ROOMIX_ANTHROPIC_API_KEY=
ROOMIX_ANTHROPIC_MODEL=
```

Gemini:

```bash
GEMINI_API_KEY=
GEMINI_MODEL=
ROOMIX_GEMINI_API_KEY=
ROOMIX_GEMINI_MODEL=
```

Minimax:

```bash
MINIMAX_API_KEY=
MINIMAX_MODEL=
ROOMIX_MINIMAX_API_KEY=
ROOMIX_MINIMAX_MODEL=
```

Regras:

- Sem chave configurada, o sistema cai em fallback deterministico/mock seguro.
- Chaves nunca sao expostas ao frontend.
- Frontend e Agent Center podem mostrar apenas metadata segura: provider ativo, modelo ativo e status `configured`, `fallback` ou `missing_key`.
- Mesmo em fallback, as tools continuam lendo dados reais autorizados; a limitacao fica na geracao/interpretação avancada por LLM.

## 9. Smokes e validacoes

Comandos principais:

```bash
npm run lint
npm run build:app
npm run agent:security:gate
npm run agent:security:gate:self-test
```

Scripts de validacao da camada Agent:

| Script | Cobertura principal |
| --- | --- |
| `scripts/agent-orchestrator-smoke.ts` | Chat, roteamento, read-only, contexto e tool calls. |
| `scripts/agent-security-smoke.ts` | Security Auditor, admin-only tools, contexto manipulado, erros seguros e logs sem secrets. |
| `scripts/agent-center-smoke.ts` | Endpoints e payloads do Agent Center. |
| `scripts/agent-recommendations-smoke.ts` | Recomendacoes persistidas, deduplicacao, status e acesso superadmin. |
| `scripts/agent-widget-ux-smoke.ts` | Widget, suggested prompts, action suggestions e provider metadata. |
| `scripts/agent-rate-coverage-smoke.ts` | Cobertura de tarifas e lacunas. |
| `scripts/agent-module-coverage-smoke.ts` | Endpoint/matriz de cobertura e relatorio JSON local. |
| `scripts/agent-users-permissions-smoke.ts` | Usuarios/permissoes, access guard, sanitizacao e Agent Center. |
| `scripts/agent-booking-engine-smoke.ts` | Booking Engine readiness, lacunas e recomendacoes. |
| `scripts/agent-availability-smoke.ts` | Disponibilidade/calendario, impacto de tarifas e Booking Engine. |
| `scripts/agent-room-inventory-smoke.ts` | Inventario/housekeeping, disponibilidade, Booking Engine e recomendacoes. |
| `scripts/agent-payments-financial-smoke.ts` | Pagamentos, checkout direto, sanitizacao e Booking Engine. |
| `scripts/agent-security-gate.ts` | Security Gate local/CI. |

No ambiente local atual, smokes que usam `node:sqlite` devem rodar com Node v24:

```powershell
$node = "C:\Users\ADM\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
& $node node_modules\tsx\dist\cli.mjs scripts\agent-orchestrator-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-security-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-center-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-recommendations-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-widget-ux-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-rate-coverage-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-module-coverage-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-users-permissions-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-booking-engine-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-availability-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-room-inventory-smoke.ts
& $node node_modules\tsx\dist\cli.mjs scripts\agent-payments-financial-smoke.ts
```

Observacao: `package.json` ja possui scripts individuais para a maioria dos smokes; `agent-payments-financial-smoke.ts` tambem deve ser mantido na rotina manual/CI quando a cobertura financeira estiver no escopo.

## 10. Roadmap recomendado

### Trilha A — Operacao da propriedade

1. `messages_automations`
2. Channel manager health profundo
3. Documents/invoices
4. Commercial requests
5. Action proposals com aprovacao humana

### Trilha B — Negocio Roomix SaaS

1. `plans_billing`
2. Limites por plano
3. Feature gating
4. Upgrade/downgrade
5. Assinatura/cobranca Roomix

### Trilha C — Financeiro avancado

1. Payment reconciliation
2. Webhook health
3. Falhas de pagamento
4. Conciliacao por reserva
5. Relatorios financeiros

## 11. Proximo modulo decidido

Proximo modulo operacional recomendado: `messages_automations`.

Motivo: depois de inventario, disponibilidade, tarifas, Booking Engine e pagamento, a proxima camada natural e comunicacao automatizada com hospede/proprietario: confirmacao, pre-check-in, lembretes, mensagens operacionais e pos-estadia.

Escopo esperado para a proxima etapa:

- Mapear templates, regras, eventos, outbox e falhas.
- Criar tool read-only `getMessagingAutomationHealth(propertyId)` ou equivalente.
- Integrar Property Ops Analyst, Agent Center, Recommendations e Module Coverage.
- Manter envio real e automacoes externas fora do escopo ate existir aprovacao humana.

## 12. Limitacoes atuais

- LLM local opera em fallback deterministico/mock se nao houver API key configurada.
- Nenhuma acao real de produto e executada ainda.
- Recomendacoes sao internas e nao enviam mensagens reais.
- Conciliacao financeira profunda ainda nao existe.
- Billing SaaS/planos/assinatura Roomix ainda precisa de cobertura dedicada.
- Automacoes/mensagens ainda precisam de tool dedicada.
- Channel manager health profundo ainda precisa de leitura dedicada alem dos sinais atuais.
- Action proposals existem como conceito/interface, mas fluxo de aprovacao humana e execucao ainda nao foi implementado.
- Algumas leituras dependem da profundidade real dos stores/tabelas existentes; quando o modelo nao suporta um sinal, a tool deve retornar `unavailable` ou `missingData`.

## 13. Como atualizar este documento

Toda nova entrega `/ship` da camada Roomix Agent deve atualizar este arquivo com:

- [ ] Modulo entregue.
- [ ] Arquivos principais criados/alterados.
- [ ] Tool criada ou modificada.
- [ ] Integracoes feitas no Orchestrator, Agent Center, Module Coverage e Recommendations.
- [ ] Regras de permissao e sanitizacao aplicadas.
- [ ] Smokes/testes rodados.
- [ ] Limitacoes conhecidas.
- [ ] Proximo passo recomendado.

Regra de qualidade: nao marcar cobertura como `complete` sem evidencia de tool dedicada, dados reais, guard multi-tenant, sanitizacao e smoke cobrindo acesso permitido e negado.
