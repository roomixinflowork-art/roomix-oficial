import assert from "node:assert/strict";
import express from "express";
import {
  buildRuntimeDatabaseFingerprint,
  createRuntimeDbFingerprintHandler,
  type RuntimeDiagnosticEnvironment,
} from "../server/runtimeDbFingerprintDiagnostic.ts";

const SECRET = "diagnostic-test-secret-with-at-least-32-bytes";
const DATABASE_URL = "postgresql://postgres.preview_ref:do-not-return@preview-db.invalid:6543/postgres?sslmode=require";

assert.equal(
  buildRuntimeDatabaseFingerprint(DATABASE_URL),
  buildRuntimeDatabaseFingerprint(
    "postgresql://postgres.preview_ref:a-different-password@preview-db.invalid:6543/postgres?application_name=ignored",
  ),
  "passwords and connection parameters must not affect the canonical database identity",
);

assert.notEqual(
  buildRuntimeDatabaseFingerprint("postgresql://first_user:secret@shared.invalid"),
  buildRuntimeDatabaseFingerprint("postgresql://second_user:secret@shared.invalid"),
  "a missing pathname must use PostgreSQL's username database default",
);

const buildEnvironment = (
  overrides: Partial<RuntimeDiagnosticEnvironment> = {},
): RuntimeDiagnosticEnvironment => ({
  ROOMIX_RUNTIME_DIAGNOSTICS_ENABLED: "true",
  ROOMIX_RUNTIME_DIAGNOSTIC_SECRET: SECRET,
  ROOMIX_DATABASE_PROVIDER: "postgres",
  DATABASE_URL,
  VERCEL_ENV: "preview",
  VERCEL_DEPLOYMENT_ID: "dpl_diagnostic_test",
  ...overrides,
});

const withServer = async (
  environment: RuntimeDiagnosticEnvironment,
  run: (baseUrl: string, auditEvents: string[]) => Promise<void>,
) => {
  const app = express();
  const auditEvents: string[] = [];
  app.get(
    "/api/internal/runtime-db-fingerprint",
    createRuntimeDbFingerprintHandler({
      environment,
      audit: () => {
        auditEvents.push("runtime_diagnostic_accessed");
      },
      rateLimit: { windowMs: 60_000, max: 5 },
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`, auditEvents);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
};

const request = (baseUrl: string, token?: string) =>
  fetch(`${baseUrl}/api/internal/runtime-db-fingerprint`, {
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });

await withServer(buildEnvironment(), async (baseUrl, auditEvents) => {
  const response = await request(baseUrl);
  assert.equal(response.status, 404, "missing token must be indistinguishable from a missing endpoint");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(auditEvents, []);
});

await withServer(buildEnvironment(), async (baseUrl, auditEvents) => {
  const response = await request(baseUrl, "invalid-token");
  assert.equal(response.status, 404, "invalid token must be rejected generically");
  assert.deepEqual(auditEvents, []);
});

await withServer(
  buildEnvironment({ ROOMIX_RUNTIME_DIAGNOSTICS_ENABLED: "false" }),
  async (baseUrl, auditEvents) => {
    const response = await request(baseUrl, SECRET);
    assert.equal(response.status, 404, "disabled diagnostics must be unavailable");
    assert.deepEqual(auditEvents, []);
  },
);

await withServer(buildEnvironment(), async (baseUrl, auditEvents) => {
  const response = await request(baseUrl, SECRET);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), [
    "databaseFingerprint",
    "databaseProvider",
    "deploymentId",
    "vercelEnvironment",
  ]);
  assert.equal(body.vercelEnvironment, "preview");
  assert.equal(body.deploymentId, "dpl_diagnostic_test");
  assert.equal(body.databaseProvider, "postgres");
  assert.match(String(body.databaseFingerprint), /^[a-f0-9]{16}$/);
  const serialized = JSON.stringify(body);
  for (const forbidden of [
    SECRET,
    DATABASE_URL,
    "do-not-return",
    "preview-db.invalid",
    "preview_ref",
    "6543",
    "postgresql://",
  ]) {
    assert(!serialized.includes(forbidden), `response must not contain ${forbidden}`);
  }
  assert.deepEqual(auditEvents, ["runtime_diagnostic_accessed"]);
});

await withServer(buildEnvironment(), async (baseUrl) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await request(baseUrl, SECRET)).status, 200);
  }
  assert.equal((await request(baseUrl, SECRET)).status, 404, "rate limit must fail closed without revealing the endpoint");
});

const serverSource = await import("node:fs/promises").then((fs) => fs.readFile("server.ts", "utf8"));
assert(serverSource.includes('"/api/internal/runtime-db-fingerprint"'), "server must register the protected endpoint");
assert(serverSource.includes('"runtime_diagnostic_accessed"'), "server must register the payload-free audit event");

console.log("runtime-db-fingerprint-diagnostic-smoke: ok");
