# Análise de Consistência — Billing & Payments Core Foundation

> FASE 6 do Spec Kit. Valida o alinhamento entre
> [Constituição](../../.specify/memory/constitution.md) ·
> [audit](./audit.md) · [spec](./spec.md) · [plan](./plan.md) · [tasks](./tasks.md).
> Esta etapa é **documental** — nenhuma implementação foi feita.

## 1. Verificações obrigatórias

| Verificação | Veredito | Evidência |
|---|---|---|
| Consistência Constituição ↔ Spec ↔ Plano ↔ Tarefas | ✅ | Hierarquia declarada em cada doc; regras da spec derivam dos Artigos I–VI |
| **Sem mistura** cobrança Roomix (A) × pagamentos dos hotéis (B) | ✅ | Princípio Supremo + Art. I; spec §Regra 10; CA-1; audit §3 separa tabelas A/B; tasks "Regras transversais" |
| Sem dependência de **chave no frontend** | ✅ | Art. II.2; spec §Fronteiras "Nunca"; CA-9 |
| Sem **alterações destrutivas** | ✅ | Art. VI.3; plan "Princípios" (migrations só ADD/CREATE IF NOT EXISTS); tasks A1/A2 aditivas; A11 higiene |
| Cobertura mínima de **testes planejada** | ✅ | spec §Testes + CA-1..CA-9; tasks A9 (cada CA ≥1 asserção) |
| Sem tarefas **vagas/não verificáveis** | ✅ | toda task A1–A11 tem Acceptance + Verify + Files |
| Sem **arquivos novos sem propósito** | ✅ | nesta etapa só docs em `specs/001-*` e `.specify/memory/constitution.md`; cada um rastreável a uma FASE |

## 2. Rastreabilidade (constituição → critério)

| Artigo da Constituição | Onde é cumprido |
|---|---|
| I — Separação de domínios | spec Regra 10, CA-1; plan "Domínio A isolado"; audit §3/§6 |
| II — Segurança financeira | spec CA-9, §Fronteiras; tasks "sem segredo/cartão/chave" |
| III — Fonte de verdade | spec Regras 2/7, CA-2; plan A3/Fase C; audit R3 |
| IV — Aprovação humana | spec Regra 9, CA-7; plan A4; tasks A6; audit §4 (`approval_requests`) |
| V — Qualidade | spec §Testes, CA-3/4/8; tasks A9 |
| VI — Higiene | tasks A11 (obrigatória); relatório final |

## 3. Riscos da auditoria → endereçados no plano

- R1 (duplicidade `subscriptions`×`billing_invoices`) → tasks A1/A2 (FK + fatura corrente).
- R2 (Console×SaaS) → task A3 (serviço único de métricas).
- R3 (paid sem evidência) → tasks A4 + Fase C.
- R4 (acoplamento A×B) → Art. I + revisão de PR.
- R5 (serverless sem worker) → plan (cron Vercel/drain idempotente).
- R6 (segredos versionados) → ver Relatório Final §Segredos.
- R7 (migrations) → tasks aditivas + numeração por diretório.

## 4. Conclusão

Os artefatos estão **consistentes e rastreáveis**, **sem mistura de domínios**,
**sem chave no frontend**, **sem alteração destrutiva** e com **testes
planejados e verificáveis**. As ambiguidades estão registradas em
[spec §Decisões Pendentes](./spec.md) com hipóteses seguras e reversíveis
(DP-4/5/6 bloqueiam a **ativação real** da Fase B, não a fundação da Fase A).

**Próxima ação recomendada:** iniciar **apenas a Fase A** (A1→A11), com revisão
humana no Checkpoint A, **sem** integrar Stripe/BTG/Mercado Pago/Infinite Pay e
**sem** deploy.
