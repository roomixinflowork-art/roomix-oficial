/**
 * Roomix Direct / Booking Engine Settings Repository
 *
 * Property-scoped settings for the native Roomix Direct channel.
 * This is NOT an OTA channel — it represents the future public booking engine.
 *
 * Each property stores its own configuration across sections:
 * - appearance (logo, colors, template, typography)
 * - linkIntegration (slug, widget, GTM, analytics)
 * - content (commercial name, description, contact, social)
 * - roomsDisplay (public room config per roomType)
 * - amenities (property & room amenities)
 * - gallery (images by section)
 * - salesRules (packages, restrictions, occupancy)
 * - taxes (service fees, cleaning, tourism tax)
 * - paymentConfig (PIX, bank transfer, deposit rules)
 * - policies (cancellation, check-in/out, house rules, LGPD)
 * - languages (PT-BR, EN, ES activation)
 * - publication (status, readiness checklist)
 *
 * Data is stored in a single JSON column per property for simplicity,
 * with section-level accessors for clean API contracts.
 */

import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixPostgresPool,
} from "./database.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export type PublicationStatus =
  | "not_published"
  | "in_preparation"
  | "ready_to_publish"
  | "published";

export interface BookingEngineAppearance {
  logoUrl?: string;
  faviconUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  backgroundColor?: string;
  buttonColor?: string;
  textColor?: string;
  calendarColor?: string;
  cardColor?: string;
  footerColor?: string;
  darkMode?: boolean;
  borderStyle?: "rounded" | "sharp" | "pill";
  borderRadius?: number;
  fontFamily?: string;
  selectedTemplate?: string;
}

export interface BookingEngineLinkIntegration {
  slug?: string;
  customDomain?: string;
  widgetEnabled?: boolean;
  widgetButtonText?: string;
  gtmId?: string;
  gtmEnabled?: boolean;
  analyticsId?: string;
  metaPixelId?: string;
  googleAdsId?: string;
  customScripts?: string;
}

export interface BookingEngineContent {
  commercialName?: string;
  slogan?: string;
  shortDescription?: string;
  fullDescription?: string;
  differentials?: string[];
  welcomeMessage?: string;
  displayLocation?: string;
  displayAddress?: string;
  contactPhone?: string;
  contactEmail?: string;
  contactWhatsapp?: string;
  guestInstructions?: string;
  footerText?: string;
  socialInstagram?: string;
  socialFacebook?: string;
  socialWebsite?: string;
}

export interface BookingEngineRoomDisplay {
  roomTypeId: string;
  publicName?: string;
  publicDescription?: string;
  displayOrder?: number;
  enabled?: boolean;
  photos?: string[];
  amenityIds?: string[];
  displayCapacity?: string;
  specificRules?: string;
  featured?: boolean;
}

export interface BookingEngineAmenity {
  id: string;
  name: string;
  icon: string;
  category: string;
  enabled: boolean;
  custom?: boolean;
  scope: "property" | "room";
  /** Show in the public "highlighted amenities" strip (max ~12 rendered). */
  highlighted?: boolean;
  sortOrder?: number;
}

export interface BookingEngineGalleryImage {
  id: string;
  url?: string;
  caption?: string;
  altText?: string;
  section: string;
  order: number;
  isCover?: boolean;
}

export interface BookingEngineSalesRules {
  visibleRoomTypeIds?: string[];
  visibleRateIds?: string[];
  packages?: Array<{
    id: string;
    name: string;
    description?: string;
    includedItems?: string[];
    active: boolean;
  }>;
  promotions?: Array<{
    id: string;
    name: string;
    discountPercent?: number;
    active: boolean;
  }>;
  minNights?: number;
  maxNights?: number;
  maxUnitsPerBooking?: number;
  advanceBookingDays?: number;
  availabilityMonths?: number;
  showNextAvailable?: boolean;
  collectGuestData?: boolean;
  allowChildren?: boolean;
  childMinAge?: number;
  maxChildren?: number;
  allowPets?: boolean;
  breakfastOption?: "included" | "optional" | "not_available";
  additionalServices?: string[];
  extraGuestFee?: number;
  occupancyRules?: string;
  seasonRules?: string;
  commercialPolicies?: string;
}

