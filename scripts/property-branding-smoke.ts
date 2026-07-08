import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "property-branding-smoke-secret-with-adequate-length";
const seedHashSalt = "property-branding-smoke-salt";
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync("property-branding-smoke-password", seedHashSalt, 64)
  .toString("hex")}`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-property-branding-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "roomix.sqlite")}`;

const { openRoomixDatabase } = await import("../server/db/database.ts");
const { runMigrations } = await import("../server/db/migrate.ts");
const { seedQaFoundation } = await import("./db-seed.ts");
const { createSqliteInventoryStore } = await import("../server/db/inventoryRepository.ts");
const { buildAuthContext, buildAuthUsersFromEnv, permissionsForRole, SecurityError } =
  await import("../server/security.ts");

const assertFrontendContracts = () => {
  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const inventoryService = fs.readFileSync(path.join(root, "src", "services", "inventoryApiService.ts"), "utf8");
  const serverSource = fs.readFileSync(path.join(root, "server.ts"), "utf8");
  const normalizedServerSource = serverSource.replace(/\r\n/g, "\n");

  assert(appSource.includes("const PropertyBrandMark"), "Sidebar must render a property-aware brand mark.");
  assert(appSource.includes("const brandName = getPropertyBrandName(property);"), "Sidebar must derive the name from the active property.");
  assert(appSource.includes("const brandLogo = property.logo || null;"), "Sidebar must derive the logo from the active property.");
  assert(appSource.includes("handleSaveProperty();"), "Property setup save-all must call the persistent property save flow.");
  assert(inventoryService.includes("async updateProperty"), "inventoryApiService must expose updateProperty.");
  assert(normalizedServerSource.includes('app.patch(\n    "/api/properties/:propertyId"'), "server must expose a scoped property PATCH route.");
  assert(serverSource.includes('requireDbPermission("settings:write")'), "property PATCH route must require settings:write.");
};

const db = openRoomixDatabase();

try {
  assertFrontendContracts();
  runMigrations(db);
  seedQaFoundation(db);

  const store = createSqliteInventoryStore(db);
  const authUsers = buildAuthUsersFromEnv();
  const alphaAdminContext = {
    ...buildAuthContext(authUsers.find((user) => user.role === "OWNER") || authUsers[0]),
    actorUserId: "user-roomix-alpha-admin",
    tenantId: "tenant-roomix-qa",
    organizationId: "org-roomix-qa",
    securityRole: "PROPERTY_ADMIN" as const,
    permissions: permissionsForRole("PROPERTY_ADMIN"),
    allowedPropertyIds: ["prop-qa-alpha"],
    canAccessAllProperties: false,
  };

  const logo =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
  const updated = await store.updateProperty(alphaAdminContext, "prop-qa-alpha", {
    name: "Pousada Alpha Marca",
    logo,
    propertyColor: "#10B981",
  });

  assert.equal(updated.id, "prop-qa-alpha");
  assert.equal(updated.name, "Pousada Alpha Marca");
  assert.equal(updated.logo, logo);
  assert.equal(updated.propertyColor, "#10B981");

  const alpha = await store.getProperty(alphaAdminContext, "prop-qa-alpha");
  assert.equal(alpha.logo, logo, "Alpha logo must persist on the scoped property.");

  await assert.rejects(
    () => store.getProperty(alphaAdminContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.status === 403,
    "Alpha owner must not read Beta branding.",
  );

  await assert.rejects(
    () =>
      store.updateProperty(alphaAdminContext, "prop-qa-beta", {
        name: "Beta leaked",
        logo,
      }),
    (error) => error instanceof SecurityError && error.status === 403,
    "Alpha owner must not update Beta branding.",
  );

  await assert.rejects(
    () =>
      store.updateProperty(alphaAdminContext, "prop-qa-alpha", {
        logo: "javascript:alert(1)",
      }),
    (error) => error instanceof SecurityError && error.status === 400,
    "Brand logo must reject unsafe URL schemes.",
  );

  console.log("[branding:test] Property branding and sidebar contract checks passed.");
} finally {
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
