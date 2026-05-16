import type { BookingEngineSettings } from "../db/bookingEngineRepository.ts";
import type {
  GatewayConnectionPublic,
  PaymentRecord,
} from "../db/paymentGatewayRepository.ts";

export type PaymentsFinancialHealthStatus =
  | "healthy"
  | "partial"
  | "at_risk"
  | "missing"
  | "unavailable";

export type DirectBookingCheckoutStatus =
  | "ready"
  | "partially_ready"
  | "not_ready"
  | "unavailable";

export type PaymentMethodHealth = {
  type: "pix" | "card" | "bank_transfer" | "cash" | "invoice" | "boleto" | "other";
  status: "configured" | "partial" | "missing" | "unavailable";
  enabled: boolean;
  safeLabel: string;
  evidence: string[];
  risk: string;
  recommendation: string;
};

export type GatewayConnectionHealth = {
  provider: string;
  status: "connected" | "partial" | "missing" | "error" | "unavailable";
  mode: "sandbox" | "production" | "unknown";
  safeAccountLabel: string;
  lastKnownHealth: string;
  evidence: string[];
  risk: string;
  recommendation: string;
};

export type PaymentsFinancialHealth = {
  status: PaymentsFinancialHealthStatus;
  summary: string;
  checkoutReadiness: {
    status: DirectBookingCheckoutStatus;
    score: number;
    canAcceptDirectBookingPayment: boolean;
    blockingIssues: string[];
    warnings: string[];
    goodSignals: string[];
  };
  paymentMethods: PaymentMethodHealth[];
  gatewayConnections: GatewayConnectionHealth[];
  reservationPaymentSignals: {
    recentPaidReservations: number;
    recentPendingPayments: number;
    recentFailedPayments: number;
    futureReservationsWithPaymentInfo: number;
    paymentRecordsByStatus: Record<string, number>;
    missingData: string[];
  };
  financialConfiguration: {
    hasPaymentPolicy: boolean;
    hasCancellationPolicy: boolean;
    hasDepositRule: boolean;
    hasTaxesOrFeesConfig: boolean;
    hasInvoiceOrReceiptConfig: boolean;
  };
  securitySignals: string[];
  blockingIssues: string[];
  warnings: string[];
  goodSignals: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
};

type PaymentsFinancialHealthInput = {
  settings: BookingEngineSettings | null;
  reservations: any[];
  paymentConnections: GatewayConnectionPublic[] | null;
  payments: PaymentRecord[] | null;
};

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const clamp = (value: number, min = 0, max = 100) =>
  Math.min(Math.max(Math.round(value), min), max);

const hasText = (value: unknown) => String(value || "").trim().length > 0;

const asArray = <T = any>(value: unknown): T[] => {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["items", "methods", "values"]) {
      if (Array.isArray(record[key])) return record[key] as T[];
    }
  }
  return [];
};