export interface BookingEngineTax {
  id: string;
  name: string;
  type: "percentage" | "fixed";
  value: number;
  frequency: "per_reservation" | "per_night" | "per_guest";
  enabled: boolean;
  visibleToGuest: boolean;
  includedInTotal: boolean;
  publicDescription?: string;
}

export interface BookingEnginePaymentConfig {
  payAtProperty?: boolean;
  pixManual?: boolean;
  pixKey?: string;
  pixQrCodeUrl?: string;
  bankTransfer?: boolean;
  bankDetails?: string;
  deposit?: boolean;
  cardAtProperty?: boolean;
  externalPaymentLink?: string;
  paymentInstructions?: string;
  depositPercent?: number;
  depositCustomValue?: number;
  paymentDeadlineHours?: number;
  autoCancelHours?: number;
  proofWhatsapp?: string;
  proofEmail?: string;
  gatewayConfigured?: false;
  gatewayRequested?: string;
  gatewayStatus?: "none" | "requested" | "in_preparation";
  cardManualWarning?: boolean;
}

export interface BookingEnginePolicies {
  cancellationPolicy?: string;
  cancellationDeadlineHours?: number;
  termsAndConditions?: string;
  checkInTime?: string;
  checkInDetails?: string;
  checkOutTime?: string;
  checkOutDetails?: string;
  houseRules?: string[];
  childrenPolicy?: string;
  petPolicy?: string;
  requiredDocuments?: string[];
  lgpdConsent?: string;
  paymentPolicy?: string;
  noShowPolicy?: string;
  generalInstructions?: string;
  termsUrl?: string;
}

export interface BookingEngineLanguageConfig {
  code: string;
  label: string;
  enabled: boolean;
  isDefault: boolean;
  contentComplete: boolean;
}

// ── Trust & commercial metadata (display-only, additive JSONB sub-sections) ─────

export type BookingEngineBadgeType =
  | "sustainable"
  | "lgbtq_friendly"
  | "accessible"
  | "family_friendly"
  | "pet_friendly"
  | "breakfast_included"
  | "parking_available"
  | "quality_badge"
  | "direct_best_price"
  | "custom";

export interface BookingEngineBadge {
  id: string;
  type: BookingEngineBadgeType;
  label: string;
  iconKey?: string;
  color?: string;
  description?: string;
  enabled: boolean;
  sortOrder?: number;
}

export interface BookingEngineBadges {
  /** Property classification 0–5 (0.5 steps). NOT a guest-review score. */
  starRating?: number;
  showStarRating?: boolean;
  seals: BookingEngineBadge[];
}

export type BookingEnginePaymentMethodKey =
  | "visa"
  | "mastercard"
  | "amex"
  | "maestro"
  | "elo"
  | "pix"
  | "cash"
  | "bank_transfer"
  | "debit_card"
  | "credit_card"
  | "onsite_payment"
  | "custom";

/** Display-only accepted payment methods. Does NOT touch the payment gateway. */
export interface BookingEnginePaymentMethod {
  id: string;
  method: BookingEnginePaymentMethodKey;
  enabled: boolean;
  label?: string;
  iconKey?: string;
  requiresPreAuthorization?: boolean;
  notes?: string;
  sortOrder?: number;
}

export type BookingEngineHouseRuleKey =
  | "check_in_time"
  | "check_out_time"
  | "cancellation_policy"
  | "prepayment_policy"
  | "children_policy"
  | "extra_beds_policy"
  | "age_restriction"
  | "pets_policy"
  | "groups_policy"
  | "payment_policy"
  | "smoking_policy"
  | "quiet_hours"
  | "parties_policy"
  | "custom";

export interface BookingEngineHouseRule {
  id: string;
  ruleKey: BookingEngineHouseRuleKey;
  title: string;
  description?: string;
  iconKey?: string;
  enabled: boolean;
  sortOrder?: number;
}

