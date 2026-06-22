// Stripe Sandbox Subscription Sync (Fase B.1) — Domínio A (assinatura Roomix).
//
// Reconciliação SANDBOX manual/interna. Compara o estado EXTERNO (objetos já
// mapeados em billing_external_refs) com o estado INTERNO (Domínio A) e registra
// DIVERGÊNCIAS. NUNCA corrige automaticamente; NUNCA muda plano/preço/acesso;
// NUNCA chama o Stripe por padrão (só com flag sandbox smoke + chaves sandbox).
//
// Garantias (plan B1.5 / spec §CA-B7):
//   • Read-only sobre o Domínio A; produz um relatório de divergências.
//   • Sem rede no caminho padrão: o estado externo vem dos snapshots já mapeados
//     (fornecidos pelo caller). Buscar do Stripe é OPT-IN e exige sandbox smoke.
//   • Domínio A apenas; nunca toca o Domínio B.

import { isStripeSandboxReady, loadStripeConfig, type StripeConfig } from "./stripeConfig.ts";
import type {
  BillingExternalRefsStore,
  BillingExternalProvider,
  BillingExternalEnvironment,
} from "../../db/billingExternalRefsRepository.ts";
import type { InvoiceStatus } from "../invoiceState.ts";

const PROVIDER: BillingExternalProvider = "stripe";
const ENVIRONMENT: BillingExternalEnvironment = "sandbox";

// ---------------------------------------------------------------------------
// Snapshots de entrada (fornecidos pelo caller; sem rede)
// ---------------------------------------------------------------------------

/** Estado interno (Domínio A) de uma fatura, normalizado para comparação. */
export interface InternalInvoiceSnapshot {
  readonly internalInvoiceId: string;
  readonly status: InvoiceStatus;
  /** valor em centavos (Domínio A). null = não comparável. */
  readonly amountCents: number | null;
}

/** Estado externo (provedor) de uma invoice, já mapeado (sem PII/segredo). */
export interface ExternalInvoiceSnapshot {
  readonly externalInvoiceId: string;
  /** status textual no provedor (ex.: 'paid', 'open', 'uncollectible'). */
  readonly status: string;
  readonly amountCents: number | null;
}

export interface ReconcileInput {
  /** snapshots internos indexáveis pelo caller. */
  readonly internalInvoices: ReadonlyArray<InternalInvoiceSnapshot>;
  /** snapshots externos já mapeados (de billing_external_refs / dashboard). */
  readonly externalInvoices: ReadonlyArray<ExternalInvoiceSnapshot>;
}

// ---------------------------------------------------------------------------
// Resultado: divergências (auditável; nunca aplica correção)
// ---------------------------------------------------------------------------

export type DivergenceKind =
  | "MISSING_LOCAL_LINK" // externo existe, sem ref local
  | "MISSING_EXTERNAL" // interno mapeado, externo não veio no snapshot
  | "STATUS_MISMATCH"
  | "AMOUNT_MISMATCH";

export interface Divergence {
  readonly kind: DivergenceKind;
  readonly externalInvoiceId: string | null;
  readonly internalInvoiceId: string | null;
  /** descrição estável e SEM PII. */
  readonly detail: string;
}

export interface ReconciliationReport {
  readonly provider: BillingExternalProvider;
  readonly environment: BillingExternalEnvironment;
  readonly comparedExternal: number;
  readonly comparedInternal: number;
  readonly divergences: ReadonlyArray<Divergence>;
  /** true se nada divergiu. */
  readonly inSync: boolean;
  /** carimbo ISO da reconciliação. */
  readonly generatedAt: string;
}

export interface StripeReconciliationDeps {
  readonly refsStore: BillingExternalRefsStore;
  readonly config?: StripeConfig;
}

// ---------------------------------------------------------------------------
// Mapeamento de status externo -> esperado interno (apenas p/ comparação)
// ---------------------------------------------------------------------------

/**
 * Tradução conservadora do status externo para o status interno ESPERADO. Só é
 * usada para DETECTAR divergência, nunca para aplicar transição. Status não
 * mapeado => null (sem afirmar divergência de status).
 */
const expectedInternalStatus = (externalStatus: string): InvoiceStatus | null => {
  switch (externalStatus.trim().toLowerCase()) {
    case "paid":
      return "paid";
    case "open":
      return "open";
    case "void":
    case "voided":
      return "void";
    case "uncollectible":
    case "marked_uncollectible":
      return "overdue";
    case "draft":
      return "draft";
    default:
      return null;
  }
};

