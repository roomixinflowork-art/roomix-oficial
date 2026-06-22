/**
 * Roomix Direct — Trust & commercial metadata smoke test.
 *
 * Covers the spec scenarios at the data/contract layer (no browser needed):
 * defaults & "no invented data", full round-trip, normalization/hardening,
 * per-property isolation, and static cross-file wiring (template + admin + server).
 *
 * Run: npm run booking:trust:test
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "booking-trust-smoke-secret-with-adequate-length";
const seedHashSalt = "booking-trust-smoke-salt";
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync("booking-trust-smoke-password", seedHashSalt, 64)
  .toString("hex")}`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-booking-trust-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "roomix.sqlite")}`;

const { openRoomixDatabase } = await import("../server/db/database.ts");
const { runMigrations } = await import("../server/db/migrate.ts");
const { seedQaFoundation } = await import("./db-seed.ts");
const { createSqliteBookingEngineStore, normalizeBookingEngineSettings, toPublicPreviewSettings } = await import(
  "../server/db/bookingEngineRepository.ts"
);

const ALPHA = "prop-qa-alpha";
const BETA = "prop-qa-beta";

// Static cross-file wiring — verifies the template/admin/server are wired without a browser.
const assertContracts = () => {
  const template = fs.readFileSync(path.join(root, "motor 1 classico", "src", "App.tsx"), "utf8");
  const admin = fs.readFileSync(path.join(root, "src", "components", "BookingEngineAdminView.tsx"), "utf8");
  const service = fs.readFileSync(path.join(root, "src", "services", "bookingEngineService.ts"), "utf8");
  const serverSrc = fs.readFileSync(path.join(root, "server.ts"), "utf8");
  const repo = fs.readFileSync(path.join(root, "server", "db", "bookingEngineRepository.ts"), "utf8");

  for (const token of [
    "settings?.badges",
    "settings?.paymentMethods",
    "settings?.houseRulesV2",
    "settings?.trustPanel",
    "Ver todas as fotos",
    "pre-autorizacao",
    "Avaliacoes em breve",
    "StarRating",
    "BadgeRow",
    "HighlightedAmenityStrip",
    "GalleryLightbox",
  ]) {
    assert(template.includes(token), `Template must reference "${token}"`);
  }

  for (const token of [
    'id: "trust"',
    "BadgeSealsEditor",
    "PaymentMethodsEditor",
    "HouseRulesEditor",
    'saveSection("badges"',
    'saveSection("paymentMethods"',
    'saveSection("houseRulesV2"',
    'saveSection("trustPanel"',
    "Comodidades em destaque",
  ]) {
    assert(admin.includes(token), `Admin must reference "${token}"`);
  }

  for (const token of ['"badges"', '"paymentMethods"', '"houseRulesV2"', '"trustPanel"']) {
    assert(serverSrc.includes(token), `server.ts validSections must include ${token}`);
    assert(repo.includes(token), `repository VALID_SECTIONS must include ${token}`);
  }

  for (const token of [
    "BookingEnginePaymentMethod",
    "BookingEngineHouseRule",
    "BookingEngineBadges",
    "BookingEngineTrustPanel",
  ]) {
    assert(service.includes(token), `Service must export ${token}`);
  }

  assert(repo.includes("normalizeBookingEngineSettings"), "Repository must export the normalizer.");
  assert(repo.includes("toPublicPreviewSettings"), "Repository must export the public preview projection.");
  assert(
    serverSrc.includes("toPublicPreviewSettings(settings)"),
    "Preview config builder must project settings before injecting them.",
  );
  assert(
    serverSrc.includes('"/api/properties/:propertyId/booking-engine/settings/:section"'),
    "PATCH section route must exist.",
  );
  assert(
    serverSrc.includes("requireDbPropertyAccess") && serverSrc.includes('requireDbPermission("settings:write")'),
    "booking-engine writes must be access + permission gated.",
  );

  // No third-party proprietary seal names (brand/copyright safety).
  for (const banned of ["Genius", "Travel Proud", "Travel Sustainable"]) {
    assert(!template.includes(banned), `Template must not use third-party brand "${banned}".`);
    assert(!admin.includes(banned), `Admin must not use third-party brand "${banned}".`);
  }
};

const db = openRoomixDatabase();
let store: Awaited<ReturnType<typeof createSqliteBookingEngineStore>> | undefined;

try {
  assertContracts();
  runMigrations(db);
  seedQaFoundation(db);
  store = createSqliteBookingEngineStore();

  // Scenario 2/3 + defaults: a fresh property invents nothing.
  const fresh = await store.getSettings(ALPHA);
  assert.equal(fresh.badges.seals.length, 0, "fresh property has no badges");
  assert.equal(fresh.paymentMethods.length, 0, "fresh property has no payment methods (nothing invented)");
  assert.equal(fresh.houseRulesV2.length, 0, "fresh property has no structured rules");
  assert.equal(fresh.trustPanel.reviewsMode, "hidden", "reviews hidden until real data exists");
  assert.equal(fresh.trustPanel.mapLinkMode, "address_search", "map link defaults to address search");

  // Scenario 1/8/9/10: full metadata round-trips; empty-title rule dropped.
  await store.updateSection(ALPHA, "badges", {
    starRating: 4.5,
    showStarRating: true,
    seals: [
      { id: "b1", type: "direct_best_price", label: "Melhor preco direto", enabled: true, sortOrder: 0 },
      { id: "b2", type: "sustainable", label: "Sustentavel", enabled: false, sortOrder: 1 },
    ],
  } as never);
  await store.updateSection(ALPHA, "paymentMethods", [
    { id: "p1", method: "pix", enabled: true, sortOrder: 0 },
    { id: "p2", method: "visa", enabled: true, requiresPreAuthorization: true, sortOrder: 1 },
    { id: "p3", method: "cash", enabled: false, sortOrder: 2 },
  ] as never);
  await store.updateSection(ALPHA, "houseRulesV2", [
    { id: "r1", ruleKey: "check_in_time", title: "Check-in 15h", enabled: true, sortOrder: 0 },
    { id: "r2", ruleKey: "smoking_policy", title: "Ambiente nao fumante", enabled: true, sortOrder: 1 },
    { id: "r3", ruleKey: "pets_policy", title: "", enabled: true, sortOrder: 2 },
  ] as never);
  await store.updateSection(ALPHA, "trustPanel", { showLocation: true, reviewsMode: "coming_soon" } as never);

  const alpha = await store.getSettings(ALPHA);
  assert.equal(alpha.badges.starRating, 4.5, "star rating persisted (0.5 step)");
  assert.equal(alpha.badges.showStarRating, true);
  assert.equal(alpha.badges.seals.length, 2, "both seals persisted");
  assert.equal(alpha.badges.seals[0].type, "direct_best_price");
  assert.equal(alpha.badges.seals[1].enabled, false, "best-price-off style: disabled seal persists as disabled");
  assert.equal(alpha.paymentMethods.length, 3);
  assert.equal(
    alpha.paymentMethods.find((m) => m.method === "visa")?.requiresPreAuthorization,
    true,
    "pre-authorization flag persisted",
  );
  assert.equal(alpha.houseRulesV2.length, 2, "rule with empty title dropped by normalization (partial rules)");
  assert.equal(alpha.trustPanel.reviewsMode, "coming_soon");

  // Scenario 7: per-property isolation — BETA never sees ALPHA's metadata.
  const beta = await store.getSettings(BETA);
  assert.equal(beta.paymentMethods.length, 0, "BETA must not see ALPHA payment methods");
  assert.equal(beta.houseRulesV2.length, 0, "BETA must not see ALPHA rules");
  assert.equal(beta.badges.seals.length, 0, "BETA must not see ALPHA badges");
  assert.equal(beta.badges.starRating ?? 0, 0, "BETA has no star rating");

  // Hardening: normalization clamps/whitelists/caps and never invents reviews.
  const dirty = normalizeBookingEngineSettings({
    ...fresh,
    badges: {
      starRating: 99,
      showStarRating: true,
      seals: [
        { id: "x", type: "not_a_real_type", label: "Hack", enabled: "yes", tenant_id: "evil", sortOrder: "3" },
      ],
    },
    paymentMethods: [{ id: "m", method: "btc_scam", enabled: 1, label: "x".repeat(500) }],
    houseRulesV2: Array.from({ length: 100 }, (_, i) => ({
      id: `r${i}`,
      ruleKey: "weird",
      title: `R${i}`,
      enabled: true,
    })),
    trustPanel: { reviewsMode: "real", mapLinkMode: "evil", showLocation: "no" },
  } as never);
  assert.equal(dirty.badges.starRating, 5, "starRating clamped to 5");
  assert.equal(dirty.badges.seals[0].type, "custom", "invalid badge type coerced to custom");
  assert.equal(typeof dirty.badges.seals[0].enabled, "boolean", "enabled coerced to boolean");
  assert.equal((dirty.badges.seals[0] as unknown as Record<string, unknown>).tenant_id, undefined, "scope field not copied");
  assert.equal(dirty.paymentMethods[0].method, "custom", "invalid payment method coerced to custom");
  assert.ok((dirty.paymentMethods[0].label || "").length <= 60, "payment label length capped");
  assert.ok(dirty.houseRulesV2.length <= 40, "house rules capped at 40");
  assert.equal(dirty.trustPanel.reviewsMode, "hidden", "invalid reviewsMode falls back to hidden (never invents reviews)");
  assert.equal(dirty.trustPanel.mapLinkMode, "address_search", "invalid mapLinkMode falls back to address_search");

  // Hardening: tenant/scope fields stripped on write (never persisted from client).
  await store.updateSection(BETA, "badges", {
    tenant_id: "evil",
    organization_id: "evil",
    seals: [],
  } as never);
  const betaAfter = await store.getSettings(BETA);
  assert.equal(
    (betaAfter.badges as unknown as Record<string, unknown>).tenant_id,
    undefined,
    "scope fields stripped on write",
  );

  // Spec §7: public preview projection strips secrets / internal fields, keeps display data.
  await store.updateSection(ALPHA, "paymentConfig", {
    pixManual: true,
    payAtProperty: true,
    pixKey: "secret-pix-key-123",
    bankDetails: "Banco 001 Ag 1234 CC 56789",
    proofEmail: "owner@example.com",
  } as never);
  await store.updateSection(ALPHA, "linkIntegration", {
    gtmId: "GTM-SECRET",
    customScripts: "<script>evil()</script>",
  } as never);
  const fullAlpha = await store.getSettings(ALPHA);
  const publicView = toPublicPreviewSettings(fullAlpha) as unknown as Record<string, unknown>;
  const publicPayment = publicView.paymentConfig as Record<string, unknown>;
  assert.equal(publicView.linkIntegration, undefined, "preview payload must omit linkIntegration (tracking/scripts)");
  assert.equal(publicView.propertyId, undefined, "preview payload must omit internal propertyId");
  assert.equal(publicPayment.pixKey, undefined, "preview payload must omit pixKey secret");
  assert.equal(publicPayment.bankDetails, undefined, "preview payload must omit bankDetails secret");
  assert.equal(publicPayment.proofEmail, undefined, "preview payload must omit proof-contact PII");
  assert.equal(publicPayment.payAtProperty, true, "preview payload keeps display payment flags");
  assert.ok(
    Array.isArray(publicView.paymentMethods) && Array.isArray(publicView.houseRulesV2) && !!publicView.badges,
    "preview payload keeps trust metadata for rendering",
  );

  // Hardening: amenities array is capped and unknown keys are stripped by allowlist rebuild.
  const cappedAmenities = normalizeBookingEngineSettings({
    ...fresh,
    amenities: Array.from({ length: 200 }, (_, i) => ({
      id: `a${i}`,
      name: `A${i}`,
      icon: "wifi",
      category: "other",
      enabled: true,
      scope: "property",
      hackKey: "x",
    })),
  } as never).amenities;
  assert.ok(cappedAmenities.length <= 80, "amenities capped at 80");
  assert.equal(
    (cappedAmenities[0] as unknown as Record<string, unknown>).hackKey,
    undefined,
    "unknown amenity keys stripped by allowlist rebuild",
  );

  console.log("[booking:trust:test] Trust & commercial metadata contract + isolation checks passed.");
} finally {
  try {
    await store?.close();
  } catch {
    /* ignore */
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
