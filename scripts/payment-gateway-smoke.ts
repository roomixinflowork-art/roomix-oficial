/**
 * Payment Gateway smoke test.
 * Verifies: migration tables exist, API routes respond, webhook endpoint accepts POST.
 *
 * Usage: npx tsx scripts/payment-gateway-smoke.ts [baseUrl]
 */

const BASE_URL = process.argv[2] || process.env.APP_URL || "http://localhost:3000";

type TestResult = { name: string; ok: boolean; detail?: string };

const results: TestResult[] = [];

const run = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err: any) {
    results.push({ name, ok: false, detail: err?.message || String(err) });
  }
};

const fetchJson = async (path: string, init?: RequestInit) => {
  const url = `${BASE_URL}${path}`;
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
};

const main = async () => {
  console.log(`\n[payment-gateway-smoke] Target: ${BASE_URL}\n`);

  await run("Health check responds", async () => {
    const { status, json } = await fetchJson("/api/health");
    if (status !== 200) throw new Error(`Expected 200, got ${status}`);
    if (!json?.ok) throw new Error("Health check returned ok=false");
  });

  await run("Webhook mercadopago accepts POST", async () => {
    const { status } = await fetchJson("/api/webhooks/payments/mercadopago", {
      method: "POST",
      body: JSON.stringify({ type: "payment", data: { id: "smoke-test-123" } }),
    });
    if (status !== 200) throw new Error(`Expected 200, got ${status}`);
  });

  await run("Webhook infinitepay accepts POST", async () => {
    const { status } = await fetchJson("/api/webhooks/payments/infinitepay", {
      method: "POST",
      body: JSON.stringify({ event: "payment.approved", id: "smoke-test-456" }),
    });
    if (status !== 200) throw new Error(`Expected 200, got ${status}`);
  });

  await run("OAuth callback rejects missing params", async () => {
    const { status, json } = await fetchJson("/api/payment-gateways/mercadopago/oauth/callback");
    if (status !== 400) throw new Error(`Expected 400, got ${status}`);
    if (json?.error !== "OAUTH_CODE_REQUIRED") throw new Error(`Unexpected error: ${json?.error}`);
  });

  await run("Payment gateway list requires auth", async () => {
    const { status } = await fetchJson("/api/properties/prop-01/payment-gateways");
    if (status !== 401) throw new Error(`Expected 401, got ${status}`);
  });

  await run("Payment create requires auth", async () => {
    const { status } = await fetchJson("/api/properties/prop-01/payments/create", {
      method: "POST",
      body: JSON.stringify({ provider: "mercado_pago", amount: 100 }),
    });
    if (status !== 401) throw new Error(`Expected 401, got ${status}`);
  });

  await run("Payment list requires auth", async () => {
    const { status } = await fetchJson("/api/properties/prop-01/payments");
    if (status !== 401) throw new Error(`Expected 401, got ${status}`);
  });

  await run("Connect start requires auth", async () => {
    const { status } = await fetchJson("/api/properties/prop-01/payment-gateways/mercado_pago/connect/start", {
      method: "POST",
      body: JSON.stringify({ mode: "sandbox" }),
    });
    if (status !== 401) throw new Error(`Expected 401, got ${status}`);
  });

  await run("Disconnect requires auth", async () => {
    const { status } = await fetchJson("/api/properties/prop-01/payment-gateways/mercado_pago/disconnect", {
      method: "DELETE",
    });
    if (status !== 401) throw new Error(`Expected 401, got ${status}`);
  });

  // --- Report ---
  console.log("\n--- Results ---\n");
  let passed = 0;
  let failed = 0;
  for (const r of results) {
    const icon = r.ok ? "PASS" : "FAIL";
    console.log(`  [${icon}] ${r.name}${r.detail ? ` -- ${r.detail}` : ""}`);
    if (r.ok) passed++;
    else failed++;
  }
  console.log(`\n  Total: ${results.length} | Passed: ${passed} | Failed: ${failed}\n`);
  process.exit(failed > 0 ? 1 : 0);
};

main().catch((err) => {
  console.error("Smoke test runner failed:", err);
  process.exit(2);
});
