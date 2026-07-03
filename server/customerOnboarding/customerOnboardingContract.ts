import crypto from "node:crypto";

export const CUSTOMER_UNIT_PRICE_MONTHLY = 9;
export const CUSTOMER_CHANNEL_PRICE_MONTHLY = 119;

export type CustomerPlanCode = "starter" | "growth" | "evolution" | "enterprise";
export type CustomerBillingCycle = "monthly";
export type CustomerDiscountKind = "percent" | "fixed";
export type CustomerDiscountScope =
  | "plan"
  | "units"
  | "recurring_addon"
  | "recurring_subtotal"
  | "implementation"
  | "one_time";

export type CustomerOnboardingInput = {
  organization?: {
    legalName?: unknown;
    tradeName?: unknown;
    documentType?: unknown;
    documentNumber?: unknown;
    email?: unknown;
    phone?: unknown;
    whatsapp?: unknown;
    country?: unknown;
    city?: unknown;
    propertyType?: unknown;
    internalNotes?: unknown;
  };
  admin?: {
    name?: unknown;
    email?: unknown;
    phone?: unknown;
    whatsapp?: unknown;
  };
  property?: {
    name?: unknown;
    code?: unknown;
    timezone?: unknown;
    currency?: unknown;
    locale?: unknown;
    billableUnits?: unknown;
    postalCode?: unknown;
    street?: unknown;
    addressNumber?: unknown;
    addressComplement?: unknown;
    neighborhood?: unknown;
    city?: unknown;
    state?: unknown;
    country?: unknown;
  };
  commercial?: {
    plan?: unknown;
    billingCycle?: unknown;
    startDate?: unknown;
    unitPriceMonthly?: unknown;
    implementationFee?: unknown;
    oneTimeItems?: unknown;
    recurringAddOns?: unknown;
    contractedChannels?: unknown;
    discounts?: unknown;
  };
  activation?: {
    deliveryMethod?: unknown;
    expiresInHours?: unknown;
    revokePrevious?: unknown;
  };
};

export type NormalizedCommercialItem = {
  code: string;
  label: string;
  amount: number;
};

export type NormalizedContractedChannel = NormalizedCommercialItem & {
  externalIntegration: boolean;
};

export type NormalizedCustomerDiscount = {
  id: string;
  kind: CustomerDiscountKind;
  scope: CustomerDiscountScope;
  amount: number | null;
  percent: number | null;
  startsAt: string;
  endsAt: string | null;
  reason: string;
  approvedBy: string;
  internalNote: string | null;
  status: "active" | "expired" | "scheduled";
  appliedAmount: number;
};

export type CustomerBillingSnapshot = {
  planCode: CustomerPlanCode;
  planName: string;
  planPriceMonthly: number;
  billingCycle: CustomerBillingCycle;
  billableUnits: number;
  unitPriceMonthly: number;
  unitsMonthlyTotal: number;
  recurringAddOnsTotal: number;
  channelAddOnsTotal: number;
  contractedChannels: NormalizedContractedChannel[];
  oneTimeItemsTotal: number;
  implementationFee: number;
  recurringSubtotal: number;
  recurringDiscountTotal: number;
  oneTimeDiscountTotal: number;
  recurringTotal: number;
  firstInvoiceTotal: number;
  currency: "BRL";
  status: "pending_external_provider";
};

export type NormalizedCustomerOnboarding = {
  organization: {
    legalName: string;
    tradeName: string;
    documentType: "CPF" | "CNPJ" | "OTHER";
    documentNumber: string;
    documentNormalized: string;
    email: string | null;
    phone: string | null;
    whatsapp: string | null;
    country: string;
    city: string;
    propertyType: string;
    internalNotes: string | null;
  };
  admin: {
    name: string;
    email: string;
    phone: string | null;
    whatsapp: string | null;
  };
  property: {
    name: string;
    code: string;
    timezone: string;
    currency: "BRL";
    locale: string;
    billableUnits: number;
    postalCode: string | null;
    street: string | null;
    addressNumber: string | null;
    addressComplement: string | null;
    neighborhood: string | null;
    city: string;
    state: string | null;
    country: string;
  };
  commercial: {
    planCode: CustomerPlanCode;
    planName: string;
    billingCycle: CustomerBillingCycle;
    startDate: string;
    startsAt: string;
    unitPriceMonthly: number;
    implementationFee: number;
    oneTimeItems: NormalizedCommercialItem[];
    recurringAddOns: NormalizedCommercialItem[];
    contractedChannels: NormalizedContractedChannel[];
    discounts: NormalizedCustomerDiscount[];
  };
  activation: {
    deliveryMethod: "copy_link" | "email" | "whatsapp";
    expiresInHours: number;
    revokePrevious: boolean;
  };
  billing: CustomerBillingSnapshot;
};

