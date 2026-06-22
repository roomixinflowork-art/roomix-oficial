// Smoke REMOTO opt-in — Stripe Sandbox Controlled Provisioning (Fase B.2). Domínio A.
//
// NATUREZA HONESTA DESTE SCRIPT: este é um harness de GATING + PLANO, NÃO um
// executor real. Ele valida o opt-in (a função pura assertRemoteSmokeOptIn) e,
// quando habilitado, DESCREVE o plano de provisionamento/cleanup sandbox — mas a
// escrita/cleanup sandbox REAL é MANUAL, via runbook (ADR-005 D5: 'nunca inventa
// credencial'). Os flags --execute e --cleanup --execute NÃO efetuam escrita nem
// cancelamento; apenas remetem ao runbook. Nenhum efeito é produzido aqui.
//
//   • Exige SIMULTANEAMENTE 7 sinais explícitos (ADR-005 D5):
//       STRIPE_ENABLED=true, STRIPE_MODE=sandbox, STRIPE_SECRET_KEY=sk_test_...,
//       STRIPE_SANDBOX_WRITE_ENABLED=true, STRIPE_SANDBOX_SMOKE_ENABLED=true,
//       ROOMIX_STRIPE_REMOTE_SMOKE_ACK=I_UNDERSTAND_SANDBOX_WRITES,
//       STRIPE_SANDBOX_LABEL=roomix-prelaunch
//   • Sem opt-in/credencial -> imprime "NÃO EXECUTADO" e sai 0 (bloqueio seguro).
//   • DRY-RUN por padrão; --execute apenas IMPRIME o plano e remete ao runbook
//     (não fabrica aprovação humana nem credencial; não chama a Stripe).
//   • Identidade SINTÉTICA: sandbox-<id>@example.invalid. NUNCA PII.
//   • CLEANUP é subcomando separado (--cleanup): DESCREVE o plano de cancelar a
//     subscription sandbox e marcar refs como encerradas (audit), SEM apagar
//     audit/refs. Esse cancelamento/encerramento é PLANO documentado (runbook),
//     NÃO um efeito executado por este harness.
//   • NUNCA roda em CI/deploy; NUNCA inventa credencial; NUNCA pede segredo no repo.
//
// Rodar (bloqueio seguro): `npx tsx scripts/stripe-provisioning-remote-smoke.ts`.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadStripeConfig,
  isStripeExternalWriteAllowed,
  type StripeConfigEnv,
} from "../server/billing/stripe/stripeConfig.ts";

// ---------------------------------------------------------------------------
// Gate puro de opt-in — exportado para o smoke OFFLINE testar sem rede.
// ---------------------------------------------------------------------------

export const REMOTE_SMOKE_ACK_VALUE = "I_UNDERSTAND_SANDBOX_WRITES";
export const REMOTE_SMOKE_LABEL_VALUE = "roomix-prelaunch";

export interface RemoteSmokeEnv extends StripeConfigEnv {
  ROOMIX_STRIPE_REMOTE_SMOKE_ACK?: string;
  STRIPE_SANDBOX_LABEL?: string;
}

export interface RemoteSmokeOptIn {
  readonly allowed: boolean;
  /** Lista de sinais ausentes/incorretos (estável, sem segredo). */
  readonly missing: readonly string[];
}

const isTrue = (value: string | undefined): boolean =>
  String(value ?? "").trim().toLowerCase() === "true";

const trimmed = (value: string | undefined): string => String(value ?? "").trim();

/**
 * Função PURA: retorna se TODOS os 7 sinais de opt-in estão presentes/corretos.
 * NÃO chama rede; NÃO expõe o valor da secret (só verifica o prefixo sk_test_).
 */
export const assertRemoteSmokeOptIn = (env: RemoteSmokeEnv): RemoteSmokeOptIn => {
  const missing: string[] = [];
  if (!isTrue(env.STRIPE_ENABLED)) missing.push("STRIPE_ENABLED=true");
  if (trimmed(env.STRIPE_MODE).toLowerCase() !== "sandbox") missing.push("STRIPE_MODE=sandbox");
  if (!trimmed(env.STRIPE_SECRET_KEY).startsWith("sk_test_")) missing.push("STRIPE_SECRET_KEY=sk_test_...");
  if (!isTrue(env.STRIPE_SANDBOX_WRITE_ENABLED)) missing.push("STRIPE_SANDBOX_WRITE_ENABLED=true");
  if (!isTrue(env.STRIPE_SANDBOX_SMOKE_ENABLED)) missing.push("STRIPE_SANDBOX_SMOKE_ENABLED=true");
  if (trimmed(env.ROOMIX_STRIPE_REMOTE_SMOKE_ACK) !== REMOTE_SMOKE_ACK_VALUE) {
    missing.push(`ROOMIX_STRIPE_REMOTE_SMOKE_ACK=${REMOTE_SMOKE_ACK_VALUE}`);
  }
  if (trimmed(env.STRIPE_SANDBOX_LABEL) !== REMOTE_SMOKE_LABEL_VALUE) {
    missing.push(`STRIPE_SANDBOX_LABEL=${REMOTE_SMOKE_LABEL_VALUE}`);
  }
  return { allowed: missing.length === 0, missing };
};