export interface BookingEngineTrustPanel {
  showLocation?: boolean;
  /** "address_search" builds an external maps-search link from the address. */
  mapLinkMode?: "address_search" | "off";
  showPaymentMethods?: boolean;
  showPolicySummary?: boolean;
  /** Reviews stay hidden until real review data exists (never invented). */
  reviewsMode?: "hidden" | "coming_soon";
}

export interface BookingEngineSettings {
  propertyId: string;
  appearance: BookingEngineAppearance;
  linkIntegration: BookingEngineLinkIntegration;
  content: BookingEngineContent;
  roomsDisplay: BookingEngineRoomDisplay[];
  amenities: BookingEngineAmenity[];
  gallery: BookingEngineGalleryImage[];
  salesRules: BookingEngineSalesRules;
  taxes: BookingEngineTax[];
  paymentConfig: BookingEnginePaymentConfig;
  policies: BookingEnginePolicies;
  languages: BookingEngineLanguageConfig[];
  badges: BookingEngineBadges;
  paymentMethods: BookingEnginePaymentMethod[];
  houseRulesV2: BookingEngineHouseRule[];
  trustPanel: BookingEngineTrustPanel;
  publicationStatus: PublicationStatus;
  publicationBlockedReason?: string;
  previewEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ReadinessCheckItem {
  id: string;
  label: string;
  passed: boolean;
  required: boolean;
}

export interface ReadinessReport {
  ready: boolean;
  score: number;
  total: number;
  passed: number;
  items: ReadinessCheckItem[];
}

// ── Defaults ──────────────────────────────────────────────────────────────────

const defaultLanguages: BookingEngineLanguageConfig[] = [
  { code: "pt-BR", label: "Português (Brasil)", enabled: true, isDefault: true, contentComplete: false },
  { code: "en", label: "English", enabled: false, isDefault: false, contentComplete: false },
  { code: "es", label: "Español", enabled: false, isDefault: false, contentComplete: false },
];

const defaultSettings = (propertyId: string): BookingEngineSettings => ({
  propertyId,
  appearance: { selectedTemplate: "motor-1-classico" },
  linkIntegration: {},
  content: {},
  roomsDisplay: [],
  amenities: [],
  gallery: [],
  salesRules: {},
  taxes: [],
  paymentConfig: { gatewayConfigured: false, gatewayStatus: "none" },
  policies: {},
  languages: defaultLanguages,
  badges: { seals: [] },
  paymentMethods: [],
  houseRulesV2: [],
  trustPanel: {
    showLocation: true,
    mapLinkMode: "address_search",
    showPaymentMethods: true,
    showPolicySummary: true,
    reviewsMode: "hidden",
  },
  publicationStatus: "not_published",
  publicationBlockedReason: "O motor de reservas público ainda não está disponível.",
  previewEnabled: false,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

// ── Migration: branding → appearance ──────────────────────────────────────────

function migrateFromLegacy(parsed: any): any {
  if (parsed.branding && !parsed.appearance) {
    const { logoUrl, primaryColor, secondaryColor, coverImageUrl, visualStyle, ...rest } = parsed.branding;
    parsed.appearance = {
      logoUrl,
      primaryColor,
      secondaryColor,
      selectedTemplate: visualStyle === "classic" ? "motor-1-classico" : (visualStyle || "motor-1-classico"),
      ...rest,
    };
    delete parsed.branding;
  }
  if (!parsed.linkIntegration) parsed.linkIntegration = {};
  if (!Array.isArray(parsed.roomsDisplay)) parsed.roomsDisplay = [];
  if (!Array.isArray(parsed.amenities)) parsed.amenities = [];
  if (!Array.isArray(parsed.gallery)) parsed.gallery = [];
  if (!Array.isArray(parsed.taxes)) parsed.taxes = [];
  if (!Array.isArray(parsed.languages)) parsed.languages = defaultLanguages;
  if (!parsed.badges || typeof parsed.badges !== "object") parsed.badges = { seals: [] };
  if (!Array.isArray(parsed.badges.seals)) parsed.badges.seals = [];
  if (!Array.isArray(parsed.paymentMethods)) parsed.paymentMethods = [];
  if (!Array.isArray(parsed.houseRulesV2)) parsed.houseRulesV2 = [];
  if (!parsed.trustPanel || typeof parsed.trustPanel !== "object") parsed.trustPanel = {};
  return parsed;
}

const CLIENT_SCOPE_FIELDS = new Set([
  "propertyId",
  "property_id",
  "tenantId",
  "tenant_id",
  "organizationId",
  "organization_id",
  "workspaceId",
  "workspace_id",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
]);

function sanitizeClientPayload<T>(payload: T): T {
  if (Array.isArray(payload)) {
    return payload.map((item) => sanitizeClientPayload(item)) as T;
  }
  if (!payload || typeof payload !== "object") return payload;

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (CLIENT_SCOPE_FIELDS.has(key)) continue;
    sanitized[key] = sanitizeClientPayload(value);
  }
  return sanitized as T;
}

// ── Trust metadata normalization (backend = source of truth) ────────────────────

const PAYMENT_METHOD_KEYS = new Set<BookingEnginePaymentMethodKey>([
  "visa", "mastercard", "amex", "maestro", "elo", "pix", "cash",
  "bank_transfer", "debit_card", "credit_card", "onsite_payment", "custom",
]);

const HOUSE_RULE_KEYS = new Set<BookingEngineHouseRuleKey>([
  "check_in_time", "check_out_time", "cancellation_policy", "prepayment_policy",
  "children_policy", "extra_beds_policy", "age_restriction", "pets_policy",
  "groups_policy", "payment_policy", "smoking_policy", "quiet_hours",
  "parties_policy", "custom",
]);

const BADGE_TYPES = new Set<BookingEngineBadgeType>([
  "sustainable", "lgbtq_friendly", "accessible", "family_friendly", "pet_friendly",
  "breakfast_included", "parking_available", "quality_badge", "direct_best_price", "custom",
]);

const MAX_BADGES = 24;
const MAX_PAYMENT_METHODS = 24;
const MAX_HOUSE_RULES = 40;
const MAX_AMENITIES = 80;
const MAX_META_TEXT = 280;

const meAsBool = (v: unknown): boolean => v === true || v === "true" || v === 1 || v === "1";
const meAsOptBool = (v: unknown): boolean | undefined =>
  v === undefined || v === null ? undefined : meAsBool(v);
const meTrim = (v: unknown, max = MAX_META_TEXT): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max) : t;
};
const meSortOrder = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};
const meStarRating = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(Math.max(0, Math.min(5, n)) * 2) / 2; // clamp 0–5, 0.5 steps
};
const meIconKey = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return /^[A-Za-z0-9_-]{1,48}$/.test(t) ? t : undefined;
};
const meColor = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return /^#[0-9A-Fa-f]{3,8}$/.test(t) ? t : undefined;
};