const PLAN_CATALOG: Record<CustomerPlanCode, { name: string; monthlyPrice: number }> = {
  starter: { name: "Starter", monthlyPrice: 199 },
  growth: { name: "Growth", monthlyPrice: 299 },
  evolution: { name: "Evolution", monthlyPrice: 499 },
  enterprise: { name: "Enterprise", monthlyPrice: 899 },
};

const CHANNEL_CATALOG: Record<string, { code: string; label: string; externalIntegration: boolean }> = {
  booking: { code: "booking", label: "Booking.com", externalIntegration: true },
  airbnb: { code: "airbnb", label: "Airbnb", externalIntegration: true },
  expedia: { code: "expedia", label: "Expedia", externalIntegration: true },
  hostelworld: { code: "hostelworld", label: "Hostelworld", externalIntegration: true },
  decolar: { code: "decolar", label: "Decolar", externalIntegration: false },
  "google-hotel": { code: "google-hotel", label: "Google Hotel", externalIntegration: false },
  wubook: { code: "wubook", label: "Wubook", externalIntegration: false },
  "romix-direct": { code: "romix-direct", label: "Roomix Direct", externalIntegration: false },
};

const CHANNEL_ALIASES: Record<string, string> = {
  bookingcom: "booking",
  "booking.com": "booking",
  decolarcom: "decolar",
  "decolar.com": "decolar",
  roomixdirect: "romix-direct",
  "roomix-direct": "romix-direct",
  romixdirect: "romix-direct",
  googlehotel: "google-hotel",
  "google-hotel": "google-hotel",
};

export class CustomerOnboardingError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = "CustomerOnboardingError";
  }
}

const requiredText = (value: unknown, code: string, max = 180) => {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new CustomerOnboardingError(400, code);
  if (text.length > max) throw new CustomerOnboardingError(400, `${code}_TOO_LONG`);
  return text;
};

const optionalText = (value: unknown, max = 500) => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw new CustomerOnboardingError(400, "FIELD_TOO_LONG");
  return text;
};

const normalizeEmail = (value: unknown, required: boolean) => {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email && !required) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new CustomerOnboardingError(400, "CUSTOMER_EMAIL_INVALID");
  }
  return email;
};

const normalizeDocument = (value: unknown) => {
  const display = requiredText(value, "CUSTOMER_DOCUMENT_REQUIRED", 40);
  const normalized = display.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (normalized.length < 5 || normalized.length > 32) {
    throw new CustomerOnboardingError(400, "CUSTOMER_DOCUMENT_INVALID");
  }
  return { display, normalized };
};

const normalizePhone = (value: unknown) => {
  const text = optionalText(value, 40);
  if (!text) return null;
  const digits = text.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    throw new CustomerOnboardingError(400, "CUSTOMER_PHONE_INVALID");
  }
  return text;
};

const normalizeMoney = (value: unknown, code: string, fallback = 0) => {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 10_000_000) {
    throw new CustomerOnboardingError(400, code);
  }
  return Math.round(number * 100) / 100;
};

const normalizeInteger = (value: unknown, code: string, min: number, max: number, fallback?: number) => {
  if ((value === undefined || value === null || value === "") && fallback !== undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new CustomerOnboardingError(400, code);
  }
  return number;
};

const normalizePlan = (value: unknown): CustomerPlanCode => {
  const raw = String(value || "").trim().toLowerCase();
  const aliases: Record<string, CustomerPlanCode> = {
    start: "starter",
    starter: "starter",
    grow: "growth",
    growth: "growth",
    evolution: "evolution",
    enterprise: "enterprise",
  };
  const plan = aliases[raw];
  if (!plan) throw new CustomerOnboardingError(400, "CUSTOMER_PLAN_INVALID");
  return plan;
};

