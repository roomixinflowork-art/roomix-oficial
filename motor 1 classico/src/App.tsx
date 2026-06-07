import { useEffect, useMemo, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Users,
  Bed,
  Maximize,
  Wifi,
  Wind,
  Bath,
  Refrigerator,
  Tv,
  Coffee,
  Bell,
  Car,
  Clock,
  Ban,
  PawPrint,
  Menu,
  X,
  Star,
  Instagram,
  Facebook,
  MessageCircle,
  Dumbbell,
  ShieldCheck,
  Utensils,
  Accessibility,
  Waves,
  Flame,
  Leaf,
  Heart,
  Award,
  BadgeCheck,
  BadgePercent,
  Baby,
  CigaretteOff,
  Moon,
  Volume2,
  CalendarX,
  FileText,
  CreditCard,
  Banknote,
  QrCode,
  Landmark,
  Wallet,
  Images,
  Share2,
  Copy,
  Check,
  MapPin,
} from "lucide-react";

type PreviewAppearance = {
  logoUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  backgroundColor?: string;
  buttonColor?: string;
  textColor?: string;
  footerColor?: string;
  selectedTemplate?: string;
};

type PreviewContent = {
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
  footerText?: string;
  socialInstagram?: string;
  socialFacebook?: string;
  socialWebsite?: string;
};

type PreviewRoomDisplay = {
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
};

type PreviewRoomType = {
  id: string;
  name: string;
  description?: string | null;
  shortName?: string;
  active?: boolean;
  defaultOccupancy?: number;
  maxOccupancy?: number;
  maxCapacity?: number;
  totalCapacity?: number;
  capacidadeMaxima?: number;
  notes?: string;
};

type PreviewAmenity = {
  id: string;
  name: string;
  icon?: string;
  enabled?: boolean;
  scope?: "property" | "room";
  category?: string;
  highlighted?: boolean;
  sortOrder?: number;
};

type PreviewBadge = {
  id?: string;
  type?: string;
  label?: string;
  iconKey?: string;
  color?: string;
  description?: string;
  enabled?: boolean;
  sortOrder?: number;
};

type PreviewBadges = {
  starRating?: number;
  showStarRating?: boolean;
  seals?: PreviewBadge[];
};

type PreviewPaymentMethod = {
  id?: string;
  method?: string;
  enabled?: boolean;
  label?: string;
  iconKey?: string;
  requiresPreAuthorization?: boolean;
  notes?: string;
  sortOrder?: number;
};

type PreviewHouseRule = {
  id?: string;
  ruleKey?: string;
  title?: string;
  description?: string;
  iconKey?: string;
  enabled?: boolean;
  sortOrder?: number;
};

type PreviewTrustPanel = {
  showLocation?: boolean;
  mapLinkMode?: "address_search" | "off";
  showPaymentMethods?: boolean;
  showPolicySummary?: boolean;
  reviewsMode?: "hidden" | "coming_soon";
};

type PreviewGalleryImage = {
  id?: string;
  url?: string;
  caption?: string;
  altText?: string;
  section?: string;
  order?: number;
  isCover?: boolean;
};

type PreviewRateCalendarCell = {
  date?: string;
  roomTypeId?: string;
  roomId?: string;
  finalAmount?: number | null;
  minNights?: number;
  sourceLabel?: string;
  isMissingRate?: boolean;
  restrictions?: {
    stopSell?: boolean;
    closedToArrival?: boolean;
    closedToDeparture?: boolean;
    labels?: string[];
  };
};

type PreviewSettings = {
  appearance?: PreviewAppearance;
  content?: PreviewContent;
  roomsDisplay?: PreviewRoomDisplay[];
  amenities?: PreviewAmenity[];
  gallery?: PreviewGalleryImage[];
  salesRules?: {
    minNights?: number;
    maxNights?: number;
    allowChildren?: boolean;
    allowPets?: boolean;
    breakfastOption?: "included" | "optional" | "not_available";
    additionalServices?: string[];
    extraGuestFee?: number;
    showNextAvailable?: boolean;
    occupancyRules?: string;
    commercialPolicies?: string;
  };
  paymentConfig?: {
    pixManual?: boolean;
    bankTransfer?: boolean;
    payAtProperty?: boolean;
    cardAtProperty?: boolean;
    externalPaymentLink?: string;
    paymentInstructions?: string;
    depositPercent?: number;
    gatewayRequested?: string;
    gatewayStatus?: "none" | "requested" | "in_preparation";
  };
  policies?: {
    cancellationPolicy?: string;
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
    termsAndConditions?: string;
    generalInstructions?: string;
  };
  languages?: Array<{
    code: string;
    label: string;
    enabled: boolean;
    isDefault?: boolean;
    contentComplete?: boolean;
  }>;
  badges?: PreviewBadges;
  paymentMethods?: PreviewPaymentMethod[];
  houseRulesV2?: PreviewHouseRule[];
  trustPanel?: PreviewTrustPanel;
};

type RoomixDirectPreviewConfig = {
  propertyId?: string;
  templateId?: string;
  preview?: boolean;
  published?: boolean;
  checkoutEnabled?: boolean;
  reservationEnabled?: boolean;
  propertyName?: string;
  availabilityEndpoint?: string;
  reservationEndpoint?: string;
  settings?: PreviewSettings;
  roomTypes?: PreviewRoomType[];
  rateCalendar?: PreviewRateCalendarCell[];
  rates?: {
    status?: "loading" | "loaded" | "empty" | "error";
    error?: string | null;
    range?: { startDate: string; endDate: string };
  };
};

type DirectAvailabilityRoomType = {
  roomTypeId: string;
  publicName?: string;
  name?: string;
  publicDescription?: string | null;
  description?: string | null;
  maxOccupancy?: number;
  capacityAdults?: number;
  capacityChildren?: number;
  photos?: string[];
  amenityIds?: string[];
  availableUnitCount?: number;
  totalUnits?: number;
  pricePerNight?: number | null;
  totalPrice?: number | null;
  minNights?: number;
  isAvailable?: boolean;
  unavailableReason?: string | null;
  warnings?: string[];
};

type DirectAvailabilityResponse = {
  availability?: {
    checkIn: string;
    checkOut: string;
    nights: number;
    roomTypes: DirectAvailabilityRoomType[];
    warnings?: string[];
  };
};

type SearchState = {
  checkIn: string;
  checkOut: string;
  adults: string;
  children: string;
};

type DisplayRoom = {
  roomTypeId: string;
  name: string;
  description: string;
  capacityLabel: string;
  photos: string[];
  amenityIds: string[];
  rules?: string;
  featured?: boolean;
  priceFrom: number | null;
  minNights: number;
  sourceLabel?: string;
  unavailableReason?: string;
};

type ThemeStyle = CSSProperties & Record<"--color-villa-green" | "--color-villa-gold" | "--color-villa-dark", string>;

declare global {
  interface Window {
    ROOMIX_DIRECT_PREVIEW?: boolean;
    ROOMIX_DIRECT_PREVIEW_CONFIG?: RoomixDirectPreviewConfig;
  }
}

const FALLBACK_HERO =
  "https://lh3.googleusercontent.com/aida-public/AB6AXuB327aoasQKrD-F4n-xka9HJs6sqlwAITd_buNhjEKDnLNytPpzHFQiPRwkoncUdcrJoAYayiDI8aTfBV0XoV9nop_9YD2puAzHIZdnlyMGTF5V1N6kVclG2Km1DTQ9PZ71AKHVtXIZS0EXwBs7WxIlqun1LkD_KSpAis9qg22POdIFePjuYhnMp5BBKIGsednE1zubBgMhZsB1Co6y_X2vKfvvbsATYhJPGaslOMZ5zdOOkFyjsxkEzaBWBMdRQvG32UoR8YjrUfjS";