function normalizeBadges(input: unknown): BookingEngineBadges {
  const obj = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const rawSeals = Array.isArray(obj.seals) ? obj.seals : [];
  const seals: BookingEngineBadge[] = rawSeals
    .slice(0, MAX_BADGES)
    .map((raw, idx): BookingEngineBadge => {
      const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const type = BADGE_TYPES.has(s.type as BookingEngineBadgeType)
        ? (s.type as BookingEngineBadgeType)
        : "custom";
      return {
        id: meTrim(s.id, 64) || `badge-${idx}`,
        type,
        label: meTrim(s.label, 80) || "",
        iconKey: meIconKey(s.iconKey),
        color: meColor(s.color),
        description: meTrim(s.description),
        enabled: meAsBool(s.enabled),
        sortOrder: meSortOrder(s.sortOrder),
      };
    })
    .filter((s) => s.label.length > 0 || s.type !== "custom");
  return {
    starRating: meStarRating(obj.starRating),
    showStarRating: meAsOptBool(obj.showStarRating),
    seals,
  };
}

function normalizePaymentMethods(input: unknown): BookingEnginePaymentMethod[] {
  const raw = Array.isArray(input) ? input : [];
  return raw.slice(0, MAX_PAYMENT_METHODS).map((r, idx): BookingEnginePaymentMethod => {
    const m = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const method = PAYMENT_METHOD_KEYS.has(m.method as BookingEnginePaymentMethodKey)
      ? (m.method as BookingEnginePaymentMethodKey)
      : "custom";
    return {
      id: meTrim(m.id, 64) || `pay-${idx}`,
      method,
      enabled: meAsBool(m.enabled),
      label: meTrim(m.label, 60),
      iconKey: meIconKey(m.iconKey),
      requiresPreAuthorization: meAsOptBool(m.requiresPreAuthorization),
      notes: meTrim(m.notes),
      sortOrder: meSortOrder(m.sortOrder),
    };
  });
}

