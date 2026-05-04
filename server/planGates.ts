const normalizePlanTier = (planTier?: string | null) => String(planTier || "starter").trim().toLowerCase();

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