const normalizeDate = (value: unknown, code: string) => {
  const raw = requiredText(value, code, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new CustomerOnboardingError(400, code);
  const date = new Date(`${raw}T12:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw new CustomerOnboardingError(400, code);
  }
  return raw;
};

const normalizeIsoDate = (value: unknown, fallback: string | null, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  const raw = requiredText(value, code, 40);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00.000Z`) : new Date(raw);
  if (!Number.isFinite(date.getTime())) throw new CustomerOnboardingError(400, code);
  return date.toISOString();
};

const normalizeItems = (value: unknown, recurring: boolean): NormalizedCommercialItem[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 30) {
    throw new CustomerOnboardingError(400, "CUSTOMER_COMMERCIAL_ITEMS_INVALID");
  }
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new CustomerOnboardingError(400, "CUSTOMER_COMMERCIAL_ITEM_INVALID");
    }
    const row = entry as Record<string, unknown>;
    const label = requiredText(row.label, "CUSTOMER_COMMERCIAL_ITEM_LABEL_REQUIRED", 120);
    return {
      code: optionalText(row.code, 80) || `${recurring ? "recurring" : "one_time"}_${index + 1}`,
      label,
      amount: normalizeMoney(row.amount, "CUSTOMER_COMMERCIAL_ITEM_AMOUNT_INVALID"),
    };
  });
};

const normalizeChannelCode = (value: unknown) => {
  const raw = String(value || "").trim().toLowerCase();
  const compact = raw.replace(/[^a-z0-9.-]/g, "");
  return CHANNEL_ALIASES[compact] || compact;
};

const normalizeContractedChannels = (value: unknown): NormalizedContractedChannel[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw new CustomerOnboardingError(400, "CUSTOMER_CONTRACTED_CHANNELS_INVALID");
  }
  const channels = new Map<string, NormalizedContractedChannel>();
  for (const entry of value) {
    const row: Record<string, unknown> = entry && typeof entry === "object" && !Array.isArray(entry)
      ? (entry as Record<string, unknown>)
      : { code: entry };
    const code = normalizeChannelCode(row.code ?? row.id ?? row.channel);
    const catalog = CHANNEL_CATALOG[code];
    if (!catalog) throw new CustomerOnboardingError(400, "CUSTOMER_CONTRACTED_CHANNEL_INVALID");
    const amount = row.amount === undefined || row.amount === null || row.amount === ""
      ? CUSTOMER_CHANNEL_PRICE_MONTHLY
      : normalizeMoney(row.amount, "CUSTOMER_CONTRACTED_CHANNEL_AMOUNT_INVALID");
    if (amount !== CUSTOMER_CHANNEL_PRICE_MONTHLY) {
      throw new CustomerOnboardingError(400, "CUSTOMER_CONTRACTED_CHANNEL_PRICE_MUST_BE_119");
    }
    channels.set(catalog.code, {
      code: catalog.code,
      label: catalog.label,
      amount: CUSTOMER_CHANNEL_PRICE_MONTHLY,
      externalIntegration: catalog.externalIntegration,
    });
  }
  return Array.from(channels.values());
};

const toCents = (value: number) => Math.round(value * 100);
const fromCents = (value: number) => Math.round(value) / 100;