function normalizeHouseRulesV2(input: unknown): BookingEngineHouseRule[] {
  const raw = Array.isArray(input) ? input : [];
  return raw
    .slice(0, MAX_HOUSE_RULES)
    .map((r, idx): BookingEngineHouseRule => {
      const h = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
      const ruleKey = HOUSE_RULE_KEYS.has(h.ruleKey as BookingEngineHouseRuleKey)
        ? (h.ruleKey as BookingEngineHouseRuleKey)
        : "custom";
      return {
        id: meTrim(h.id, 64) || `rule-${idx}`,
        ruleKey,
        title: meTrim(h.title, 120) || "",
        description: meTrim(h.description),
        iconKey: meIconKey(h.iconKey),
        enabled: meAsBool(h.enabled),
        sortOrder: meSortOrder(h.sortOrder),
      };
    })
    .filter((h) => h.title.length > 0);
}

function normalizeTrustPanel(input: unknown): BookingEngineTrustPanel {
  const t = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    showLocation: meAsOptBool(t.showLocation),
    mapLinkMode: t.mapLinkMode === "off" ? "off" : "address_search",
    showPaymentMethods: meAsOptBool(t.showPaymentMethods),
    showPolicySummary: meAsOptBool(t.showPolicySummary),
    reviewsMode: t.reviewsMode === "coming_soon" ? "coming_soon" : "hidden",
  };
}

function normalizeAmenitiesHighlight(input: unknown): BookingEngineAmenity[] {
  if (!Array.isArray(input)) return [];
  // Rebuild each amenity from its known fields (allowlist) so arbitrary client
  // keys never persist, mirroring the badge/payment/rule normalizers.
  return input.slice(0, MAX_AMENITIES).map((raw): BookingEngineAmenity => {
    const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const amenity: BookingEngineAmenity = {
      id: meTrim(a.id, 64) || "",
      name: meTrim(a.name, 120) || "",
      icon: meTrim(a.icon, 48) || "",
      category: meTrim(a.category, 48) || "other",
      enabled: a.enabled === undefined ? true : meAsBool(a.enabled),
      scope: a.scope === "room" ? "room" : "property",
    };
    if (a.custom !== undefined) amenity.custom = meAsBool(a.custom);
    if (a.highlighted !== undefined) amenity.highlighted = meAsBool(a.highlighted);
    if (a.sortOrder !== undefined) amenity.sortOrder = meSortOrder(a.sortOrder);
    return amenity;
  });
}

/**
 * Normalize the trust/commercial metadata sub-sections. Idempotent and additive:
 * preserves all other settings, only sanitizes the new sections + amenity highlight
 * flags. Applied on every write so the backend remains the source of truth.
 */
export function normalizeBookingEngineSettings(settings: BookingEngineSettings): BookingEngineSettings {
  return {
    ...settings,
    amenities: normalizeAmenitiesHighlight(settings.amenities),
    badges: normalizeBadges(settings.badges),
    paymentMethods: normalizePaymentMethods(settings.paymentMethods),
    houseRulesV2: normalizeHouseRulesV2(settings.houseRulesV2),
    trustPanel: normalizeTrustPanel(settings.trustPanel),
  };
}

// ── Public preview projection (no secrets / internal-only fields) ───────────────

/** Display-only paymentConfig fields safe to render publicly. Excludes secrets
 *  (pixKey, bankDetails, proof contacts) and internal deadlines. */
