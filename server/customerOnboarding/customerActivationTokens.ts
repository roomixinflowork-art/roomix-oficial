import crypto from "node:crypto";
import { CustomerOnboardingError } from "./customerOnboardingContract.ts";

const getActivationSecret = () => {
  const secret = String(
    process.env.ROOMIX_CUSTOMER_ACTIVATION_SECRET || process.env.ROOMIX_AUTH_SECRET || "",
  ).trim();
  if (!secret || (process.env.NODE_ENV === "production" && secret.length < 32)) {
    throw new CustomerOnboardingError(503, "CUSTOMER_ACTIVATION_SECRET_NOT_CONFIGURED");
  }
  return secret;
};

export const deriveCustomerActivationToken = (inviteId: string) =>
  crypto.createHmac("sha256", getActivationSecret()).update(`customer-activation:${inviteId}`).digest("base64url");

export const hashCustomerActivationToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex");

export const buildCustomerActivationLink = (inviteId: string) => {
  const base = String(
    process.env.ROOMIX_SAAS_URL || process.env.APP_URL || process.env.FRONTEND_ORIGIN || "",
  )
    .trim()
    .replace(/\/$/, "");
  if (!base) throw new CustomerOnboardingError(503, "CUSTOMER_ACTIVATION_URL_NOT_CONFIGURED");
  const token = deriveCustomerActivationToken(inviteId);
  return `${base}/?activation-token=${encodeURIComponent(token)}`;
};
