// Roomix Billing & Payments Production Delivery (006) — BTG REAL. Domínio A.
//
// CONCILIAÇÃO (pollAndReconcile) — a FONTE DE VERDADE do pagamento BTG (§7 do
// contrato): como os NOMES dos eventos de webhook de pagamento NÃO são
// documentados, a verdade é o POLLING das listagens com status=PAID + evidência.
//
//   • Lista Pix instant-collections (status=PAID) e payment-links pagos.
//   • Correlaciona por billing_external_refs (provider 'btg') -> invoice interna.
//   • applyInvoicePaid com evidência (endToEndId/txId | paymentLnkId, paidAmount,
//     paidAt) via btgInvoiceApplier (transitionToPaid = autoridade).
//   • Detecta divergência (valor/status/existência) SEM auto-fix além de
//     paid-com-evidência; idempotente; NÃO altera plano/MRR/acesso.
//   • Recupera webhook perdido.
//
// Execução manual + agendada. SEM rede por padrão: só roda quando explicitamente
// chamado (opt-in via BTG_RECONCILIATION_ENABLED + listagens fornecidas pelos
// serviços Pix/link, que por sua vez são gated). fetch injetável nos serviços.
//
// Domínio A apenas — NUNCA toca o Domínio B. NUNCA loga corpo/segredo/PII.

import { loadBtgConfig, BtgConfigError, type BtgConfig } from "./btgConfig.ts";
import {
  createBtgInvoiceApplier,
  type BtgApplyInvoicePaidFn,
  type BtgLocalInvoiceResolver,
} from "./btgInvoiceApplier.ts";
import type { PaymentEvidence } from "../invoiceState.ts";
import type {
  BtgPixService,
  PixInstantCollectionRecord,
  ListInstantCollectionsInput,
} from "./btgPixService.ts";
import type {
  BtgPaymentLinkService,
  PaymentLinkResult,
  ListPaymentLinksInput,
} from "./btgPaymentLinkService.ts";

export type BtgReconciliationErrorCode =
  | "BTG_RECONCILIATION_DISABLED"
  | "BTG_RECONCILIATION_FAILED";

export class BtgReconciliationError extends Error {
  constructor(readonly code: BtgReconciliationErrorCode, message?: string) {
    super(message ? `${code}: ${message}` : code);
    this.name = "BtgReconciliationError";
  }
}

export interface BtgReconcileOutcome {
  /** total de itens PAID encontrados nas listagens. */
  readonly scanned: number;
  /** quantos resultaram em transição paid efetiva (applied=true). */
  readonly applied: number;
  /** quantos já estavam paid (idempotente, applied=false). */
  readonly alreadyPaid: number;
  /** quantos PAID não tinham vínculo interno (unresolved). */
  readonly unresolved: number;
  /** divergências detectadas (sem auto-fix), com motivo sanitizado. */
  readonly divergences: ReadonlyArray<{ kind: string; reference: string }>;
}

export interface PollAndReconcileInput {
  /** janela de datas para a listagem Pix (contrato §4.2). */
  readonly pix?: ListInstantCollectionsInput;
  /** paginação/filtros da listagem de payment-links (contrato §5.2). */
  readonly paymentLinks?: ListPaymentLinksInput;
  /** inclui Pix na varredura (default true). */
  readonly includePix?: boolean;
  /** inclui payment-links na varredura (default true se input.paymentLinks). */
  readonly includePaymentLinks?: boolean;
}

export interface BtgReconciliationService {
  pollAndReconcile(input?: PollAndReconcileInput): Promise<BtgReconcileOutcome>;
}

export interface BtgReconciliationDeps {
  readonly config?: BtgConfig;
  readonly pixService: BtgPixService;
  readonly paymentLinkService?: BtgPaymentLinkService;
  readonly resolveLocalInvoice?: BtgLocalInvoiceResolver;
  readonly applyInvoicePaid?: BtgApplyInvoicePaidFn;
  /** "agora" injetável p/ determinismo de teste. */
  readonly now?: () => Date;
}

const PAID = "PAID";

const toCents = (amount: number | null): number | null =>
  amount === null || !Number.isFinite(amount) ? null : Math.round(amount * 100);