const PUBLIC_PREVIEW_PAYMENT_FIELDS: Array<keyof BookingEnginePaymentConfig> = [
  "payAtProperty",
  "pixManual",
  "bankTransfer",
  "deposit",
  "cardAtProperty",
  "externalPaymentLink",
  "paymentInstructions",
  "depositPercent",
  "gatewayRequested",
  "gatewayStatus",
];

export type PublicPreviewSettings = Omit<
  BookingEngineSettings,
  "propertyId" | "linkIntegration" | "paymentConfig" | "publicationBlockedReason" | "createdAt" | "updatedAt"
> & { paymentConfig: Partial<BookingEnginePaymentConfig> };

/**
 * Project a property's settings down to only the fields the public template
 * renders. Strips `linkIntegration` (GTM/analytics/custom scripts), paymentConfig
 * secrets (pixKey, bankDetails, proof contacts, internal deadlines), and internal
 * identity/timestamps — so the injected preview payload carries no secrets.
 */
export function toPublicPreviewSettings(settings: BookingEngineSettings): PublicPreviewSettings {
  const pc = (settings.paymentConfig || {}) as Record<string, unknown>;
  const paymentConfig: Record<string, unknown> = {};
  for (const key of PUBLIC_PREVIEW_PAYMENT_FIELDS) {
    if (pc[key] !== undefined) paymentConfig[key] = pc[key];
  }
  return {
    appearance: settings.appearance,
    content: settings.content,
    roomsDisplay: settings.roomsDisplay,
    amenities: settings.amenities,
    gallery: settings.gallery,
    salesRules: settings.salesRules,
    taxes: settings.taxes,
    paymentConfig: paymentConfig as Partial<BookingEnginePaymentConfig>,
    policies: settings.policies,
    languages: settings.languages,
    badges: settings.badges,
    paymentMethods: settings.paymentMethods,
    houseRulesV2: settings.houseRulesV2,
    trustPanel: settings.trustPanel,
    publicationStatus: settings.publicationStatus,
    previewEnabled: settings.previewEnabled,
  };
}

// ── Readiness Check ───────────────────────────────────────────────────────────

export function computeReadiness(settings: BookingEngineSettings): ReadinessReport {
  const items: ReadinessCheckItem[] = [
    {
      id: "commercial_name",
      label: "Nome comercial da propriedade",
      passed: !!settings.content.commercialName?.trim(),
      required: true,
    },
    {
      id: "short_description",
      label: "Descrição curta",
      passed: !!settings.content.shortDescription?.trim(),
      required: true,
    },
    {
      id: "contact",
      label: "Contato da propriedade",
      passed: !!(settings.content.contactPhone || settings.content.contactEmail),
      required: true,
    },
    {
      id: "primary_color",
      label: "Cor principal definida",
      passed: !!settings.appearance.primaryColor,
      required: false,
    },
    {
      id: "logo",
      label: "Logo da propriedade",
      passed: !!settings.appearance.logoUrl,
      required: false,
    },
    {
      id: "cancellation_policy",
      label: "Política de cancelamento",
      passed: !!settings.policies.cancellationPolicy?.trim(),
      required: true,
    },
    {
      id: "checkin_time",
      label: "Horário de check-in",
      passed: !!settings.policies.checkInTime,
      required: true,
    },
    {
      id: "checkout_time",
      label: "Horário de check-out",
      passed: !!settings.policies.checkOutTime,
      required: true,
    },
    {
      id: "payment_method",
      label: "Método de pagamento configurado",
      passed: !!(settings.paymentConfig.payAtProperty || settings.paymentConfig.pixManual || settings.paymentConfig.cardAtProperty || settings.paymentConfig.bankTransfer),
      required: true,
    },
    {
      id: "house_rules",
      label: "Regras da casa",
      passed: (settings.policies.houseRules?.length ?? 0) > 0,
      required: false,
    },
    {
      id: "rooms_configured",
      label: "Quartos configurados no motor",
      passed: settings.roomsDisplay.filter(r => r.enabled).length > 0,
      required: false,
    },
    {
      id: "gallery_images",
      label: "Galeria com imagens",
      passed: settings.gallery.length > 0,
      required: false,
    },
    {
      id: "language_default",
      label: "Idioma padrão ativo",
      passed: settings.languages.some(l => l.enabled && l.isDefault),
      required: true,
    },
    {
      id: "display_address",
      label: "Endereço exibido",
      passed: !!(settings.content.displayAddress || settings.content.displayLocation),
      required: false,
    },
  ];

  const requiredItems = items.filter((i) => i.required);
  const passedRequired = requiredItems.filter((i) => i.passed).length;
  const allPassed = items.filter((i) => i.passed).length;

  return {
    ready: passedRequired === requiredItems.length,
    score: allPassed,
    total: items.length,
    passed: allPassed,
    items,
  };
}

