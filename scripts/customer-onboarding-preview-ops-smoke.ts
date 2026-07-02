import assert from "node:assert/strict";
import {
  assertPreviewOnboardingOperation,
  buildPreviewDatabaseFingerprint,
  classifyOnboardingMigrationState,
  hasBtgCredential,
} from "../server/customerOnboarding/previewOnboardingOps.ts";

const databaseUrl =
  "postgresql://postgres.preview-project:secret@preview.pooler.supabase.com:6543/postgres";
const fingerprint = buildPreviewDatabaseFingerprint(databaseUrl);

assert.equal(fingerprint.databaseName, "postgres");
assert.equal(fingerprint.projectFingerprint.length, 16);
assert.equal(fingerprint.endpointFingerprint.length, 16);
assert.equal(fingerprint.databaseUrlFingerprint.length, 16);
assert(!JSON.stringify(fingerprint).includes("preview-project"));
assert(!JSON.stringify(fingerprint).includes("preview.pooler.supabase.com"));
assert(!JSON.stringify(fingerprint).includes("secret"));

assert.doesNotThrow(() =>
  assertPreviewOnboardingOperation(
    {
      VERCEL_ENV: "preview",
      ROOMIX_PREVIEW_ONBOARDING_SECRET: "preview-only-secret",
    },
    "preview-only-secret",
  ),
);

assert.throws(
  () =>
    assertPreviewOnboardingOperation(
      {
        VERCEL_ENV: "production",
        ROOMIX_PREVIEW_ONBOARDING_SECRET: "preview-only-secret",
      },
      "preview-only-secret",
    ),
  /PREVIEW_ENVIRONMENT_REQUIRED/,
);

assert.throws(
  () =>
    assertPreviewOnboardingOperation(
      {
        VERCEL_ENV: "preview",
        ROOMIX_PREVIEW_ONBOARDING_SECRET: "preview-only-secret",
      },
      "wrong-secret",
    ),
  /PREVIEW_OPERATION_UNAUTHORIZED/,
);

assert.equal(
  classifyOnboardingMigrationState({
    appLedgerApplied: false,
    supabaseLedgerApplied: false,
    existingOnboardingTables: [],
  }),
  "pending",
);

assert.equal(
  classifyOnboardingMigrationState({
    appLedgerApplied: true,
    supabaseLedgerApplied: true,
    existingOnboardingTables: [
      "customer_activation_invites",
      "customer_contract_discounts",
      "customer_contract_items",
      "customer_contracts",
      "customer_onboarding_operations",
      "subscription_items",
      "billing_accounts",
      "invoice_lines",
    ],
  }),
  "applied",
);

assert.throws(
  () =>
    classifyOnboardingMigrationState({
      appLedgerApplied: false,
      supabaseLedgerApplied: false,
      existingOnboardingTables: ["customer_contracts"],
    }),
  /ONBOARDING_MIGRATION_PARTIAL_STATE/,
);

assert.equal(
  hasBtgCredential({
    ROOMIX_BTG_ENABLED: "false",
    BTG_ENABLED: "false",
  }),
  false,
);
assert.equal(
  hasBtgCredential({
    ROOMIX_BTG_ENABLED: "false",
    BTG_CLIENT_ID: "sandbox-client",
  }),
  true,
);

console.log("customer-onboarding-preview-ops-smoke: ok");
