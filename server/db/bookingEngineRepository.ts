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
      const merged: BookingEngineSettings = {
        ...current,
        ...safePartial,
        propertyId,
        updatedAt: new Date().toISOString(),
      };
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
      const merged: BookingEngineSettings = {
        ...current,
        ...safePartial,
        propertyId,
        updatedAt: new Date().toISOString(),
      };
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
