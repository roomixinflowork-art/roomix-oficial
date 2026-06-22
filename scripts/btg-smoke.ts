// Smoke OFFLINE — BTG Pactual (Roomix Billing 006, Incremento I3). Domínio A.
//
// SEM REDE, SEM SEGREDO REAL. Um guard GLOBAL substitui globalThis.fetch por uma
// função que EXPLODE — qualquer chamada de rede falha o smoke (prova de 0 rede).
// Usa um SQLite TEMPORÁRIO por PID; roda as migrations no próprio processo e
// REMOVE o arquivo (+ WAL/SHM) no fim.
//
// PROVA:
//   • config BTG desabilitada por padrão (falha segura, sem env).
//   • client secret / chave de cripto / webhook secret só via getter — NUNCA
//     aparecem em JSON.stringify(config).
//   • OAuth state + PKCE gerados e VALIDADOS (rejeita state ausente/expirado/
//     divergente; PKCE S256 confere).
//   • token encrypt/decrypt round-trip (ciphertext != claro; decifra idêntico);
//     token NUNCA em saída serializável (record público sem token; tabela sem claro).
//   • capability-detection: createPixCharge/createPaymentLink/getCharge/reconcile
//     LANÇAM awaiting_btg_enablement SEM montar request (0 fetch).
//   • migrations aplicam (btg_oauth_connections / btg_oauth_states).
//   • zero Domínio B em server/billing/btg/* + migrations BTG.
//   • nenhum segredo/token/PII em log/persistência.
//
// Rodar: `npx tsx scripts/btg-smoke.ts`. Exit 0 = tudo verde.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- Guard GLOBAL de fetch: zero rede. Qualquer chamada explode. -------------
const ORIGINAL_FETCH_DESCRIPTOR = Object.getOwnPropertyDescriptor(globalThis, "fetch");
let fetchCalls = 0;
const explodingFetch = (() => {
  fetchCalls += 1;
  throw new Error("NETWORK FORBIDDEN IN BTG SMOKE");
}) as unknown as typeof fetch;
(globalThis as { fetch: typeof fetch }).fetch = explodingFetch;