const FALLBACK_GALLERY =
  "https://lh3.googleusercontent.com/aida-public/AB6AXuBzGq82x1nqeDxPM50GgboSYZ4P3a5EhN464w00dL6hbBvQXzwwd5F3ACQXkksE6PyOdHqRIbCMkY-S8Zsz4ABzgDNVEMLmBoadVwx5W70G1kYCysQEV0AhGp46S4KqHYUCM8b4dslzaOrAPPTdZDafYU42Vw7cqb7TbmY4q9gDMOjgQFxp8E0tLBEh7u_gLkNwrXWjDVYyOURRnq3F796OX7cbL7AxtXtxONfZn-hYwjjU0pnmGLeBadbtFxjMHpJpfgI5v_6_5sTx";
const FALLBACK_LOCATION =
  "https://lh3.googleusercontent.com/aida-public/AB6AXuCxFoTcgLMgNmsihSUdbDRUeqUTRKMrvGlrpilHOOEVkYkFIBUKRcasFuag6fVgsa_gIobpjwprzsdyFa4RAR6kzhyuiRlN7P1FhVcn5of825_AdJ93s0vWG5juDz9ql-eX0hJHWyYpoRUU6X7aaNrf76--4GXn2P-94zLhLbF_USqfhL5BaVOabtBckkAYucyz_kIDgFol3oj1xvEiRZofOdtMhhKeok3zfqFlW1S_OpEgdql9VGYjs3VI4WbxBOfO2gzO5edFvNUr";

const safeText = (...values: Array<string | undefined | null>) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
};

const todayIso = (offsetDays = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

const formatMoney = (value: number) =>
  new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    maximumFractionDigits: 0,
  }).format(value);

const getNights = (checkIn: string, checkOut: string) => {
  const start = new Date(`${checkIn}T00:00:00`);
  const end = new Date(`${checkOut}T00:00:00`);
  const diff = Math.round((end.getTime() - start.getTime()) / 86400000);
  return Number.isFinite(diff) && diff > 0 ? diff : 1;
};

const getSectionImages = (settings: PreviewSettings | undefined, sections: string[]) =>
  (settings?.gallery || [])
    .filter((image) => image.url && image.section && sections.includes(image.section))
    .sort((a, b) => {
      if (a.isCover && !b.isCover) return -1;
      if (!a.isCover && b.isCover) return 1;
      return (a.order || 0) - (b.order || 0);
    });

const getHeroImage = (settings: PreviewSettings | undefined) =>
  getSectionImages(settings, ["banner", "highlight"])[0]?.url || FALLBACK_HERO;

const getGalleryUrls = (settings: PreviewSettings | undefined, rooms: DisplayRoom[]) => {
  const configured = getSectionImages(settings, ["property", "common-areas", "rooms", "footer", "highlight"])
    .map((image) => image.url)
    .filter(Boolean) as string[];
  const roomPhotos = rooms.flatMap((room) => room.photos).filter(Boolean);
  const images = [...configured, ...roomPhotos];
  return images.length > 0 ? Array.from(new Set(images)) : [FALLBACK_GALLERY, FALLBACK_HERO, FALLBACK_LOCATION];
};

const getThemeStyle = (appearance: PreviewAppearance | undefined): ThemeStyle => ({
  "--color-villa-green": appearance?.primaryColor || "#1B3022",
  "--color-villa-gold": appearance?.accentColor || appearance?.secondaryColor || "#D9B382",
  "--color-villa-dark": appearance?.secondaryColor || "#0D1A12",
  backgroundColor: appearance?.backgroundColor || undefined,
  color: appearance?.textColor || undefined,
});

const getAmenityIcon = (icon?: string) => {
  const normalized = (icon || "").toLowerCase();
  if (normalized.includes("wifi")) return Wifi;
  if (normalized.includes("air") || normalized.includes("wind")) return Wind;
  if (normalized.includes("bath") || normalized.includes("shower")) return Bath;
  if (normalized.includes("fridge") || normalized.includes("geladeira")) return Refrigerator;
  if (normalized.includes("tv")) return Tv;
  if (normalized.includes("coffee") || normalized.includes("cafe")) return Coffee;
  if (normalized.includes("car") || normalized.includes("parking") || normalized.includes("garagem")) return Car;
  if (normalized.includes("gym") || normalized.includes("academia")) return Dumbbell;
  if (normalized.includes("security") || normalized.includes("seguranca")) return ShieldCheck;
  if (normalized.includes("food") || normalized.includes("utensil") || normalized.includes("restaurante")) return Utensils;
  if (normalized.includes("access")) return Accessibility;
  if (normalized.includes("pool") || normalized.includes("piscina")) return Waves;
  if (normalized.includes("fire") || normalized.includes("aquecedor")) return Flame;
  return Bell;
};

// ── Trust & commercial metadata helpers ─────────────────────────────────────────

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  maestro: "Maestro",
  elo: "Elo",
  pix: "Pix",
  cash: "Dinheiro",
  bank_transfer: "Transferencia bancaria",
  debit_card: "Cartao de debito",
  credit_card: "Cartao de credito",
  onsite_payment: "Pagamento na propriedade",
  custom: "Outro",
};

const BADGE_LABELS: Record<string, string> = {
  sustainable: "Sustentavel",
  lgbtq_friendly: "LGBTQ+ friendly",
  accessible: "Acessivel",
  family_friendly: "Familias",
  pet_friendly: "Pet friendly",
  breakfast_included: "Cafe incluso",
  parking_available: "Estacionamento",
  quality_badge: "Qualidade",
  direct_best_price: "Melhor preco direto",
  custom: "Selo",
};

const HOUSE_RULE_TITLES: Record<string, string> = {
  check_in_time: "Check-in",
  check_out_time: "Check-out",
  cancellation_policy: "Cancelamento",
  prepayment_policy: "Pre-pagamento",
  children_policy: "Criancas",
  extra_beds_policy: "Camas extras",
  age_restriction: "Idade minima",
  pets_policy: "Pets",
  groups_policy: "Grupos",
  payment_policy: "Pagamento",
  smoking_policy: "Fumantes",
  quiet_hours: "Horario de silencio",
  parties_policy: "Festas e eventos",
  custom: "Regra da casa",
};

const getPaymentIcon = (method?: string) => {
  switch (method) {
    case "pix":
      return QrCode;
    case "cash":
      return Banknote;
    case "bank_transfer":
      return Landmark;
    case "onsite_payment":
      return Wallet;
    default:
      return CreditCard;
  }
};

const getBadgeIcon = (type?: string, iconKey?: string) => {
  const key = (iconKey || type || "").toLowerCase();
  if (key.includes("sustain") || key.includes("eco") || key.includes("leaf")) return Leaf;
  if (key.includes("access")) return Accessibility;
  if (key.includes("family") || key.includes("baby") || key.includes("child")) return Baby;
  if (key.includes("lgbt") || key.includes("heart")) return Heart;
  if (key.includes("pet") || key.includes("paw")) return PawPrint;
  if (key.includes("breakfast") || key.includes("coffee")) return Coffee;
  if (key.includes("parking") || key.includes("car")) return Car;
  if (key.includes("best") || key.includes("price") || key.includes("percent")) return BadgePercent;
  if (key.includes("quality") || key.includes("check")) return BadgeCheck;
  return Award;
};

