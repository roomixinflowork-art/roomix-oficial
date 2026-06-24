import crypto from "node:crypto";
import { sendEmail } from "../email/emailProvider.ts";
import {
  createConfiguredCustomerOnboardingStore,
  type CustomerInviteContext,
  type CustomerOnboardingCoreResult,
  type CustomerOnboardingStore,
} from "../db/customerOnboardingRepository.ts";
import {
  CustomerOnboardingError,
  hashCustomerOnboardingPayload,
  normalizeCustomerOnboardingInput,
  type CustomerOnboardingInput,
} from "./customerOnboardingContract.ts";
import {
  buildCustomerActivationLink,
  hashCustomerActivationToken,
} from "./customerActivationTokens.ts";

export type CustomerOnboardingRequestActor = {
  userId: string;
  role: string;
  ip?: string;
  userAgent?: string;
};

const normalizeWhatsappDigits = (value: string | null) => {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
};

type ActivationDeliveryContext = {
  adminUser: { name: string };
  property: { name: string };
  invite: { expiresAt: string };
  delivery: { whatsapp: string | null };
};

const buildDelivery = (
  onboarding: ActivationDeliveryContext,
  activationLink: string,
) => {
  const message =
    `Olá, ${onboarding.adminUser.name}. A conta da ${onboarding.property.name} no Roomix está pronta. ` +
    `Defina sua senha de acesso neste link: ${activationLink} ` +
    `O link expira em ${new Date(onboarding.invite.expiresAt).toLocaleString("pt-BR", {
      timeZone: "America/Sao_Paulo",
    })}.`;
  const digits = normalizeWhatsappDigits(onboarding.delivery.whatsapp);
  return {
    activationLink,
    whatsapp: {
      available: Boolean(digits),
      message,
      url: digits ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : null,
    },
  };
};

const sendActivationEmail = async (
  store: CustomerOnboardingStore,
  inviteId: string,
  email: string,
  customerName: string,
  propertyName: string,
  activationLink: string,
) => {
  const result = await sendEmail({
    to: email,
    subject: `Seu acesso ao Roomix - ${propertyName}`,
    text:
      `Olá, ${customerName}.\n\n` +
      `A conta da ${propertyName} foi criada no Roomix.\n\n` +
      `Defina sua senha de acesso usando o link abaixo:\n${activationLink}\n\n` +
      "Este link é individual, expira automaticamente e só pode ser usado uma vez.",
  });
  const status = result.delivered
    ? "sent"
    : result.provider === "disabled"
      ? "not_configured"
      : "failed";
  await store.updateInviteEmailStatus(inviteId, status, {
    emailProvider: result.provider,
    emailDelivered: result.delivered,
    emailReason: result.reason || null,
    emailProviderMessageId: result.providerMessageId || null,
  });
  return status;
};

const enrichOnboarding = (
  onboarding: CustomerOnboardingCoreResult,
) => {
  const activationLink = buildCustomerActivationLink(onboarding.invite.id);
  return {
    ...onboarding,
    invite: {
      ...onboarding.invite,
      activationLink,
    },
    ...buildDelivery(onboarding, activationLink),
  };
};

const inviteContextToResponse = (invite: CustomerInviteContext) => {
  const activationLink = buildCustomerActivationLink(invite.inviteId);
  const core = {
    adminUser: { name: invite.name, email: invite.email },
    property: { name: invite.propertyName },
    invite: { expiresAt: invite.expiresAt },
    delivery: { whatsapp: invite.whatsapp },
  };
  return {
    id: invite.inviteId,
    status: invite.status,
    emailStatus: invite.emailStatus,
    deliveryMethod: invite.deliveryMethod,
    expiresAt: invite.expiresAt,
    activationLink,
    ...buildDelivery(core, activationLink),
  };
};

export type CustomerOnboardingService = ReturnType<typeof createCustomerOnboardingService>;

export const createCustomerOnboardingService = (
  store = createConfiguredCustomerOnboardingStore(),
) => ({
  async close() {
    await store.close();
  },

  async create(
    rawInput: CustomerOnboardingInput,
    idempotencyKey: string,
    actor: CustomerOnboardingRequestActor,
  ) {
    const key = String(idempotencyKey || "").trim();
    if (!key || key.length < 12 || key.length > 200) {
      throw new CustomerOnboardingError(400, "CUSTOMER_IDEMPOTENCY_KEY_REQUIRED");
    }
    const input = normalizeCustomerOnboardingInput(rawInput);
    const payloadHash = hashCustomerOnboardingPayload(input);
    const created = await store.create(input, key, payloadHash, actor);
    let onboarding = created.onboarding;
    if (!created.replayed && input.activation.deliveryMethod === "email") {
      const activationLink = buildCustomerActivationLink(onboarding.invite.id);
      const emailStatus = await sendActivationEmail(
        store,
        onboarding.invite.id,
        onboarding.adminUser.email,
        onboarding.adminUser.name,
        onboarding.property.name,
        activationLink,
      );
      onboarding = { ...onboarding, invite: { ...onboarding.invite, emailStatus } };
    }
    return { replayed: created.replayed, onboarding: enrichOnboarding(onboarding) };
  },

  async confirmActivation(token: string, passwordHash: string) {
    const rawToken = String(token || "").trim();
    if (rawToken.length < 32 || rawToken.length > 200) {
      throw new CustomerOnboardingError(400, "CUSTOMER_ACTIVATION_TOKEN_INVALID");
    }
    return store.confirmActivation(hashCustomerActivationToken(rawToken), passwordHash);
  },

  async resendInvite(
    inviteId: string,
    actor: CustomerOnboardingRequestActor,
    expiresInHours = 72,
  ) {
    const hours = Number(expiresInHours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
      throw new CustomerOnboardingError(400, "CUSTOMER_ACTIVATION_EXPIRY_INVALID");
    }
    const newInviteId = `customer-invite-${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
    const invite = await store.resendInvite(inviteId, newInviteId, expiresAt, actor);
    let response = inviteContextToResponse(invite);
    if (invite.deliveryMethod === "email") {
      const emailStatus = await sendActivationEmail(
        store,
        invite.inviteId,
        invite.email,
        invite.name,
        invite.propertyName,
        response.activationLink,
      );
      response = { ...response, emailStatus };
    }
    return response;
  },

  async revokeInvite(inviteId: string, actor: CustomerOnboardingRequestActor) {
    const invite = await store.revokeInvite(inviteId, actor);
    return {
      id: invite.inviteId,
      status: invite.status,
      emailStatus: invite.emailStatus,
      expiresAt: invite.expiresAt,
    };
  },
});