// --- DB temporário: configurar ANTES de qualquer import que leia DATABASE_URL --
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_btg_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_btg_smoke_${process.pid}.sqlite`);
const TMP_DB_SIDECARS = [TMP_DB_ABS, `${TMP_DB_ABS}-wal`, `${TMP_DB_ABS}-shm`, `${TMP_DB_ABS}-journal`];

const removeTempDb = () => {
  for (const f of TMP_DB_SIDECARS) {
    try {
      if (fs.existsSync(f)) fs.rmSync(f, { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }
};

removeTempDb();
process.env.DATABASE_URL = `file:${TMP_DB_REL}`;
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
delete process.env.NODE_ENV;

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import {
  loadBtgConfig,
  isBtgConfigured,
  isBtgWriteAllowed,
  BtgConfigError,
  type BtgConfigEnv,
} from "../server/billing/btg/btgConfig.ts";
import {
  createSqliteBtgTokenStore,
  encryptTokenValue,
  decryptTokenValue,
} from "../server/billing/btg/btgTokenStore.ts";
import { createBtgOAuthService, BtgOAuthError, _internals } from "../server/billing/btg/btgOAuth.ts";
import { createBtgProvider } from "../server/billing/btg/btgProvider.ts";
import {
  BtgCapabilityUnavailableError,
  BtgCapabilityRoutedError,
} from "../server/billing/btg/btgCapabilities.ts";
import crypto from "node:crypto";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let failures = 0;
let passes = 0;
const check = (label: string, fn: () => void | Promise<void>) =>
  Promise.resolve()
    .then(fn)
    .then(() => {
      passes += 1;
      console.log(`  ok  ${label}`);
    })
    .catch((e) => {
      failures += 1;
      console.error(`FAIL  ${label}: ${e instanceof Error ? e.message : String(e)}`);
    });

// Segredos SINTÉTICOS — jamais reais. Nunca saem deste processo.
const TEST_CLIENT_SECRET = "btg_client_secret_SYNTHETIC_local_only_xyz";
const TEST_ENC_KEY = "btg_token_enc_key_SYNTHETIC_local_only_0123456789";
const TEST_WEBHOOK_SECRET = "btg_webhook_secret_SYNTHETIC_local_only_abc";

// Env BTG configurado (OAuth pronto) SINTÉTICO.
const readyEnv = (over: Partial<BtgConfigEnv> = {}): BtgConfigEnv => ({
  BTG_ENABLED: "true",
  BTG_MODE: "sandbox",
  BTG_CLIENT_ID: "btg-client-id-synthetic",
  BTG_CLIENT_SECRET: TEST_CLIENT_SECRET,
  BTG_REDIRECT_URI: "https://app.roomix.local/billing/btg/callback",
  BTG_API_BASE_URL: "https://api.sandbox.btg.example/v1",
  BTG_AUTH_BASE_URL: "https://auth.sandbox.btg.example/oauth",
  BTG_TOKEN_ENCRYPTION_KEY: TEST_ENC_KEY,
  BTG_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  BTG_PIX_DYNAMIC_ENABLED: "false",
  BTG_PAYMENT_LINK_ENABLED: "false",
  BTG_PIX_AUTOMATIC_ENABLED: "false",
  BTG_RECONCILIATION_ENABLED: "false",
  BTG_LIVE_WRITES_ENABLED: "false",
  BTG_SANDBOX_WRITES_ENABLED: "false",
  ...over,
});

// ---------------------------------------------------------------------------
// Setup: migrations no DB temporário
// ---------------------------------------------------------------------------

let db: RoomixDatabase | null = null;
const migration = await runConfiguredMigrations();
assert(
  migration.applied.some((m) => m.includes("btg_oauth_and_refs")) ||
    migration.skipped.some((m) => m.includes("btg_oauth_and_refs")),
  "migration btg_oauth_and_refs deve estar disponível",
);
db = openRoomixDatabase();

// ===========================================================================
// CASO 1 — config DESABILITADA POR PADRÃO
// ===========================================================================
await check("01 · config BTG desabilitada por padrão (sem env) — falha segura", () => {
  const cfg = loadBtgConfig({});
  assert.equal(cfg.enabled, false, "enabled deve ser false por padrão");
  assert.equal(isBtgConfigured(cfg), false, "não pode estar configured sem env");
  assert.equal(isBtgWriteAllowed(cfg), false, "escrita não pode estar permitida");
  assert.equal(cfg.getClientSecret(), null, "nunca expõe client secret quando desabilitado");
  assert.equal(cfg.getTokenEncryptionKey(), null, "nunca expõe chave de cripto quando desabilitado");
  assert.throws(() => cfg.assertBtgReady(), BtgConfigError);
  try {
    cfg.assertBtgReady();
  } catch (e) {
    assert.equal((e as BtgConfigError).code, "BTG_DISABLED");
  }
});

// ===========================================================================
// CASO 2 — segredos SÓ via getter; NUNCA em JSON.stringify
// ===========================================================================
await check("02 · segredos só via getter — não aparecem em JSON.stringify(config)", () => {
  const cfg = loadBtgConfig(readyEnv());
  assert.equal(isBtgConfigured(cfg), true, "config pronta");
  // Getters devolvem o valor (uso backend).
  assert.equal(cfg.getClientSecret(), TEST_CLIENT_SECRET);
  assert.equal(cfg.getTokenEncryptionKey(), TEST_ENC_KEY);
  assert.equal(cfg.getWebhookSecret(), TEST_WEBHOOK_SECRET);
  // Mas a serialização NUNCA contém nenhum segredo.
  const serialized = JSON.stringify(cfg);
  assert(!serialized.includes(TEST_CLIENT_SECRET), "client secret NÃO pode estar no JSON da config");
  assert(!serialized.includes(TEST_ENC_KEY), "chave de cripto NÃO pode estar no JSON da config");
  assert(!serialized.includes(TEST_WEBHOOK_SECRET), "webhook secret NÃO pode estar no JSON da config");
  // Só booleans de presença são expostos.
  assert(serialized.includes("\"clientSecretPresent\":true"));
  assert(serialized.includes("\"tokenEncryptionKeyPresent\":true"));
  assert(serialized.includes("\"webhookSecretPresent\":true"));
});

// ===========================================================================
// CASO 3 — config incompleta -> erro tipado específico
// ===========================================================================
await check("03 · config incompleta -> erro tipado específico (sem segredo)", () => {
  const noSecret = loadBtgConfig(readyEnv({ BTG_CLIENT_SECRET: "" }));
  try {
    noSecret.assertBtgReady();
    assert.fail("deveria lançar");
  } catch (e) {
    assert.equal((e as BtgConfigError).code, "BTG_CLIENT_SECRET_MISSING");
  }
  const noKey = loadBtgConfig(readyEnv({ BTG_TOKEN_ENCRYPTION_KEY: "" }));
  try {
    noKey.assertBtgReady();
    assert.fail("deveria lançar");
  } catch (e) {
    assert.equal((e as BtgConfigError).code, "BTG_TOKEN_ENCRYPTION_KEY_MISSING");
  }
  const badMode = loadBtgConfig(readyEnv({ BTG_MODE: "weird" }));
  try {
    badMode.assertBtgReady();
    assert.fail("deveria lançar");
  } catch (e) {
    assert.equal((e as BtgConfigError).code, "BTG_MODE_INVALID");
  }
});

// ===========================================================================
// CASO 4 — token encrypt/decrypt round-trip (cipher != claro; decifra igual)
// ===========================================================================
await check("04 · cripto de token round-trip (AES-256-GCM via scrypt)", () => {
  const plain = "btg_access_token_SYNTHETIC_value_to_encrypt_987";
  const enc = encryptTokenValue(plain, TEST_ENC_KEY);
  assert(enc.ciphertext.length > 0 && enc.iv.length > 0 && enc.tag.length > 0);
  assert.notEqual(enc.ciphertext, plain, "ciphertext deve diferir do texto claro");
  assert(!enc.ciphertext.includes(plain), "ciphertext não pode conter o texto claro");
  const back = decryptTokenValue(enc.ciphertext, enc.iv, enc.tag, TEST_ENC_KEY);
  assert.equal(back, plain, "decifra deve devolver o texto claro idêntico");
  // Chave errada -> falha (não devolve o claro).
  assert.throws(() => decryptTokenValue(enc.ciphertext, enc.iv, enc.tag, "chave_errada"));
  // IVs distintos por chamada (não-determinístico no ciphertext).
  const enc2 = encryptTokenValue(plain, TEST_ENC_KEY);
  assert.notEqual(enc.iv, enc2.iv, "cada cifra usa IV próprio");
});

// ===========================================================================
// CASO 5 — token store: persiste cifrado; record público SEM token; tabela SEM claro
// ===========================================================================
await check("05 · token store cifra em repouso; record público nunca expõe token", async () => {
  const cfg = loadBtgConfig(readyEnv());
  const store = createSqliteBtgTokenStore(db!, cfg);
  const ACCESS = "btg_access_SYNTHETIC_store_test_111";
  const REFRESH = "btg_refresh_SYNTHETIC_store_test_222";
  const rec = await store.storeTokens({
    tenantId: "tenant-A",
    environment: "sandbox",
    tokens: { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: null, scopes: "pix.read" },
  });
  // Record público: sem tokens em claro.
  const recJson = JSON.stringify(rec);
  assert(!recJson.includes(ACCESS), "record público NÃO pode conter access token");
  assert(!recJson.includes(REFRESH), "record público NÃO pode conter refresh token");
  assert.equal(rec.hasAccessToken, true);
  assert.equal(rec.hasRefreshToken, true);
  // getTokens (uso backend) devolve os valores em claro.
  const got = await store.getTokens("tenant-A", "sandbox");
  assert.equal(got?.accessToken, ACCESS);
  assert.equal(got?.refreshToken, REFRESH);
  // A tabela NUNCA guarda o claro.
  const rows = db!.prepare("SELECT * FROM btg_oauth_connections").all() as Array<Record<string, unknown>>;
  const dump = JSON.stringify(rows);
  assert(!dump.includes(ACCESS), "tabela NÃO pode conter access token em claro");
  assert(!dump.includes(REFRESH), "tabela NÃO pode conter refresh token em claro");
  // Upsert idempotente: mesma chave (tenant, env) não duplica linha.
  await store.storeTokens({
    tenantId: "tenant-A",
    environment: "sandbox",
    tokens: { accessToken: "rotacionado_333", refreshToken: REFRESH, expiresAt: null, scopes: null },
  });
  const count = db!
    .prepare("SELECT COUNT(*) AS n FROM btg_oauth_connections WHERE tenant_id = ? AND environment = ?")
    .get("tenant-A", "sandbox") as { n: number };
  assert.equal(count.n, 1, "upsert idempotente: uma linha por (tenant, env)");
  // clearTokens (disconnect) remove.
  await store.clearTokens("tenant-A", "sandbox");
  assert.equal(await store.getTokens("tenant-A", "sandbox"), null);
});

// ===========================================================================
// CASO 6 — PKCE S256 e state gerados; URL config-driven; state persistido
// ===========================================================================
await check("06 · OAuth: PKCE S256 + state CSPRNG; URL montada de BTG_AUTH_BASE_URL", async () => {
  const cfg = loadBtgConfig(readyEnv());
  const oauth = createBtgOAuthService({ config: cfg, tokenStore: createSqliteBtgTokenStore(db!, cfg) });
  const { authorizationUrl, state } = await oauth.buildAuthorizationUrl({ tenantId: "tenant-B" });
  // URL vem da config (não hardcoded). Path do contrato §2.1: /oauth2/authorize.
  assert(
    authorizationUrl.startsWith("https://auth.sandbox.btg.example/oauth/oauth2/authorize?"),
    "URL config-driven com path /oauth2/authorize do contrato",
  );
  const url = new URL(authorizationUrl);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "btg-client-id-synthetic");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert(url.searchParams.get("code_challenge"), "deve haver code_challenge");
  assert.equal(url.searchParams.get("state"), state);
  // state persistido em btg_oauth_states; verifier NÃO em claro.
  const row = db!.prepare("SELECT * FROM btg_oauth_states WHERE state = ?").get(state) as
    | Record<string, unknown>
    | undefined;
  assert(row, "state deve estar persistido");
  assert(row!.code_verifier_enc, "verifier cifrado presente");
  // Nenhum segredo na URL.
  assert(!authorizationUrl.includes(TEST_CLIENT_SECRET), "URL NÃO pode conter client secret");
  // PKCE: prova direta que challenge = S256(verifier).
  const verifier = _internals.generateCodeVerifier();
  const challenge = _internals.deriveCodeChallengeS256(verifier);
  const expected = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  assert.equal(challenge, expected, "code_challenge = BASE64URL(SHA256(verifier))");
});

// ===========================================================================
// CASO 7 — callback rejeita state AUSENTE / DIVERGENTE / EXPIRADO / JÁ-USADO
// ===========================================================================
await check("07 · callback valida state (rejeita ausente/divergente/expirado/reuso)", async () => {
  const cfg = loadBtgConfig(readyEnv());
  const oauth = createBtgOAuthService({
    config: cfg,
    tokenStore: createSqliteBtgTokenStore(db!, cfg),
    // fetch que EXPLODE: a validação de state falha ANTES de qualquer rede.
    fetchImpl: (() => {
      throw new Error("NETWORK FORBIDDEN IN SMOKE");
    }) as unknown as typeof fetch,
  });
  // (a) state ausente.
  await assert.rejects(
    () => oauth.handleCallback({ code: "auth_code_x", state: "" }),
    (e: unknown) => e instanceof BtgOAuthError && (e as BtgOAuthError).code === "BTG_OAUTH_STATE_MISSING",
  );
  // (b) code ausente.
  await assert.rejects(
    () => oauth.handleCallback({ code: "", state: "some_state" }),
    (e: unknown) => e instanceof BtgOAuthError && (e as BtgOAuthError).code === "BTG_OAUTH_CODE_MISSING",
  );
  // (c) state divergente (nunca emitido).
  await assert.rejects(
    () => oauth.handleCallback({ code: "auth_code_x", state: "never_issued_state" }),
    (e: unknown) => e instanceof BtgOAuthError && (e as BtgOAuthError).code === "BTG_OAUTH_STATE_INVALID",
  );
  // (d) state EXPIRADO: insere um state com expires_at no passado e tenta usar.
  const expiredState = "expired_state_synthetic";
  const encV = encryptTokenValue("verifier_synthetic", TEST_ENC_KEY);
  db!
    .prepare(
      `INSERT INTO btg_oauth_states
        (state, code_verifier_enc, code_verifier_iv, code_verifier_tag, tenant_id, environment, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      expiredState,
      encV.ciphertext,
      encV.iv,
      encV.tag,
      "tenant-C",
      "sandbox",
      new Date(Date.now() - 60_000).toISOString(),
      new Date(Date.now() - 120_000).toISOString(),
    );
  await assert.rejects(
    () => oauth.handleCallback({ code: "auth_code_x", state: expiredState }),
    (e: unknown) => e instanceof BtgOAuthError && (e as BtgOAuthError).code === "BTG_OAUTH_STATE_INVALID",
  );
  // single-use: o state expirado foi removido na tentativa.
  const stillThere = db!.prepare("SELECT state FROM btg_oauth_states WHERE state = ?").get(expiredState);
  assert.equal(stillThere, undefined, "state consumido (single-use) é removido");
  // (e) reuso: emite um state válido, consome-o uma vez (vai falhar no token
  // exchange porque o fetch explode), e a segunda tentativa deve ser STATE_INVALID.
  const { state: freshState } = await oauth.buildAuthorizationUrl({ tenantId: "tenant-D" });
  await assert.rejects(() => oauth.handleCallback({ code: "auth_code_y", state: freshState })); // consome
  await assert.rejects(
    () => oauth.handleCallback({ code: "auth_code_y", state: freshState }),
    (e: unknown) => e instanceof BtgOAuthError && (e as BtgOAuthError).code === "BTG_OAUTH_STATE_INVALID",
    "reuso do mesmo state deve ser rejeitado",
  );
});