const getRuleIcon = (ruleKey?: string, iconKey?: string) => {
  const key = (iconKey || ruleKey || "").toLowerCase();
  if (key.includes("checkin") || key.includes("check_in")) return Clock;
  if (key.includes("checkout") || key.includes("check_out")) return Clock;
  if (key.includes("cancel")) return CalendarX;
  if (key.includes("prepay") || key.includes("payment")) return CreditCard;
  if (key.includes("child")) return Baby;
  if (key.includes("bed")) return Bed;
  if (key.includes("age") || key.includes("group")) return Users;
  if (key.includes("pet") || key.includes("paw")) return PawPrint;
  if (key.includes("smok")) return CigaretteOff;
  if (key.includes("quiet")) return Moon;
  if (key.includes("part")) return Volume2;
  return FileText;
};

const buildMapsUrl = (address?: string) => {
  const query = (address || "").trim();
  if (!query) return "";
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
};

const StarRating = ({ value, size = 16 }: { value: number; size?: number }) => {
  const safe = Math.max(0, Math.min(5, value));
  return (
    <div className="flex" aria-label={`${safe} de 5 estrelas`}>
      {[1, 2, 3, 4, 5].map((i) => {
        const fill = safe >= i ? size : safe >= i - 0.5 ? size / 2 : 0;
        return (
          <span key={i} className="relative inline-block" style={{ width: size, height: size }}>
            <Star size={size} className="absolute inset-0 text-villa-gold/30" />
            {fill > 0 && (
              <span className="absolute inset-0 overflow-hidden" style={{ width: fill }}>
                <Star size={size} fill="currentColor" className="text-villa-gold" />
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
};

const BadgeRow = ({ badges }: { badges?: PreviewBadges }) => {
  const seals = (badges?.seals || [])
    .filter((seal) => seal.enabled && (seal.label || seal.type))
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  if (seals.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2" id="property-badges">
      {seals.map((seal, i) => {
        const Icon = getBadgeIcon(seal.type, seal.iconKey);
        const isBest = seal.type === "direct_best_price";
        const label = seal.label || BADGE_LABELS[seal.type || "custom"] || "Selo";
        return (
          <span
            key={seal.id || i}
            title={seal.description || label}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-wide backdrop-blur-sm ${
              isBest ? "bg-villa-gold text-villa-green" : "bg-white/15 text-white ring-1 ring-white/25"
            }`}
          >
            <Icon size={13} />
            {label}
          </span>
        );
      })}
    </div>
  );
};

const ShareActions = ({ propertyName }: { propertyName: string }) => {
  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — no-op */
    }
  };
  const share = async () => {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({ title: propertyName, url: window.location.href });
      } catch {
        /* user cancelled — no-op */
      }
    } else {
      void copyLink();
    }
  };
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={share}
        className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/25 transition hover:bg-white/25"
      >
        <Share2 size={14} /> Compartilhar
      </button>
      <button
        type="button"
        onClick={copyLink}
        className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/25 transition hover:bg-white/25"
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
        {copied ? "Copiado" : "Copiar link"}
      </button>
    </div>
  );
};

const PaymentMethods = ({
  methods,
  legacyTags,
  variant = "dark",
}: {
  methods?: PreviewPaymentMethod[];
  legacyTags?: string[];
  variant?: "dark" | "light";
}) => {
  const enabled = (methods || [])
    .filter((m) => m.enabled)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  const requiresPreAuth = enabled.some((m) => m.requiresPreAuthorization);
  const chip =
    variant === "dark"
      ? "bg-white/10 text-white"
      : "bg-gray-50 text-gray-700 ring-1 ring-gray-100";
  const note = variant === "dark" ? "text-white/60" : "text-gray-500";

  if (enabled.length === 0) {
    if (legacyTags && legacyTags.length > 0) {
      return (
        <div className="flex flex-wrap gap-2">
          {legacyTags.map((p) => (
            <span key={p} className={`${chip} rounded px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest`}>
              {p}
            </span>
          ))}
        </div>
      );
    }
    return <p className={`text-xs ${note}`}>Formas de pagamento a configurar.</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {enabled.map((m, i) => {
          const Icon = getPaymentIcon(m.method);
          const label = m.label || PAYMENT_METHOD_LABELS[m.method || "custom"] || "Pagamento";
          return (
            <span
              key={m.id || i}
              title={m.notes || label}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${chip}`}
            >
              <Icon size={15} className={variant === "dark" ? "text-villa-gold" : "text-villa-green"} />
              {label}
              {m.requiresPreAuthorization && <ShieldCheck size={12} className="opacity-70" />}
            </span>
          );
        })}
      </div>
      {requiresPreAuth && (
        <p className={`text-[11px] leading-snug ${note}`}>
          Algumas reservas podem exigir pre-autorizacao, conforme politica da propriedade.
        </p>
      )}
    </div>
  );
};

const HighlightedAmenityStrip = ({ amenities }: { amenities: PreviewAmenity[] }) => {
  const highlighted = amenities
    .filter((a) => a.enabled !== false && a.scope !== "room" && a.highlighted)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
    .slice(0, 12);
  if (highlighted.length === 0) return null;
  return (
    <div className="lg:col-span-3 mb-2" id="highlighted-amenities">
      <div className="flex gap-3 overflow-x-auto pb-2 md:flex-wrap md:overflow-visible">
        {highlighted.map((a) => {
          const Icon = getAmenityIcon(a.icon);
          return (
            <div
              key={a.id}
              className="flex shrink-0 items-center gap-2 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-villa-green shadow-sm"
            >
              <Icon size={16} className="text-villa-gold" />
              <span className="whitespace-nowrap">{a.name}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const GalleryLightbox = ({
  images,
  open,
  onClose,
}: {
  images: string[];
  open: boolean;
  onClose: () => void;
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  return (
  <AnimatePresence>
    {open && (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[100] overflow-y-auto bg-black/90 backdrop-blur-sm"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between bg-black/40 px-6 py-4 text-white">
          <span className="text-sm font-bold uppercase tracking-widest">{images.length} fotos</span>
          <button type="button" onClick={onClose} className="rounded-full bg-white/10 p-2 transition hover:bg-white/20" aria-label="Fechar galeria">
            <X size={22} />
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 p-6 sm:grid-cols-2 lg:grid-cols-3" onClick={(event) => event.stopPropagation()}>
          {images.map((img, i) => (
            <img
              key={`${img}-${i}`}
              src={img}
              loading="lazy"
              alt={`Foto ${i + 1}`}
              className="h-64 w-full rounded-xl object-cover"
              onError={(event) => {
                (event.currentTarget as HTMLImageElement).src = FALLBACK_GALLERY;
              }}
            />
          ))}
        </div>
      </motion.div>
    )}
  </AnimatePresence>
  );
};

const isDateInSearch = (date: string | undefined, search?: SearchState) => {
  if (!search || !date) return true;
  return date >= search.checkIn && date < search.checkOut;
};

const getPriceForRoom = (roomTypeId: string, cells: PreviewRateCalendarCell[] | undefined, search?: SearchState) => {
  const relevant = (cells || []).filter(
    (cell) => (!cell.roomTypeId || cell.roomTypeId === roomTypeId) && isDateInSearch(cell.date, search),
  );
  const priced = relevant.filter(
    (cell) => typeof cell.finalAmount === "number" && !cell.isMissingRate && !cell.restrictions?.stopSell,
  );
  if (priced.length === 0) {
    const anyMissing = relevant.some((cell) => cell.isMissingRate || cell.finalAmount == null);
    return {
      priceFrom: null,
      minNights: relevant.reduce((max, cell) => Math.max(max, cell.minNights || 1), 1),
      sourceLabel: relevant[0]?.sourceLabel,
      unavailableReason: anyMissing ? "Tarifa indisponivel no periodo" : "Tarifa ainda nao configurada",
    };
  }
  const minCell = priced.reduce((lowest, cell) =>
    (cell.finalAmount || 0) < (lowest.finalAmount || Number.MAX_SAFE_INTEGER) ? cell : lowest,
  );
  return {
    priceFrom: minCell.finalAmount || null,
    minNights: priced.reduce((max, cell) => Math.max(max, cell.minNights || 1), 1),
    sourceLabel: minCell.sourceLabel,
    unavailableReason: undefined,
  };
};

const buildDisplayRooms = (config: RoomixDirectPreviewConfig, search?: SearchState): DisplayRoom[] => {
  const settings = config.settings;
  const configuredDisplays = (settings?.roomsDisplay || [])
    .filter((room) => room.enabled !== false)
    .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
  const displays =
    configuredDisplays.length > 0
      ? configuredDisplays
      : (config.roomTypes || []).map((roomType, index) => ({
          roomTypeId: roomType.id,
          publicName: roomType.name,
          publicDescription: roomType.description || roomType.notes,
          displayOrder: index,
          enabled: roomType.active !== false,
          photos: [],
          amenityIds: [],
        }));
  const roomTypesById = new Map((config.roomTypes || []).map((roomType) => [roomType.id, roomType]));

  return displays
    .map((display) => {
      const roomType = roomTypesById.get(display.roomTypeId);
      if (!roomType) return null;
      const capacity =
        display.displayCapacity ||
        `${roomType.maxOccupancy || roomType.maxCapacity || roomType.totalCapacity || roomType.capacidadeMaxima || roomType.defaultOccupancy || 1} hospede(s)`;
      const rate = getPriceForRoom(display.roomTypeId, config.rateCalendar, search);
      return {
        roomTypeId: display.roomTypeId,
        name: safeText(display.publicName, roomType.name, roomType.shortName, "Quarto no motor"),
        description: safeText(display.publicDescription, roomType.notes, "Descricao publica ainda nao configurada para este quarto."),
        capacityLabel: capacity,
        photos: (display.photos || []).filter(Boolean),
        amenityIds: display.amenityIds || [],
        rules: display.specificRules,
        featured: Boolean(display.featured),
        ...rate,
      };
    })
    .filter(Boolean) as DisplayRoom[];
};

const mapAvailabilityRoomsToDisplayRooms = (roomTypes: DirectAvailabilityRoomType[]): DisplayRoom[] =>
  roomTypes.map((room) => ({
    roomTypeId: room.roomTypeId,
    name: safeText(room.publicName, room.name, "Quarto no motor"),
    description: safeText(
      room.publicDescription || undefined,
      room.description || undefined,
      "Descricao publica ainda nao configurada para este quarto.",
    ),
    capacityLabel: `${room.maxOccupancy || room.capacityAdults || 1} hospede(s)`,
    photos: (room.photos || []).filter(Boolean),
    amenityIds: room.amenityIds || [],
    featured: false,
    priceFrom: room.isAvailable ? room.pricePerNight || null : null,
    minNights: Math.max(1, Number(room.minNights || 1)),
    sourceLabel: room.warnings?.[0],
    unavailableReason: room.isAvailable ? undefined : room.unavailableReason || "Indisponivel no periodo selecionado",
  }));

const useRoomixPreviewConfig = () => {
  const [config, setConfig] = useState<RoomixDirectPreviewConfig>(() => window.ROOMIX_DIRECT_PREVIEW_CONFIG || {});

  useEffect(() => {
    const applyConfig = (payload: unknown) => {
      if (payload && typeof payload === "object") {
        setConfig(payload as RoomixDirectPreviewConfig);
      }
    };
    const handleBridgeEvent = (event: Event) => {
      applyConfig((event as CustomEvent<RoomixDirectPreviewConfig>).detail);
    };
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === "ROOMIX_DIRECT_PREVIEW_CONFIG") {
        applyConfig(event.data.payload);
      }
    };
    window.addEventListener("roomix-direct-preview-config", handleBridgeEvent);
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("roomix-direct-preview-config", handleBridgeEvent);
      window.removeEventListener("message", handleMessage);
    };
  }, []);

  return config;
};

const Header = ({
  config,
  propertyName,
  onReserve,
}: {
  config: RoomixDirectPreviewConfig;
  propertyName: string;
  onReserve: () => void;
}) => {
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const logoUrl = config.settings?.appearance?.logoUrl;

  useEffect(() => {
    const handleScroll = () => setIsScrolled(window.scrollY > 20);
    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 px-6 md:px-12 py-4 ${
        isScrolled ? "bg-villa-green/95 backdrop-blur-md shadow-md" : "bg-villa-green"
      }`}
      id="main-header"
    >
      <div className="max-w-7xl mx-auto flex justify-between items-center">
        <div className="text-2xl md:text-3xl font-serif text-white tracking-widest" id="logo">
          {logoUrl ? <img src={logoUrl} alt={propertyName} className="h-10 w-auto object-contain" /> : propertyName}
        </div>

        <nav className="hidden md:flex space-x-8 text-sm font-medium text-white/90">
          {["Quartos", "Experiencias", "Sobre", "Galeria", "Contato"].map((item) => (
            <a key={item} href={`#${item.toLowerCase()}`} className="hover:text-villa-gold transition-colors relative group">
              {item}
              <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-villa-gold transition-all group-hover:w-full" />
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onReserve}
            className="hidden sm:block bg-villa-gold text-villa-green px-6 py-2.5 rounded-sm font-bold text-sm hover:bg-white transition-all duration-300 shadow-sm active:scale-95"
          >
            RESERVAR AGORA
          </button>

          <button
            type="button"
            className="md:hidden text-white"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            id="mobile-menu-toggle"
          >
            {isMobileMenuOpen ? <X size={28} /> : <Menu size={28} />}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {isMobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="md:hidden bg-villa-green border-t border-white/10 overflow-hidden"
          >
            <div className="flex flex-col p-6 space-y-4">
              {["Quartos", "Experiencias", "Sobre", "Galeria", "Contato"].map((item) => (
                <a
                  key={item}
                  href={`#${item.toLowerCase()}`}
                  className="text-white text-lg font-medium hover:text-villa-gold transition"
                  onClick={() => setIsMobileMenuOpen(false)}
                >
                  {item}
                </a>
              ))}
              <button type="button" onClick={onReserve} className="w-full bg-villa-gold text-villa-green py-3 rounded-sm font-bold mt-2">
                RESERVAR AGORA
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
};

const BookingBar = ({
  search,
  setSearch,
  onSearch,
}: {
  search: SearchState;
  setSearch: (next: SearchState) => void;
  onSearch: () => void;
}) => (
  <div className="w-full max-w-6xl px-4 z-20 absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2" id="booking-bar">
    <motion.div
      initial={{ y: 10, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      className="bg-white p-6 md:p-8 rounded-xl shadow-booking flex flex-wrap lg:flex-nowrap gap-6 items-end border border-gray-100"
    >
      <div className="flex-1 min-w-[180px]">
        <label className="block text-[10px] uppercase tracking-wider font-bold text-gray-400 mb-2">Check-in</label>
        <input
          type="date"
          value={search.checkIn}
          onChange={(event) => setSearch({ ...search, checkIn: event.target.value })}
          onInput={(event) => setSearch({ ...search, checkIn: event.currentTarget.value })}
          className="w-full bg-gray-50 border-gray-200 rounded-lg p-3 text-sm focus:ring-2 focus:ring-villa-gold outline-none"
        />
      </div>
      <div className="flex-1 min-w-[180px]">
        <label className="block text-[10px] uppercase tracking-wider font-bold text-gray-400 mb-2">Check-out</label>
        <input
          type="date"
          value={search.checkOut}
          onChange={(event) => setSearch({ ...search, checkOut: event.target.value })}
          onInput={(event) => setSearch({ ...search, checkOut: event.currentTarget.value })}
          className="w-full bg-gray-50 border-gray-200 rounded-lg p-3 text-sm focus:ring-2 focus:ring-villa-gold outline-none"
        />
      </div>
      <div className="w-full sm:w-28">
        <label className="block text-[10px] uppercase tracking-wider font-bold text-gray-400 mb-2">Adultos</label>
        <select
          value={search.adults}
          onChange={(event) => setSearch({ ...search, adults: event.target.value })}
          className="w-full bg-gray-50 border-gray-200 rounded-lg p-3 text-sm focus:ring-2 focus:ring-villa-gold outline-none appearance-none"
        >
          <option value="1">1</option>
          <option value="2">2</option>
          <option value="3">3+</option>
        </select>
      </div>
      <div className="w-full sm:w-28">
        <label className="block text-[10px] uppercase tracking-wider font-bold text-gray-400 mb-2">Criancas</label>
        <select
          value={search.children}
          onChange={(event) => setSearch({ ...search, children: event.target.value })}
          className="w-full bg-gray-50 border-gray-200 rounded-lg p-3 text-sm focus:ring-2 focus:ring-villa-gold outline-none appearance-none"
        >
          <option value="0">0</option>
          <option value="1">1</option>
          <option value="2">2+</option>
        </select>
      </div>
      <button
        type="button"
        onClick={onSearch}
        className="w-full lg:w-auto bg-villa-green text-white px-12 py-3.5 rounded-lg font-bold hover:bg-villa-dark transition-all duration-300 shadow-lg hover:shadow-villa-green/20"
      >
        BUSCAR
      </button>
    </motion.div>
  </div>
);

const Hero = ({
  config,
  propertyName,
  search,
  setSearch,
  onSearch,
}: {
  config: RoomixDirectPreviewConfig;
  propertyName: string;
  search: SearchState;
  setSearch: (next: SearchState) => void;
  onSearch: () => void;
}) => {
  const content = config.settings?.content;
  const badges = config.settings?.badges;
  const starRating = badges?.starRating || 0;
  const showStars = Boolean(badges?.showStarRating && starRating > 0);
  return (
    <section className="relative h-[85vh] min-h-[600px] flex items-center" id="hero">
      <div className="absolute inset-0 z-0 overflow-hidden">
        <motion.img
          initial={{ scale: 1.1 }}
          animate={{ scale: 1 }}
          transition={{ duration: 10, ease: "linear" }}
          alt={safeText(content?.commercialName, propertyName, "Roomix Direct")}
          className="w-full h-full object-cover"
          src={getHeroImage(config.settings)}
        />
        <div className="absolute inset-0 hero-gradient" />
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-6 md:px-12 w-full">
        <motion.div
          initial={{ y: 30, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.8 }}
          className="max-w-3xl"
        >
          <span className="text-villa-gold uppercase tracking-[0.3em] font-semibold text-sm mb-4 block">
            {safeText(content?.displayLocation, "Localizacao a configurar")}
          </span>
          <h1 className="text-white text-5xl md:text-7xl lg:text-8xl font-bold mb-6 leading-[1.1]">
            {safeText(content?.slogan, propertyName, "Preview Roomix Direct")}
          </h1>
          <p className="text-white/80 text-xl md:text-2xl font-light max-w-xl leading-relaxed">
            {safeText(content?.shortDescription, content?.welcomeMessage, "Configure os textos comerciais no Roomix Direct para alimentar este template.")}
          </p>
          <div className="mt-6 flex flex-col gap-3">
            {showStars && (
              <div className="flex items-center gap-2">
                <StarRating value={starRating} size={18} />
                <span className="text-sm font-semibold text-white/90">
                  {Number.isInteger(starRating) ? starRating : starRating.toFixed(1)}
                </span>
              </div>
            )}
            <BadgeRow badges={badges} />
            <ShareActions propertyName={propertyName} />
          </div>
        </motion.div>
      </div>

      <BookingBar search={search} setSearch={setSearch} onSearch={onSearch} />
    </section>
  );
};

const Gallery = ({ images }: { images: string[] }) => {
  const [activeImg, setActiveImg] = useState(images[0]);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    setActiveImg(images[0]);
  }, [images]);

  const thumbs = images.slice(0, 6);
  const hasMore = images.length > 6;

  return (
    <section className="mb-12" id="gallery">
      <div className="relative rounded-2xl overflow-hidden mb-4 shadow-xl aspect-video md:aspect-[21/9]">
        <img
          src={activeImg}
          alt="Galeria Roomix Direct"
          loading="lazy"
          onError={(event) => {
            (event.currentTarget as HTMLImageElement).src = FALLBACK_GALLERY;
          }}
          className="w-full h-full object-cover transition-opacity duration-500"
        />
        {images.length > 0 && (
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            className="absolute bottom-4 right-4 inline-flex items-center gap-2 rounded-full bg-black/60 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white backdrop-blur transition hover:bg-black/80"
          >
            <Images size={15} /> Ver todas as fotos ({images.length})
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-4">
        {thumbs.map((img, i) => {
          const isOverflowTile = i === thumbs.length - 1 && hasMore;
          return (
            <button
              type="button"
              key={`${img}-${i}`}
              onClick={() => (isOverflowTile ? setLightboxOpen(true) : setActiveImg(img))}
              className={`relative rounded-xl overflow-hidden focus:outline-none transition-all duration-300 ${activeImg === img && !isOverflowTile ? "ring-2 ring-villa-gold scale-[0.98]" : "opacity-70 hover:opacity-100"}`}
            >
              <img
                className="object-cover w-full h-24 md:h-32"
                src={img}
                loading="lazy"
                onError={(event) => {
                  (event.currentTarget as HTMLImageElement).src = FALLBACK_GALLERY;
                }}
                alt={`Galeria ${i + 1}`}
              />
              {isOverflowTile && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/60 text-base font-bold text-white">
                  +{images.length - 6}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <GalleryLightbox images={images} open={lightboxOpen} onClose={() => setLightboxOpen(false)} />
    </section>
  );
};

const Amenities = ({ amenities }: { amenities: PreviewAmenity[] }) => {
  const visibleAmenities = amenities.filter((amenity) => amenity.enabled !== false && amenity.scope !== "room");

  return (
    <section className="mb-12" id="amenities">
      <h3 className="text-2xl font-serif text-villa-green mb-8 flex items-center gap-3">
        Comodidades
        <span className="h-[1px] bg-gray-200 flex-grow" />
      </h3>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-y-10 gap-x-6">
        {(visibleAmenities.length > 0 ? visibleAmenities : [{ id: "empty", name: "Comodidades a configurar", icon: "bell" }]).map((amenity) => {
          const Icon = getAmenityIcon(amenity.icon);
          return (
            <motion.div whileHover={{ y: -5 }} key={amenity.id} className="flex flex-col items-center text-center group">
              <div className="w-14 h-14 rounded-full bg-villa-green/5 flex items-center justify-center mb-3 group-hover:bg-villa-green group-hover:text-white transition-colors duration-300">
                <Icon className="text-villa-green group-hover:text-white" size={24} />
              </div>
              <span className="text-xs font-semibold tracking-wide text-gray-600 uppercase">{amenity.name}</span>
            </motion.div>
          );
        })}
      </div>
    </section>
  );
};

const ReservationForm = ({
  rooms,
  selectedRoomId,
  setSelectedRoomId,
  nights,
  reserveMessage,
  onBlockedReserve,
}: {
  rooms: DisplayRoom[];
  selectedRoomId: string;
  setSelectedRoomId: (roomTypeId: string) => void;
  nights: number;
  reserveMessage: string;
  onBlockedReserve: () => void;
}) => {
  const selectedRoom = rooms.find((room) => room.roomTypeId === selectedRoomId) || rooms[0] || null;
  const subtotal = selectedRoom?.priceFrom ? selectedRoom.priceFrom * nights : null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onBlockedReserve();
  };

  return (
    <div className="bg-white rounded-2xl shadow-booking p-8 border border-gray-100 sticky top-28" id="reservation-card">
      <h3 className="text-2xl font-serif text-villa-green mb-6 pb-4 border-b border-gray-50">Sua Reserva</h3>
      <form className="space-y-6" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <label className="block text-[10px] uppercase tracking-widest font-bold text-gray-400">Nome Completo</label>
          <input className="w-full border-b border-gray-200 py-2 focus:border-villa-gold outline-none transition-colors" placeholder="Ex: Joao Silva" type="text" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label className="block text-[10px] uppercase tracking-widest font-bold text-gray-400">Telefone</label>
            <input className="w-full border-b border-gray-200 py-2 focus:border-villa-gold outline-none transition-colors" placeholder="(00) 0000-0000" type="tel" />
          </div>
          <div className="space-y-2">
            <label className="block text-[10px] uppercase tracking-widest font-bold text-gray-400">E-mail</label>
            <input className="w-full border-b border-gray-200 py-2 focus:border-villa-gold outline-none transition-colors" placeholder="contato@exemplo.com" type="email" />
          </div>
        </div>
        <div className="space-y-2">
          <label className="block text-[10px] uppercase tracking-widest font-bold text-gray-400">Tipo de Quarto</label>
          <select
            value={selectedRoomId}
            onChange={(event) => setSelectedRoomId(event.target.value)}
            disabled={rooms.length === 0}
            className="w-full border-b border-gray-200 py-2 focus:border-villa-gold outline-none transition-colors bg-transparent appearance-none disabled:text-gray-400"
          >
            {rooms.length > 0 ? (
              rooms.map((room) => (
                <option key={room.roomTypeId} value={room.roomTypeId}>
                  {room.name}
                </option>
              ))
            ) : (
              <option>Quartos ainda nao configurados</option>
            )}
          </select>
        </div>

        <div className="pt-6 space-y-3">
          <div className="flex justify-between text-sm text-gray-500">
            <span>Diaria ({nights} noite{nights > 1 ? "s" : ""}):</span>
            <span className="font-medium text-gray-800">{selectedRoom?.priceFrom ? formatMoney(selectedRoom.priceFrom) : "Tarifa indisponivel"}</span>
          </div>
          {selectedRoom?.minNights && selectedRoom.minNights > nights && (
            <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">
              Minimo de {selectedRoom.minNights} noites para este periodo.
            </div>
          )}
          <div className="flex justify-between text-xl font-bold pt-4 border-t border-gray-50 text-villa-green">
            <span>Total:</span>
            <span className="text-villa-dark">{subtotal ? formatMoney(subtotal) : "Indisponivel"}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onBlockedReserve}
          className="w-full bg-villa-green text-white py-4 rounded-xl font-bold mt-4 hover:bg-villa-dark transition-all duration-300 shadow-lg hover:shadow-villa-green/20 uppercase tracking-widest text-sm"
        >
          Finalizar Reserva
        </button>
        <p className="text-[10px] text-center text-gray-400 mt-4">
          {reserveMessage || "Preview interno - reservas reais estao desativadas."}
        </p>
      </form>
    </div>
  );
};

const Footer = ({ config, propertyName }: { config: RoomixDirectPreviewConfig; propertyName: string }) => {
  const content = config.settings?.content;
  const payment = config.settings?.paymentConfig;
  const paymentMethods = config.settings?.paymentMethods;
  const mapsUrl = buildMapsUrl(safeText(content?.displayAddress, content?.displayLocation));
  const paymentTags = [
    payment?.pixManual ? "Pix manual" : null,
    payment?.bankTransfer ? "Transferencia" : null,
    payment?.payAtProperty ? "Na propriedade" : null,
    payment?.cardAtProperty ? "Cartao presencial" : null,
    payment?.externalPaymentLink ? "Link externo" : null,
  ].filter(Boolean) as string[];

  return (
    <footer className="bg-villa-green text-white pt-20 pb-10 px-6 md:px-12" id="footer">
      <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-16 lg:gap-8 border-b border-white/10 pb-16">
        <div className="space-y-6">
          <div className="text-3xl font-serif tracking-widest">{propertyName}</div>
          <p className="text-sm text-white/50 leading-relaxed max-w-xs">
            {safeText(content?.footerText, content?.shortDescription, "Texto de rodape a configurar no Roomix Direct.")}
          </p>
          <div className="flex gap-4">
            {[
              { Icon: Instagram, href: content?.socialInstagram || "#" },
              { Icon: Facebook, href: content?.socialFacebook || "#" },
              { Icon: MessageCircle, href: content?.contactWhatsapp || "#" },
            ].map(({ Icon, href }, i) => (
              <a key={i} href={href} className="w-10 h-10 rounded-full border border-white/20 flex items-center justify-center hover:bg-villa-gold hover:border-villa-gold transition-all duration-300">
                <Icon size={18} />
              </a>
            ))}
          </div>
        </div>

        <div>
          <h4 className="text-lg font-serif mb-8 text-villa-gold">Contato</h4>
          <div className="space-y-4 text-sm text-white/70">
            {[content?.contactPhone || content?.contactWhatsapp, content?.contactEmail].filter(Boolean).map((value) => (
              <p key={value} className="flex items-center gap-3">
                <span className="w-1.5 h-1.5 rounded-full bg-villa-gold" />
                {value}
              </p>
            ))}
            {!content?.contactPhone && !content?.contactWhatsapp && !content?.contactEmail && (
              <p className="flex items-center gap-3">
                <span className="w-1.5 h-1.5 rounded-full bg-villa-gold" />
                Contato a configurar
              </p>
            )}
          </div>
        </div>

        <div>
          <h4 className="text-lg font-serif mb-8 text-villa-gold">Endereco</h4>
          <p className="text-sm text-white/70 leading-relaxed">
            {safeText(content?.displayAddress, content?.displayLocation, "Endereco exibido a configurar")}
          </p>
          {mapsUrl && (
            <a
              href={mapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-2 text-xs text-villa-gold font-bold uppercase tracking-widest border-b border-villa-gold/30 hover:border-villa-gold transition"
            >
              <MapPin size={14} /> Ver no Mapa
            </a>
          )}
        </div>

        <div className="space-y-8">
          <div>
            <h4 className="text-lg font-serif mb-6 text-villa-gold">Pagamento</h4>
            <PaymentMethods methods={paymentMethods} legacyTags={paymentTags} variant="dark" />
            {payment?.gatewayStatus && payment.gatewayStatus !== "none" && (
              <p className="mt-3 text-xs text-white/50">Gateway integrado em preparacao. Sem pagamento real neste preview.</p>
            )}
          </div>
          <div className="pt-4">
            <h4 className="text-[10px] tracking-[0.2em] uppercase font-bold text-white/30 mb-4">Newsletter</h4>
            <div className="flex">
              <input type="email" placeholder="Seu e-mail" className="bg-white/5 border border-white/10 px-4 py-2 text-xs w-full outline-none focus:bg-white/10" />
              <button type="button" className="bg-villa-gold text-villa-green px-4 py-2 font-bold text-[10px] uppercase">
                OK
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto pt-10 flex flex-col md:flex-row justify-between items-center gap-6 text-xs text-white/30">
        <p>&copy; {new Date().getFullYear()} {propertyName}. Preview interno Roomix Direct.</p>
        <div className="flex gap-8">
          <a href="#" className="hover:text-white transition">Privacidade</a>
          <a href="#" className="hover:text-white transition">Termos</a>
          <a href="#" className="hover:text-white transition">Cookies</a>
        </div>
      </div>
    </footer>
  );
};

export default function App() {
  const config = useRoomixPreviewConfig();
  const settings = config.settings;
  const propertyName = safeText(settings?.content?.commercialName, config.propertyName, "Preview Roomix Direct");
  const [search, setSearch] = useState<SearchState>({
    checkIn: todayIso(1),
    checkOut: todayIso(3),
    adults: "2",
    children: "0",
  });
  const [searchNotice, setSearchNotice] = useState("Escolha datas para simular a busca. Nenhuma reserva real sera criada.");
  const [reserveMessage, setReserveMessage] = useState("Preview interno - reservas reais estao desativadas.");
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const [availabilityRooms, setAvailabilityRooms] = useState<DisplayRoom[] | null>(null);
  const [isSearchingAvailability, setIsSearchingAvailability] = useState(false);
  const configuredRooms = useMemo(() => buildDisplayRooms(config, search), [config, search]);
  const rooms = availabilityRooms || configuredRooms;
  const galleryImages = useMemo(() => getGalleryUrls(settings, rooms), [settings, rooms]);

  useEffect(() => {
    if (rooms.length > 0 && !rooms.some((room) => room.roomTypeId === selectedRoomId)) {
      setSelectedRoomId(rooms[0].roomTypeId);
    }
  }, [rooms, selectedRoomId]);

  useEffect(() => {
    setAvailabilityRooms(null);
  }, [search.checkIn, search.checkOut, search.adults, search.children, config.propertyId]);

  const nights = getNights(search.checkIn, search.checkOut);
  const featuredRoom = rooms.find((room) => room.featured) || rooms[0] || null;
  const roomAmenities = (settings?.amenities || []).filter(
    (amenity) => amenity.enabled !== false && featuredRoom?.amenityIds.includes(amenity.id),
  );

  const handleSearch = async () => {
    const endpoint =
      config.availabilityEndpoint ||
      (config.propertyId ? `/api/properties/${encodeURIComponent(config.propertyId)}/roomix-direct/availability` : "");
    if (!endpoint) {
      setSearchNotice("Preview sem propriedade vinculada. Disponibilidade real indisponivel.");
      return;
    }
    setIsSearchingAvailability(true);
    try {
      const params = new URLSearchParams({
        checkIn: search.checkIn,
        checkOut: search.checkOut,
        adults: search.adults,
        children: search.children,
      });
      const response = await fetch(`${endpoint}?${params.toString()}`, {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        setAvailabilityRooms(null);
        setSearchNotice(
          response.status === 401 || response.status === 403
            ? "Acesso ao preview expirou ou nao pertence a esta propriedade."
            : "Nao foi possivel consultar a disponibilidade real agora.",
        );
        return;
      }
      const payload = (await response.json()) as DirectAvailabilityResponse;
      const nextRooms = mapAvailabilityRoomsToDisplayRooms(payload.availability?.roomTypes || []);
      setAvailabilityRooms(nextRooms);
      if (nextRooms.length === 0) {
        setSearchNotice("Nenhum tipo de quarto real esta ativo no motor para esta propriedade.");
        return;
      }
      const available = nextRooms.filter((room) => room.priceFrom !== null && room.minNights <= nights);
      setSearchNotice(
        available.length > 0
          ? `${available.length} quarto(s) disponivel(is) com tarifa real no periodo. Preview seguro: sem reserva publica.`
          : "Nao ha unidade disponivel, tarifa configurada ou minimo de noites atendido para este periodo.",
      );
    } catch {
      setAvailabilityRooms(null);
      setSearchNotice("Nao foi possivel consultar a disponibilidade real agora.");
    } finally {
      setIsSearchingAvailability(false);
    }
  };

  const handleBlockedReserve = () => {
    setReserveMessage("Preview interno - reservas reais estao desativadas.");
    window.setTimeout(() => {
      document.getElementById("reservation-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 0);
  };

  const policies = settings?.policies;
  const rules = [
    {
      icon: Clock,
      text: `Check-in ${safeText(policies?.checkInTime, "a configurar")}`,
      color: "text-villa-green",
    },
    {
      icon: Clock,
      text: `Check-out ${safeText(policies?.checkOutTime, "a configurar")}`,
      color: "text-villa-green",
    },
    {
      icon: Ban,
      text: safeText((policies?.houseRules || [])[0], policies?.cancellationPolicy, "Regras da casa a configurar"),
      color: "text-red-500",
    },
    {
      icon: PawPrint,
      text: safeText(policies?.petPolicy, settings?.salesRules?.allowPets ? "Pets permitidos conforme politica" : "Politica de pets a configurar"),
      color: "text-villa-green",
    },
  ];

  const badges = settings?.badges;
  const starRating = badges?.starRating || 0;
  const showStarRating = Boolean(badges?.showStarRating && starRating > 0);
  const trustPanel = settings?.trustPanel;
  const legacyPaymentTags = [
    settings?.paymentConfig?.pixManual ? "Pix manual" : null,
    settings?.paymentConfig?.bankTransfer ? "Transferencia" : null,
    settings?.paymentConfig?.payAtProperty ? "Na propriedade" : null,
    settings?.paymentConfig?.cardAtProperty ? "Cartao presencial" : null,
    settings?.paymentConfig?.externalPaymentLink ? "Link externo" : null,
  ].filter(Boolean) as string[];
  const mapsUrl = buildMapsUrl(safeText(settings?.content?.displayAddress, settings?.content?.displayLocation));
  const policySummary = safeText(policies?.cancellationPolicy, policies?.paymentPolicy, policies?.noShowPolicy);
  const structuredRules = (settings?.houseRulesV2 || [])
    .filter((rule) => rule.enabled && (rule.title || rule.description))
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  const displayRules =
    structuredRules.length > 0
      ? structuredRules.map((rule) => ({
          Icon: getRuleIcon(rule.ruleKey, rule.iconKey),
          title: rule.title || HOUSE_RULE_TITLES[rule.ruleKey || "custom"] || "Regra da casa",
          text: rule.description || "",
          highlight: rule.ruleKey === "check_in_time" || rule.ruleKey === "check_out_time",
          color: rule.ruleKey === "cancellation_policy" ? "text-red-500" : "text-villa-green",
        }))
      : rules.map((rule) => ({
          Icon: rule.icon,
          title: "",
          text: rule.text,
          highlight: false,
          color: rule.color,
        }));

  const breakfastText =
    settings?.salesRules?.breakfastOption === "included"
      ? "Cafe da manha incluso nas reservas diretas conforme configuracao."
      : settings?.salesRules?.breakfastOption === "optional"
        ? "Cafe da manha opcional, configurado para venda no motor."
        : safeText((settings?.content?.differentials || [])[0], "Servicos adicionais e pacotes podem ser configurados no Roomix Direct.");

  return (
    <div className="min-h-screen selection:bg-villa-gold/30 selection:text-villa-dark" style={getThemeStyle(settings?.appearance)}>
      <Header config={config} propertyName={propertyName} onReserve={handleBlockedReserve} />

      <Hero config={config} propertyName={propertyName} search={search} setSearch={setSearch} onSearch={handleSearch} />

      <main className="max-w-7xl mx-auto px-6 md:px-12 pt-48 pb-20 grid grid-cols-1 lg:grid-cols-3 gap-x-16 gap-y-10">
        <HighlightedAmenityStrip amenities={settings?.amenities || []} />
        <div className="lg:col-span-2">
          <Gallery images={galleryImages} />

          <section className="mb-12" id="info">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-8">
              <div>
                <h2 className="text-4xl md:text-5xl font-serif text-villa-green mb-4">
                  {featuredRoom?.name || "Quartos no motor a configurar"}
                </h2>
                <div className="flex items-center gap-3">
                  {showStarRating && <StarRating value={starRating} size={16} />}
                  <span className="font-bold text-sm">Preview</span>
                  <span className="text-gray-400 text-xs tracking-wide">({isSearchingAvailability ? "Consultando disponibilidade real..." : searchNotice})</span>
                </div>
              </div>
              <div className="flex gap-8 py-4 px-6 bg-gray-50 rounded-2xl border border-gray-100">
                <div className="flex flex-col items-center">
                  <Users size={18} className="text-villa-gold mb-1" />
                  <span className="text-[10px] font-bold text-gray-400 uppercase">{featuredRoom?.capacityLabel || "Capacidade a configurar"}</span>
                </div>
                <div className="w-[1px] h-8 bg-gray-200" />
                <div className="flex flex-col items-center">
                  <Bed size={18} className="text-villa-gold mb-1" />
                  <span className="text-[10px] font-bold text-gray-400 uppercase">{rooms.length} tipo(s)</span>
                </div>
                <div className="w-[1px] h-8 bg-gray-200" />
                <div className="flex flex-col items-center">
                  <Maximize size={18} className="text-villa-gold mb-1" />
                  <span className="text-[10px] font-bold text-gray-400 uppercase">
                    {featuredRoom?.priceFrom ? `A partir de ${formatMoney(featuredRoom.priceFrom)}` : "Tarifa indisponivel"}
                  </span>
                </div>
              </div>
            </div>

            <div className="prose prose-villa max-w-none">
              <h3 className="text-xl font-serif text-villa-green mb-4 pb-2 border-b border-gray-50">
                {safeText(settings?.content?.welcomeMessage, "Experiencia da propriedade")}
              </h3>
              <p className="text-gray-600 leading-relaxed text-lg font-light">
                {safeText(featuredRoom?.description, settings?.content?.fullDescription, settings?.content?.shortDescription, "Descricao completa a configurar no Roomix Direct.")}
              </p>
              {settings?.content?.fullDescription && (
                <p className="text-gray-600 leading-relaxed mt-4">{settings.content.fullDescription}</p>
              )}
              {featuredRoom?.unavailableReason && (
                <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm font-bold text-amber-800">
                  {featuredRoom.unavailableReason}
                </p>
              )}
            </div>
          </section>

          <Amenities amenities={roomAmenities.length > 0 ? roomAmenities : settings?.amenities || []} />

          <section className="bg-villa-green p-10 rounded-3xl text-white relative overflow-hidden" id="experience">
            <div className="relative z-10">
              <h3 className="text-3xl font-serif mb-4 text-villa-gold">Servicos e pacotes</h3>
              <p className="text-white/70 max-w-md mb-8 leading-relaxed">{breakfastText}</p>
              <button type="button" onClick={handleBlockedReserve} className="text-villa-gold font-bold uppercase tracking-widest text-xs border-b border-villa-gold/30 hover:border-villa-gold transition">
                Ver regras no preview
              </button>
            </div>
            <div className="absolute top-0 right-0 w-1/3 h-full opacity-10 flex items-center justify-center">
              <Coffee size={200} strokeWidth={0.5} />
            </div>
          </section>
        </div>

        <aside className="space-y-12">
          <ReservationForm
            rooms={rooms}
            selectedRoomId={selectedRoomId}
            setSelectedRoomId={setSelectedRoomId}
            nights={nights}
            reserveMessage={reserveMessage}
            onBlockedReserve={handleBlockedReserve}
          />

          <div className="space-y-6 px-4" id="house-rules">
            <h3 className="text-xl font-serif text-villa-green border-b border-gray-100 pb-3">Regras & Politicas</h3>
            <ul className="space-y-4">
              {displayRules.map(({ Icon, title, text, highlight, color }, i) => (
                <li
                  key={i}
                  className={`flex items-start gap-4 rounded-xl p-3 ${highlight ? "bg-villa-gold/10 ring-1 ring-villa-gold/30" : ""}`}
                >
                  <div className={`w-10 h-10 shrink-0 rounded-full bg-gray-50 flex items-center justify-center ${color}`}>
                    <Icon size={18} />
                  </div>
                  <div className="min-w-0">
                    {title && <p className="text-sm font-bold text-villa-green">{title}</p>}
                    {text ? (
                      <p className="text-sm font-medium text-gray-600 leading-snug">{text}</p>
                    ) : (
                      !title && <p className="text-sm font-medium text-gray-600">Regra a configurar</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {trustPanel?.showPaymentMethods !== false && (
            <div className="px-4 pt-8 border-t border-gray-100" id="trust-payments">
              <h3 className="text-xl font-serif text-villa-green mb-4">Formas de pagamento</h3>
              <PaymentMethods methods={settings?.paymentMethods} legacyTags={legacyPaymentTags} variant="light" />
            </div>
          )}

          {trustPanel?.showPolicySummary !== false && policySummary && (
            <div className="px-4 pt-8 border-t border-gray-100" id="trust-policy">
              <h3 className="text-xl font-serif text-villa-green mb-3">Reserva & cancelamento</h3>
              <p className="text-sm font-medium text-gray-600 leading-relaxed">{policySummary}</p>
            </div>
          )}

          {trustPanel?.reviewsMode === "coming_soon" && (
            <div className="px-4 pt-8 border-t border-gray-100" id="trust-reviews">
              <h3 className="text-xl font-serif text-villa-green mb-2">Avaliacoes</h3>
              <p className="text-sm text-gray-400">Avaliacoes em breve.</p>
            </div>
          )}

          {trustPanel?.showLocation !== false && (
            <div className="px-4 pt-8 border-t border-gray-100" id="location">
              <h3 className="text-xl font-serif text-villa-green mb-6">Nossa Localizacao</h3>
              <div className="rounded-2xl overflow-hidden shadow-lg border border-gray-100 mb-4 group">
                <img
                  alt="Localizacao"
                  loading="lazy"
                  onError={(event) => {
                    (event.currentTarget as HTMLImageElement).src = FALLBACK_LOCATION;
                  }}
                  className="w-full h-48 object-cover group-hover:scale-105 transition-transform duration-700"
                  src={getSectionImages(settings, ["seo", "highlight"])[0]?.url || FALLBACK_LOCATION}
                />
              </div>
              <div className="space-y-1">
                <p className="font-bold text-villa-green">{propertyName}</p>
                <p className="text-xs text-gray-400 flex items-center gap-2">
                  <span className="w-1 h-1 rounded-full bg-villa-gold" />
                  {safeText(settings?.content?.displayAddress, settings?.content?.displayLocation, "Localizacao a configurar")}
                </p>
              </div>
              {mapsUrl && trustPanel?.mapLinkMode !== "off" && (
                <a
                  href={mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 inline-flex items-center gap-2 text-xs text-villa-green font-bold uppercase tracking-widest border-b border-villa-green/30 hover:border-villa-green transition"
                >
                  <MapPin size={14} /> Ver no mapa
                </a>
              )}
            </div>
          )}
        </aside>
      </main>

      <Footer config={config} propertyName={propertyName} />
    </div>
  );
}