const countBy = <T>(items: T[], mapper: (item: T) => string | undefined | null) =>
  items.reduce<Record<string, number>>((acc, item) => {
    const key = mapper(item) || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

const providerLabel = (provider: string) => {
  if (provider === "mercado_pago") return "Mercado Pago";
  if (provider === "infinitepay") return "InfinitePay";
  return provider || "Gateway";
};

const maskedSuffix = (value: unknown) => {
  const text = String(value || "").trim();
  if (!text) return "";
  const suffix = text.slice(-4);
  return suffix ? ` (...${suffix})` : "";
};

const method = ({
  type,
  enabled,
  complete,
  safeLabel,
  evidence,
  risk,
  recommendation,
}: {
  type: PaymentMethodHealth["type"];
  enabled: boolean;
  complete: boolean;
  safeLabel: string;
  evidence: string[];
  risk: string;
  recommendation: string;
}): PaymentMethodHealth => ({
  type,
  status: !enabled ? "missing" : complete ? "configured" : "partial",
  enabled,
  safeLabel,
  evidence: unique(evidence),
  risk,
  recommendation,
});

const connectionStatus = (connection: GatewayConnectionPublic): GatewayConnectionHealth["status"] => {
  if (connection.status === "connected") return "connected";
  if (connection.status === "error") return "error";
  if (connection.status === "expired") return "partial";
  if (connection.status === "disconnected") return "missing";
  return "unavailable";
};

const buildGatewayHealth = (connections: GatewayConnectionPublic[] | null): GatewayConnectionHealth[] => {
  if (!Array.isArray(connections)) return [];
  return connections.map((connection) => {
    const status = connectionStatus(connection);
    const mode = connection.mode || "unknown";
    const label = `${providerLabel(connection.provider)}${maskedSuffix(connection.externalAccountId)}`;
    return {
      provider: connection.provider,
      status,
      mode,
      safeAccountLabel: label,
      lastKnownHealth:
        status === "connected"
          ? "Gateway conectado."
          : status === "error"
            ? "Gateway com erro registrado."
            : status === "partial"
              ? "Gateway parcial ou expirado."
              : "Gateway ausente ou desconectado.",
      evidence: unique([
        `Status ${connection.status}; modo ${mode}.`,
        connection.hasAccessToken ? "Credencial de acesso presente apenas como flag segura." : "",
        connection.hasRefreshToken ? "Credencial de renovacao presente apenas como flag segura." : "",
        connection.hasPublicKey ? "Credencial publica presente apenas como flag segura." : "",
        connection.hasSecrets ? "Credenciais adicionais presentes apenas como flag segura." : "",
        connection.lastConnectedAt ? `Ultima conexao registrada em ${connection.lastConnectedAt}.` : "",
      ]),
      risk:
        status === "connected"
          ? mode === "sandbox"
            ? "Gateway conectado em sandbox; checkout real pode nao capturar pagamento em producao."
            : "Gateway conectado sem risco principal nesta leitura."
          : status === "error"
            ? "Gateway com erro pode bloquear checkout direto."
            : "Sem gateway conectado, checkout direto depende de metodo manual.",
      recommendation:
        status === "connected"
          ? mode === "sandbox"
            ? "Validar homologacao e plano de troca para producao antes de divulgar pagamento online."
            : "Monitorar falhas e conciliacao de pagamentos."
          : "Configurar ou revisar gateway antes de depender de pagamento online no motor.",
    };
  });
};

const paymentStatusIsPaid = (status: unknown) =>
  ["paid", "approved"].includes(String(status || ""));

const paymentStatusIsPending = (status: unknown) =>
  ["pending", "manual_pending", "in_process", "in_mediation"].includes(String(status || ""));

const paymentStatusIsFailed = (status: unknown) =>
  ["expired", "cancelled", "failed", "rejected"].includes(String(status || ""));

const buildReservationSignals = ({
  reservations,
  payments,
}: {
  reservations: any[];
  payments: PaymentRecord[] | null;
}): PaymentsFinancialHealth["reservationPaymentSignals"] => {
  const today = new Date();
  const start = new Date(today);
  start.setDate(start.getDate() - 30);
  const recentReservations = reservations.filter((reservation) => {
    const checkIn = new Date(String(reservation.checkInDate || reservation.createdAt || ""));
    return Number.isFinite(checkIn.getTime()) && checkIn >= start;
  });
  const futureReservations = reservations.filter((reservation) => {
    const checkIn = new Date(String(reservation.checkInDate || ""));
    return Number.isFinite(checkIn.getTime()) && checkIn >= today;
  });
  const paymentRecordsByStatus = Array.isArray(payments)
    ? countBy(payments, (payment) => payment.status)
    : {};
  return {
    recentPaidReservations: recentReservations.filter((reservation) =>
      paymentStatusIsPaid(reservation.paymentStatus) ||
      (Number(reservation.totalAmount || 0) > 0 &&
        Number(reservation.paidAmount || 0) >= Number(reservation.totalAmount || 0)),
    ).length,
    recentPendingPayments: recentReservations.filter((reservation) =>
      paymentStatusIsPending(reservation.paymentStatus),
    ).length,
    recentFailedPayments:
      recentReservations.filter((reservation) => paymentStatusIsFailed(reservation.paymentStatus)).length +
      (Array.isArray(payments) ? payments.filter((payment) => paymentStatusIsFailed(payment.status)).length : 0),
    futureReservationsWithPaymentInfo: futureReservations.filter((reservation) =>
      hasText(reservation.paymentStatus) ||
      hasText(reservation.paymentDueAt) ||
      Number(reservation.paidAmount || 0) > 0,
    ).length,
    paymentRecordsByStatus,
    missingData: [
      !Array.isArray(payments) ? "payment_records" : "",
      reservations.length === 0 ? "reservations" : "",
    ].filter(Boolean),
  };
};

const manualMethodEnabled = (manualMethods: string[], aliases: string[]) =>
  manualMethods.some((item) => aliases.includes(String(item || "").toLowerCase()));

export const buildPaymentsFinancialHealth = ({
  settings,
  reservations,
  paymentConnections,
  payments,
}: PaymentsFinancialHealthInput): PaymentsFinancialHealth => {
  const paymentConfig = (settings?.paymentConfig || {}) as Record<string, any>;
  const policies = settings?.policies || {};
  const taxes = Array.isArray(settings?.taxes) ? settings.taxes : [];
  const manualMethods = asArray<string>(paymentConfig.manualMethods).map((item) =>
    String(item || "").toLowerCase(),
  );
  const gatewayConnections = buildGatewayHealth(paymentConnections);
  const connectedGateways = gatewayConnections.filter((connection) => connection.status === "connected");
  const gatewayErrors = gatewayConnections.filter((connection) => connection.status === "error");
  const sandboxGateways = connectedGateways.filter((connection) => connection.mode === "sandbox");
  const reservationPaymentSignals = buildReservationSignals({
    reservations,
    payments,
  });

  const pixEnabled = Boolean(paymentConfig.pixManual || manualMethodEnabled(manualMethods, ["pix", "pix_manual"]));
  const bankEnabled = Boolean(paymentConfig.bankTransfer || manualMethodEnabled(manualMethods, ["bank_transfer", "transferencia"]));
  const cashEnabled = Boolean(paymentConfig.payAtProperty || manualMethodEnabled(manualMethods, ["cash", "pay_at_property", "property"]));
  const cardEnabled = Boolean(paymentConfig.cardAtProperty || manualMethodEnabled(manualMethods, ["card", "card_at_property"]));
  const invoiceEnabled = manualMethodEnabled(manualMethods, ["invoice", "fatura"]);
  const boletoEnabled = manualMethodEnabled(manualMethods, ["boleto"]);
  const externalLinkEnabled = hasText(paymentConfig.externalPaymentLink);
  const depositEnabled = Boolean(paymentConfig.deposit);
  const paymentMethods: PaymentMethodHealth[] = [
    method({
      type: "pix",
      enabled: pixEnabled,
      complete: pixEnabled && (hasText(paymentConfig.pixKey) || hasText(paymentConfig.pixQrCodeUrl) || hasText(paymentConfig.paymentInstructions)),
      safeLabel: "Pix manual",
      evidence: [
        pixEnabled ? "Pix manual habilitado." : "Pix manual nao habilitado.",
        pixEnabled && hasText(paymentConfig.pixKey) ? "Chave Pix presente e omitida da resposta." : "",
        pixEnabled && hasText(paymentConfig.pixQrCodeUrl) ? "QR Code Pix presente apenas como flag segura." : "",
      ],
      risk: pixEnabled ? "Pix manual exige processo claro de comprovante e confirmacao." : "Pix nao esta habilitado.",
      recommendation: pixEnabled ? "Manter instrucoes de Pix e confirmacao bem definidas." : "Habilitar Pix apenas com politica e processo de comprovante claros.",
    }),
    method({
      type: "bank_transfer",
      enabled: bankEnabled,
      complete: bankEnabled && (hasText(paymentConfig.bankDetails) || hasText(paymentConfig.paymentInstructions)),
      safeLabel: "Transferencia bancaria",
      evidence: [
        bankEnabled ? "Transferencia bancaria habilitada." : "Transferencia bancaria nao habilitada.",
        bankEnabled && hasText(paymentConfig.bankDetails) ? "Dados bancarios presentes e omitidos da resposta." : "",
      ],
      risk: bankEnabled ? "Transferencia manual depende de conciliacao operacional." : "Transferencia bancaria nao esta habilitada.",
      recommendation: bankEnabled ? "Conferir conciliacao e prazo de pagamento." : "Usar transferencia apenas se houver processo de conciliacao.",
    }),
    method({
      type: "cash",
      enabled: cashEnabled,
      complete: cashEnabled,
      safeLabel: "Pagamento na propriedade",
      evidence: [cashEnabled ? "Pagamento na propriedade habilitado." : "Pagamento na propriedade nao habilitado."],
      risk: cashEnabled ? "Reserva direta pode ficar sem pagamento antecipado." : "Sem pagamento na propriedade.",
      recommendation: cashEnabled ? "Combinar pagamento na chegada com politica de cancelamento clara." : "Definir se pagamento na propriedade e permitido.",
    }),
    method({
      type: "card",
      enabled: cardEnabled,
      complete: cardEnabled,
      safeLabel: "Cartao presencial",
      evidence: [cardEnabled ? "Cartao presencial habilitado; nao ha coleta de cartao online nesta leitura." : "Cartao presencial nao habilitado."],
      risk: cardEnabled ? "Cartao presencial nao equivale a checkout online capturado." : "Cartao presencial nao esta habilitado.",
      recommendation: cardEnabled ? "Explicitar que cobranca ocorre presencialmente." : "Habilitar apenas se o fluxo operacional suportar cobranca presencial.",
    }),
    method({
      type: "invoice",
      enabled: invoiceEnabled,
      complete: invoiceEnabled,
      safeLabel: "Fatura/invoice",
      evidence: [invoiceEnabled ? "Metodo de fatura aparece nos metodos manuais." : "Fatura/invoice nao detectada."],
      risk: invoiceEnabled ? "Fatura exige processo de pagamento fora do checkout online." : "Fatura nao esta configurada.",
      recommendation: invoiceEnabled ? "Documentar processo de faturamento." : "Nao marcar como pronto se o modelo exigir fatura.",
    }),
    method({
      type: "boleto",
      enabled: boletoEnabled,
      complete: boletoEnabled,
      safeLabel: "Boleto",
      evidence: [boletoEnabled ? "Boleto aparece nos metodos manuais." : "Boleto nao detectado."],
      risk: boletoEnabled ? "Boleto exige emissao/conciliacao fora da leitura atual." : "Boleto nao esta configurado.",
      recommendation: boletoEnabled ? "Validar conciliacao e prazos de boleto." : "Configurar boleto apenas se houver fluxo de pagamento real.",
    }),
    method({
      type: "other",
      enabled: externalLinkEnabled || depositEnabled,
      complete:
        (externalLinkEnabled || depositEnabled) &&
        (externalLinkEnabled || Number(paymentConfig.depositPercent || paymentConfig.depositCustomValue || 0) > 0),
      safeLabel: depositEnabled ? "Deposito antecipado" : "Link externo de pagamento",
      evidence: [
        depositEnabled ? "Deposito antecipado habilitado." : "",
        depositEnabled && Number(paymentConfig.depositPercent || 0) > 0
          ? `Percentual de deposito configurado (${Number(paymentConfig.depositPercent)}%).`
          : "",
        depositEnabled && Number(paymentConfig.depositCustomValue || 0) > 0
          ? "Valor customizado de deposito configurado."
          : "",
        externalLinkEnabled ? "Link externo de pagamento configurado e omitido da resposta." : "",
      ],
      risk: depositEnabled || externalLinkEnabled
        ? "Fluxo externo/manual precisa de instrucao e conciliacao."
        : "Deposito ou link externo nao configurado.",
      recommendation: depositEnabled || externalLinkEnabled
        ? "Validar instrucoes e prazos antes de divulgar reserva direta."
        : "Configurar deposito/link externo somente com processo claro.",
    }),
  ];

  const configuredMethods = paymentMethods.filter((item) => item.enabled && item.status !== "missing");
  const partialMethods = configuredMethods.filter((item) => item.status === "partial");
  const financialConfiguration = {
    hasPaymentPolicy: hasText(policies.paymentPolicy) || hasText(paymentConfig.paymentInstructions),
    hasCancellationPolicy: hasText(policies.cancellationPolicy),
    hasDepositRule:
      depositEnabled &&
      (Number(paymentConfig.depositPercent || 0) > 0 ||
        Number(paymentConfig.depositCustomValue || 0) > 0 ||
        hasText(paymentConfig.paymentInstructions)),
    hasTaxesOrFeesConfig:
      taxes.some((tax: any) => tax.enabled !== false) ||
      Number(settings?.salesRules?.extraGuestFee || 0) > 0,
    hasInvoiceOrReceiptConfig: invoiceEnabled || boletoEnabled,
  };

  const paymentStoreAvailable = Array.isArray(paymentConnections) || Array.isArray(payments);
  const manualConfigured = configuredMethods.length > 0;
  const canAcceptDirectBookingPayment = manualConfigured || connectedGateways.length > 0;
  const blockingIssues = unique([
    !settings && !paymentStoreAvailable ? "Configuracao de pagamentos indisponivel para leitura." : "",
    !canAcceptDirectBookingPayment ? "Nenhum metodo de pagamento manual ou gateway conectado foi detectado." : "",
    gatewayErrors.length > 0 ? `${gatewayErrors.length} gateway(s) com erro registrado.` : "",
  ]);
  const warnings = unique([
    partialMethods.length > 0 ? `${partialMethods.length} metodo(s) de pagamento parcial(is) precisam de complemento.` : "",
    sandboxGateways.length > 0 ? "Gateway conectado em modo sandbox." : "",
    !financialConfiguration.hasPaymentPolicy ? "Politica de pagamento nao detectada." : "",
    !financialConfiguration.hasCancellationPolicy ? "Politica de cancelamento nao detectada." : "",
    depositEnabled && !financialConfiguration.hasDepositRule ? "Deposito habilitado sem regra de valor/prazo clara." : "",
    reservationPaymentSignals.recentPendingPayments > 0
      ? `${reservationPaymentSignals.recentPendingPayments} reserva(s) recente(s) com pagamento pendente.`
      : "",
    reservationPaymentSignals.recentFailedPayments > 0
      ? `${reservationPaymentSignals.recentFailedPayments} falha(s)/expiracao(oes) de pagamento detectada(s).`
      : "",
  ]);
  const goodSignals = unique([
    connectedGateways.length > 0 ? `${connectedGateways.length} gateway(s) conectado(s).` : "",
    manualConfigured ? `${configuredMethods.length} metodo(s) manual(is)/externo(s) configurado(s).` : "",
    financialConfiguration.hasPaymentPolicy ? "Politica de pagamento detectada." : "",
    financialConfiguration.hasCancellationPolicy ? "Politica de cancelamento detectada." : "",
    reservationPaymentSignals.recentPaidReservations > 0
      ? `${reservationPaymentSignals.recentPaidReservations} reserva(s) recente(s) paga(s).`
      : "",
  ]);
  const missingData = unique([
    !settings ? "booking_engine_settings" : "",
    !Array.isArray(paymentConnections) ? "payment_gateway_connections" : "",
    !Array.isArray(payments) ? "payment_records" : "",
    ...reservationPaymentSignals.missingData,
  ]);
  const securitySignals = unique([
    hasText(paymentConfig.pixKey) ? "Chave Pix detectada e omitida/mascarada na resposta." : "",
    hasText(paymentConfig.bankDetails) ? "Dados bancarios detectados e omitidos/mascarados na resposta." : "",
    hasText(paymentConfig.externalPaymentLink) ? "Link externo de pagamento detectado e omitido na resposta." : "",
    gatewayConnections.some((connection) => connection.evidence.some((item) => item.includes("flag segura")))
      ? "Credenciais de gateway aparecem somente como flags booleanas seguras."
      : "",
    "Payloads brutos de gateway, URLs de pagamento e recibos nao sao retornados por esta tool.",
  ]);

  let score = 0;
  score += canAcceptDirectBookingPayment ? 30 : 0;
  score += connectedGateways.some((connection) => connection.mode === "production")
    ? 25
    : connectedGateways.length > 0
      ? 15
      : manualConfigured
        ? 10
        : 0;
  score += financialConfiguration.hasPaymentPolicy ? 10 : 0;
  score += financialConfiguration.hasCancellationPolicy ? 10 : 0;
  score += financialConfiguration.hasDepositRule || !depositEnabled ? 8 : 0;
  score += reservationPaymentSignals.recentPaidReservations > 0 || Object.keys(reservationPaymentSignals.paymentRecordsByStatus).length > 0 ? 8 : 0;
  score += gatewayErrors.length === 0 ? 5 : 0;
  score += partialMethods.length === 0 ? 4 : 0;
  score = clamp(score);

  const checkoutStatus: DirectBookingCheckoutStatus =
    !settings && !paymentStoreAvailable
      ? "unavailable"
      : blockingIssues.length > 0
        ? "not_ready"
        : score >= 80
          ? "ready"
          : score >= 45
            ? "partially_ready"
            : "not_ready";
  const status: PaymentsFinancialHealthStatus =
    checkoutStatus === "unavailable"
      ? "unavailable"
      : gatewayErrors.length > 0 || reservationPaymentSignals.recentFailedPayments > 0
        ? "at_risk"
        : checkoutStatus === "ready" && warnings.length === 0
          ? "healthy"
          : checkoutStatus === "not_ready"
            ? "missing"
            : "partial";
  const recommendations = unique([
    blockingIssues[0] ? "Resolver bloqueios de pagamento antes de depender de checkout direto." : "",
    !canAcceptDirectBookingPayment ? "Configurar metodo manual claro ou gateway conectado para reserva direta." : "",
    sandboxGateways.length > 0 ? "Validar gateway em producao antes de divulgar checkout direto." : "",
    !financialConfiguration.hasPaymentPolicy ? "Adicionar politica de pagamento para o motor de reservas." : "",
    !financialConfiguration.hasCancellationPolicy ? "Adicionar politica de cancelamento antes de vender direto." : "",
    partialMethods.length > 0 ? "Completar metodos parciais sem expor credenciais no frontend." : "",
    gatewayErrors.length > 0 ? "Revisar erro do gateway no backend sem expor payload sensivel." : "",
    reservationPaymentSignals.recentPendingPayments > 0 ? "Revisar reservas recentes com pagamento pendente." : "",
    reservationPaymentSignals.recentFailedPayments > 0 ? "Revisar falhas/expiracoes de pagamento recentes." : "",
    status === "healthy" ? "Manter monitoramento de pagamentos pendentes e conciliacao." : "",
  ]).slice(0, 10);
  const summary =
    status === "healthy"
      ? "Pagamentos e checkout direto estao saudaveis nesta leitura."
      : status === "partial"
        ? "Pagamentos parcialmente prontos: ha metodo ou gateway, mas ainda existem alertas para checkout direto."
        : status === "at_risk"
          ? "Pagamentos em risco: ha erro, falha ou configuracao que pode impactar checkout direto."
          : status === "missing"
            ? "Pagamentos nao estao prontos para checkout direto nesta leitura."
            : "Pagamentos indisponiveis nesta leitura read-only.";

  return {
    status,
    summary,
    checkoutReadiness: {
      status: checkoutStatus,
      score,
      canAcceptDirectBookingPayment,
      blockingIssues,
      warnings,
      goodSignals,
    },
    paymentMethods,
    gatewayConnections,
    reservationPaymentSignals,
    financialConfiguration,
    securitySignals,
    blockingIssues,
    warnings,
    goodSignals,
    recommendations,
    evidence: unique([
      `${configuredMethods.length} metodo(s) manual(is)/externo(s) habilitado(s).`,
      `${connectedGateways.length}/${gatewayConnections.length} gateway(s) conectado(s).`,
      `Checkout direto: ${checkoutStatus}; score ${score}/100.`,
      `Reservas recentes pagas ${reservationPaymentSignals.recentPaidReservations}; pendentes ${reservationPaymentSignals.recentPendingPayments}; falhas ${reservationPaymentSignals.recentFailedPayments}.`,
      financialConfiguration.hasTaxesOrFeesConfig ? "Taxas/fees configurados." : "Taxas/fees nao detectados.",
    ]),
    missingData,
  };
};