const normalizeDiscounts = (
  value: unknown,
  startsAt: string,
  now: Date,
): Omit<NormalizedCustomerDiscount, "appliedAmount">[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw new CustomerOnboardingError(400, "CUSTOMER_DISCOUNTS_INVALID");
  }
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new CustomerOnboardingError(400, "CUSTOMER_DISCOUNT_INVALID");
    }
    const row = entry as Record<string, unknown>;
    const kind = String(row.kind || "").trim() as CustomerDiscountKind;
    const scope = String(row.scope || "").trim() as CustomerDiscountScope;
    if (!["percent", "fixed"].includes(kind)) {
      throw new CustomerOnboardingError(400, "CUSTOMER_DISCOUNT_KIND_INVALID");
    }
    if (!["plan", "units", "recurring_addon", "recurring_subtotal", "implementation", "one_time"].includes(scope)) {
      throw new CustomerOnboardingError(400, "CUSTOMER_DISCOUNT_SCOPE_INVALID");
    }
    const amount = kind === "fixed" ? normalizeMoney(row.amount, "CUSTOMER_DISCOUNT_AMOUNT_INVALID") : null;
    const percent = kind === "percent" ? normalizeMoney(row.percent, "CUSTOMER_DISCOUNT_PERCENT_INVALID") : null;
    if (kind === "percent" && (!percent || percent > 100)) {
      throw new CustomerOnboardingError(400, "CUSTOMER_DISCOUNT_PERCENT_INVALID");
    }
    if (kind === "fixed" && (!amount || amount <= 0)) {
      throw new CustomerOnboardingError(400, "CUSTOMER_DISCOUNT_AMOUNT_INVALID");
    }
    const discountStartsAt = normalizeIsoDate(row.startsAt, startsAt, "CUSTOMER_DISCOUNT_START_INVALID")!;
    const endsAt = normalizeIsoDate(row.endsAt, null, "CUSTOMER_DISCOUNT_END_INVALID");
    if (endsAt && new Date(endsAt).getTime() < new Date(discountStartsAt).getTime()) {
      throw new CustomerOnboardingError(400, "CUSTOMER_DISCOUNT_PERIOD_INVALID");
    }
    const nowMs = now.getTime();
    const status =
      new Date(discountStartsAt).getTime() > nowMs
        ? "scheduled"
        : endsAt && new Date(endsAt).getTime() < nowMs
          ? "expired"
          : "active";
    return {
      id: crypto.randomUUID(),
      kind,
      scope,
      amount,
      percent,
      startsAt: discountStartsAt,
      endsAt,
      reason: requiredText(row.reason, "CUSTOMER_DISCOUNT_REASON_REQUIRED", 240),
      approvedBy: requiredText(row.approvedBy, "CUSTOMER_DISCOUNT_APPROVER_REQUIRED", 180),
      internalNote: optionalText(row.internalNote, 1_000),
      status,
    };
  });
};

const calculateBilling = (
  planCode: CustomerPlanCode,
  billableUnits: number,
  recurringAddOns: NormalizedCommercialItem[],
  contractedChannels: NormalizedContractedChannel[],
  oneTimeItems: NormalizedCommercialItem[],
  implementationFee: number,
  discounts: Omit<NormalizedCustomerDiscount, "appliedAmount">[],
  contractStartsAt: string,
) => {
  const plan = PLAN_CATALOG[planCode];
  const values = {
    plan: toCents(plan.monthlyPrice),
    units: toCents(billableUnits * CUSTOMER_UNIT_PRICE_MONTHLY),
    recurring_addon: recurringAddOns.reduce((sum, item) => sum + toCents(item.amount), 0)
      + contractedChannels.reduce((sum, item) => sum + toCents(item.amount), 0),
    implementation: toCents(implementationFee),
    one_time: oneTimeItems.reduce((sum, item) => sum + toCents(item.amount), 0),
  };
  const channelAddOnsTotal = contractedChannels.reduce((sum, item) => sum + toCents(item.amount), 0);
  const recurringSubtotal = values.plan + values.units + values.recurring_addon;
  let recurringDiscount = 0;
  let oneTimeDiscount = 0;
  const contractStartMs = new Date(contractStartsAt).getTime();

  const normalizedDiscounts: NormalizedCustomerDiscount[] = discounts.map((discount) => {
    const appliesAtContractStart =
      new Date(discount.startsAt).getTime() <= contractStartMs &&
      (!discount.endsAt || new Date(discount.endsAt).getTime() >= contractStartMs);
    if (!appliesAtContractStart) return { ...discount, appliedAmount: 0 };

    const target =
      discount.scope === "recurring_subtotal"
        ? recurringSubtotal
        : values[discount.scope as keyof typeof values];
    const alreadyApplied =
      discount.scope === "recurring_subtotal"
        ? recurringDiscount
        : discount.scope === "implementation" || discount.scope === "one_time"
          ? oneTimeDiscount
          : 0;
    const available = Math.max(0, target - alreadyApplied);
    const requested =
      discount.kind === "percent"
        ? Math.round((target * Number(discount.percent || 0)) / 100)
        : toCents(Number(discount.amount || 0));
    const applied = Math.min(available, requested);
    if (["implementation", "one_time"].includes(discount.scope)) oneTimeDiscount += applied;
    else recurringDiscount += applied;
    return { ...discount, appliedAmount: fromCents(applied) };
  });

  const recurringTotal = Math.max(0, recurringSubtotal - recurringDiscount);
  const firstInvoiceTotal = Math.max(
    0,
    recurringTotal + values.implementation + values.one_time - oneTimeDiscount,
  );

  return {
    discounts: normalizedDiscounts,
    billing: {
      planCode,
      planName: plan.name,
      planPriceMonthly: fromCents(values.plan),
      billingCycle: "monthly" as const,
      billableUnits,
      unitPriceMonthly: CUSTOMER_UNIT_PRICE_MONTHLY,
      unitsMonthlyTotal: fromCents(values.units),
      recurringAddOnsTotal: fromCents(values.recurring_addon),
      channelAddOnsTotal: fromCents(channelAddOnsTotal),
      contractedChannels,
      oneTimeItemsTotal: fromCents(values.one_time),
      implementationFee: fromCents(values.implementation),
      recurringSubtotal: fromCents(recurringSubtotal),
      recurringDiscountTotal: fromCents(recurringDiscount),
      oneTimeDiscountTotal: fromCents(oneTimeDiscount),
      recurringTotal: fromCents(recurringTotal),
      firstInvoiceTotal: fromCents(firstInvoiceTotal),
      currency: "BRL" as const,
      status: "pending_external_provider" as const,
    },
  };
};