const amountsDiffer = (a: number | null, b: number | null): boolean => {
  if (a === null || b === null) return false; // não comparável => não afirma diferença
  return Math.abs(a - b) > 0;
};

// ---------------------------------------------------------------------------
// reconcileSandbox — comparação pura sobre snapshots (sem rede)
// ---------------------------------------------------------------------------

/**
 * Compara snapshots externos × internos e devolve um relatório de divergências.
 * Resolve o vínculo via refsStore (findByExternal). NÃO altera nada. NÃO chama
 * o Stripe. Idempotente e seguro de rodar quantas vezes quiser.
 */
export const reconcileSandbox = async (
  input: ReconcileInput,
  deps: StripeReconciliationDeps,
): Promise<ReconciliationReport> => {
  const divergences: Divergence[] = [];

  const internalById = new Map<string, InternalInvoiceSnapshot>(
    input.internalInvoices.map((inv) => [inv.internalInvoiceId, inv]),
  );
  const seenInternalIds = new Set<string>();

  for (const external of input.externalInvoices) {
    const ref = await deps.refsStore.findByExternal({
      provider: PROVIDER,
      environment: ENVIRONMENT,
      externalObjectType: "invoice",
      externalObjectId: external.externalInvoiceId,
    });

    if (!ref) {
      divergences.push({
        kind: "MISSING_LOCAL_LINK",
        externalInvoiceId: external.externalInvoiceId,
        internalInvoiceId: null,
        detail: "external invoice has no local billing_external_refs link",
      });
      continue;
    }

    const internal = internalById.get(ref.internalId);
    if (!internal) {
      divergences.push({
        kind: "MISSING_EXTERNAL",
        externalInvoiceId: external.externalInvoiceId,
        internalInvoiceId: ref.internalId,
        detail: "linked internal invoice not present in internal snapshot",
      });
      continue;
    }

    seenInternalIds.add(internal.internalInvoiceId);

    const expected = expectedInternalStatus(external.status);
    if (expected !== null && expected !== internal.status) {
      divergences.push({
        kind: "STATUS_MISMATCH",
        externalInvoiceId: external.externalInvoiceId,
        internalInvoiceId: internal.internalInvoiceId,
        detail: `external '${external.status}' implies '${expected}', internal is '${internal.status}'`,
      });
    }

    if (amountsDiffer(external.amountCents, internal.amountCents)) {
      divergences.push({
        kind: "AMOUNT_MISMATCH",
        externalInvoiceId: external.externalInvoiceId,
        internalInvoiceId: internal.internalInvoiceId,
        detail: "external amount differs from internal amount",
      });
    }
  }

  // Internos mapeados que não apareceram em nenhum snapshot externo.
  for (const internal of input.internalInvoices) {
    if (seenInternalIds.has(internal.internalInvoiceId)) continue;
    const refs = await deps.refsStore.findByInternal({
      provider: PROVIDER,
      environment: ENVIRONMENT,
      internalType: "billing_invoice",
      internalId: internal.internalInvoiceId,
    });
    if (refs.length === 0) continue; // não mapeado externamente => fora do escopo
    divergences.push({
      kind: "MISSING_EXTERNAL",
      externalInvoiceId: refs[0]?.externalObjectId ?? null,
      internalInvoiceId: internal.internalInvoiceId,
      detail: "internal invoice is externally mapped but absent from external snapshot",
    });
  }

  return {
    provider: PROVIDER,
    environment: ENVIRONMENT,
    comparedExternal: input.externalInvoices.length,
    comparedInternal: input.internalInvoices.length,
    divergences,
    inSync: divergences.length === 0,
    generatedAt: new Date().toISOString(),
  };
};

/**
 * Guarda de smoke remoto: buscar estado do Stripe é OPT-IN e exige sandbox
 * pronto + flag de smoke. Por padrão retorna false (sem rede). Este módulo NÃO
 * faz a chamada; só informa se ela seria permitida — o caller de smoke decide.
 */
export const isRemoteReconciliationAllowed = (config: StripeConfig = loadStripeConfig()): boolean =>
  isStripeSandboxReady(config) && config.sandboxSmokeEnabled === true;

