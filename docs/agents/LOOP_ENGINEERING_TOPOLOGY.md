# Roomix — Loop Engineering Topology

## Operational loops

Operational loops rodam no SaaS como jobs bounded acionados pela Vercel Cron:

```text
Vercel Cron
  -> POST /api/internal/cron/agent-loops-run
  -> auth por CRON_SECRET ou ROOMIX_INTERNAL_JOB_SECRET
  -> runDueLoops()
  -> claim atomico em agent_loop_definitions
  -> executor read-only
  -> agent_loop_runs + update de state/budget/retry/lock
```

Estado e historico ficam no banco, nao em memoria da Function. Um restart apenas
libera nova invocacao para re-claim de linhas due/stale.

## Modos suportados

| Modo | Status | Politica |
|---|---|---|
| `DISABLED` | permitido | sem execucao |
| `MANUAL` | permitido | run-now superadmin |
| `SCHEDULED_REPORT` | permitido | cron bounded |
| `SCHEDULED_INTERNAL_RECOMMENDATIONS` | permitido | cron bounded, sem external write |
| `ENGINEERING_REPORT` | permitido como relatorio | read-only; correlacao local + sinais acessiveis |
| `ENGINEERING_DRAFT_PR` | bloqueado | sem criacao autonoma de branch/PR |

## Engenharia via GitHub

O loop `ENGINEERING_REPORT` pode persistir relatorios tecnicos, mas nao cria PR
automaticamente. Para usar CI/CD como fonte real, o caminho seguro e GitHub
Actions com `workflow_dispatch`, `schedule` e/ou `repository_dispatch`, chamando
um endpoint interno autenticado no SaaS para registrar o relatorio. Qualquer PR,
merge ou deploy continua fora do executor autonomo.

## Guardrails

- Tool Gateway bloqueia `external_write`.
- Superadmin controla pausa, kill switch, frequencia, budget e max attempts.
- Resultados persistidos nunca incluem segredo ou PII bruta.
- Ausencia de NVIDIA nao bloqueia loops seguros; LLM real vive no Roomix Agents.