export const createBtgReconciliationService = (
  deps: BtgReconciliationDeps,
): BtgReconciliationService => {
  const config = deps.config ?? loadBtgConfig();
  // Eixo único de verdade: o applier default LÊ billing_external_refs no MESMO
  // environment (config.mode) em que os serviços Pix/link PERSISTIRAM. Assim, em
  // produção, a conciliação resolve refs persistidas em 'production' (e nunca cruza
  // com sandbox). Quando o caller injeta resolver/applier próprios, eles já carregam
  // o seu environment.
  const applier =
    deps.resolveLocalInvoice && deps.applyInvoicePaid
      ? { resolveLocalInvoice: deps.resolveLocalInvoice, applyInvoicePaid: deps.applyInvoicePaid }
      : createBtgInvoiceApplier({ environment: config.mode });
  const now = deps.now ?? (() => new Date());

  const ensureEnabled = (): void => {
    if (!config.reconciliationEnabled) {
      throw new BtgReconciliationError(
        "BTG_RECONCILIATION_DISABLED",
        "BTG_RECONCILIATION_ENABLED must be 'true'",
      );
    }
    // Defensivo: config OAuth precisa estar pronta (sem ela não há token de leitura).
    try {
      config.assertBtgReady();
    } catch (e) {
      const code = e instanceof BtgConfigError ? e.code : "config";
      throw new BtgReconciliationError("BTG_RECONCILIATION_DISABLED", `btg not configured (${code})`);
    }
  };

  /**
   * Aplica paid a um item PAID correlacionado. Atualiza os contadores do outcome.
   * Idempotente: já-paga não reefeito; sem vínculo => unresolved; valor incompatível
   * => divergência (sem auto-fix). NUNCA marca paid sem evidência válida.
   */
  const applyOne = async (
    externalRefId: string,
    evidence: PaymentEvidence,
    amountCents: number | null,
    outcome: {
      applied: number;
      alreadyPaid: number;
      unresolved: number;
      divergences: Array<{ kind: string; reference: string }>;
    },
  ): Promise<void> => {
    const local = await applier.resolveLocalInvoice(externalRefId);
    if (!local) {
      outcome.unresolved += 1;
      return;
    }
    if (amountCents === null) {
      outcome.divergences.push({ kind: "missing_amount", reference: externalRefId });
      return;
    }
    try {
      const result = await applier.applyInvoicePaid({
        internalInvoiceId: local.internalInvoiceId,
        evidence,
        amountCents,
        currency: null,
        externalEventId: externalRefId,
      });
      if (result.applied) outcome.applied += 1;
      else outcome.alreadyPaid += 1;
    } catch (error) {
      // Divergência (valor/transição/evidência) — registra SEM auto-fix.
      const kind =
        (error as { name?: string })?.name === "InvoiceAmountMismatchError"
          ? "amount_mismatch"
          : (error as { name?: string })?.name === "InvalidInvoiceTransitionError"
            ? "invalid_transition"
            : "apply_failed";
      outcome.divergences.push({ kind, reference: externalRefId });
    }
  };

  return {
    async pollAndReconcile(input = {}) {
      ensureEnabled();
      const outcome = {
        applied: 0,
        alreadyPaid: 0,
        unresolved: 0,
        divergences: [] as Array<{ kind: string; reference: string }>,
      };
      let scanned = 0;
      const nowIso = now().toISOString();

      // (1) Pix instant-collections com status=PAID. Esta é a FONTE DE VERDADE do
      // pagamento (contrato §6.4/§8.3a): os nomes dos eventos de webhook de
      // pagamento NÃO são documentados, então a baixa nasce AQUI (polling), não do
      // webhook. paidAmount é tratado como REAIS (unidade a confirmar no sandbox,
      // §8.3b); divergência de valor/unidade => InvoiceAmountMismatchError, nunca paid falso.
      const includePix = input.includePix !== false;
      if (includePix) {
        const collections: PixInstantCollectionRecord[] = await deps.pixService.listInstantCollections(
          input.pix ?? {},
        );
        for (const row of collections) {
          if (String(row.status).toUpperCase() !== PAID) continue;
          scanned += 1;
          // Evidência: endToEndId (preferido) ou txId; settledAt = paymentDate.
          const reference = row.endToEndId || row.txId;
          if (!reference) {
            outcome.divergences.push({ kind: "missing_evidence_reference", reference: row.txId || row.id });
            continue;
          }
          const evidence: PaymentEvidence = {
            kind: "reconciliation",
            reference,
            settledAt: row.paymentDate || nowIso,
          };
          // Correlação por txId (chave persistida em billing_external_refs).
          await applyOne(row.txId, evidence, toCents(row.paidAmount), outcome);
        }
      }

      // (2) Payment-links pagos (status=PAID).
      const includeLinks =
        input.includePaymentLinks !== false && deps.paymentLinkService && input.paymentLinks;
      if (includeLinks && deps.paymentLinkService && input.paymentLinks) {
        const links: PaymentLinkResult[] = await deps.paymentLinkService.listPaymentLinks({
          ...input.paymentLinks,
          status: input.paymentLinks.status ?? PAID,
        });
        for (const link of links) {
          if (String(link.status).toUpperCase() !== PAID) continue;
          scanned += 1;
          // O contrato §5.2 não expõe paidAmount/endToEndId no payment-link; sem
          // valor confiável, NÃO marcamos paid — registramos divergência p/ revisão
          // manual (jamais paid sem evidência de valor).
          outcome.divergences.push({ kind: "payment_link_no_amount_evidence", reference: link.paymentLnkId });
        }
      }

      return { scanned, ...outcome };
    },
  };
};