// ===========================================================================
// Reconciliação de SUBSCRIPTION (Fase B.2) — detect-only, sem rede por padrão
// ===========================================================================
//
// Estende a reconciliação para objetos de assinatura mapeados em
// billing_external_refs. Compara o estado EXTERNO (snapshot já mapeado, fornecido
// pelo caller; a busca remota é OPT-IN sob smoke) com o ESPERADO interno (Domínio
// A) e registra divergências de: valor, moeda, intervalo, status, existência,
// cancelamento e invoice associada. NUNCA corrige; NUNCA altera plano/acesso/MRR;
// NUNCA marca paid; idempotente; reprocessável. Domínio A apenas.

export type SubscriptionDivergenceKind =
  | "MISSING_LOCAL_LINK" // externo existe, sem ref local
  | "MISSING_EXTERNAL" // interno mapeado, externo não veio no snapshot
  | "STATUS_MISMATCH"
  | "AMOUNT_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "INTERVAL_MISMATCH"
  | "CANCELLATION_MISMATCH"
  | "INVOICE_LINK_MISMATCH";

export interface SubscriptionDivergence {
  readonly kind: SubscriptionDivergenceKind;
  readonly externalSubscriptionId: string | null;
  readonly internalSubscriptionId: string | null;
  /** descrição estável e SEM PII/segredo. */
  readonly detail: string;
}

/** Estado interno (Domínio A) esperado de uma assinatura, para comparação. */
export interface InternalSubscriptionSnapshot {
  readonly internalSubscriptionId: string;
  /** status canônico interno (ex.: 'active', 'canceled', 'past_due'). */
  readonly status: string;
  /** valor unitário em centavos esperado. null = não comparável. */
  readonly amountCents: number | null;
  /** moeda esperada (ISO, case-insensitive). null = não comparável. */
  readonly currency: string | null;
  /** intervalo esperado ('month'|'year'). null = não comparável. */
  readonly interval: string | null;
  /** se a assinatura interna está marcada como cancelada. */
  readonly canceled: boolean;
  /** id interno da invoice corrente associada (se houver). null = não comparável. */
  readonly currentInvoiceInternalId: string | null;
}

/** Estado externo (provedor) de uma subscription, já mapeado (sem PII/segredo). */
export interface ExternalSubscriptionSnapshot {
  readonly externalSubscriptionId: string;
  /** status textual no provedor (ex.: 'active', 'canceled', 'past_due'). */
  readonly status: string;
  readonly amountCents: number | null;
  readonly currency: string | null;
  readonly interval: string | null;
  /** cancel_at_period_end || status === 'canceled' no provedor. */
  readonly canceled: boolean;
  /** id externo da última invoice associada (in_...). null = não comparável. */
  readonly latestInvoiceExternalId: string | null;
}

export interface ReconcileSubscriptionInput {
  readonly internalSubscriptions: ReadonlyArray<InternalSubscriptionSnapshot>;
  readonly externalSubscriptions: ReadonlyArray<ExternalSubscriptionSnapshot>;
}

export interface SubscriptionReconciliationReport {
  readonly provider: BillingExternalProvider;
  readonly environment: BillingExternalEnvironment;
  readonly comparedExternal: number;
  readonly comparedInternal: number;
  readonly divergences: ReadonlyArray<SubscriptionDivergence>;
  readonly inSync: boolean;
  readonly generatedAt: string;
}

const normalizeText = (value: string | null): string | null =>
  value != null ? value.trim().toLowerCase() || null : null;

const textDiffer = (a: string | null, b: string | null): boolean => {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (na === null || nb === null) return false; // não comparável => não afirma
  return na !== nb;
};

/**
 * Reconciliação detect-only de assinaturas mapeadas. Resolve o vínculo via
 * refsStore (findByExternal / findByInternal). NÃO altera nada. NÃO chama o
 * Stripe (snapshots externos são injetados; busca remota é OPT-IN no smoke).
 */