// ===========================================================================
// CASO 8 — portas abstratas do provider direcionam ao serviço dedicado (0 fetch)
// ===========================================================================
await check("08 · provider charge ports => routed-to-dedicated-service (0 request); pix automático awaiting", async () => {
  const fetchBefore = fetchCalls;
  const cfg = loadBtgConfig(readyEnv());
  const provider = createBtgProvider({ config: cfg });
  // Pix/link/charge/reconcile agora são REAIS (gated): as portas abstratas do
  // provider direcionam ao serviço dedicado (que carrega tenant/approval) — SEM
  // montar request aqui.
  await assert.rejects(
    () => provider.createPixCharge({ internalChargeId: "binv-1", amountCents: 29900, currency: "BRL" }),
    (e: unknown) =>
      e instanceof BtgCapabilityRoutedError && (e as BtgCapabilityRoutedError).capability === "pix_dynamic",
  );
  await assert.rejects(
    () => provider.createPaymentLink({ internalChargeId: "binv-2", amountCents: 10000, currency: "BRL" }),
    (e: unknown) =>
      e instanceof BtgCapabilityRoutedError && (e as BtgCapabilityRoutedError).capability === "payment_link",
  );
  await assert.rejects(
    () => provider.getCharge("ext_charge_1"),
    (e: unknown) => e instanceof BtgCapabilityRoutedError,
  );
  await assert.rejects(
    () => provider.reconcile({ internalChargeId: "binv-3" }),
    (e: unknown) => e instanceof BtgCapabilityRoutedError,
  );
  // getInvoice/getSubscription (leitura de objeto externo) seguem awaiting.
  await assert.rejects(
    () => provider.getInvoice("ext_inv_1"),
    (e: unknown) => e instanceof BtgCapabilityUnavailableError,
  );
  // ZERO fetch ao longo de todas as chamadas.
  assert.equal(fetchCalls, fetchBefore, "nenhuma chamada de rede nas portas do provider");
});

