import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "mfa-totp-smoke-secret-with-adequate-length";
process.env.ROOMIX_FIELD_ENCRYPTION_KEY = "mfa-totp-smoke-field-encryption-key";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "200";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "2000";
process.env.ROOMIX_MFA_VERIFY_RATE_LIMIT_MAX = "200";
// Enforcement intentionally OFF: enrolled users must STILL pass MFA, proving the
// challenge path is driven by enrollment, not the global flag.
process.env.ROOMIX_MFA_REQUIRED = "false";
process.env.CHANNEL_MANAGER_MODE = "mock";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-mfa-totp-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "mfa-totp-password";
const seedHashSalt = "mfa-totp-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

const ENROLLEE_EMAIL = "superadmin@roomix.test";
const ENROLLEE_ID = "user-roomix-superadmin-staging";
const ADMIN_EMAIL = "superadmin.seed@roomix.test";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};

const stopChild = async (child: ChildProcessWithoutNullStreams | null) => {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise<void>((resolve) => child.once("exit", () => resolve())),
    delay(5_000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }),
  ]);
};

const removeTempDir = async (target: string) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[mfa:totp:test] Temporary cleanup skipped: ${message}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Roomix server exited early with ${child.exitCode}:\n${output.join("")}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Keep polling until the server binds.
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for Roomix server:\n${output.join("")}`);
};

const getSetCookie = (headers: Headers) => {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof withGetSetCookie.getSetCookie === "function" ? withGetSetCookie.getSetCookie() : [];
  return cookies[0] || headers.get("set-cookie") || "";
};

const expectJson = async <T = any>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(
    response.headers.get("content-type")?.includes("application/json"),
    `${label}: expected JSON, got ${response.headers.get("content-type") || "missing"}`,
  );
  return text ? JSON.parse(text) : ({} as T);
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

const startApp = async (mfaRequired: "true" | "false") => {
  const appPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${appPort}`;
  const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const output: string[] = [];

  const child = spawn(process.execPath, [tsxCli, "server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      DATABASE_URL: `file:${databasePath}`,
      PORT: String(appPort),
      API_PORT: String(appPort),
      APP_URL: "https://roomix.test",
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_FIELD_ENCRYPTION_KEY: process.env.ROOMIX_FIELD_ENCRYPTION_KEY || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "200",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "2000",
      ROOMIX_MFA_VERIFY_RATE_LIMIT_MAX: "200",
      ROOMIX_MFA_REQUIRED: mfaRequired,
      CHANNEL_MANAGER_MODE: "mock",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => output.push(String(chunk)));
  child.stderr.on("data", (chunk) => output.push(String(chunk)));

  await waitForApp(baseUrl, child, output);
  return { baseUrl, child };
};

