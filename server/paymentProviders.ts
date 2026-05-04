import crypto from "node:crypto";
import {
  encryptToken,
  decryptToken,
  type PaymentProvider,
  type PaymentRecord,
  type GatewayConnection,
  type PaymentGatewayStore,
  type CreatePaymentInput,
} from "./db/paymentGatewayRepository.ts";
import type { AuthContext } from "./security.ts";

// --- Provider interface ---

export type CreateCheckoutResult = {
  paymentUrl: string;
  externalPaymentId?: string;
  externalOrderId?: string;
  expiresAt?: string;
  providerPayload?: Record<string, unknown>;
};

export type OAuthStartResult = {
  redirectUrl: string;
  state: string;
};

export type OAuthCallbackResult = {
  accessToken: string;
  refreshToken?: string;
  publicKey?: string;
  externalAccountId: string;
  expiresIn?: number;
  providerMetadata?: Record<string, unknown>;
};

export type RefreshTokenResult = {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
};

export type PaymentGatewayProviderInterface = {
  provider: PaymentProvider;

  startOAuth?(propertyId: string, mode: "sandbox" | "production"): OAuthStartResult;
  handleOAuthCallback?(code: string, state: string): Promise<OAuthCallbackResult>;
  refreshAccessToken?(connection: GatewayConnection): Promise<RefreshTokenResult>;

  createCheckout(connection: GatewayConnection, payment: PaymentRecord, returnUrl: string): Promise<CreateCheckoutResult>;

  mapWebhookStatus(providerStatus: string): PaymentRecord["status"] | null;
};

// --- Mercado Pago Provider ---

const MERCADO_PAGO_OAUTH_URL = "https://auth.mercadopago.com/authorization";
const MERCADO_PAGO_TOKEN_URL = "https://api.mercadopago.com/oauth/token";
const MERCADO_PAGO_PREFERENCE_URL = "https://api.mercadopago.com/checkout/preferences";

const getMercadoPagoConfig = () => ({
  clientId: process.env.MERCADO_PAGO_CLIENT_ID || "",
  clientSecret: process.env.MERCADO_PAGO_CLIENT_SECRET || "",
  redirectUri: process.env.MERCADO_PAGO_REDIRECT_URI || "",
});