// ===========================================================================
// CASO 9 — status()/capabilities() reportam estados sem segredo
// ===========================================================================
await check("09 · status/capabilities: oauth standards_ready, cobranças gated_real (sem segredo)", async () => {
  const cfg = loadBtgConfig(readyEnv());
  const provider = createBtgProvider({ config: cfg });
  const status = await provider.status();
  assert.equal(status.provider, "btg");
  assert.equal(status.connected, true);
  assert.equal(status.mode, "sandbox");
  const caps = provider.capabilities();
  assert.equal(caps.oauth, "standards_ready");
  // Cobranças agora são REAIS porém GATED por config (gated_real).
  assert.equal(caps.pix_dynamic, "gated_real");
  assert.equal(caps.payment_link, "gated_real");
  assert.equal(caps.webhook, "gated_real");
  assert.equal(caps.reconciliation, "gated_real");
  // Pix automático segue sem endpoint oficial documentado.
  assert.equal(caps.pix_automatic, "awaiting_btg_enablement");
  // Nenhum segredo em status/capabilities serializados.
  const dump = JSON.stringify({ status, caps });
  assert(!dump.includes(TEST_CLIENT_SECRET));
  assert(!dump.includes(TEST_ENC_KEY));
  assert(!dump.includes(TEST_WEBHOOK_SECRET));
  // status desabilitado quando config off.
  const off = createBtgProvider({ config: loadBtgConfig({}) });
  const offStatus = await off.status();
  assert.equal(offStatus.connected, false);
  assert.equal(off.capabilities().oauth, "disabled");
});

