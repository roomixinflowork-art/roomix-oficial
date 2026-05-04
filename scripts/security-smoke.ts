import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import express from "express";

process.env.NODE_ENV = "test";
process.env.ROOMIX_AUTH_SECRET = "security-smoke-secret-with-adequate-length";

const makeScryptHash = (password: string) => {
  const salt = "security-smoke-salt";
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
};

process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = makeScryptHash("correct-password");
process.env.ROOMIX_AUTH_OWNER_PROPERTY_IDS = "prop-a";
process.env.ROOMIX_AUTH_RECEPTION_PROPERTY_IDS = "prop-a";
process.env.ROOMIX_AUTH_HOUSEKEEPING_PROPERTY_IDS = "prop-a";

const security = await import("../server/security.ts");

const {
  AUTH_COOKIE_NAME,
  authenticateRequired,
  buildAuthUsersFromEnv,
  createMemoryRateGate,
  createRateLimiter,
  createSessionForUser,
  getAuditEvents,
  recordAuditEvent,
  requirePermission,
  requirePropertyAccess,
  sanitizeAuditDetails,
  validateUploadMetadata,
} = security;

const users = buildAuthUsersFromEnv();
const owner = users.find((user) => user.email === "owner@roomix.test");
const reception = users.find((user) => user.email === "reception@roomix.test");
const housekeeping = users.find((user) => user.email === "housekeeping@roomix.test");
const superadmin = users.find((user) => user.email === "superadmin@roomix.test");

assert(owner, "Owner user should be available");
assert(reception, "Reception user should be available");
assert(housekeeping, "Housekeeping user should be available");
assert(superadmin, "Superadmin user should be available");

const sessionCookie = (user: typeof owner) =>
  `${AUTH_COOKIE_NAME}=${encodeURIComponent(createSessionForUser(user!))}`;

const app = express();
app.use(express.json());

app.post(
  "/login-attempt",
  createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: "security-smoke-login" }),
  (_req, res) => res.status(401).json({ error: "INVALID_CREDENTIALS" }),
);

app.use(authenticateRequired);

app.get(
  "/reservations/:propertyId/:reservationId",
  requirePropertyAccess,
  requirePermission("reservations:read"),
  (req, res) => {
    recordAuditEvent(req, "reservation_read", "reservation", req.params.reservationId);
    res.json({ ok: true, propertyId: req.params.propertyId });
  },
);

app.post(
  "/reservations",
  requirePropertyAccess,
  requirePermission("reservations:write"),
  (req, res) => res.json({ ok: true, propertyId: req.security?.resolvedPropertyId }),
);

app.patch(
  "/guests/:propertyId/:guestId",
  requirePropertyAccess,
  requirePermission("guests:write"),
  (_req, res) => res.json({ ok: true }),
);

app.get(
  "/documents/:propertyId/:documentId",
  requirePropertyAccess,
  requirePermission("documents:read"),
  (_req, res) => res.json({ ok: true }),
);

app.get(
  "/finance/:propertyId",
  requirePropertyAccess,
  requirePermission("finance:read"),
  (_req, res) => res.json({ ok: true }),
);

app.get(
  "/rates/:propertyId",
  requirePropertyAccess,
  requirePermission("rates:read"),
  (_req, res) => res.json({ ok: true }),
);

app.post(
  "/rates/:propertyId/apply",
  requirePropertyAccess,
  requirePermission("rates:apply"),
  (_req, res) => res.json({ ok: true }),
);

app.patch(
  "/settings/:propertyId",
  requirePropertyAccess,
  requirePermission("settings:write"),
  (_req, res) => res.json({ ok: true }),
);

app.patch(
  "/users/:propertyId/:userId/role",
  requirePropertyAccess,
  requirePermission("users:manage"),
  (_req, res) => res.json({ ok: true }),
);

app.get(
  "/audit/:propertyId",
  requirePropertyAccess,
  requirePermission("audit:read"),
  (req, res) => {
    recordAuditEvent(req, "superadmin_sensitive_access", "audit", req.params.propertyId);
    res.json({ ok: true });
  },
);