export const mercadoPagoProvider: PaymentGatewayProviderInterface = {
  provider: "mercado_pago",

  startOAuth(propertyId, mode) {
    const config = getMercadoPagoConfig();
    if (!config.clientId || !config.redirectUri) {
      throw new Error("MERCADO_PAGO_CLIENT_ID and MERCADO_PAGO_REDIRECT_URI are required.");
    }
    const state = `${propertyId}:${mode}:${crypto.randomBytes(16).toString("hex")}`;
    const params = new URLSearchParams({
      client_id: config.clientId,
      response_type: "code",
      platform_id: "mp",
      redirect_uri: config.redirectUri,
      state,
    });
    return {
      redirectUrl: `${MERCADO_PAGO_OAUTH_URL}?${params.toString()}`,
      state,
    };
  },

  async handleOAuthCallback(code, state) {
    const config = getMercadoPagoConfig();
    if (!config.clientId || !config.clientSecret || !config.redirectUri) {
      throw new Error("Mercado Pago OAuth configuration incomplete.");
    }

    const response = await fetch(MERCADO_PAGO_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: config.redirectUri,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Mercado Pago OAuth token exchange failed: ${response.status} ${error}`);
    }

    const data = await response.json() as {
      access_token: string;
      refresh_token?: string;
      public_key?: string;
      user_id?: number;
      expires_in?: number;
      token_type?: string;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      publicKey: data.public_key,
      externalAccountId: String(data.user_id || ""),
      expiresIn: data.expires_in,
      providerMetadata: { tokenType: data.token_type, userId: data.user_id },
    };
  },

  async refreshAccessToken(connection) {
    const config = getMercadoPagoConfig();
    if (!connection.refreshTokenEncrypted) {
      throw new Error("No refresh token available for this connection.");
    }

    const refreshToken = decryptToken(connection.refreshTokenEncrypted);
    const response = await fetch(MERCADO_PAGO_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });

    if (!response.ok) {
      throw new Error(`Mercado Pago token refresh failed: ${response.status}`);
    }

    const data = await response.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in,
    };
  },

  async createCheckout(connection, payment, returnUrl) {
    if (!connection.accessTokenEncrypted) {
      if (connection.mode === "sandbox" && process.env.NODE_ENV !== "production") {
        return {
          paymentUrl: `${returnUrl || process.env.APP_URL || ""}/payment-sandbox/${payment.id}`,
          externalOrderId: `mp-sandbox-${payment.internalReference}`,
          expiresAt: payment.expiresAt || undefined,
          providerPayload: {
            simulated: true,
            provider: "mercado_pago",
            externalReference: payment.externalReference || payment.internalReference,
          },
        };
      }
      throw new Error("Gateway connection has no access token.");
    }

    const accessToken = decryptToken(connection.accessTokenEncrypted);
    const preference = {
      items: [{
        title: payment.description || `Pagamento ${payment.internalReference}`,
        quantity: 1,
        unit_price: payment.amount,
        currency_id: payment.currency,
      }],
      external_reference: payment.externalReference || payment.internalReference,
      back_urls: {
        success: `${returnUrl}?payment=${payment.id}&status=success`,
        failure: `${returnUrl}?payment=${payment.id}&status=failure`,
        pending: `${returnUrl}?payment=${payment.id}&status=pending`,
      },
      auto_return: "approved",
      notification_url: `${process.env.APP_URL || ""}/api/payments/webhooks/mercadopago`,
      expires: payment.expiresAt ? true : false,
      ...(payment.expiresAt ? { expiration_date_to: payment.expiresAt } : {}),
    };

    const response = await fetch(MERCADO_PAGO_PREFERENCE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(preference),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`Mercado Pago preference creation failed: ${response.status} ${errorBody}`);
    }

    const data = await response.json() as {
      id: string;
      init_point: string;
      sandbox_init_point: string;
      date_of_expiration?: string;
    };

    const paymentUrl = connection.mode === "sandbox" ? data.sandbox_init_point : data.init_point;

    return {
      paymentUrl,
      externalOrderId: data.id,
      expiresAt: data.date_of_expiration || payment.expiresAt || undefined,
      providerPayload: { preferenceId: data.id },
    };
  },

  mapWebhookStatus(providerStatus) {
    const map: Record<string, PaymentRecord["status"]> = {
      approved: "approved",
      pending: "pending",
      in_process: "in_process",
      rejected: "rejected",
      cancelled: "cancelled",
      refunded: "refunded",
      charged_back: "refunded",
      expired: "expired",
    };
    return map[providerStatus] || null;
  },
};

// --- InfinitePay Provider ---

const INFINITEPAY_API_BASE = () => process.env.INFINITEPAY_API_BASE_URL || "https://api.checkout.infinitepay.io";

export const infinitePayProvider: PaymentGatewayProviderInterface = {
  provider: "infinitepay",

  async createCheckout(connection, payment, returnUrl) {
    const handle = connection.externalAccountId;
    if (!handle) {
      throw new Error("InfinitePay handle/tag not configured for this property.");
    }

    const hasAccessToken = !!connection.accessTokenEncrypted;
    if (!hasAccessToken) {
      const fallbackUrl = `https://infinitepay.io/${handle}`;
      return {
        paymentUrl: fallbackUrl,
        externalOrderId: payment.internalReference,
        providerPayload: { mode: "handle_link", handle },
      };
    }

    const accessToken = decryptToken(connection.accessTokenEncrypted!);
    const orderPayload = {
      amount: Math.round(payment.amount * 100),
      description: payment.description || `Pagamento ${payment.internalReference}`,
      order_nsu: payment.externalReference || payment.internalReference,
      callback_url: `${process.env.APP_URL || ""}/api/payments/webhooks/infinitepay`,
      return_url: `${returnUrl}?payment=${payment.id}&status=success`,
    };

    const response = await fetch(`${INFINITEPAY_API_BASE()}/v1/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(orderPayload),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`InfinitePay order creation failed: ${response.status} ${errorBody}`);
    }

    const data = await response.json() as {
      id?: string;
      payment_url?: string;
      checkout_url?: string;
      nsu?: string;
    };

    return {
      paymentUrl: data.payment_url || data.checkout_url || `https://infinitepay.io/${handle}`,
      externalOrderId: data.id || data.nsu,
      providerPayload: { mode: "api", orderId: data.id },
    };
  },

  mapWebhookStatus(providerStatus) {
    const map: Record<string, PaymentRecord["status"]> = {
      approved: "approved",
      paid: "approved",
      pending: "pending",
      in_process: "in_process",
      in_mediation: "in_mediation",
      refused: "rejected",
      rejected: "rejected",
      cancelled: "cancelled",
      refunded: "refunded",
      expired: "expired",
    };
    return map[providerStatus] || null;
  },
};

// --- Provider registry ---

const providers: Record<PaymentProvider, PaymentGatewayProviderInterface> = {
  mercado_pago: mercadoPagoProvider,
  infinitepay: infinitePayProvider,
};

export const getPaymentProvider = (provider: PaymentProvider): PaymentGatewayProviderInterface => {
  const impl = providers[provider];
  if (!impl) throw new Error(`Unknown payment provider: ${provider}`);
  return impl;
};

// --- Service layer (orchestration) ---

