// Roomix Billing & Payments Production Delivery (006) — Domínio A (assinatura Roomix).
//
// Serviço de RECONCILIAÇÃO de produção, READ-ONLY e DETECT-ONLY. Dado um conjunto
// de refs JÁ MAPEADAS (billing_external_refs) + os snapshots INTERNOS (Domínio A),
// consulta o estado EXTERNO de Customer/Subscription/Invoice via stripeProvider
// (LEITURA gated; fetch INJETÁVEL), normaliza e compara, e REGISTRA divergências
// (valor/moeda/intervalo/status/existência/cancelamento) — SEM corrigir nada.
//
// Garantias inegociáveis (spec 006 §Stripe.6 / constituição Art. II):
//   • Read-only: NUNCA altera plano/preço/MRR/acesso/status; NUNCA marca paid;
//     NUNCA escreve no provedor. Só produz um RELATÓRIO de divergências.
//   • Sem rede por padrão: a busca remota é OPT-IN. Os snapshots externos podem
//     ser INJETADOS (testes/Console) — quando injetados, o provedor NÃO é tocado.
//     Quando a busca remota é pedida, exige sandbox pronto + leitura gated; o
//     `fetch` é injetável e NUNCA é chamado em teste/seed/boot.
//   • A normalização externa nunca confia no payload cru: usa apenas os campos
//     sanitizados que o stripeProvider expõe (sem PII/segredo).
//   • Reaproveita a comparação PURA já existente (stripeReconciliation.ts) — não
//     recria a detecção de divergência.
//   • Erros tipados/sanitizados; auditoria via sink injetável (sem segredo/PII).
//   • Domínio A apenas. NUNCA referencia o Domínio B.

import {
  isStripeSandboxReady,
  loadStripeConfig,
  type StripeConfig,
} from "./stripeConfig.ts";
import {
  createStripeProvider,
  type StripeProvider,
  type StripeProviderDeps,
} from "./stripeProvider.ts";
import {
  reconcileSubscriptions,
  type ExternalSubscriptionSnapshot,
  type InternalSubscriptionSnapshot,
  type StripeReconciliationDeps,
  type SubscriptionReconciliationReport,
} from "./stripeReconciliation.ts";
import type {
  BillingExternalEnvironment,
  BillingExternalProvider,
  BillingExternalRefsStore,
} from "../../db/billingExternalRefsRepository.ts";

const PROVIDER: BillingExternalProvider = "stripe";
const ENVIRONMENT: BillingExternalEnvironment = "sandbox";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type ReconciliationServiceErrorCode =
  | "RECONCILE_NOT_READY"
  | "RECONCILE_REMOTE_DISABLED"
  | "RECONCILE_READ_FAILED";

/** Falha de pré-condição/leitura da reconciliação. Mensagem SANITIZADA. */
export class ReconciliationServiceError extends Error {
  readonly code: ReconciliationServiceErrorCode;
  constructor(code: ReconciliationServiceErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "ReconciliationServiceError";
  }
}

// ---------------------------------------------------------------------------
// Auditoria injetável (sanitizada)
// ---------------------------------------------------------------------------

export interface ReconciliationAuditEvent {
  readonly action: string;
  readonly outcome: "completed" | "blocked" | "failed";
  /** Metadata mínima; NUNCA segredo/PII/payload. */
  readonly metadata: Readonly<Record<string, string>>;
}

export type ReconciliationAuditSink = (event: ReconciliationAuditEvent) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Entradas: refs mapeadas + esperados internos
// ---------------------------------------------------------------------------

/**
 * Referência de subscription mapeada a reconciliar. O id externo (sub_...) é a
 * chave de consulta remota; o snapshot interno declara o ESPERADO (Domínio A).
 */
export interface SubscriptionReconcileTarget {
  /** id externo da subscription no provedor (sub_...). */
  readonly externalSubscriptionId: string;
  /** estado interno esperado (Domínio A) p/ comparação. */
  readonly internal: InternalSubscriptionSnapshot;
  /**
   * Snapshot externo já conhecido (ex.: Console/teste). Quando presente, a busca
   * remota NÃO é feita para este alvo (sem rede). Opcional.
   */
  readonly externalSnapshot?: ExternalSubscriptionSnapshot;
}

export interface ReconcileSubscriptionsInput {
  readonly targets: ReadonlyArray<SubscriptionReconcileTarget>;
  /**
   * Permite buscar do provedor os alvos SEM snapshot externo. Default false
   * (sem rede): alvos sem snapshot externo viram divergência de existência
   * (não consultados). Quando true, exige sandbox pronto + leitura gated.
   */
  readonly allowRemoteFetch?: boolean;
}

export interface StripeReconciliationServiceDeps {
  readonly config?: StripeConfig;
  readonly refsStore: BillingExternalRefsStore;
  /** Provider injetável (default: createStripeProvider). Read-only aqui. */
  readonly provider?: StripeProvider;
  /** fetch injetável repassado ao provider; NUNCA chamado sem allowRemoteFetch. */
  readonly fetchImpl?: typeof fetch;
  /** Audit sanitizado (sem segredo/PII). Opcional; default no-op. */
  readonly audit?: ReconciliationAuditSink;
}

export interface StripeReconciliationService {
  /**
   * Reconcilia assinaturas mapeadas: normaliza o estado externo (injetado ou
   * lido gated) e detecta divergências contra o esperado interno. READ-ONLY.
   */
  reconcileSubscriptions(
    input: ReconcileSubscriptionsInput,
  ): Promise<SubscriptionReconciliationReport>;
}

// ---------------------------------------------------------------------------
// Helpers (puros)
// ---------------------------------------------------------------------------

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 255);