const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object", "Server should expose an address");
const baseUrl = `http://127.0.0.1:${address.port}`;

const request = (path: string, init: RequestInit = {}) => fetch(`${baseUrl}${path}`, init);

try {
  let response = await request("/reservations/prop-a/res-1");
  assert.equal(response.status, 401, "Unauthenticated requests must be denied");

  response = await request("/reservations/prop-b/res-1", {
    headers: { cookie: sessionCookie(owner) },
  });
  assert.equal(response.status, 403, "Tenant A owner must not read tenant/property B reservation");

  response = await request("/reservations/prop-a/res-1", {
    headers: { cookie: sessionCookie(owner) },
  });
  assert.equal(response.status, 200, "Owner should read own property reservation");

  response = await request("/reservations", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sessionCookie(owner) },
    body: JSON.stringify({ propertyId: "prop-b", tenantId: "tampered-tenant" }),
  });
  assert.equal(response.status, 403, "Tampered propertyId in payload must be blocked");

  response = await request("/guests/prop-b/guest-1", {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: sessionCookie(owner) },
    body: JSON.stringify({ name: "Should not cross tenants" }),
  });
  assert.equal(response.status, 403, "Tenant A owner must not update tenant/property B guest");

  response = await request("/documents/prop-b/doc-1", {
    headers: { cookie: sessionCookie(owner) },
  });
  assert.equal(response.status, 403, "Tenant A owner must not access tenant/property B document");

  response = await request("/finance/prop-a", {
    headers: { cookie: sessionCookie(housekeeping) },
  });
  assert.equal(response.status, 403, "Housekeeping must not access finance");

  response = await request("/rates/prop-a", {
    headers: { cookie: sessionCookie(reception) },
  });
  assert.equal(response.status, 200, "Front desk should read rates");

  response = await request("/rates/prop-a/apply", {
    method: "POST",
    headers: { cookie: sessionCookie(reception) },
  });
  assert.equal(response.status, 403, "Front desk must not apply rates");

  response = await request("/rates/prop-a/apply", {
    method: "POST",
    headers: { cookie: sessionCookie(owner) },
  });
  assert.equal(response.status, 200, "Tenant owner should apply rates");

  response = await request("/settings/prop-a", {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: sessionCookie(reception) },
    body: JSON.stringify({ criticalSetting: true }),
  });
  assert.equal(response.status, 403, "Reception must not alter critical settings");

  response = await request("/users/prop-a/user-1/role", {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: sessionCookie(reception) },
    body: JSON.stringify({ role: "PROPERTY_ADMIN" }),
  });
  assert.equal(response.status, 403, "Non-admin users must not alter roles");

  response = await request("/audit/prop-z", {
    headers: { cookie: sessionCookie(superadmin) },
  });
  assert.equal(response.status, 200, "Superadmin should access through explicit audit flow");
  assert(
    getAuditEvents().some((event) => event.action === "superadmin_sensitive_access"),
    "Superadmin sensitive access should be audited",
  );

  const redacted = sanitizeAuditDetails({
    password: "super-secret-password",
    apiToken: "roomix-token-123456",
    cards: [{ cvv: "cvv-must-not-persist", harmless: "ok" }],
    harmless: "ok",
  });
  const redactedText = JSON.stringify(redacted);
  assert(!redactedText.includes("super-secret-password"), "Secrets must not appear in audit metadata");
  assert(!redactedText.includes("roomix-token-123456"), "Tokens must not appear in audit metadata");
  assert(!redactedText.includes("cvv-must-not-persist"), "Nested arrays must also be sanitized");

  const ownerContext = security.buildAuthContext(owner!);
  assert.throws(
    () =>
      validateUploadMetadata(ownerContext, {
        propertyId: "prop-b",
        fileName: "guest.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1200,
      }),
    /PROPERTY_FORBIDDEN/,
    "Tenant A owner must not access tenant/property B uploads",
  );

  assert.throws(
    () =>
      validateUploadMetadata(ownerContext, {
        propertyId: "prop-a",
        fileName: "malware.exe",
        mimeType: "application/octet-stream",
        sizeBytes: 1200,
      }),
    /UPLOAD_TYPE_BLOCKED/,
    "Executable uploads must be blocked",
  );

  response = await request("/login-attempt", { method: "POST" });
  assert.equal(response.status, 401);
  response = await request("/login-attempt", { method: "POST" });
  assert.equal(response.status, 401);
  response = await request("/login-attempt", { method: "POST" });
  assert.equal(response.status, 429, "Wrong-password attempts should hit rate limit");

  const gate = createMemoryRateGate({ windowMs: 60_000, max: 1 });
  assert.equal(gate.consume("sensitive").allowed, true);
  assert.equal(gate.consume("sensitive").allowed, false);

  const originalFetch = globalThis.fetch;
  const { ratesApiService, RatesApiError } = await import("../src/services/ratesApiService.ts");
  try {
    for (const status of [401, 403, 404, 409]) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: status === 401 ? "AUTH_REQUIRED" : `HTTP_${status}` }), {
          status,
          headers: { "content-type": "application/json" },
        })) as typeof fetch;
      await assert.rejects(
        () => ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "mock" }),
        (error) => error instanceof RatesApiError && error.status === status,
        `Rates UI service must not use mock fallback on ${status}.`,
      );
    }

    globalThis.fetch = (async () =>
      new Response("<!doctype html><html><body>SPA fallback</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as typeof fetch;
    await assert.rejects(
      () => ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "mock" }),
      (error) =>
        error instanceof RatesApiError &&
        error.code === "RATES_API_HTML_RESPONSE" &&
        error.fallbackAllowed === false,
      "Rates UI service must not use mock fallback when an API endpoint returns SPA HTML.",
    );

    globalThis.fetch = (async () =>
      new Response("<!doctype html><html><body>Server error</body></html>", {
        status: 500,
        headers: { "content-type": "text/html" },
      })) as typeof fetch;
    await assert.rejects(
      () => ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "mock" }),
      (error) =>
        error instanceof RatesApiError &&
        error.code === "RATES_API_HTML_RESPONSE" &&
        error.fallbackAllowed === false,
      "Rates UI service must not use mock fallback on non-JSON API errors.",
    );

    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    delete process.env.ROOMIX_ALLOW_RATES_MOCK_FALLBACK;
    await assert.rejects(
      () => ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "mock" }),
      (error) => error instanceof RatesApiError && error.code === "RATES_NETWORK_ERROR",
      "Rates mock fallback must be disabled by default outside explicit local/dev allowance.",
    );

    process.env.ROOMIX_ALLOW_RATES_MOCK_FALLBACK = "true";
    const alphaFallback = await ratesApiService.loadRatesWorkspace("prop-qa-alpha", {
      currency: "BRL",
      actorName: "QA Alpha",
      fallback: "mock",
    });
    const betaFallback = await ratesApiService.loadRatesWorkspace("prop-qa-beta", {
      currency: "BRL",
      actorName: "QA Beta",
      fallback: "mock",
    });
    assert.equal(alphaFallback.source, "mock", "Network failure can use the local rates mock.");
    assert.equal(betaFallback.source, "mock", "Network failure can use the local rates mock for Beta.");
    assert.notEqual(
      alphaFallback.rateTemplates[0]?.value,
      betaFallback.rateTemplates[0]?.value,
      "Rates mock fallback must be scoped by propertyId.",
    );
    delete process.env.ROOMIX_ALLOW_RATES_MOCK_FALLBACK;
  } finally {
    delete process.env.ROOMIX_ALLOW_RATES_MOCK_FALLBACK;
    globalThis.fetch = originalFetch;
  }

  console.log("[security:test] All security smoke checks passed.");
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
