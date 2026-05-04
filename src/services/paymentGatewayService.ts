export type PaymentProvider = "mercado_pago" | "infinitepay";
export type GatewayStatus = "disconnected" | "connected" | "error" | "expired";
export type GatewayMode = "sandbox" | "production";
export type PaymentRecordStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled"
  | "refunded"
  | "expired"
  | "failed"
  | "in_process"
  | "in_mediation";
export type PaymentRecordType = "reservation" | "direct_booking" | "service" | "manual" | "deposit" | "balance";

export type GatewayConnectionPublic = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  provider: PaymentProvider;
  status: GatewayStatus;
  mode: GatewayMode;
  displayName: string | null;
  externalAccountId: string | null;
  providerMetadata: Record<string, unknown>;
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  hasPublicKey: boolean;
  hasSecrets: boolean;
  lastConnectedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PaymentRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  reservationId: string | null;
  serviceId: string | null;
  gatewayProvider: string;
  gatewayConnectionId: string;
  type: PaymentRecordType;
  status: PaymentRecordStatus;
  amount: number;
  currency: string;
  description: string | null;
  internalReference: string;
  externalReference: string | null;
  externalPaymentId: string | null;
  externalOrderId: string | null;
  paymentUrl: string | null;
  receiptUrl: string | null;
  paymentMethod: string | null;
  installments: number;
  rawProviderStatus: string | null;
  providerPayload: Record<string, unknown>;
  paidAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export class PaymentGatewayApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "PaymentGatewayApiError";
    this.status = status;
    this.code = code;
  }
}

const readErrorPayload = async (response: Response) => {
  try {
    return (await response.json()) as { error?: string; code?: string; message?: string };
  } catch {
    return {};
  }
};

const requestJson = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    const code = payload.code || payload.error;
    throw new PaymentGatewayApiError(
      response.status,
      code || payload.message || "PAYMENT_API_ERROR",
      code,
    );
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new PaymentGatewayApiError(response.status || 502, "PAYMENT_API_INVALID_JSON", "PAYMENT_API_INVALID_JSON");
  }
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}${suffix}`;

export const paymentGatewayService = {
  async listConnections(propertyId: string): Promise<GatewayConnectionPublic[]> {
    const data = await requestJson<{ connections: GatewayConnectionPublic[] }>(
      propertyPath(propertyId, "/payment-gateways"),
    );
    return data.connections;
  },

  async startConnect(propertyId: string, provider: PaymentProvider, opts?: { mode?: GatewayMode; handle?: string; displayName?: string; accessToken?: string }): Promise<{ redirectUrl?: string; status?: string }> {
    return requestJson(
      propertyPath(propertyId, `/payment-gateways/${provider}/connect/start`),
      { method: "POST", body: JSON.stringify(opts || {}) },
    );
  },

  async connect(propertyId: string, provider: PaymentProvider, opts?: {
    mode?: GatewayMode;
    handle?: string;
    displayName?: string;
    accessToken?: string;
    refreshToken?: string;
    publicKey?: string;
    externalAccountId?: string;
  }): Promise<GatewayConnectionPublic> {
    const data = await requestJson<{ connection: GatewayConnectionPublic }>(
      propertyPath(propertyId, `/payment-gateways/${provider}/connect`),
      { method: "POST", body: JSON.stringify(opts || {}) },
    );
    return data.connection;
  },

  async updateConnection(propertyId: string, provider: PaymentProvider, update: { displayName?: string; mode?: GatewayMode; handle?: string }): Promise<GatewayConnectionPublic> {
    const data = await requestJson<{ connection: GatewayConnectionPublic }>(
      propertyPath(propertyId, `/payment-gateways/${provider}`),
      { method: "PATCH", body: JSON.stringify(update) },
    );
    return data.connection;
  },

  async disconnect(propertyId: string, provider: PaymentProvider): Promise<void> {
    await requestJson(
      propertyPath(propertyId, `/payment-gateways/${provider}/disconnect`),
      { method: "DELETE" },
    );
  },

  async createPayment(propertyId: string, payload: {
    provider: PaymentProvider;
    amount: number;
    type: PaymentRecordType;
    currency?: string;
    description?: string;
    reservationId?: string;
    serviceId?: string;
    expiresAt?: string;
    externalReference?: string;
    returnUrl?: string;
  }): Promise<PaymentRecord> {
    const data = await requestJson<{ payment: PaymentRecord }>(
      propertyPath(propertyId, "/payments/create"),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.payment;
  },

  async listReservationPayments(propertyId: string, reservationId: string): Promise<PaymentRecord[]> {
    const data = await requestJson<{ payments: PaymentRecord[] }>(
      propertyPath(propertyId, `/reservations/${encodeURIComponent(reservationId)}/payments`),
    );
    return data.payments;
  },

  async createReservationPayment(propertyId: string, reservationId: string, payload: {
    provider: PaymentProvider;
    amount: number;
    type?: PaymentRecordType;
    currency?: string;
    description?: string;
    expiresAt?: string;
    externalReference?: string;
    returnUrl?: string;
  }): Promise<PaymentRecord> {
    const data = await requestJson<{ payment: PaymentRecord }>(
      propertyPath(propertyId, `/reservations/${encodeURIComponent(reservationId)}/payments/create`),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.payment;
  },

  async createDirectBookingPayment(propertyId: string, payload: {
    reservationId: string;
    provider?: PaymentProvider;
    amount?: number;
    currency?: string;
    description?: string;
    expiresAt?: string;
    returnUrl?: string;
  }): Promise<{ payment: PaymentRecord; paymentUrl: string | null }> {
    return requestJson(
      propertyPath(propertyId, "/direct-booking/payment"),
      { method: "POST", body: JSON.stringify(payload) },
    );
  },

  async listPayments(propertyId: string, opts?: { reservationId?: string; limit?: number }): Promise<PaymentRecord[]> {
    const params = new URLSearchParams();
    if (opts?.reservationId) params.set("reservationId", opts.reservationId);
    if (opts?.limit) params.set("limit", String(opts.limit));
    const qs = params.toString() ? `?${params.toString()}` : "";
    const data = await requestJson<{ payments: PaymentRecord[] }>(
      propertyPath(propertyId, `/payments${qs}`),
    );
    return data.payments;
  },

  async getPayment(propertyId: string, paymentId: string): Promise<PaymentRecord> {
    const data = await requestJson<{ payment: PaymentRecord }>(
      propertyPath(propertyId, `/payments/${encodeURIComponent(paymentId)}`),
    );
    return data.payment;
  },
};