export const normalizeCustomerOnboardingInput = (
  input: CustomerOnboardingInput,
  now = new Date(),
): NormalizedCustomerOnboarding => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new CustomerOnboardingError(400, "CUSTOMER_ONBOARDING_PAYLOAD_INVALID");
  }
  const organization = input.organization || {};
  const admin = input.admin || {};
  const property = input.property || {};
  const commercial = input.commercial || {};
  const activation = input.activation || {};
  const document = normalizeDocument(organization.documentNumber);
  const documentType = String(organization.documentType || "OTHER").trim().toUpperCase();
  if (!["CPF", "CNPJ", "OTHER"].includes(documentType)) {
    throw new CustomerOnboardingError(400, "CUSTOMER_DOCUMENT_TYPE_INVALID");
  }
  const planCode = normalizePlan(commercial.plan);
  const billingCycle = String(commercial.billingCycle || "monthly").trim().toLowerCase();
  if (billingCycle !== "monthly") {
    throw new CustomerOnboardingError(400, "CUSTOMER_BILLING_CYCLE_UNSUPPORTED");
  }
  const startDate = normalizeDate(commercial.startDate, "CUSTOMER_START_DATE_INVALID");
  const startsAt = new Date(`${startDate}T00:00:00.000Z`).toISOString();
  const unitPriceMonthly = normalizeMoney(
    commercial.unitPriceMonthly,
    "CUSTOMER_UNIT_PRICE_INVALID",
    CUSTOMER_UNIT_PRICE_MONTHLY,
  );
  if (unitPriceMonthly !== CUSTOMER_UNIT_PRICE_MONTHLY) {
    throw new CustomerOnboardingError(400, "CUSTOMER_UNIT_PRICE_MUST_BE_9");
  }
  const recurringAddOns = normalizeItems(commercial.recurringAddOns, true);
  const contractedChannels = normalizeContractedChannels(commercial.contractedChannels);
  const oneTimeItems = normalizeItems(commercial.oneTimeItems, false);
  const implementationFee = normalizeMoney(
    commercial.implementationFee,
    "CUSTOMER_IMPLEMENTATION_FEE_INVALID",
  );
  const billableUnits = normalizeInteger(
    property.billableUnits,
    "CUSTOMER_BILLABLE_UNITS_INVALID",
    1,
    2_000,
  );
  const rawDiscounts = normalizeDiscounts(commercial.discounts, startsAt, now);
  const calculated = calculateBilling(
    planCode,
    billableUnits,
    recurringAddOns,
    contractedChannels,
    oneTimeItems,
    implementationFee,
    rawDiscounts,
    startsAt,
  );
  const name = requiredText(property.name || organization.tradeName, "CUSTOMER_PROPERTY_NAME_REQUIRED", 180);
  const rawCode = optionalText(property.code, 40) || name;
  const code = rawCode.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 20);
  if (code.length < 2) throw new CustomerOnboardingError(400, "CUSTOMER_PROPERTY_CODE_INVALID");
  const propertyCity = requiredText(property.city || organization.city, "CUSTOMER_CITY_REQUIRED", 120);
  const propertyCountry = requiredText(property.country || organization.country || "BR", "CUSTOMER_COUNTRY_REQUIRED", 80);
  const deliveryMethod = String(activation.deliveryMethod || "copy_link").trim();
  if (!["copy_link", "email", "whatsapp"].includes(deliveryMethod)) {
    throw new CustomerOnboardingError(400, "CUSTOMER_ACTIVATION_METHOD_INVALID");
  }

  return {
    organization: {
      legalName: requiredText(organization.legalName, "CUSTOMER_LEGAL_NAME_REQUIRED", 180),
      tradeName: requiredText(organization.tradeName || name, "CUSTOMER_TRADE_NAME_REQUIRED", 180),
      documentType: documentType as "CPF" | "CNPJ" | "OTHER",
      documentNumber: document.display,
      documentNormalized: document.normalized,
      email: normalizeEmail(organization.email, false),
      phone: normalizePhone(organization.phone),
      whatsapp: normalizePhone(organization.whatsapp),
      country: propertyCountry,
      city: propertyCity,
      propertyType: requiredText(organization.propertyType || "hotel", "CUSTOMER_PROPERTY_TYPE_REQUIRED", 80),
      internalNotes: optionalText(organization.internalNotes, 2_000),
    },
    admin: {
      name: requiredText(admin.name, "CUSTOMER_ADMIN_NAME_REQUIRED", 180),
      email: normalizeEmail(admin.email, true)!,
      phone: normalizePhone(admin.phone),
      whatsapp: normalizePhone(admin.whatsapp),
    },
    property: {
      name,
      code,
      timezone: requiredText(property.timezone || "America/Sao_Paulo", "CUSTOMER_TIMEZONE_REQUIRED", 80),
      currency: "BRL",
      locale: requiredText(property.locale || "pt-BR", "CUSTOMER_LOCALE_REQUIRED", 20),
      billableUnits,
      postalCode: optionalText(property.postalCode, 24),
      street: optionalText(property.street, 180),
      addressNumber: optionalText(property.addressNumber, 40),
      addressComplement: optionalText(property.addressComplement, 180),
      neighborhood: optionalText(property.neighborhood, 120),
      city: propertyCity,
      state: optionalText(property.state, 80),
      country: propertyCountry,
    },
    commercial: {
      planCode,
      planName: PLAN_CATALOG[planCode].name,
      billingCycle: "monthly",
      startDate,
      startsAt,
      unitPriceMonthly: CUSTOMER_UNIT_PRICE_MONTHLY,
      implementationFee,
      oneTimeItems,
      recurringAddOns,
      contractedChannels,
      discounts: calculated.discounts,
    },
    activation: {
      deliveryMethod: deliveryMethod as "copy_link" | "email" | "whatsapp",
      expiresInHours: normalizeInteger(
        activation.expiresInHours,
        "CUSTOMER_ACTIVATION_EXPIRY_INVALID",
        1,
        168,
        72,
      ),
      revokePrevious: activation.revokePrevious !== false,
    },
    billing: calculated.billing,
  };
};

export const hashCustomerOnboardingPayload = (input: NormalizedCustomerOnboarding) =>
  crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        ...input,
        commercial: {
          ...input.commercial,
          discounts: input.commercial.discounts.map(({ id: _id, status: _status, ...discount }) => discount),
        },
      }),
    )
    .digest("hex");