// ── Valid Sections ────────────────────────────────────────────────────────────

const VALID_SECTIONS = [
  "appearance",
  "linkIntegration",
  "content",
  "roomsDisplay",
  "amenities",
  "gallery",
  "salesRules",
  "taxes",
  "paymentConfig",
  "policies",
  "languages",
  "badges",
  "paymentMethods",
  "houseRulesV2",
  "trustPanel",
] as const;

export function isValidSection(s: string): boolean {
  return (VALID_SECTIONS as readonly string[]).includes(s);
}

// ── SQLite Store ──────────────────────────────────────────────────────────────

export interface BookingEngineStore {
  provider: DatabaseProvider;
  getSettings(propertyId: string): Promise<BookingEngineSettings>;
  saveSettings(propertyId: string, settings: Partial<BookingEngineSettings>): Promise<BookingEngineSettings>;
  updateSection<K extends keyof BookingEngineSettings>(
    propertyId: string,
    section: K,
    data: BookingEngineSettings[K],
  ): Promise<BookingEngineSettings>;
  getReadiness(propertyId: string): Promise<ReadinessReport>;
  close(): Promise<void>;
}

type BookingEnginePostgresRow = {
  settings_json: Record<string, unknown> | string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const normalizeTimestamp = (value: string | Date) =>
  value instanceof Date ? value.toISOString() : String(value);

const deserializeSettingsJson = (value: Record<string, unknown> | string | null) => {
  if (!value) return {};
  if (typeof value === "string") return JSON.parse(value);
  return value;
};

export function createSqliteBookingEngineStore(): BookingEngineStore {
  const db = openRoomixDatabase();

  // Create settings table
  db.exec(`
    CREATE TABLE IF NOT EXISTS booking_engine_settings (
      property_id TEXT PRIMARY KEY,
      settings_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const getStmt = db.prepare(
    "SELECT settings_json, created_at, updated_at FROM booking_engine_settings WHERE property_id = ?",
  );
  const upsertStmt = db.prepare(`
    INSERT INTO booking_engine_settings (property_id, settings_json, created_at, updated_at)
    VALUES (?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(property_id) DO UPDATE SET
      settings_json = excluded.settings_json,
      updated_at = datetime('now')
  `);

  return {
    provider: "sqlite",

    async getSettings(propertyId: string): Promise<BookingEngineSettings> {
      const row = getStmt.get(propertyId) as any;
      if (!row) return defaultSettings(propertyId);
      try {
        const parsed = migrateFromLegacy(JSON.parse(row.settings_json));
        return {
          ...defaultSettings(propertyId),
          ...parsed,
          propertyId,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        };
      } catch {
        return defaultSettings(propertyId);
      }
    },

    async saveSettings(propertyId: string, partial: Partial<BookingEngineSettings>): Promise<BookingEngineSettings> {
      const current = await this.getSettings(propertyId);
      const safePartial = sanitizeClientPayload(partial);
      const merged: BookingEngineSettings = normalizeBookingEngineSettings({
        ...current,
        ...safePartial,
        propertyId,
        updatedAt: new Date().toISOString(),
      });
      if (merged.publicationStatus === "published") {
        merged.publicationStatus = "ready_to_publish";
        merged.publicationBlockedReason = "Publicação real será liberada quando o motor público estiver pronto.";
      }
      const { propertyId: _pid, createdAt: _ca, updatedAt: _ua, ...storable } = merged;
      upsertStmt.run(propertyId, JSON.stringify(storable));
      return this.getSettings(propertyId);
    },

    async updateSection<K extends keyof BookingEngineSettings>(
      propertyId: string,
      section: K,
      data: BookingEngineSettings[K],
    ): Promise<BookingEngineSettings> {
      const current = await this.getSettings(propertyId);
      const sectionValue = current[section];
      const safeData = sanitizeClientPayload(data);
      let merged: BookingEngineSettings[K];
      if (Array.isArray(safeData)) {
        merged = safeData;
      } else if (typeof sectionValue === "object" && sectionValue !== null && typeof safeData === "object" && safeData !== null) {
        merged = { ...sectionValue, ...safeData } as BookingEngineSettings[K];
      } else {
        merged = safeData;
      }
      return this.saveSettings(propertyId, { [section]: merged } as any);
    },

    async getReadiness(propertyId: string): Promise<ReadinessReport> {
      return computeReadiness(await this.getSettings(propertyId));
    },

    async close() {
      db.close();
    },
  };
}

export function createPostgresBookingEngineStore(
  pool: RoomixPostgresPool = openPostgresPool(),
): BookingEngineStore {
  const getSettingsRow = async (propertyId: string) => {
    const result = await pool.query<BookingEnginePostgresRow>(
      `SELECT settings_json, created_at, updated_at
       FROM booking_engine_settings
       WHERE property_id = $1`,
      [propertyId],
    );
    return result.rows[0] || null;
  };

  return {
    provider: "postgres",

    async getSettings(propertyId: string): Promise<BookingEngineSettings> {
      const row = await getSettingsRow(propertyId);
      if (!row) return defaultSettings(propertyId);
      try {
        const parsed = migrateFromLegacy(deserializeSettingsJson(row.settings_json));
        return {
          ...defaultSettings(propertyId),
          ...parsed,
          propertyId,
          createdAt: normalizeTimestamp(row.created_at),
          updatedAt: normalizeTimestamp(row.updated_at),
        };
      } catch {
        return defaultSettings(propertyId);
      }
    },

    async saveSettings(propertyId: string, partial: Partial<BookingEngineSettings>): Promise<BookingEngineSettings> {
      const current = await this.getSettings(propertyId);
      const safePartial = sanitizeClientPayload(partial);
      const merged: BookingEngineSettings = normalizeBookingEngineSettings({
        ...current,
        ...safePartial,
        propertyId,
        updatedAt: new Date().toISOString(),
      });
      if (merged.publicationStatus === "published") {
        merged.publicationStatus = "ready_to_publish";
        merged.publicationBlockedReason = "Publicacao real sera liberada quando o motor publico estiver pronto.";
      }
      const { propertyId: _pid, createdAt: _ca, updatedAt: _ua, ...storable } = merged;
      await pool.query(
        `INSERT INTO booking_engine_settings (property_id, settings_json, created_at, updated_at)
         VALUES ($1, $2::jsonb, now(), now())
         ON CONFLICT(property_id) DO UPDATE SET
           settings_json = excluded.settings_json,
           updated_at = now()`,
        [propertyId, JSON.stringify(storable)],
      );
      return this.getSettings(propertyId);
    },

    async updateSection<K extends keyof BookingEngineSettings>(
      propertyId: string,
      section: K,
      data: BookingEngineSettings[K],
    ): Promise<BookingEngineSettings> {
      const current = await this.getSettings(propertyId);
      const sectionValue = current[section];
      const safeData = sanitizeClientPayload(data);
      let merged: BookingEngineSettings[K];
      if (Array.isArray(safeData)) {
        merged = safeData;
      } else if (typeof sectionValue === "object" && sectionValue !== null && typeof safeData === "object" && safeData !== null) {
        merged = { ...sectionValue, ...safeData } as BookingEngineSettings[K];
      } else {
        merged = safeData;
      }
      return this.saveSettings(propertyId, { [section]: merged } as any);
    },

    async getReadiness(propertyId: string): Promise<ReadinessReport> {
      return computeReadiness(await this.getSettings(propertyId));
    },

    async close() {
      await closePostgresPool(pool);
    },
  };
}

export const createBookingEngineStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresBookingEngineStore() : createSqliteBookingEngineStore();