/** Identidade sintética para o caminho remoto. NUNCA PII. */
export const buildSyntheticSandboxEmail = (id: string): string => {
  const safe = String(id ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "anon";
  return `sandbox-${safe}@example.invalid`;
};

/** Sanitiza ids externos para saída (cus_/sub_/in_), nunca segredos. */
const sanitizeExternalId = (value: unknown): string =>
  String(value ?? "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 255);

// ---------------------------------------------------------------------------
// CLI (só executa quando rodado diretamente).
// ---------------------------------------------------------------------------

const isMain = (() => {
  try {
    const invoked = process.argv[1] ?? "";
    if (!invoked) return false;
    // Só é "main" quando o arquivo invocado é ESTE script (não quando importado).
    const thisFile = fileURLToPath(import.meta.url);
    return path.resolve(invoked) === path.resolve(thisFile);
  } catch {
    return false;
  }
})();

const main = async (): Promise<number> => {
  const argv = new Set(process.argv.slice(2));
  const wantExecute = argv.has("--execute");
  const wantCleanup = argv.has("--cleanup");

  const env = process.env as RemoteSmokeEnv;
  const optIn = assertRemoteSmokeOptIn(env);

  if (!optIn.allowed) {
    // Bloqueio seguro: NÃO é falha. Sai 0.
    console.log(
      "NÃO EXECUTADO: falta opt-in/configuração (sem flags/ACK/label). Ausentes: " +
        optIn.missing.join(", "),
    );
    return 0;
  }

  // Defesa em profundidade: revalida via config (sk_test, sandbox, write enabled).
  const config = loadStripeConfig(env);
  if (!isStripeExternalWriteAllowed(config)) {
    console.log("NÃO EXECUTADO: configuração Stripe não permite escrita sandbox (bloqueio seguro).");
    return 0;
  }

  if (wantCleanup) {
    // Cleanup é um subcomando separado e explícito, porém este harness NÃO executa
    // cancelamento real. Tanto --cleanup quanto --cleanup --execute apenas
    // DESCREVEM o PLANO (cancelar a subscription sandbox + marcar refs encerradas
    // via audit, sem apagar audit/refs). O cancelamento/encerramento real é MANUAL
    // via runbook (ADR-005 D5: 'nunca inventa credencial'); nenhum efeito acontece
    // aqui.
    console.log(
      wantExecute
        ? "[cleanup --execute] PLANO (não executado): cancela a subscription sandbox e marca refs encerradas (audit), sem apagar histórico. Siga o runbook para efetivar manualmente."
        : "[cleanup dry-run] PLANO (não executado): cancela a subscription sandbox e marca refs encerradas (audit), sem apagar histórico. Use --cleanup --execute para ver o plano de efetivação (a execução real é manual via runbook).",
    );
    return 0;
  }

  // DRY-RUN por padrão: só descreve o PLANO; nenhuma escrita real (nem com --execute).
  if (!wantExecute) {
    const sampleId = "ba_remote_smoke";
    console.log("[dry-run] opt-in completo. PLANO de provisionamento sandbox (não executado):");
    console.log(`  - Customer sintético: ${buildSyntheticSandboxEmail(sampleId)} (metadata mínima roomix_*)`);
    console.log("  - Subscription: exige Customer + Price mapeado E validado (validation_status='valid')");
    console.log("  - --execute apenas IMPRIME o plano e remete ao runbook; a escrita sandbox REAL é MANUAL.");
    console.log("  - IDs externos serão SANITIZADOS na saída (ex.: " + sanitizeExternalId("cus_EXEMPLO") + ").");
    return 0;
  }

  // --execute: GATING + PLANO, NÃO executor. A escrita real exigiria a injeção do
  // provider com fetch real + aprovação humana + run id. Este harness NÃO inventa
  // credencial nem aprovação e NÃO chama a Stripe; o operador efetiva manualmente
  // via runbook (ADR-005 D5). Mantemos o passo explícito e auditável.
  console.log(
    "[execute] PLANO (não executado): opt-in completo, porém este harness não fabrica " +
      "aprovação humana/credencial e NÃO escreve na Stripe. Siga o runbook " +
      "(specs/003-stripe-sandbox-controlled-provisioning/runbook-stripe-provisioning.md) " +
      "para o provisionamento controlado real (manual).",
  );
  return 0;
};

if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      // Erro inesperado NÃO vaza segredo: só nome do erro.
      console.error(
        "remote-smoke erro inesperado:",
        error instanceof Error ? error.name : "unknown",
      );
      process.exit(1);
    });
}