export const createPaymentCheckout = async (
  store: PaymentGatewayStore,
  context: AuthContext,
  input: CreatePaymentInput & { returnUrl: string },
): Promise<PaymentRecord> => {
  const connection = await store.getConnection(context, input.propertyId, input.gatewayProvider);
  if (!connection || connection.status !== "connected") {
    throw new Error(`Payment gateway ${input.gatewayProvider} is not connected for this property.`);
  }

  const payment = await store.createPayment(context, {
    ...input,
    gatewayConnectionId: connection.id,
  });

  const provider = getPaymentProvider(input.gatewayProvider);
  const result = await provider.createCheckout(connection, payment, input.returnUrl);

  const updated = await store.updatePaymentStatus(payment.id, "pending", {
    paymentUrl: result.paymentUrl,
    externalPaymentId: result.externalPaymentId || undefined,
    externalOrderId: result.externalOrderId || undefined,
    providerPayload: result.providerPayload,
  });

  return updated || payment;
};

export const processWebhookEvent = async (
  store: PaymentGatewayStore,
  providerName: PaymentProvider,
  payload: Record<string, unknown>,
  signatureValid: boolean,
  onPaymentUpdated?: (payment: PaymentRecord) => Promise<void>,
): Promise<PaymentRecord | null> => {
  const externalEventId = String(payload.id || payload.event_id || payload.nsu || "");
  const eventType = String(payload.type || payload.action || payload.event || "");
  if (externalEventId) {
    const existingEvent = await store.findWebhookEvent(providerName, externalEventId);
    if (existingEvent) {
      await store.updateWebhookEvent(existingEvent.id, {
        processingStatus: "duplicate",
        processedAt: new Date().toISOString(),
        errorMessage: "Duplicate webhook ignored",
      });
      return null;
    }
  }

  const webhookEvent = await store.createWebhookEvent({
    provider: providerName,
    propertyId: null,
    paymentRecordId: null,
    externalEventId: externalEventId || null,
    eventType: eventType || null,
    signatureValid,
    payload,
    processedAt: null,
    processingStatus: "received",
    errorMessage: null,
  });

  if (!signatureValid) {
    await store.updateWebhookEvent(webhookEvent.id, {
      processingStatus: "ignored",
      errorMessage: "Invalid signature",
    });
    return null;
  }

  try {
    const provider = getPaymentProvider(providerName);
    const externalPaymentId = extractExternalPaymentId(providerName, payload);
    const providerStatus = extractProviderStatus(providerName, payload);

    if (!externalPaymentId && !providerStatus) {
      await store.updateWebhookEvent(webhookEvent.id, {
        processingStatus: "ignored",
        processedAt: new Date().toISOString(),
        errorMessage: "No payment reference or status in payload",
      });
      return null;
    }

    let paymentRecord: PaymentRecord | null = null;
    if (externalPaymentId) {
      paymentRecord = await store.findPaymentByExternalId(externalPaymentId);
    }

    if (!paymentRecord) {
      const externalRef = String(payload.external_reference || payload.order_nsu || "");
      if (externalRef) {
        paymentRecord = await store.findPaymentByExternalReference(externalRef);
      }
    }

    if (!paymentRecord) {
      await store.updateWebhookEvent(webhookEvent.id, {
        processingStatus: "ignored",
        processedAt: new Date().toISOString(),
        errorMessage: "Payment record not found for external reference",
      });
      return null;
    }

    let updatedPayment: PaymentRecord | null = paymentRecord;
    const mappedStatus = providerStatus ? provider.mapWebhookStatus(providerStatus) : null;
    if (mappedStatus && mappedStatus !== paymentRecord.status) {
      updatedPayment = await store.updatePaymentStatus(paymentRecord.id, mappedStatus, {
        rawProviderStatus: providerStatus || undefined,
        externalPaymentId: externalPaymentId || undefined,
        externalReference: String(payload.external_reference || payload.order_nsu || paymentRecord.externalReference || ""),
        paidAt: mappedStatus === "approved" ? new Date().toISOString() : undefined,
        providerPayload: payload,
      });
      if (updatedPayment && onPaymentUpdated) {
        await onPaymentUpdated(updatedPayment);
      }
    }

    await store.updateWebhookEvent(webhookEvent.id, {
      processingStatus: "processed",
      processedAt: new Date().toISOString(),
      paymentRecordId: paymentRecord.id,
    });
    return updatedPayment;
  } catch (error) {
    await store.updateWebhookEvent(webhookEvent.id, {
      processingStatus: "failed",
      processedAt: new Date().toISOString(),
      errorMessage: error instanceof Error ? error.message : "Unknown error",
    });
    return null;
  }
};

// --- Helpers ---

const extractExternalPaymentId = (provider: PaymentProvider, payload: Record<string, unknown>): string | null => {
  if (provider === "mercado_pago") {
    const data = payload.data as Record<string, unknown> | undefined;
    return String(data?.id || payload.id || "") || null;
  }
  if (provider === "infinitepay") {
    return String(payload.id || payload.nsu || "") || null;
  }
  return null;
};

const extractProviderStatus = (provider: PaymentProvider, payload: Record<string, unknown>): string | null => {
  if (provider === "mercado_pago") {
    const data = payload.data as Record<string, unknown> | undefined;
    return String(data?.status || payload.status || "") || null;
  }
  if (provider === "infinitepay") {
    return String(payload.status || "") || null;
  }
  return null;
};