const normalizeStatus = (value: string | null | undefined): string | null => {
  if (value == null) return null;
  const text = String(value).trim().toLowerCase();
  return text.length > 0 ? text : null;
};

/**
 * Status externos que o provedor reporta como cancelamento efetivo. Usado SÓ
 * para normalizar o flag `canceled` da comparação (nunca aplica transição).
 */
const isCanceledStatus = (status: string | null): boolean =>
  status === "canceled" || status === "cancelled" || status === "incomplete_expired";

// ---------------------------------------------------------------------------
// Implementação
// ---------------------------------------------------------------------------

export const createStripeReconciliationService = (
  deps: StripeReconciliationServiceDeps,
): StripeReconciliationService => {
  const config = deps.config ?? loadStripeConfig();
  const audit: ReconciliationAuditSink = deps.audit ?? (() => undefined);

  const emit = async (event: ReconciliationAuditEvent): Promise<void> => {
    try {
      await audit(event);
    } catch {
      // Auditoria nunca derruba a reconciliação.
    }
  };

  // Provider resolvido preguiçosamente; construído mas NUNCA chamado sem fetch
  // remoto explicitamente permitido (a leitura é gated dentro do provider).
  const getProvider = (): StripeProvider => {
    if (deps.provider) return deps.provider;
    const providerDeps: StripeProviderDeps = deps.fetchImpl
      ? { config, fetchImpl: deps.fetchImpl }
      : { config };
    return createStripeProvider(providerDeps);
  };

  /**
   * Normaliza o estado externo de UMA subscription a partir da leitura gated do
   * provider. Só é chamado sob allowRemoteFetch. Retorna null se ausente (404),
   * o que vira divergência de existência na comparação pura.
   */
  const fetchExternalSubscription = async (
    provider: StripeProvider,
    target: SubscriptionReconcileTarget,
  ): Promise<ExternalSubscriptionSnapshot | null> => {
    const externalId = sanitizeId(target.externalSubscriptionId);
    if (!externalId) return null;
    const remote = await provider.getSubscription(externalId);
    if (!remote) return null;
    const status = normalizeStatus(remote.status);
    // O provider read-only expõe só id+status sanitizados. Os campos que ele NÃO
    // expõe (valor/moeda/intervalo/latest invoice) ficam null => "não comparável"
    // na comparação pura (que nunca afirma divergência sobre null). O status e o
    // cancelamento derivado SÃO comparados.
    return {
      externalSubscriptionId: externalId,
      status: status ?? "unknown",
      amountCents: null,
      currency: null,
      interval: null,
      canceled: isCanceledStatus(status),
      latestInvoiceExternalId: null,
    };
  };

  return {
    async reconcileSubscriptions(input) {
      const allowRemote = input.allowRemoteFetch === true;

      // GATE de leitura remota: só exigido quando há alvo SEM snapshot externo e
      // a busca remota foi pedida. Sem rede por padrão.
      const needsRemote =
        allowRemote && input.targets.some((t) => t.externalSnapshot === undefined);
      if (needsRemote && !isStripeSandboxReady(config)) {
        await emit({
          action: "billing.stripe.reconcile.blocked",
          outcome: "blocked",
          metadata: { reason: "RECONCILE_NOT_READY", targets: String(input.targets.length) },
        });
        throw new ReconciliationServiceError(
          "RECONCILE_NOT_READY",
          "remote reconciliation requires stripe sandbox to be ready",
        );
      }

      const provider = needsRemote ? getProvider() : null;

      const internalSubscriptions: InternalSubscriptionSnapshot[] = [];
      const externalSubscriptions: ExternalSubscriptionSnapshot[] = [];

      for (const target of input.targets) {
        internalSubscriptions.push(target.internal);

        // 1) snapshot externo injetado tem precedência (sem rede).
        if (target.externalSnapshot !== undefined) {
          externalSubscriptions.push(target.externalSnapshot);
          continue;
        }
        // 2) sem snapshot e sem permissão remota: não consultado => a comparação
        //    pura registra o interno mapeado como ausente do snapshot externo
        //    (divergência de existência). NUNCA inventa estado.
        if (!allowRemote || !provider) continue;

        // 3) leitura remota gated (read-only). Falha de leitura é sanitizada.
        let snapshot: ExternalSubscriptionSnapshot | null;
        try {
          snapshot = await fetchExternalSubscription(provider, target);
        } catch {
          await emit({
            action: "billing.stripe.reconcile.failed",
            outcome: "failed",
            metadata: { reason: "RECONCILE_READ_FAILED" },
          });
          throw new ReconciliationServiceError(
            "RECONCILE_READ_FAILED",
            "failed to read external subscription state",
          );
        }
        if (snapshot) externalSubscriptions.push(snapshot);
        // snapshot null (ausente no provedor) => não entra na lista externa; o
        // interno mapeado aparece como divergência de existência na comparação.
      }

      // Delegação à comparação PURA já existente (detect-only). Resolve vínculos
      // via refsStore; NUNCA altera nada; NUNCA chama o Stripe.
      const reconcileDeps: StripeReconciliationDeps = { refsStore: deps.refsStore, config };
      const report = await reconcileSubscriptions(
        { internalSubscriptions, externalSubscriptions },
        reconcileDeps,
      );

      await emit({
        action: "billing.stripe.reconcile.completed",
        outcome: "completed",
        metadata: {
          provider: PROVIDER,
          environment: ENVIRONMENT,
          compared_internal: String(report.comparedInternal),
          compared_external: String(report.comparedExternal),
          divergences: String(report.divergences.length),
          in_sync: String(report.inSync),
          remote: String(needsRemote),
        },
      });

      return report;
    },
  };
};
