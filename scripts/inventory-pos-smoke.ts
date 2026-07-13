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
process.env.ROOMIX_AUTH_SECRET = "inventory-pos-smoke-secret-with-adequate-length";
process.env.ROOMIX_FIELD_ENCRYPTION_KEY = "inventory-pos-smoke-field-encryption-key";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";

const __filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(__filename), "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-inventory-pos-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "inventory-pos-smoke-password";
const salt = "inventory-pos-smoke-salt";
process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 7) throw error;
      await delay(250 * (attempt + 1));
    }
  }
};
const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
};
const getCookie = (headers: Headers) =>
  ((headers as any).getSetCookie?.()[0] || headers.get("set-cookie") || "").split(";")[0];
const expectJson = async <T = any>(response: Response, status: number, label: string): Promise<T> => {
  const body = await response.text();
  assert.equal(response.status, status, `${label}: expected ${status}, got ${response.status}: ${body}`);
  assert(response.headers.get("content-type")?.includes("application/json"), `${label}: JSON response required`);
  assert(!body.toLowerCase().includes("<!doctype html"), `${label}: API returned SPA HTML`);
  return body ? JSON.parse(body) as T : ({} as T);
};

let child: ChildProcessWithoutNullStreams | null = null;
const output: string[] = [];

try {
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations } = await import("../server/db/migrate.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  const db = openRoomixDatabase();
  try {
    runMigrations(db);
    seedQaFoundation(db);
    db.prepare("UPDATE organizations SET plan_code = 'pro' WHERE id = 'org-roomix-qa'").run();
    db.prepare(
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PROPERTY_ADMIN', 'active', 1, datetime('now'), datetime('now'))`,
    ).run("user-inventory-beta-admin", "tenant-roomix-qa", "inventory.beta@roomix.test", "Inventory Beta", process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH);
    db.prepare(
      `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PROPERTY_ADMIN', '[]', 'active', datetime('now'), datetime('now'))`,
    ).run("access-inventory-beta", "tenant-roomix-qa", "org-roomix-qa", "prop-qa-beta", "user-inventory-beta-admin");
  } finally {
    db.close();
  }

  const port = await getFreePort();
  const hmrPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      API_PORT: String(port),
      ROOMIX_VITE_HMR_PORT: String(hmrPort),
      DATABASE_URL: `file:${databasePath}`,
      ROOMIX_DATABASE_PROVIDER: "sqlite",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (value) => output.push(String(value)));
  child.stderr.on("data", (value) => output.push(String(value)));
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${output.join("")}`);
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) break;
    } catch {}
    await delay(200);
    if (attempt === 99) throw new Error(`Server timeout:\n${output.join("")}`);
  }
  const api = (url: string, init: RequestInit = {}) => fetch(`${baseUrl}${url}`, {
    ...init,
    headers: { Accept: "application/json", "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const login = async (email: string) => {
    const response = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
    await expectJson(response, 200, `login ${email}`);
    return getCookie(response.headers);
  };
  const auth = (cookie: string) => ({ cookie });

  const admin = await login("admin.alpha@roomix.test");
  const frontdesk = await login("frontdesk.alpha@roomix.test");
  const viewer = await login("viewer.alpha@roomix.test");
  const housekeeper = await login("housekeeping@roomix.test");
  const starterOwner = await login("owner.starter@roomix.test");
  const betaAdmin = await login("inventory.beta@roomix.test");
  const alpha = "/api/properties/prop-qa-alpha/inventory-pos";
  const starter = "/api/properties/prop-qa-starter/inventory-pos";

  console.log("Testing Inventory & POS authorization and scope...");
  await expectJson(await api(`${alpha}/bootstrap`), 401, "unauthenticated bootstrap");
  const hkBootstrap = await expectJson<any>(await api(`${alpha}/bootstrap`, { headers: auth(housekeeper) }), 200, "housekeeper read");
  assert.equal(hkBootstrap.inventory.plan.tier, "growth", "legacy Pro must normalize to Growth");
  assert.equal(hkBootstrap.inventory.plan.itemLimit, 500, "legacy Pro must retain the Growth item allowance");
  assert.equal(hkBootstrap.inventory.capabilities.manageItems, false);
  await expectJson(await api(`${alpha}/items`, { method: "POST", headers: auth(housekeeper), body: "{}" }), 403, "housekeeper item write");
  await expectJson(await api(`${alpha}/stock-adjustments`, { method: "POST", headers: auth(housekeeper), body: "{}" }), 403, "housekeeper adjustment");
  await expectJson(await api(`${alpha}/sales`, { method: "POST", headers: auth(housekeeper), body: "{}" }), 403, "housekeeper sale");
  await expectJson(await api("/api/properties/prop-qa-beta/inventory-pos/bootstrap", { headers: auth(admin) }), 403, "cross-property bootstrap");
  await expectJson(await api("/api/properties/prop-qa-beta/inventory-pos/items", { method: "POST", headers: auth(admin), body: "{}" }), 403, "cross-property item write");
  const betaBootstrap = await expectJson<any>(await api("/api/properties/prop-qa-beta/inventory-pos/bootstrap", { headers: auth(betaAdmin) }), 200, "beta bootstrap");
  assert.equal(betaBootstrap.inventory.items.length, 0);
  const starterRequests: Array<[string, RequestInit, string]> = [
    [`${starter}/bootstrap`, { headers: auth(starterOwner) }, "bootstrap"],
    [`${starter}/locations`, { method: "POST", headers: auth(starterOwner), body: "{}" }, "locations"],
    [`${starter}/items`, {
      method: "POST",
      headers: auth(starterOwner),
      body: JSON.stringify({ name: "Bloqueado", category: "Teste", type: "service", priceCents: 100 }),
    }, "items"],
    [`${starter}/items/item-inexistente`, { method: "PATCH", headers: auth(starterOwner), body: "{}" }, "item update"],
    [`${starter}/items/item-inexistente`, { method: "DELETE", headers: auth(starterOwner) }, "item delete"],
    [`${starter}/stock-adjustments`, { method: "POST", headers: auth(starterOwner), body: "{}" }, "stock"],
    [`${starter}/eligible-stays`, { headers: auth(starterOwner) }, "eligible stays"],
    [`${starter}/sales`, { method: "POST", headers: auth(starterOwner), body: "{}" }, "sales"],
    [`${starter}/sales/sale-inexistente/cancel`, { method: "POST", headers: auth(starterOwner), body: "{}" }, "sale cancel"],
    [`${starter}/history`, { headers: auth(starterOwner) }, "history"],
    [`${starter}/reports`, { headers: auth(starterOwner) }, "reports"],
    [`${starter}/export`, { headers: auth(starterOwner) }, "export"],
  ];
  for (const [url, init, label] of starterRequests) {
    const denied = await expectJson<any>(await api(url, init), 403, `Starter ${label}`);
    assert.equal(denied.error, "INVENTORY_POS_NOT_INCLUDED", `Starter ${label} must use the plan gate`);
  }

  console.log("Testing Inventory & POS upgrade and downgrade semantics...");
  const lifecycleDb = openRoomixDatabase();
  lifecycleDb.prepare("UPDATE organizations SET plan_code = 'growth' WHERE id = 'org-roomix-starter-qa'").run();
  lifecycleDb.close();
  const upgradedBootstrap = await expectJson<any>(
    await api(`${starter}/bootstrap`, { headers: auth(starterOwner) }),
    200,
    "Starter property upgraded to Growth",
  );
  assert.equal(upgradedBootstrap.inventory.plan.tier, "growth");
  const preservedItem = await expectJson<any>(await api(`${starter}/items`, {
    method: "POST",
    headers: auth(starterOwner),
    body: JSON.stringify({ name: "Histórico preservado", category: "Teste", type: "service", priceCents: 100 }),
  }), 201, "Growth item after upgrade");
  const downgradeDb = openRoomixDatabase();
  downgradeDb.prepare("UPDATE organizations SET plan_code = 'starter' WHERE id = 'org-roomix-starter-qa'").run();
  downgradeDb.close();
  await expectJson(
    await api(`${starter}/bootstrap`, { headers: auth(starterOwner) }),
    403,
    "Growth property downgraded to Starter",
  );
  const preservationDb = openRoomixDatabase();
  const preserved = preservationDb.prepare(
    "SELECT COUNT(*) AS count FROM inventory_pos_items WHERE id = ? AND property_id = 'prop-qa-starter'",
  ).get(preservedItem.item.id) as { count: number };
  preservationDb.close();
  assert.equal(Number(preserved.count), 1, "downgrade must preserve Inventory & POS data");

  console.log("Testing catalog, locations and stock ledger...");
  const locationBody = await expectJson<any>(await api(`${alpha}/locations`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({ name: "Estoque principal", code: "principal", isDefault: true }),
  }), 201, "create location");
  const locationId = locationBody.location.id;
  const productPayload = {
    type: "product",
    name: "Água com gás QA",
    category: "Bebidas",
    sku: "AGUA-QA-001",
    description: "Item real da fixture isolada de teste.",
    priceCents: 700,
    costCents: 300,
    promotionalPriceCents: null,
    saleUnit: "unid",
    stockControlled: true,
    initialStock: 10,
    minimumStock: 2,
    defaultLocationId: locationId,
    allowDiscount: true,
    requireAvailableStock: true,
    allowNegativeStock: false,
    availability: { pos: true, minibar: true, reception: false, direct: true },
  };
  const productBody = await expectJson<any>(await api(`${alpha}/items`, {
    method: "POST", headers: auth(admin), body: JSON.stringify(productPayload),
  }), 201, "create product");
  const productId = productBody.item.id;
  assert.equal(productBody.item.stock, 10);
  assert.equal(productBody.item.costCents, 300);
  assert.equal(productBody.item.availability.direct, false, "Direct remains disabled without official integration");
  const secondaryLocation = await expectJson<any>(await api(`${alpha}/locations`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({ name: "Estoque secundário", code: "secundario" }),
  }), 201, "create secondary location");
  await expectJson(await api(`${alpha}/items/${productId}`, {
    method: "PATCH", headers: auth(admin), body: JSON.stringify({ defaultLocationId: secondaryLocation.location.id }),
  }), 409, "used item location change requires transfer");
  await expectJson(await api(`${alpha}/items/${productId}`, {
    method: "PATCH", headers: auth(admin), body: JSON.stringify({ type: "service" }),
  }), 409, "used item type is immutable");
  await expectJson(await api(`${alpha}/items/${productId}`, {
    method: "PATCH", headers: auth(admin), body: JSON.stringify({ stockControlled: false }),
  }), 409, "used item stock control is immutable");
  await expectJson(await api(`${alpha}/items`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({ ...productPayload, name: "Duplicado", initialStock: 0 }),
  }), 409, "duplicate SKU");
  const serviceBody = await expectJson<any>(await api(`${alpha}/items`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({
      type: "service", name: "Late checkout QA", category: "Serviços", sku: "SERV-QA-001",
      priceCents: 8000, costCents: 0, stockControlled: true, active: true,
      availability: { pos: true, reception: true },
    }),
  }), 201, "create service");
  assert.equal(serviceBody.item.stockControlled, false);
  assert.equal(serviceBody.item.stock, null);
  const viewerBootstrap = await expectJson<any>(await api(`${alpha}/bootstrap`, { headers: auth(viewer) }), 200, "viewer bootstrap");
  assert.equal(viewerBootstrap.inventory.items.find((item: any) => item.id === productId).costCents, null, "cost must be redacted");
  assert.equal(viewerBootstrap.inventory.integrations.imageUpload, false);
  const adjusted = await expectJson<any>(await api(`${alpha}/stock-adjustments`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({ itemId: productId, locationId, type: "loss", quantity: 2, reason: "Quebra QA" }),
  }), 201, "stock loss");
  assert.equal(adjusted.item.stock, 8);
  await expectJson(await api(`${alpha}/stock-adjustments`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({ itemId: productId, locationId, type: "exit", quantity: 9, reason: "Saída inválida" }),
  }), 409, "negative stock restriction");

  console.log("Testing sale finalization, idempotency and stay linkage...");
  const directPayload = {
    idempotencyKey: "sale-direct-qa-001",
    chargeMode: "direct",
    paymentMethod: "pix",
    discountCents: 0,
    items: [{ itemId: productId, quantity: 3 }],
  };
  const directSale = await expectJson<any>(await api(`${alpha}/sales`, {
    method: "POST", headers: auth(frontdesk), body: JSON.stringify(directPayload),
  }), 201, "direct sale");
  assert.equal(directSale.sale.paymentMethod, "pix");
  assert.equal(directSale.sale.totalCents, 2100);
  const replay = await expectJson<any>(await api(`${alpha}/sales`, {
    method: "POST", headers: auth(frontdesk), body: JSON.stringify(directPayload),
  }), 200, "idempotent replay");
  assert.equal(replay.replayed, true);
  assert.equal(replay.sale.id, directSale.sale.id);
  await expectJson(await api(`${alpha}/sales`, {
    method: "POST", headers: auth(frontdesk), body: JSON.stringify({ ...directPayload, items: [{ itemId: productId, quantity: 1 }] }),
  }), 409, "idempotency key reuse");
  let afterSale = await expectJson<any>(await api(`${alpha}/bootstrap`, { headers: auth(admin) }), 200, "stock after sale");
  assert.equal(afterSale.inventory.items.find((item: any) => item.id === productId).stock, 5, "stock decremented exactly once");
  await expectJson(await api(`${alpha}/sales`, {
    method: "POST", headers: auth(frontdesk), body: JSON.stringify({ ...directPayload, idempotencyKey: "sale-insufficient", items: [{ itemId: productId, quantity: 6 }] }),
  }), 409, "insufficient sale");
  await expectJson(await api(`${alpha}/sales`, {
    method: "POST", headers: auth(frontdesk), body: JSON.stringify({ ...directPayload, idempotencyKey: "sale-frontdesk-discount", discountCents: 50, items: [{ itemId: productId, quantity: 1 }] }),
  }), 403, "frontdesk discount permission");

  const stays = await expectJson<any>(await api(`${alpha}/eligible-stays`, { headers: auth(frontdesk) }), 200, "eligible stays");
  assert(stays.stays.length > 0, "seed must expose an eligible alpha stay");
  assert(stays.stays.every((stay: any) => stay.id.startsWith("res-qa-alpha")), "selector must remain alpha-scoped");
  const staySale = await expectJson<any>(await api(`${alpha}/sales`, {
    method: "POST",
    headers: auth(frontdesk),
    body: JSON.stringify({
      idempotencyKey: "sale-stay-qa-001", chargeMode: "stay", reservationId: stays.stays[0].id,
      paymentMethod: "cash", items: [{ itemId: serviceBody.item.id, quantity: 1 }],
    }),
  }), 201, "stay sale");
  assert.equal(staySale.sale.paymentMethod, "stay_folio");
  assert.equal(staySale.sale.reservationId, stays.stays[0].id);
  await expectJson(await api(`${alpha}/sales`, {
    method: "POST", headers: auth(frontdesk), body: JSON.stringify({
      idempotencyKey: "sale-cross-stay", chargeMode: "stay", reservationId: "res-qa-beta-301-confirmed",
      items: [{ itemId: serviceBody.item.id, quantity: 1 }],
    }),
  }), 409, "cross-property stay rejection");

  console.log("Testing history, cancellation, reports and export...");
  const cancel = await expectJson<any>(await api(`${alpha}/sales/${directSale.sale.id}/cancel`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({ reason: "Cancelamento QA" }),
  }), 200, "cancel sale");
  assert.equal(cancel.sale.status, "cancelled");
  const cancelReplay = await expectJson<any>(await api(`${alpha}/sales/${directSale.sale.id}/cancel`, {
    method: "POST", headers: auth(admin), body: JSON.stringify({ reason: "Repetição" }),
  }), 200, "cancel replay");
  assert.equal(cancelReplay.replayed, true);
  afterSale = await expectJson<any>(await api(`${alpha}/bootstrap`, { headers: auth(admin) }), 200, "stock after cancellation");
  assert.equal(afterSale.inventory.items.find((item: any) => item.id === productId).stock, 8, "stock reversed exactly once");
  const history = await expectJson<any>(await api(`${alpha}/history?page=1&pageSize=2`, { headers: auth(viewer) }), 200, "history pagination");
  assert(history.history.totalCount >= 4);
  assert.equal(history.history.rows.length, 2);
  assert(history.history.rows.some((row: any) => row.occurredAt), "history is derived from immutable events");
  const report = await expectJson<any>(await api(`${alpha}/reports`, { headers: auth(viewer) }), 200, "inventory reports");
  assert(report.report.salesSummary.series.length >= 1);
  assert(report.report.bestSellers.some((item: any) => item.itemId === serviceBody.item.id));
  assert(Array.isArray(report.report.criticalStock));
  const exportResponse = await api(`${alpha}/export`, { headers: auth(admin) });
  assert.equal(exportResponse.status, 200);
  assert(exportResponse.headers.get("content-type")?.includes("text/csv"));
  assert((await exportResponse.text()).includes("Data/hora"));
  await expectJson(await api(`${alpha}/export`, { headers: auth(viewer) }), 403, "viewer export");
  const removed = await expectJson<any>(await api(`${alpha}/items/${productId}`, { method: "DELETE", headers: auth(admin) }), 200, "remove used item");
  assert.equal(removed.disposition, "deactivated", "used item must preserve history");

  const verifyDb = openRoomixDatabase();
  try {
    const saleMovements = verifyDb.prepare(
      "SELECT movement_type, COUNT(*) AS count FROM inventory_pos_movements WHERE sale_id = ? GROUP BY movement_type ORDER BY movement_type",
    ).all(directSale.sale.id) as Array<{ movement_type: string; count: number }>;
    assert.deepEqual(saleMovements.map((row) => [row.movement_type, Number(row.count)]), [["sale", 1], ["sale_reversal", 1]]);
    const betaRecords = verifyDb.prepare(
      "SELECT COUNT(*) AS count FROM inventory_pos_items WHERE property_id = 'prop-qa-beta'",
    ).get() as { count: number };
    assert.equal(Number(betaRecords.count), 0);
  } finally {
    verifyDb.close();
  }

  console.log("inventory-pos-smoke: all catalog, stock, sale, scope and report assertions passed");
} finally {
  if (child && child.exitCode === null) {
    child.kill();
    await Promise.race([
      new Promise<void>((resolve) => child!.once("exit", () => resolve())),
      delay(5_000).then(() => child?.kill("SIGKILL")),
    ]);
  }
  if (output.length > 0) console.log(`SERVER LOGS:\n${output.join("")}`);
  await removeTempDir(tempDir);
}