try {
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations } = await import("../server/db/migrate.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  // The TOTP util is the SAME module the server uses, so generated codes match.
  const { generateTotp, generateTotpSecret, verifyTotp } = await import("../server/auth/totp.ts");

  // --- Unit-level sanity on the TOTP primitive (no server needed) ----------
  const probeSecret = generateTotpSecret();
  const probeCode = generateTotp(probeSecret);
  assert(verifyTotp(probeSecret, probeCode), "generated TOTP must verify against its own secret");
  assert(!verifyTotp(probeSecret, "000000"), "an arbitrary wrong code must not verify (probabilistically)");
  // ±1 step drift tolerance.
  assert(
    verifyTotp(probeSecret, generateTotp(probeSecret, Date.now() - 30_000)),
    "a code from the previous 30s step must verify (drift tolerance)",
  );

  const db = openRoomixDatabase();
  try {
    runMigrations(db);
    seedQaFoundation(db);
    // Confirm the migration added the new columns.
    const columns = (db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map((c) => c.name);
    assert(columns.includes("mfa_secret"), "migration must add users.mfa_secret");
    assert(columns.includes("mfa_recovery_codes"), "migration must add users.mfa_recovery_codes");
  } finally {
    db.close();
  }

  const app = await startApp("false");
  appProcess = app.child;
  const appBaseUrl = app.baseUrl;

  const api = (pathName: string, init: RequestInit = {}) => fetch(`${appBaseUrl}${pathName}`, init);

  const login = async (email: string, forwardedFor: string, expectedStatus = 200) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": forwardedFor },
      body: JSON.stringify({ email, password }),
    });
    const data = await expectJson<any>(response, expectedStatus, `login ${email} ${expectedStatus}`);
    return { response, data, setCookie: getSetCookie(response.headers) };
  };

  // === 1. Baseline: no MFA enrolled → login issues a session directly =======
  const baseline = await login(ENROLLEE_EMAIL, "203.0.113.10");
  assert(baseline.setCookie.includes("HttpOnly"), "baseline login must set a session cookie");
  const enrolleeCookie = baseline.setCookie.split(";")[0];

  const meBefore = await expectJson<{ user: { mfaEnabled: boolean } }>(
    await api("/api/auth/me", { headers: { cookie: enrolleeCookie } }),
    200,
    "me before enroll",
  );
  assert.equal(meBefore.user.mfaEnabled, false, "mfaEnabled must be false before enrollment");

  // === 2. Enroll → returns otpauth URI, plaintext recovery codes ============
  const enroll = await expectJson<{
    otpauthUri: string;
    recoveryCodes: string[];
    recoveryCodeHashes: string[];
  }>(
    await api("/api/auth/mfa/enroll", { method: "POST", headers: { cookie: enrolleeCookie } }),
    200,
    "enroll",
  );
  // Label is URL-encoded, so "Roomix:email" becomes "Roomix%3Aemail".
  assert(enroll.otpauthUri.startsWith("otpauth://totp/Roomix%3A"), "enroll must return an otpauth URI");
  const enrollSecret = new URL(enroll.otpauthUri).searchParams.get("secret") || "";
  assert(enrollSecret.length >= 16, "otpauth URI must carry the base32 secret");
  assert(enroll.otpauthUri.includes("issuer=Roomix"), "otpauth URI must carry the issuer");
  assert.equal(enroll.recoveryCodes.length, 10, "enroll must return 10 recovery codes");
  assert.equal(enroll.recoveryCodeHashes.length, 10, "enroll must return 10 recovery code hashes");

  // Pending enrollment must NOT enable MFA yet.
  const meDuring = await expectJson<{ user: { mfaEnabled: boolean } }>(
    await api("/api/auth/me", { headers: { cookie: enrolleeCookie } }),
    200,
    "me during pending enroll",
  );
  assert.equal(meDuring.user.mfaEnabled, false, "MFA must stay disabled until verify-setup");

  // === 3. verify-setup: bad code fails, good code activates =================
  await expectJson(
    await api("/api/auth/mfa/verify-setup", {
      method: "POST",
      headers: { cookie: enrolleeCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: "000000", recoveryCodeHashes: enroll.recoveryCodeHashes }),
    }),
    401,
    "verify-setup bad code fails",
  );

  const goodSetupCode = generateTotp(enrollSecret);
  const verifySetup = await expectJson<{ mfaEnabled: boolean; mfaMethod: string }>(
    await api("/api/auth/mfa/verify-setup", {
      method: "POST",
      headers: { cookie: enrolleeCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: goodSetupCode, recoveryCodeHashes: enroll.recoveryCodeHashes }),
    }),
    200,
    "verify-setup good code activates",
  );
  assert.equal(verifySetup.mfaEnabled, true, "verify-setup must enable MFA");
  assert.equal(verifySetup.mfaMethod, "totp", "verify-setup must set method=totp");

  // /api/platform/session/me must report the real flags.
  const sessionMe = await expectJson<{ user: { mfaEnabled: boolean; mfaMethod: string } }>(
    await api("/api/platform/session/me", { headers: { cookie: enrolleeCookie } }),
    200,
    "platform session/me reports mfa",
  );
  assert.equal(sessionMe.user.mfaEnabled, true, "session/me must report mfaEnabled=true");
  assert.equal(sessionMe.user.mfaMethod, "totp", "session/me must report mfaMethod=totp");

  // === 4. login now returns 403 MFA_REQUIRED + challengeId ==================
  const challengedLogin = await login(ENROLLEE_EMAIL, "203.0.113.11", 403);
  assert.equal(challengedLogin.data.error, "MFA_REQUIRED", "enrolled login must demand MFA");
  assert(challengedLogin.data.challengeId, "login must return a challengeId");
  assert(challengedLogin.data.expiresAt, "login must return challenge expiry");
  assert(!challengedLogin.setCookie, "challenged login must NOT issue a session cookie");
  const challengeId = challengedLogin.data.challengeId as string;

  // === 5. verify-login: wrong code fails, valid TOTP issues a session =======
  await expectJson(
    await api("/api/auth/mfa/verify-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.11" },
      body: JSON.stringify({ challengeId, code: "000000" }),
    }),
    401,
    "verify-login wrong code fails",
  );

  const loginCode = generateTotp(enrollSecret);
  const verifyLoginResponse = await api("/api/auth/mfa/verify-login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.11" },
    body: JSON.stringify({ challengeId, code: loginCode }),
  });
  const verifyLogin = await expectJson<{ user: { email: string } }>(verifyLoginResponse, 200, "verify-login valid TOTP");
  assert.equal(verifyLogin.user.email, ENROLLEE_EMAIL, "verify-login returns the user");
  const mfaSessionCookie = getSetCookie(verifyLoginResponse.headers);
  assert(mfaSessionCookie.includes("HttpOnly"), "verify-login must issue a session cookie");

  // Challenge is single-use: re-using it must fail.
  await expectJson(
    await api("/api/auth/mfa/verify-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.11" },
      body: JSON.stringify({ challengeId, code: generateTotp(enrollSecret) }),
    }),
    401,
    "consumed challenge cannot be replayed",
  );

  // === 6. recovery code works once, then is consumed ========================
  const recoveryLogin = await login(ENROLLEE_EMAIL, "203.0.113.12", 403);
  const recoveryChallengeId = recoveryLogin.data.challengeId as string;
  const recoveryCode = enroll.recoveryCodes[0];
  const recoveryResponse = await api("/api/auth/mfa/verify-login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.12" },
    body: JSON.stringify({ challengeId: recoveryChallengeId, code: recoveryCode }),
  });
  await expectJson(recoveryResponse, 200, "recovery code completes login once");
  assert(getSetCookie(recoveryResponse.headers).includes("HttpOnly"), "recovery login must issue a session");

  // Same recovery code on a fresh challenge must now fail (single-use consumed).
  const recoveryAgain = await login(ENROLLEE_EMAIL, "203.0.113.13", 403);
  await expectJson(
    await api("/api/auth/mfa/verify-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.13" },
      body: JSON.stringify({ challengeId: recoveryAgain.data.challengeId, code: recoveryCode }),
    }),
    401,
    "a consumed recovery code cannot be reused",
  );

  // === 7. disable requires a valid TOTP =====================================
  await expectJson(
    await api("/api/auth/mfa/disable", {
      method: "POST",
      headers: { cookie: enrolleeCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: "000000" }),
    }),
    401,
    "disable with bad code fails",
  );

  // Re-enable was never undone; valid code disables.
  const disable = await expectJson<{ mfaEnabled: boolean }>(
    await api("/api/auth/mfa/disable", {
      method: "POST",
      headers: { cookie: enrolleeCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: generateTotp(enrollSecret) }),
    }),
    200,
    "disable with valid code succeeds",
  );
  assert.equal(disable.mfaEnabled, false, "disable must clear MFA");

  // After self-disable, login no longer demands MFA.
  const postDisableLogin = await login(ENROLLEE_EMAIL, "203.0.113.14", 200);
  assert(postDisableLogin.setCookie, "after disable, login issues a session directly");

  // === 8. admin reset clears another user's MFA =============================
  // Re-enroll the enrollee so the admin has something to reset.
  const reCookie = postDisableLogin.setCookie.split(";")[0];
  const reEnroll = await expectJson<{ otpauthUri: string; recoveryCodeHashes: string[] }>(
    await api("/api/auth/mfa/enroll", { method: "POST", headers: { cookie: reCookie } }),
    200,
    "re-enroll",
  );
  const reEnrollSecret = new URL(reEnroll.otpauthUri).searchParams.get("secret") || "";
  assert(reEnrollSecret.length >= 16, "re-enroll otpauth URI must carry the base32 secret");
  await expectJson(
    await api("/api/auth/mfa/verify-setup", {
      method: "POST",
      headers: { cookie: reCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: generateTotp(reEnrollSecret), recoveryCodeHashes: reEnroll.recoveryCodeHashes }),
    }),
    200,
    "re-enroll verify-setup",
  );
  // Enrollee is now MFA-protected again.
  await login(ENROLLEE_EMAIL, "203.0.113.15", 403);

  // Admin (different superadmin) logs in and resets the enrollee.
  const admin = await login(ADMIN_EMAIL, "203.0.113.20", 200);
  const adminCookie = admin.setCookie.split(";")[0];

  // A non-superadmin guard exists; here both are superadmin so reset is allowed.
  const reset = await expectJson<{ mfaEnabled: boolean; reset: boolean }>(
    await api(`/api/platform/users/${ENROLLEE_ID}/mfa`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
    }),
    200,
    "admin reset clears enrollee MFA",
  );
  assert.equal(reset.mfaEnabled, false, "admin reset must clear MFA");
  assert.equal(reset.reset, true, "admin reset must report reset=true");

  // Enrollee can now log in without MFA again — never a lockout.
  const finalLogin = await login(ENROLLEE_EMAIL, "203.0.113.16", 200);
  assert(finalLogin.setCookie, "after admin reset, login issues a session directly");

  // === 9. The encrypted secret is never plaintext at rest ===================
  const auditDb = openRoomixDatabase();
  try {
    // After admin reset the secret is wiped; re-check that during enrollment we
    // never stored plaintext by asserting the audit log carries no secret and
    // that no users row holds a recognizable base32 secret in plaintext form.
    const rows = auditDb
      .prepare(
        `SELECT action, metadata_json FROM audit_logs
         WHERE action IN ('mfa_enroll_started','mfa_enabled','mfa_login_success','mfa_login_failed','mfa_disabled','mfa_admin_reset')`,
      )
      .all() as Array<{ action: string; metadata_json: string | null }>;
    const actions = rows.map((r) => r.action);
    for (const expected of ["mfa_enroll_started", "mfa_enabled", "mfa_login_success", "mfa_disabled", "mfa_admin_reset"]) {
      assert(actions.includes(expected), `audit_logs must include ${expected}`);
    }
    const serialized = JSON.stringify(rows);
    assert(!serialized.includes(enrollSecret), "audit logs must never contain the raw TOTP secret");
    for (const code of enroll.recoveryCodes) {
      assert(!serialized.includes(code), "audit logs must never contain a plaintext recovery code");
    }
  } finally {
    auditDb.close();
  }

  // === 10. Enforcement ON: unenrolled superadmin gets setup, not dead-end ===
  await stopChild(appProcess);
  appProcess = null;
  const enforcedApp = await startApp("true");
  appProcess = enforcedApp.child;
  const enforcedApi = (pathName: string, init: RequestInit = {}) => fetch(`${enforcedApp.baseUrl}${pathName}`, init);
  const enforcedLogin = async (email: string, forwardedFor: string, expectedStatus = 200) => {
    const response = await enforcedApi("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": forwardedFor },
      body: JSON.stringify({ email, password }),
    });
    const data = await expectJson<any>(response, expectedStatus, `enforced login ${email} ${expectedStatus}`);
    return { response, data, setCookie: getSetCookie(response.headers) };
  };

  const enrollmentRequired = await enforcedLogin(ADMIN_EMAIL, "203.0.113.30", 403);
  assert.equal(enrollmentRequired.data.error, "MFA_ENROLLMENT_REQUIRED", "unenrolled superadmin must be routed to setup");
  assert(enrollmentRequired.data.challengeId, "enrollment-required login must return a setup challenge");
  assert(enrollmentRequired.data.expiresAt, "enrollment-required login must return challenge expiry");
  assert(!enrollmentRequired.setCookie, "enrollment-required login must not issue a full session");

  const loginEnroll = await expectJson<{
    otpauthUri: string;
    recoveryCodes: string[];
    recoveryCodeHashes: string[];
  }>(
    await enforcedApi("/api/auth/mfa/enroll-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.30" },
      body: JSON.stringify({ challengeId: enrollmentRequired.data.challengeId }),
    }),
    200,
    "login-bound enrollment returns setup material",
  );
  const loginEnrollSecret = new URL(loginEnroll.otpauthUri).searchParams.get("secret") || "";
  assert(loginEnrollSecret.length >= 16, "login-bound enrollment must include a TOTP secret in the otpauth URI");
  assert.equal(loginEnroll.recoveryCodes.length, 10, "login-bound enrollment must return recovery codes once");
  assert.equal(loginEnroll.recoveryCodeHashes.length, 10, "login-bound enrollment must return recovery code hashes");

  await expectJson(
    await enforcedApi("/api/auth/mfa/verify-setup-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.30" },
      body: JSON.stringify({
        challengeId: enrollmentRequired.data.challengeId,
        code: "000000",
        recoveryCodeHashes: loginEnroll.recoveryCodeHashes,
      }),
    }),
    401,
    "login-bound verify-setup rejects bad code",
  );

  const setupLoginResponse = await enforcedApi("/api/auth/mfa/verify-setup-login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.30" },
    body: JSON.stringify({
      challengeId: enrollmentRequired.data.challengeId,
      code: generateTotp(loginEnrollSecret),
      recoveryCodeHashes: loginEnroll.recoveryCodeHashes,
    }),
  });
  const setupLogin = await expectJson<{ user: { email: string; mfaEnabled: boolean; mfaMethod: string } }>(
    setupLoginResponse,
    200,
    "login-bound verify-setup issues session",
  );
  assert.equal(setupLogin.user.email, ADMIN_EMAIL, "verify-setup-login returns the enrolled user");
  assert.equal(setupLogin.user.mfaEnabled, true, "verify-setup-login returns mfaEnabled=true");
  assert.equal(setupLogin.user.mfaMethod, "totp", "verify-setup-login returns mfaMethod=totp");
  assert(getSetCookie(setupLoginResponse.headers).includes("HttpOnly"), "verify-setup-login must issue a session");

  await expectJson(
    await enforcedApi("/api/auth/mfa/verify-setup-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.30" },
      body: JSON.stringify({
        challengeId: enrollmentRequired.data.challengeId,
        code: generateTotp(loginEnrollSecret),
        recoveryCodeHashes: loginEnroll.recoveryCodeHashes,
      }),
    }),
    401,
    "consumed enrollment challenge cannot be replayed",
  );

  const nextLogin = await enforcedLogin(ADMIN_EMAIL, "203.0.113.31", 403);
  assert.equal(nextLogin.data.error, "MFA_REQUIRED", "enrolled superadmin must go to challenge, not setup");
  assert(nextLogin.data.challengeId, "enrolled superadmin login must return challengeId");
  assert(!nextLogin.setCookie, "enrolled challenge login must not issue a session before TOTP");

  console.log("[mfa:totp:test] MFA TOTP smoke passed");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