// ===========================================================================
// CASO 10 — migrations aplicaram (tabelas presentes; colunas de cripto)
// ===========================================================================
await check("10 · migrations BTG aplicaram (btg_oauth_connections / btg_oauth_states)", () => {
  const tables = db!
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'btg_%'")
    .all() as Array<{ name: string }>;
  const names = tables.map((t) => t.name);
  assert(names.includes("btg_oauth_connections"), "btg_oauth_connections deve existir");
  assert(names.includes("btg_oauth_states"), "btg_oauth_states deve existir");
  const connCols = (db!.prepare("PRAGMA table_info(btg_oauth_connections)").all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  for (const col of ["encrypted_access_token", "encrypted_refresh_token", "token_iv", "token_tag"]) {
    assert(connCols.includes(col), `coluna ${col} esperada`);
  }
  // Sem coluna de token em claro.
  assert(
    !connCols.some((n) => /access_token$/.test(n) && !n.startsWith("encrypted_")),
    "não pode existir coluna de access token em claro",
  );
});

// ===========================================================================
// CASO 11 — ZERO referência ao Domínio B (análise estática)
// ===========================================================================
await check("11 · zero referência ao Domínio B em server/billing/btg/* + migrations BTG", () => {
  const forbidden = [
    "payment_records",
    "payment_gateway_connections",
    "payment_webhook_events",
    "mercado_pago",
    "mercadopago",
    "infinitepay",
    "infinite_pay",
    "roomix_direct",
  ];
  const files: string[] = [];
  const btgDir = path.join(ROOT, "server", "billing", "btg");
  for (const e of fs.readdirSync(btgDir, { withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith(".ts")) files.push(path.join(btgDir, e.name));
  }
  files.push(
    path.join(ROOT, "server", "db", "migrations", "postgres", "041_btg_oauth_and_refs.sql"),
    path.join(ROOT, "server", "db", "migrations", "sqlite", "042_btg_oauth_and_refs.sql"),
  );
  assert(files.length >= 7, "deve haver os arquivos BTG + migrations");
  for (const f of files) {
    const isSql = f.endsWith(".sql");
    const code = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(isSql ? /--.*$/gm : /\/\/.*$/gm, " ")
      .toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${path.basename(f)} referencia (em código) o Domínio B: ${token}`);
    }
  }
});

// ===========================================================================
// CASO 12 — nenhum segredo/token em log ao longo do smoke (varredura final)
// ===========================================================================
await check("12 · varredura final: nenhum segredo/token em persistência serializada", () => {
  const tables = ["btg_oauth_connections", "btg_oauth_states"];
  for (const t of tables) {
    const rows = db!.prepare(`SELECT * FROM ${t}`).all() as Array<Record<string, unknown>>;
    const dump = JSON.stringify(rows);
    assert(!dump.includes(TEST_CLIENT_SECRET), `${t} NÃO pode conter client secret`);
    assert(!dump.includes(TEST_ENC_KEY), `${t} NÃO pode conter a chave de cripto`);
    assert(!dump.includes(TEST_WEBHOOK_SECRET), `${t} NÃO pode conter webhook secret`);
  }
  // Confirma que o guard de rede nunca foi acionado.
  assert.equal(fetchCalls, 0, "ZERO chamadas de rede no smoke inteiro");
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

try {
  db?.close();
} catch {
  /* ignore */
}
removeTempDb();
if (ORIGINAL_FETCH_DESCRIPTOR) {
  Object.defineProperty(globalThis, "fetch", ORIGINAL_FETCH_DESCRIPTOR);
}

const total = passes + failures;
if (failures > 0) {
  console.error(`\n[btg:smoke] ${failures}/${total} verificação(ões) falharam.`);
  process.exit(1);
}
console.log(
  `\n[btg:smoke] BTG Pactual (006 / I3) — ${passes}/${total} verificações passaram (offline, sem rede, sem segredo real; BTG disabled by default; capability-detection; zero endpoint inventado).`,
);
process.exit(0);
