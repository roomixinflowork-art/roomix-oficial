import { sendEmail, getEmailProviderInfo } from "../email/emailProvider.ts";
import {
  createConfiguredOwnerAccessStore,
  OwnerAccessError,
  type OwnerAccessActor,
  type OwnerAccessDeliveryMethod,
  type OwnerAccessInviteResult,
  type OwnerAccessStore,
} from "../db/ownerAccessRepository.ts";
import { buildCustomerActivationLink } from "../customerOnboarding/customerActivationTokens.ts";

export { OwnerAccessError };

const DEFAULT_EXPIRES_IN_HOURS = 72;

const normalizeExpiresInHours = (value: unknown) => {
  const hours = value === undefined || value === null || value === "" ? DEFAULT_EXPIRES_IN_HOURS : Number(value);
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    throw new OwnerAccessError(400, "OWNER_ACCESS_EXPIRY_INVALID");
  }
  return hours;
};

const expiresAtFromHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

const emailProviderPayload = () => {
  const info = getEmailProviderInfo();
  return {
    provider: info.provider,
    configured: info.configured,
    mode: info.configured ? "real" : "disabled",
  };
};

const buildWhatsappDelivery = (invite: OwnerAccessInviteResult, inviteUrl: string) => {
  const message =
    `Olá, ${invite.ownerName}. Seu acesso de proprietário da ${invite.propertyName} no Roomix está pronto. ` +
    `Defina sua própria senha neste link: ${inviteUrl} ` +
    `O link expira em ${new Date(invite.expiresAt).toLocaleString("pt-BR", {
      timeZone: "America/Sao_Paulo",
    })}.`;
  return {
    message,
    url: `https://wa.me/?text=${encodeURIComponent(message)}`,
  };
};

const inviteResponse = (invite: OwnerAccessInviteResult) => {
  const inviteUrl = buildCustomerActivationLink(invite.inviteId);
  return {
    status: invite.status,
    inviteUrl,
    emailProvider: emailProviderPayload(),
  };
};

export type OwnerAccessService = ReturnType<typeof createOwnerAccessService>;

export const createOwnerAccessService = (
  store: OwnerAccessStore = createConfiguredOwnerAccessStore(),
) => ({
  async close() {
    await store.close();
  },

  async getStatus(propertyId: string) {
    return {
      status: await store.getStatus(propertyId),
      emailProvider: emailProviderPayload(),
    };
  },

  async createInvite(input: {
    propertyId: string;
    email: string;
    ownerName: string;
    expiresInHours?: unknown;
    deliveryMethod?: OwnerAccessDeliveryMethod;
    actor: OwnerAccessActor;
  }) {
    const hours = normalizeExpiresInHours(input.expiresInHours);
    const invite = await store.createInvite({
      propertyId: input.propertyId,
      email: input.email,
      ownerName: input.ownerName,
      deliveryMethod: input.deliveryMethod || "copy_link",
      expiresAt: expiresAtFromHours(hours),
      actor: input.actor,
    });
    return inviteResponse(invite);
  },

  async sendEmail(input: {
    propertyId: string;
    email: string;
    ownerName: string;
    expiresInHours?: unknown;
    actor: OwnerAccessActor;
  }) {
    const hours = normalizeExpiresInHours(input.expiresInHours);
    const invite = await store.createInvite({
      propertyId: input.propertyId,
      email: input.email,
      ownerName: input.ownerName,
      deliveryMethod: "email",
      expiresAt: expiresAtFromHours(hours),
      actor: input.actor,
    });
    const inviteUrl = buildCustomerActivationLink(invite.inviteId);
    const emailResult = await sendEmail({
      to: input.email,
      subject: `Seu acesso ao Roomix - ${invite.propertyName}`,
      text:
        `Olá, ${invite.ownerName}.\n\n` +
        `Seu acesso de proprietário da ${invite.propertyName} foi criado no Roomix.\n\n` +
        `Defina sua própria senha usando este link:\n${inviteUrl}\n\n` +
        "Este link é individual, expira automaticamente e só pode ser usado uma vez.",
    });
    const emailStatus = emailResult.delivered
      ? "sent"
      : emailResult.provider === "disabled"
        ? "not_configured"
        : "failed";
    const status = await store.updateInviteEmailStatus(invite.inviteId, emailStatus, {
      emailProvider: emailResult.provider,
      emailDelivered: emailResult.delivered,
      emailReason: emailResult.reason || null,
      emailProviderMessageId: emailResult.providerMessageId || null,
    });
    return {
      status,
      inviteUrl,
      emailProvider: emailProviderPayload(),
    };
  },

  async prepareWhatsapp(input: {
    propertyId: string;
    email?: string | null;
    ownerName?: string | null;
    expiresInHours?: unknown;
    actor: OwnerAccessActor;
  }) {
    const invite = input.email
      ? await store.createInvite({
          propertyId: input.propertyId,
          email: input.email,
          ownerName: input.ownerName || input.email.split("@")[0],
          deliveryMethod: "whatsapp",
          expiresAt: expiresAtFromHours(normalizeExpiresInHours(input.expiresInHours)),
          actor: input.actor,
        })
      : await store.getPendingInvite(input.propertyId);
    if (!invite) {
      throw new OwnerAccessError(409, "OWNER_ACCESS_INVITE_REQUIRED");
    }
    const inviteUrl = buildCustomerActivationLink(invite.inviteId);
    const whatsapp = buildWhatsappDelivery(invite, inviteUrl);
    return {
      ok: true as const,
      mode: "prepared" as const,
      status: invite.status,
      inviteUrl,
      message: whatsapp.message,
      url: whatsapp.url,
      whatsapp,
    };
  },
});
