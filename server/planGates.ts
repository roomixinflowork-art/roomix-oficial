const normalizePlanTier = (planTier?: string | null) => {
  const normalized = String(planTier || "starter").trim().toLowerCase();
  return normalized === "pro" ? "growth" : normalized;
};

const envIncludesProperty = (env: NodeJS.ProcessEnv, key: string, propertyId: string) =>
  String(env[key] || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .includes(propertyId.toLowerCase());

export const paymentGatewaysPlanIncluded = (planTier?: string | null) =>
  ["evolution", "enterprise"].includes(normalizePlanTier(planTier));

export const paymentGatewaysExplicitlyEnabled = (
  propertyId: string,
  env: NodeJS.ProcessEnv = process.env,
) => envIncludesProperty(env, "ROOMIX_PAYMENT_GATEWAYS_ENABLED_PROPERTY_IDS", propertyId);

export const canUsePaymentGatewaysForPlan = (
  propertyId: string,
  planTier?: string | null,
  env: NodeJS.ProcessEnv = process.env,
) => paymentGatewaysPlanIncluded(planTier) || paymentGatewaysExplicitlyEnabled(propertyId, env);

export const roomixDirectAdvancedIntegrationsPlanIncluded = (planTier?: string | null) =>
  ["growth", "evolution", "enterprise"].includes(normalizePlanTier(planTier));

export const roomixDirectAdvancedIntegrationsExplicitlyEnabled = (
  propertyId: string,
  env: NodeJS.ProcessEnv = process.env,
) => envIncludesProperty(env, "ROOMIX_DIRECT_ADVANCED_INTEGRATIONS_ENABLED_PROPERTY_IDS", propertyId);

export const canUseRoomixDirectAdvancedIntegrationsForPlan = (
  propertyId: string,
  planTier?: string | null,
  env: NodeJS.ProcessEnv = process.env,
) =>
  roomixDirectAdvancedIntegrationsPlanIncluded(planTier) ||
  roomixDirectAdvancedIntegrationsExplicitlyEnabled(propertyId, env);

// Inventory & POS is a commercial module from Growth upward. This gate is
// intentionally plan-only: a property-level module override must never make
// the module operational on Starter.
export const inventoryPosPlanIncluded = (planTier?: string | null) =>
  ["growth", "evolution", "enterprise", "platform sandbox"].includes(normalizePlanTier(planTier));

// ---------------------------------------------------------------------------
// Reports & Operational Pulse gating (defense-in-depth on the backend).
//
// Mirrors the frontend PLAN_FEATURE_LIMITS.advancedReportLimit and
// MODULE_ENTITLEMENTS["analytics"] in src/App.tsx:
//   advancedReportLimit: Starter 0 / Growth 1 / Evolution 5 / Enterprise null (unlimited)
//   analytics module (Operational Pulse): Evolution + Enterprise only.
// "summary" is the basic resume and is always available on every plan.
// ---------------------------------------------------------------------------

export const advancedReportLimitForPlan = (planTier?: string | null): number | null => {
  switch (normalizePlanTier(planTier)) {
    case "growth":
      return 1;
    case "evolution":
      return 5;
    case "enterprise":
      return null; // unlimited
    case "starter":
    default:
      return 0;
  }
};

// Ordered list of advanced report types. The plan limit unlocks them
// progressively (the first N entries), so Growth (limit 1) gets "occupancy",
// Evolution (limit 5) gets the first five, Enterprise gets all.
export const ADVANCED_REPORT_ORDER = [
  "occupancy",
  "financial",
  "channels",
  "reservations",
  "guests",
  "cancellations",
] as const;

export type AdvancedReportType = (typeof ADVANCED_REPORT_ORDER)[number];

export const isAdvancedReportType = (type: string): type is AdvancedReportType =>
  (ADVANCED_REPORT_ORDER as readonly string[]).includes(type);

// Returns the advanced report types unlocked for a plan (in unlock order).
export const unlockedAdvancedReportsForPlan = (planTier?: string | null): AdvancedReportType[] => {
  const limit = advancedReportLimitForPlan(planTier);
  if (limit === null) return [...ADVANCED_REPORT_ORDER];
  if (limit <= 0) return [];
  return ADVANCED_REPORT_ORDER.slice(0, limit) as AdvancedReportType[];
};

// True when a given report type is allowed for a plan. "summary" is always
// allowed; advanced types require enough advancedReportLimit headroom.
export const canUseReportForPlan = (reportType: string, planTier?: string | null): boolean => {
  if (reportType === "summary") return true;
  if (!isAdvancedReportType(reportType)) return false;
  return unlockedAdvancedReportsForPlan(planTier).includes(reportType);
};

// Operational Pulse lives behind the "analytics" module (Evolution+).
export const canUseOperationalPulseForPlan = (planTier?: string | null): boolean =>
  ["evolution", "enterprise"].includes(normalizePlanTier(planTier));

export const ROOMIX_DIRECT_ADVANCED_INTEGRATION_FIELDS = [
  "customDomain",
  "gtmId",
  "gtmEnabled",
  "analyticsId",
  "metaPixelId",
  "googleAdsId",
  "customScripts",
] as const;

const hasActiveAdvancedValue = (value: unknown) => {
  if (value === undefined || value === null || value === "") return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
};

export const getBlockedRoomixDirectAdvancedIntegrationFields = (payload: unknown) => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const data = payload as Record<string, unknown>;
  return ROOMIX_DIRECT_ADVANCED_INTEGRATION_FIELDS.filter((field) =>
    hasActiveAdvancedValue(data[field]),
  );
};
