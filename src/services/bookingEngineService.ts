/**
 * Roomix Direct / Booking Engine API Service
 *
 * Client-side service for the native Roomix Direct channel.
 * NOT an OTA channel — this is the internal booking engine configuration.
 */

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

export type AmenityCategory =
  | "connectivity"
  | "climate"
  | "food"
  | "bathroom"
  | "entertainment"
  | "outdoor"
  | "services"
  | "kitchen"
  | "bedroom"
  | "safety"
  | "accessibility"
  | "other";

export interface BookingEngineAmenity {
  id: string;
  name: string;
  icon: string;
  category: AmenityCategory;
  enabled: boolean;
  custom?: boolean;
  scope: "property" | "room";
  /** Show in the public "highlighted amenities" strip (max ~12 rendered). */
  highlighted?: boolean;
  sortOrder?: number;
}

export type GallerySection =
  | "banner"
  | "property"
  | "common-areas"
  | "rooms"
  | "footer"
  | "highlight"
  | "seo";

export interface BookingEngineGalleryImage {
  id: string;
  url?: string;
  caption?: string;
  altText?: string;
  section: GallerySection;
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

export type TaxFrequency = "per_reservation" | "per_night" | "per_guest";

export interface BookingEngineTax {
  id: string;
  name: string;
  type: "percentage" | "fixed";
  value: number;
  frequency: TaxFrequency;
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

export type BESection =
  | "appearance"
  | "linkIntegration"
  | "content"
  | "roomsDisplay"
  | "amenities"
  | "gallery"
  | "salesRules"
  | "taxes"
  | "paymentConfig"
  | "policies"
  | "languages"
  | "badges"
  | "paymentMethods"
  | "houseRulesV2"
  | "trustPanel";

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

// ── API Client ────────────────────────────────────────────────────────────────

export class BookingEngineApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "BookingEngineApiError";
    this.status = status;
    this.code = code;
  }
}

const notifyUnauthenticated = () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("roomix:auth-required", {
      detail: { source: "booking-engine" },
    }),
  );
};

const readErrorPayload = async (response: Response) => {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.toLowerCase().includes("application/json")) {
    return response.json().catch(() => ({}));
  }
  const text = await response.text().catch(() => "");
  return { error: text ? `HTTP_${response.status}` : response.statusText };
};

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(options?.headers || {}),
    },
    credentials: "include",
  });
  if (!res.ok) {
    const body = (await readErrorPayload(res)) as {
      error?: string;
      reason?: string;
      code?: string;
      message?: string;
    };
    const code = body?.code || body?.error || body?.reason || `HTTP_${res.status}`;
    if (res.status === 401) notifyUnauthenticated();
    throw new BookingEngineApiError(
      res.status,
      code || body?.message || `API error ${res.status}`,
      code,
    );
  }
  return res.json();
}

export const bookingEngineService = {
  getSettings(propertyId: string): Promise<BookingEngineSettings> {
    return apiFetch(`/api/properties/${encodeURIComponent(propertyId)}/booking-engine/settings`);
  },

  saveSettings(propertyId: string, settings: Partial<BookingEngineSettings>): Promise<BookingEngineSettings> {
    return apiFetch(`/api/properties/${encodeURIComponent(propertyId)}/booking-engine/settings`, {
      method: "PUT",
      body: JSON.stringify(settings),
    });
  },

  updateSection(
    propertyId: string,
    section: BESection,
    data: Record<string, unknown> | unknown[],
  ): Promise<BookingEngineSettings> {
    return apiFetch(
      `/api/properties/${encodeURIComponent(propertyId)}/booking-engine/settings/${section}`,
      { method: "PATCH", body: JSON.stringify(data) },
    );
  },

  getReadiness(propertyId: string): Promise<ReadinessReport> {
    return apiFetch(`/api/properties/${encodeURIComponent(propertyId)}/booking-engine/readiness`);
  },

  async publish(propertyId: string): Promise<{ error: string; reason: string }> {
    const res = await fetch(
      `/api/properties/${encodeURIComponent(propertyId)}/booking-engine/publish`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
      },
    );
    return res.json();
  },
};