export const reconcileSubscriptions = async (
  input: ReconcileSubscriptionInput,
  deps: StripeReconciliationDeps,
): Promise<SubscriptionReconciliationReport> => {
  const divergences: SubscriptionDivergence[] = [];

  const internalById = new Map<string, InternalSubscriptionSnapshot>(
    input.internalSubscriptions.map((s) => [s.internalSubscriptionId, s]),
  );
  const seenInternalIds = new Set<string>();

  for (const external of input.externalSubscriptions) {
    const ref = await deps.refsStore.findByExternal({
      provider: PROVIDER,
      environment: ENVIRONMENT,
      externalObjectType: "subscription",
      externalObjectId: external.externalSubscriptionId,
    });

    if (!ref) {
      divergences.push({
        kind: "MISSING_LOCAL_LINK",
        externalSubscriptionId: external.externalSubscriptionId,
        internalSubscriptionId: null,
        detail: "external subscription has no local billing_external_refs link",
      });
      continue;
    }

    const internal = internalById.get(ref.internalId);
    if (!internal) {
      divergences.push({
        kind: "MISSING_EXTERNAL",
        externalSubscriptionId: external.externalSubscriptionId,
        internalSubscriptionId: ref.internalId,
        detail: "linked internal subscription not present in internal snapshot",
      });
      continue;
    }

    seenInternalIds.add(internal.internalSubscriptionId);

    if (textDiffer(external.status, internal.status)) {
      divergences.push({
        kind: "STATUS_MISMATCH",
        externalSubscriptionId: external.externalSubscriptionId,
        internalSubscriptionId: internal.internalSubscriptionId,
        detail: `external status '${normalizeText(external.status)}' differs from internal '${normalizeText(internal.status)}'`,
      });
    }

    if (amountsDiffer(external.amountCents, internal.amountCents)) {
      divergences.push({
        kind: "AMOUNT_MISMATCH",
        externalSubscriptionId: external.externalSubscriptionId,
        internalSubscriptionId: internal.internalSubscriptionId,
        detail: "external amount differs from internal expected amount",
      });
    }

    if (textDiffer(external.currency, internal.currency)) {
      divergences.push({
        kind: "CURRENCY_MISMATCH",
        externalSubscriptionId: external.externalSubscriptionId,
        internalSubscriptionId: internal.internalSubscriptionId,
        detail: "external currency differs from internal expected currency",
      });
    }

    if (textDiffer(external.interval, internal.interval)) {
      divergences.push({
        kind: "INTERVAL_MISMATCH",
        externalSubscriptionId: external.externalSubscriptionId,
        internalSubscriptionId: internal.internalSubscriptionId,
        detail: "external interval differs from internal expected interval",
      });
    }

    if (external.canceled !== internal.canceled) {
      divergences.push({
        kind: "CANCELLATION_MISMATCH",
        externalSubscriptionId: external.externalSubscriptionId,
        internalSubscriptionId: internal.internalSubscriptionId,
        detail: `external canceled=${external.canceled} differs from internal canceled=${internal.canceled}`,
      });
    }

    // Invoice associada: se ambos os lados declaram uma invoice, verifica o
    // vínculo local externo->interno e compara com a invoice interna esperada.
    if (external.latestInvoiceExternalId !== null && internal.currentInvoiceInternalId !== null) {
      const invoiceRef = await deps.refsStore.findByExternal({
        provider: PROVIDER,
        environment: ENVIRONMENT,
        externalObjectType: "invoice",
        externalObjectId: external.latestInvoiceExternalId,
      });
      if (!invoiceRef || invoiceRef.internalId !== internal.currentInvoiceInternalId) {
        divergences.push({
          kind: "INVOICE_LINK_MISMATCH",
          externalSubscriptionId: external.externalSubscriptionId,
          internalSubscriptionId: internal.internalSubscriptionId,
          detail: "external latest invoice does not map to the expected internal invoice",
        });
      }
    }
  }

  // Internos mapeados que não apareceram em nenhum snapshot externo.
  for (const internal of input.internalSubscriptions) {
    if (seenInternalIds.has(internal.internalSubscriptionId)) continue;
    const refs = await deps.refsStore.findByInternal({
      provider: PROVIDER,
      environment: ENVIRONMENT,
      internalType: "subscription",
      internalId: internal.internalSubscriptionId,
    });
    if (refs.length === 0) continue; // não mapeado externamente => fora do escopo
    divergences.push({
      kind: "MISSING_EXTERNAL",
      externalSubscriptionId: refs[0]?.externalObjectId ?? null,
      internalSubscriptionId: internal.internalSubscriptionId,
      detail: "internal subscription is externally mapped but absent from external snapshot",
    });
  }

  return {
    provider: PROVIDER,
    environment: ENVIRONMENT,
    comparedExternal: input.externalSubscriptions.length,
    comparedInternal: input.internalSubscriptions.length,
    divergences,
    inSync: divergences.length === 0,
    generatedAt: new Date().toISOString(),
  };
};
