import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Accessibility,
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Bath,
  Bed,
  Bike,
  BookOpen,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Code,
  Coffee,
  Copy,
  CreditCard,
  Dog,
  DoorClosed,
  Dumbbell,
  Eye,
  ExternalLink,
  FileText,
  Flame,
  Globe,
  Home,
  Image as ImageIcon,
  Info,
  Key,
  LampDesk,
  Languages,
  Link as LinkIcon,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Microwave,
  Move,
  Package,
  Palette,
  ParkingCircle,
  Percent,
  Phone,
  Plug,
  Plus,
  Refrigerator,
  Receipt,
  Rocket,
  Save,
  Search,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  ShowerHead,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Tv,
  UploadCloud,
  Users,
  Utensils,
  Wallet,
  Waves,
  Wifi,
  Wind,
  Wine,
  XCircle,
} from "lucide-react";
import {
  bookingEngineService,
  type BESection as BookingEngineSectionKey,
  type BookingEngineAmenity,
  type BookingEngineBadge,
  type BookingEngineGalleryImage,
  type BookingEngineHouseRule,
  type BookingEngineLanguageConfig,
  type BookingEnginePaymentMethod,
  type BookingEngineRoomDisplay,
  type BookingEngineSettings,
  type BookingEngineTax,
  type ReadinessReport,
} from "../services/bookingEngineService";
import { ratesApiService } from "../services/ratesApiService";
import type { RateCalendarCell } from "../types/rates";

type DirectProperty = {
  id: string;
  name: string;
  city?: string;
  country?: string;
  email?: string;
  phone?: string;
  checkInTime?: string;
  checkOutTime?: string;
  logo?: string | null;
  planTier?: string;
};

type DirectRoomType = {
  id: string;
  name: string;
  shortName?: string;
  active?: boolean;
  defaultOccupancy?: number;
  maxOccupancy?: number;
  maxCapacity?: number;
  totalCapacity?: number;
  capacidadeMaxima?: number;
  notes?: string;
};

type DirectRoom = {
  id: string;
  typeId?: string;
  roomTypeId?: string;
  displayName?: string;
  unitNumber?: string;
  name?: string;
  active?: boolean;
  status?: string;
};

type DirectUser = {
  role?: string;
  email?: string;
  isPlatformUser?: boolean;
};

type DirectTab =
  | "overview"
  | "link"
  | "appearance"
  | "content"
  | "rooms"
  | "amenities"
  | "gallery"
  | "sales"
  | "taxes"
  | "payments"
  | "policies"
  | "trust"
  | "languages"
  | "preview"
  | "publication";

type ObjectSectionKey =
  | "appearance"
  | "linkIntegration"
  | "content"
  | "salesRules"
  | "paymentConfig"
  | "policies"
  | "badges"
  | "trustPanel";

type IconComponent = React.ComponentType<{ size?: number; className?: string; strokeWidth?: number }>;

const cx = (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(" ");

const PLAN_ORDER: Record<string, number> = {
  Starter: 0,
  Growth: 1,
  Evolution: 2,
  Enterprise: 3,
  "Platform Sandbox": 3,
};

const planScore = (plan?: string) => PLAN_ORDER[plan || "Starter"] ?? PLAN_ORDER.Starter;
const planAllows = (plan: string | undefined, minimum: string) => planScore(plan) >= planScore(minimum);

const slugify = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 70) || "minha-propriedade";

const getInternalPreviewPath = (propertyId: string, templateId = "motor-1-classico") =>
  `/booking-engine/preview/${encodeURIComponent(propertyId)}?template=${encodeURIComponent(templateId)}`;

const getTemplateRuntimePath = (propertyId: string, templateId = "motor-1-classico") =>
  `/booking-engine/templates/${encodeURIComponent(templateId)}?propertyId=${encodeURIComponent(propertyId)}&preview=1`;

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

const addMonths = (date: Date, months: number) => {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
};

const splitLines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);

const statusLabels: Record<string, string> = {
  not_published: "Nao publicado",
  in_preparation: "Em configuracao",
  ready_to_publish: "Pronto para revisao",
  published: "Publicado futuramente",
};

const templateFindings = [
  "Logo no cabecalho e rodape",
  "Banner principal com busca por datas",
  "Galeria com capa e miniaturas",
  "Quartos com nome publico, descricao, capacidade e fotos",
  "Comodidades com icones",
  "Reserva lateral, taxas e pagamento",
  "Politicas, localizacao, idiomas e rodape",
];

const directTemplateRegistry = [
  {
    id: "motor-1-classico",
    name: "Motor 1 classico",
    status: "available",
    description: "Template real existente em /motor 1 classico.",
  },
  {
    id: "motor-experience",
    name: "Motor Experience",
    status: "soon",
    description: "Template futuro. Ainda nao existe no projeto.",
  },
  {
    id: "motor-nature",
    name: "Motor Nature",
    status: "soon",
    description: "Template futuro. Ainda nao existe no projeto.",
  },
] as const;

type DirectTemplateId = (typeof directTemplateRegistry)[number]["id"];

const availableTemplateOptions = directTemplateRegistry
  .filter((template) => template.status === "available")
  .map((template) => ({ value: template.id, label: template.name }));

const resolveTemplateId = (value?: string): DirectTemplateId =>
  directTemplateRegistry.some((template) => template.id === value && template.status === "available")
    ? (value as DirectTemplateId)
    : "motor-1-classico";

const gallerySections = [
  { id: "banner", label: "Banner principal" },
  { id: "property", label: "Propriedade" },
  { id: "common-areas", label: "Areas comuns" },
  { id: "rooms", label: "Quartos" },
  { id: "footer", label: "Rodape" },
  { id: "highlight", label: "Destaque" },
  { id: "seo", label: "Redes sociais / SEO" },
] as const;

const categoryLabels: Record<string, string> = {
  connectivity: "Conectividade",
  climate: "Clima",
  food: "Alimentacao",
  bathroom: "Banheiro",
  entertainment: "Entretenimento",
  outdoor: "Areas externas",
  services: "Servicos",
  kitchen: "Cozinha",
  bedroom: "Quarto",
  safety: "Seguranca",
  accessibility: "Acessibilidade",
  other: "Outros",
};

const iconComponents: Record<string, IconComponent> = {
  Accessibility,
  Activity,
  Bath,
  Bed,
  Bike,
  BookOpen,
  Building2,
  Calendar,
  Coffee,
  CreditCard,
  Dog,
  DoorClosed,
  Dumbbell,
  Flame,
  Globe,
  Home,
  Key,
  LampDesk,
  Microwave,
  Package,
  ParkingCircle,
  Plug,
  Refrigerator,
  ShieldCheck,
  ShoppingBag,
  ShowerHead,
  Sparkles,
  Tv,
  Utensils,
  Wallet,
  Waves,
  Wifi,
  Wind,
  Wine,
};

const amenityIconOptions = Object.keys(iconComponents);

const getIcon = (icon?: string): IconComponent => iconComponents[icon || "Sparkles"] || Sparkles;

const amenityPresets = [
  { key: "wifi", name: "Wi-Fi", icon: "Wifi", category: "connectivity" },
  { key: "tv", name: "TV", icon: "Tv", category: "entertainment" },
  { key: "smart-tv", name: "Smart TV", icon: "Tv", category: "entertainment" },
  { key: "ar-condicionado", name: "Ar-condicionado", icon: "Wind", category: "climate" },
  { key: "aquecedor", name: "Aquecedor", icon: "Flame", category: "climate" },
  { key: "cafe-da-manha", name: "Cafe da manha", icon: "Coffee", category: "food" },
  { key: "almoco", name: "Almoco", icon: "Utensils", category: "food" },
  { key: "restaurante", name: "Restaurante", icon: "Utensils", category: "food" },
  { key: "bar", name: "Bar", icon: "Wine", category: "food" },
  { key: "piscina", name: "Piscina", icon: "Waves", category: "outdoor" },
  { key: "garagem", name: "Garagem", icon: "ParkingCircle", category: "services" },
  { key: "lavanderia", name: "Lavanderia", icon: "Activity", category: "services" },
  { key: "seguranca-24h", name: "Seguranca 24h", icon: "ShieldCheck", category: "safety" },
  { key: "cozinha-equipada", name: "Cozinha equipada", icon: "Utensils", category: "kitchen" },
  { key: "utensilios-cozinha", name: "Utensilios de cozinha", icon: "Utensils", category: "kitchen" },
  { key: "chaleira-eletrica", name: "Chaleira eletrica", icon: "Coffee", category: "kitchen" },
  { key: "geladeira", name: "Geladeira", icon: "Refrigerator", category: "kitchen" },
  { key: "micro-ondas", name: "Micro-ondas", icon: "Microwave", category: "kitchen" },
  { key: "espresso", name: "Maquina de espresso", icon: "Coffee", category: "kitchen" },
  { key: "banheiro-privativo", name: "Banheiro privativo", icon: "Bath", category: "bathroom" },
  { key: "chuveiro", name: "Chuveiro", icon: "ShowerHead", category: "bathroom" },
  { key: "secador", name: "Secador de cabelo", icon: "Wind", category: "bathroom" },
  { key: "escrivaninha", name: "Escrivaninha", icon: "LampDesk", category: "bedroom" },
  { key: "tomadas", name: "Tomadas", icon: "Plug", category: "bedroom" },
  { key: "luz-leitura", name: "Luz de leitura", icon: "LampDesk", category: "bedroom" },
  { key: "guarda-roupas", name: "Guarda-roupas", icon: "DoorClosed", category: "bedroom" },
  { key: "cofre", name: "Cofre", icon: "Key", category: "safety" },
  { key: "varanda", name: "Varanda", icon: "Home", category: "outdoor" },
  { key: "terraco", name: "Terraco", icon: "Home", category: "outdoor" },
  { key: "churrasqueira", name: "Churrasqueira", icon: "Flame", category: "outdoor" },
  { key: "academia", name: "Academia", icon: "Dumbbell", category: "services" },
  { key: "biblioteca", name: "Biblioteca", icon: "BookOpen", category: "services" },
  { key: "bicicletas", name: "Aluguel de bicicletas", icon: "Bike", category: "services" },
  { key: "carros", name: "Aluguel de carros", icon: "ParkingCircle", category: "services" },
  { key: "fumantes", name: "Espaco para fumantes", icon: "Flame", category: "other" },
  { key: "limpeza", name: "Servico de limpeza", icon: "Sparkles", category: "services" },
  { key: "escadas", name: "Escadas", icon: "Activity", category: "accessibility" },
  { key: "acessibilidade", name: "Acessibilidade", icon: "Accessibility", category: "accessibility" },
] as const;

const tabs: Array<{ id: DirectTab; label: string; icon: IconComponent }> = [
  { id: "overview", label: "Visao Geral", icon: Rocket },
  { id: "link", label: "Link e Integracao", icon: LinkIcon },
  { id: "appearance", label: "Aparencia", icon: Palette },
  { id: "content", label: "Conteudo", icon: FileText },
  { id: "rooms", label: "Quartos no Motor", icon: Bed },
  { id: "amenities", label: "Servicos e Comodidades", icon: Sparkles },
  { id: "gallery", label: "Galeria", icon: ImageIcon },
  { id: "sales", label: "Vendas e Regras", icon: Package },
  { id: "taxes", label: "Taxas", icon: Receipt },
  { id: "payments", label: "Pagamentos", icon: Wallet },
  { id: "policies", label: "Politicas e Termos", icon: Shield },
  { id: "trust", label: "Selos e Confianca", icon: Star },
  { id: "languages", label: "Idiomas", icon: Languages },
  { id: "preview", label: "Preview Interno", icon: Eye },
  { id: "publication", label: "Publicacao", icon: Lock },
];

const FieldLabel = ({ label, hint }: { label: string; hint?: string }) => (
  <label className="block">
    <span className="block text-sm font-bold text-text-main">{label}</span>
    {hint && <span className="mt-1 block text-sm text-text-muted">{hint}</span>}
  </label>
);

const TextField = ({
  label,
  value,
  onChange,
  disabled,
  placeholder,
  type = "text",
  hint,
}: {
  label: string;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  type?: string;
  hint?: string;
}) => (
  <div className="space-y-2">
    <FieldLabel label={label} hint={hint} />
    <input
      type={type}
      value={value || ""}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium text-text-main transition focus:border-text-vibrant disabled:cursor-not-allowed disabled:opacity-60"
    />
  </div>
);

const NumberField = ({
  label,
  value,
  onChange,
  disabled,
  min,
  max,
  hint,
}: {
  label: string;
  value?: number;
  onChange: (value: number | undefined) => void;
  disabled?: boolean;
  min?: number;
  max?: number;
  hint?: string;
}) => (
  <div className="space-y-2">
    <FieldLabel label={label} hint={hint} />
    <input
      type="number"
      value={value ?? ""}
      min={min}
      max={max}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))}
      className="w-full rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium text-text-main transition focus:border-text-vibrant disabled:cursor-not-allowed disabled:opacity-60"
    />
  </div>
);

const TextAreaField = ({
  label,
  value,
  onChange,
  disabled,
  placeholder,
  rows = 4,
  hint,
}: {
  label: string;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  rows?: number;
  hint?: string;
}) => (
  <div className="space-y-2">
    <FieldLabel label={label} hint={hint} />
    <textarea
      value={value || ""}
      rows={rows}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium leading-relaxed text-text-main transition focus:border-text-vibrant disabled:cursor-not-allowed disabled:opacity-60"
    />
  </div>
);

const SelectField = ({
  label,
  value,
  onChange,
  options,
  disabled,
  hint,
}: {
  label: string;
  value?: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
  hint?: string;
}) => (
  <div className="space-y-2">
    <FieldLabel label={label} hint={hint} />
    <select
      value={value || ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold text-text-main transition focus:border-text-vibrant disabled:cursor-not-allowed disabled:opacity-60"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  </div>
);

const ToggleField = ({
  label,
  checked,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  checked?: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) => (
  <button
    type="button"
    disabled={disabled}
    role="switch"
    aria-checked={Boolean(checked)}
    onClick={() => onChange(!checked)}
    className="flex w-full items-center justify-between gap-4 rounded-lg border border-border-subtle bg-white px-4 py-3 text-left transition hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-60"
  >
    <span>
      <span className="block text-sm font-bold text-text-main">{label}</span>
      {hint && <span className="mt-1 block text-sm text-text-muted">{hint}</span>}
    </span>
    <span
      className={cx(
        "relative h-6 w-11 shrink-0 rounded-full transition",
        checked ? "bg-text-vibrant" : "bg-gray-300",
      )}
    >
      <span
        className={cx(
          "absolute top-1 h-4 w-4 rounded-full bg-white shadow-sm transition",
          checked ? "left-6" : "left-1",
        )}
      />
    </span>
  </button>
);

const ColorField = ({
  label,
  value,
  onChange,
  disabled,
  fallback,
}: {
  label: string;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  fallback: string;
}) => (
  <div className="space-y-2">
    <FieldLabel label={label} />
    <div className="flex items-center gap-3 rounded-lg border border-border-subtle bg-white px-3 py-2.5">
      <input
        type="color"
        value={value || fallback}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 w-12 cursor-pointer rounded border border-border-subtle bg-white disabled:cursor-not-allowed"
      />
      <input
        type="text"
        value={value || ""}
        disabled={disabled}
        placeholder={fallback}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-sm font-mono font-bold text-text-main placeholder:text-text-muted focus:outline-none disabled:opacity-60"
      />
    </div>
  </div>
);

const SaveBar = ({
  section,
  dirty,
  saving,
  disabled,
  onSave,
}: {
  section: string;
  dirty: boolean;
  saving?: boolean;
  disabled?: boolean;
  onSave: () => void;
}) => (
  <div className="sticky bottom-0 z-20 -mx-5 mt-6 border-t border-border-subtle bg-white/95 px-5 py-3 shadow-[0_-10px_24px_rgba(15,23,42,0.06)] backdrop-blur">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm font-medium text-text-muted">
        {dirty ? "Ha alteracoes locais nesta aba." : "Tudo salvo para esta propriedade."}
      </p>
      <button
        type="button"
        disabled={disabled || saving || !dirty}
        onClick={onSave}
        className="inline-flex items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white transition hover:bg-text-vibrant disabled:cursor-not-allowed disabled:bg-surface-hover disabled:text-text-muted"
      >
        <Save size={16} />
        {saving ? "Salvando..." : `Salvar ${section}`}
      </button>
    </div>
  </div>
);

const PlanGate = ({
  allowed,
  children,
  minimum,
}: {
  allowed: boolean;
  children: React.ReactNode;
  minimum: string;
}) => (
  <div className={cx("rounded-lg border p-4", allowed ? "border-border-subtle/70 bg-surface-muted/20" : "border-amber-200 bg-amber-50")}>
    {!allowed && (
      <div className="mb-3 flex flex-col gap-3 text-amber-900 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
        <Lock size={18} className="mt-0.5" />
        <div>
          <p className="text-sm font-bold">Seu plano nao inclui esta integracao.</p>
          <p className="text-sm">Disponivel a partir do plano {minimum}. Solicite upgrade ou fale com suporte.</p>
        </div>
        </div>
        <button
          type="button"
          disabled
          className="inline-flex w-fit items-center justify-center rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-black text-amber-900 disabled:cursor-not-allowed disabled:opacity-80"
        >
          Solicitar upgrade
        </button>
      </div>
    )}
    <div className={cx(!allowed && "pointer-events-none opacity-55")}>{children}</div>
  </div>
);

const TemplateRegistryPanel = ({
  selectedTemplate,
  disabled,
  onSelect,
}: {
  selectedTemplate: string;
  disabled?: boolean;
  onSelect?: (templateId: DirectTemplateId) => void;
}) => (
  <div className="grid gap-3 lg:grid-cols-3">
    {directTemplateRegistry.map((template) => {
      const available = template.status === "available";
      const selected = selectedTemplate === template.id;
      return (
        <button
          key={template.id}
          type="button"
          disabled={disabled || !available}
          onClick={() => available && onSelect?.(template.id)}
          className={cx(
            "min-h-[126px] rounded-lg border p-4 text-left transition",
            selected
              ? "border-text-main bg-text-main text-white"
              : "border-border-subtle bg-white text-text-main hover:bg-surface-muted",
            !available && "cursor-not-allowed opacity-65 hover:bg-white",
          )}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-base font-black">{template.name}</p>
              <p className={cx("mt-1 text-sm font-medium", selected ? "text-white/75" : "text-text-muted")}>
                {template.description}
              </p>
            </div>
            <span
              className={cx(
                "rounded-full px-2.5 py-1 text-xs font-black uppercase",
                selected
                  ? "bg-white/15 text-white"
                  : available
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-surface-muted text-text-muted",
              )}
            >
              {available ? (selected ? "Selecionado" : "Disponivel") : "Em breve"}
            </span>
          </div>
          {!available && (
            <p className="mt-3 inline-flex items-center gap-2 text-sm font-bold text-text-muted">
              <Lock size={14} />
              Nao selecionavel nesta etapa.
            </p>
          )}
        </button>
      );
    })}
  </div>
);

const SectionShell = ({
  title,
  description,
  icon: Icon,
  children,
}: {
  title: string;
  description: string;
  icon: IconComponent;
  children: React.ReactNode;
}) => (
  <section className="rounded-lg border border-border-subtle bg-white">
    <div className="flex items-start gap-3 border-b border-border-subtle px-5 py-4">
      <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface-muted text-text-vibrant">
        <Icon size={20} />
      </span>
      <div>
        <h3 className="text-lg font-black text-text-main">{title}</h3>
        <p className="mt-1 text-sm font-medium text-text-muted">{description}</p>
      </div>
    </div>
    <div className="p-5">{children}</div>
  </section>
);

const StringListEditor = ({
  values,
  onChange,
  disabled,
  placeholder,
}: {
  values?: string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
  placeholder: string;
}) => {
  const [draft, setDraft] = useState("");
  const list = values || [];
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <input
          value={draft}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium"
        />
        <button
          type="button"
          disabled={disabled || !draft.trim()}
          onClick={() => {
            onChange([...list, draft.trim()]);
            setDraft("");
          }}
          className="inline-flex items-center gap-2 rounded-lg bg-text-main px-3 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:bg-surface-hover disabled:text-text-muted"
        >
          <Plus size={16} />
          Adicionar
        </button>
      </div>
      <div className="space-y-2">
        {list.length === 0 && <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-text-muted">Nenhum item adicionado.</p>}
        {list.map((item, index) => (
          <div key={`${item}-${index}`} className="flex items-center gap-2 rounded-lg border border-border-subtle bg-white px-3 py-2">
            <span className="min-w-0 flex-1 text-sm font-medium text-text-main">{item}</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(list.filter((_, itemIndex) => itemIndex !== index))}
              className="rounded-lg p-2 text-text-muted hover:bg-red-50 hover:text-state-unpaid disabled:opacity-50"
              aria-label="Remover item"
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

// ── Trust & commercial metadata editors ────────────────────────────────────────

const makeMetaId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;

const BADGE_TYPE_OPTIONS: Array<{ value: BookingEngineBadge["type"]; label: string }> = [
  { value: "direct_best_price", label: "Melhor preco direto" },
  { value: "sustainable", label: "Sustentavel" },
  { value: "accessible", label: "Acessivel" },
  { value: "family_friendly", label: "Familias" },
  { value: "pet_friendly", label: "Pet friendly" },
  { value: "breakfast_included", label: "Cafe incluso" },
  { value: "parking_available", label: "Estacionamento" },
  { value: "lgbtq_friendly", label: "LGBTQ+ friendly" },
  { value: "quality_badge", label: "Qualidade" },
  { value: "custom", label: "Personalizado" },
];

const PAYMENT_METHOD_OPTIONS: Array<{ value: BookingEnginePaymentMethod["method"]; label: string }> = [
  { value: "pix", label: "Pix" },
  { value: "visa", label: "Visa" },
  { value: "mastercard", label: "Mastercard" },
  { value: "amex", label: "American Express" },
  { value: "elo", label: "Elo" },
  { value: "maestro", label: "Maestro" },
  { value: "credit_card", label: "Cartao de credito" },
  { value: "debit_card", label: "Cartao de debito" },
  { value: "cash", label: "Dinheiro" },
  { value: "bank_transfer", label: "Transferencia bancaria" },
  { value: "onsite_payment", label: "Pagamento na propriedade" },
  { value: "custom", label: "Outro" },
];

const HOUSE_RULE_OPTIONS: Array<{ value: BookingEngineHouseRule["ruleKey"]; label: string }> = [
  { value: "check_in_time", label: "Check-in" },
  { value: "check_out_time", label: "Check-out" },
  { value: "cancellation_policy", label: "Cancelamento" },
  { value: "prepayment_policy", label: "Pre-pagamento" },
  { value: "children_policy", label: "Criancas" },
  { value: "extra_beds_policy", label: "Camas extras" },
  { value: "age_restriction", label: "Idade minima" },
  { value: "pets_policy", label: "Pets" },
  { value: "groups_policy", label: "Grupos" },
  { value: "payment_policy", label: "Pagamento" },
  { value: "smoking_policy", label: "Fumantes" },
  { value: "quiet_hours", label: "Horario de silencio" },
  { value: "parties_policy", label: "Festas e eventos" },
  { value: "custom", label: "Personalizada" },
];

const SectionSaveButton = ({
  label,
  dirty,
  saving,
  disabled,
  onSave,
}: {
  label: string;
  dirty: boolean;
  saving: boolean;
  disabled?: boolean;
  onSave: () => void;
}) => (
  <div className="mt-4 flex flex-col gap-2 border-t border-border-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
    <p className="text-sm font-medium text-text-muted">{dirty ? "Ha alteracoes nesta secao." : "Tudo salvo para esta propriedade."}</p>
    <button
      type="button"
      disabled={disabled || saving || !dirty}
      onClick={onSave}
      className="inline-flex items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white transition hover:bg-text-vibrant disabled:cursor-not-allowed disabled:bg-surface-hover disabled:text-text-muted"
    >
      <Save size={16} />
      {saving ? "Salvando..." : `Salvar ${label}`}
    </button>
  </div>
);

const BadgeSealsEditor = ({
  seals,
  disabled,
  onChange,
}: {
  seals: BookingEngineBadge[];
  disabled?: boolean;
  onChange: (next: BookingEngineBadge[]) => void;
}) => {
  const list = seals || [];
  const update = (index: number, patch: Partial<BookingEngineBadge>) =>
    onChange(list.map((seal, i) => (i === index ? { ...seal, ...patch } : seal)));
  return (
    <div className="space-y-3">
      {list.length === 0 && (
        <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-text-muted">Nenhum selo configurado. Os selos so aparecem quando ativos.</p>
      )}
      {list.map((seal, index) => (
        <div key={seal.id || index} className="grid gap-3 rounded-lg border border-border-subtle bg-white p-3 lg:grid-cols-[190px_1fr_130px_44px] lg:items-center">
          <select
            value={seal.type}
            disabled={disabled}
            onChange={(event) => update(index, { type: event.target.value as BookingEngineBadge["type"] })}
            className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold"
          >
            {BADGE_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <input
            value={seal.label || ""}
            disabled={disabled}
            placeholder="Texto exibido (ex: Melhor preco direto)"
            onChange={(event) => update(index, { label: event.target.value })}
            className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium"
          />
          <ToggleField label="Ativo" checked={seal.enabled} disabled={disabled} onChange={(value) => update(index, { enabled: value })} />
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(list.filter((_, i) => i !== index))}
            className="rounded-lg p-2 text-text-muted hover:bg-red-50 hover:text-state-unpaid disabled:opacity-50"
            aria-label="Remover selo"
          >
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange([...list, { id: makeMetaId("badge"), type: "custom", label: "", enabled: true, sortOrder: list.length }])}
        className="inline-flex items-center gap-2 rounded-lg bg-text-main px-3 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted"
      >
        <Plus size={16} /> Adicionar selo
      </button>
    </div>
  );
};

const PaymentMethodsEditor = ({
  methods,
  disabled,
  onChange,
}: {
  methods: BookingEnginePaymentMethod[];
  disabled?: boolean;
  onChange: (next: BookingEnginePaymentMethod[]) => void;
}) => {
  const list = methods || [];
  const update = (index: number, patch: Partial<BookingEnginePaymentMethod>) =>
    onChange(list.map((method, i) => (i === index ? { ...method, ...patch } : method)));
  return (
    <div className="space-y-3">
      {list.length === 0 && (
        <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-text-muted">Nenhuma forma de pagamento exibida. Sem configuracao, nada e exibido (nao inventamos bandeiras).</p>
      )}
      {list.map((method, index) => (
        <div key={method.id || index} className="space-y-3 rounded-lg border border-border-subtle bg-white p-3">
          <div className="grid gap-3 lg:grid-cols-[220px_1fr_44px] lg:items-center">
            <select
              value={method.method}
              disabled={disabled}
              onChange={(event) => update(index, { method: event.target.value as BookingEnginePaymentMethod["method"] })}
              className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold"
            >
              {PAYMENT_METHOD_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <input
              value={method.label || ""}
              disabled={disabled}
              placeholder="Rotulo exibido (opcional)"
              onChange={(event) => update(index, { label: event.target.value })}
              className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium"
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(list.filter((_, i) => i !== index))}
              className="rounded-lg p-2 text-text-muted hover:bg-red-50 hover:text-state-unpaid disabled:opacity-50"
              aria-label="Remover forma de pagamento"
            >
              <Trash2 size={16} />
            </button>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <ToggleField label="Ativo" checked={method.enabled} disabled={disabled} onChange={(value) => update(index, { enabled: value })} />
            <ToggleField label="Exige pre-autorizacao" checked={method.requiresPreAuthorization} disabled={disabled} onChange={(value) => update(index, { requiresPreAuthorization: value })} hint="Mostra aviso de pre-autorizacao no motor." />
          </div>
          <input
            value={method.notes || ""}
            disabled={disabled}
            placeholder="Observacao curta (opcional)"
            onChange={(event) => update(index, { notes: event.target.value })}
            className="w-full rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium"
          />
        </div>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange([...list, { id: makeMetaId("pay"), method: "pix", enabled: true, sortOrder: list.length }])}
        className="inline-flex items-center gap-2 rounded-lg bg-text-main px-3 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted"
      >
        <Plus size={16} /> Adicionar forma de pagamento
      </button>
    </div>
  );
};

const HouseRulesEditor = ({
  rules,
  disabled,
  onChange,
}: {
  rules: BookingEngineHouseRule[];
  disabled?: boolean;
  onChange: (next: BookingEngineHouseRule[]) => void;
}) => {
  const list = rules || [];
  const update = (index: number, patch: Partial<BookingEngineHouseRule>) =>
    onChange(list.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  const labelFor = (key: BookingEngineHouseRule["ruleKey"]) =>
    HOUSE_RULE_OPTIONS.find((opt) => opt.value === key)?.label || "Regra da casa";
  return (
    <div className="space-y-3">
      {list.length === 0 && (
        <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-text-muted">Nenhuma regra estruturada. Apenas regras ativas aparecem no motor.</p>
      )}
      {list.map((rule, index) => (
        <div key={rule.id || index} className="space-y-3 rounded-lg border border-border-subtle bg-white p-3">
          <div className="grid gap-3 lg:grid-cols-[200px_1fr_130px_44px] lg:items-center">
            <select
              value={rule.ruleKey}
              disabled={disabled}
              onChange={(event) => {
                const nextKey = event.target.value as BookingEngineHouseRule["ruleKey"];
                update(index, { ruleKey: nextKey, title: rule.title?.trim() ? rule.title : labelFor(nextKey) });
              }}
              className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold"
            >
              {HOUSE_RULE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <input
              value={rule.title || ""}
              disabled={disabled}
              placeholder="Titulo (ex: Check-in a partir das 15h)"
              onChange={(event) => update(index, { title: event.target.value })}
              className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium"
            />
            <ToggleField label="Ativo" checked={rule.enabled} disabled={disabled} onChange={(value) => update(index, { enabled: value })} />
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(list.filter((_, i) => i !== index))}
              className="rounded-lg p-2 text-text-muted hover:bg-red-50 hover:text-state-unpaid disabled:opacity-50"
              aria-label="Remover regra"
            >
              <Trash2 size={16} />
            </button>
          </div>
          <textarea
            value={rule.description || ""}
            disabled={disabled}
            rows={2}
            placeholder="Descricao curta exibida ao hospede (opcional)"
            onChange={(event) => update(index, { description: event.target.value })}
            className="w-full rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium"
          />
        </div>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange([...list, { id: makeMetaId("rule"), ruleKey: "custom", title: "", enabled: true, sortOrder: list.length }])}
        className="inline-flex items-center gap-2 rounded-lg bg-text-main px-3 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted"
      >
        <Plus size={16} /> Adicionar regra
      </button>
    </div>
  );
};

export const BookingEngineAdminView = ({
  propertyId,
  propertyName,
  property,
  showToast,
  isReadOnly,
  currentUser,
  roomTypes,
  rooms,
  ensurePropertyReady,
}: {
  propertyId: string;
  propertyName: string;
  property: DirectProperty;
  showToast: (message: string, type?: string) => void;
  lang?: string;
  isReadOnly?: boolean;
  currentUser: DirectUser;
  roomTypes: DirectRoomType[];
  rooms: DirectRoom[];
  ensurePropertyReady?: () => Promise<unknown>;
}) => {
  const [activeTab, setActiveTab] = useState<DirectTab>("overview");
  const [settings, setSettings] = useState<BookingEngineSettings | null>(null);
  const [readiness, setReadiness] = useState<ReadinessReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [dirtySections, setDirtySections] = useState<Set<BookingEngineSectionKey>>(new Set());
  const [amenityQuery, setAmenityQuery] = useState("");
  const [amenityScope, setAmenityScope] = useState<"property" | "room">("property");
  const [amenityCategory, setAmenityCategory] = useState("all");
  const [customAmenity, setCustomAmenity] = useState({
    name: "",
    icon: "Sparkles",
    category: "services",
    scope: "property" as "property" | "room",
  });
  const [galleryDraft, setGalleryDraft] = useState({ section: "property", urls: "" });
  const [taxDraft, setTaxDraft] = useState({
    name: "",
    type: "fixed" as "fixed" | "percentage",
    value: 0,
    frequency: "per_reservation" as "per_reservation" | "per_night" | "per_guest",
  });
  const [packageDraft, setPackageDraft] = useState({ name: "", description: "" });
  const [serviceDraft, setServiceDraft] = useState("");

  const plan = property.planTier || "Starter";
  const isSuperadmin = currentUser.role === "SUPER_ADMIN" || currentUser.role === "SUPER_ADMIN_ROOMIX";
  const isDirty = (section: BookingEngineSectionKey) => dirtySections.has(section);
  const canEdit = !isReadOnly;

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setSettings(null);
    setReadiness(null);
    setDirtySections(new Set());
    try {
      if (ensurePropertyReady) {
        await ensurePropertyReady();
      }
      const [loadedSettings, loadedReadiness] = await Promise.all([
        bookingEngineService.getSettings(propertyId),
        bookingEngineService.getReadiness(propertyId),
      ]);
      setSettings(loadedSettings);
      setReadiness(loadedReadiness);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao carregar configuracao.";
      setLoadError(message);
      showToast("Nao foi possivel carregar o Roomix Direct desta propriedade.", "error");
    } finally {
      setLoading(false);
    }
  }, [propertyId, showToast, ensurePropertyReady]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const refreshReadiness = useCallback(async () => {
    try {
      setReadiness(await bookingEngineService.getReadiness(propertyId));
    } catch {
      setReadiness(null);
    }
  }, [propertyId]);

  const markDirty = (section: BookingEngineSectionKey) => {
    setDirtySections((previous) => {
      const next = new Set(previous);
      next.add(section);
      return next;
    });
  };

  const clearDirty = (section: BookingEngineSectionKey) => {
    setDirtySections((previous) => {
      const next = new Set(previous);
      next.delete(section);
      return next;
    });
  };

  const updateObjectSection = <K extends ObjectSectionKey>(
    section: K,
    field: string,
    value: unknown,
  ) => {
    setSettings((previous) => {
      if (!previous) return previous;
      return {
        ...previous,
        [section]: {
          ...(previous[section] as Record<string, unknown>),
          [field]: value,
        },
      };
    });
    markDirty(section);
  };

  const replaceSection = <K extends BookingEngineSectionKey>(section: K, value: BookingEngineSettings[K]) => {
    setSettings((previous) => (previous ? { ...previous, [section]: value } : previous));
    markDirty(section);
  };

  const saveSection = async <K extends BookingEngineSectionKey>(section: K, value: BookingEngineSettings[K]) => {
    if (!settings || isReadOnly) return;
    setSavingSection(section);
    try {
      const saved = await bookingEngineService.updateSection(propertyId, section, value as any);
      setSettings(saved);
      clearDirty(section);
      await refreshReadiness();
      showToast("Configuracao do Roomix Direct salva.", "success");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao salvar.";
      showToast(message.includes("403") ? "Acesso negado para salvar esta propriedade." : "Falha ao salvar configuracao.", "error");
    } finally {
      setSavingSection(null);
    }
  };

  const settingsReadyForActiveProperty = !settings || settings.propertyId === propertyId;
  const contentName = settingsReadyForActiveProperty
    ? settings?.content?.commercialName || propertyName
    : propertyName;
  const suggestedSlug = slugify(settings?.linkIntegration?.slug || contentName);
  const publicLink = `https://roomixdirect.com.br/${settings?.linkIntegration?.slug || suggestedSlug}`;
  const selectedTemplateId = resolveTemplateId(settings?.appearance?.selectedTemplate);
  const internalPreviewPath = getInternalPreviewPath(propertyId, selectedTemplateId);
  const readinessScore = readiness && readiness.total > 0 ? Math.round((readiness.passed / readiness.total) * 100) : 0;

  const linkedRoomsByType = useMemo(() => {
    const map = new Map<string, DirectRoom[]>();
    rooms.forEach((room) => {
      const typeId = room.typeId || room.roomTypeId;
      if (!typeId) return;
      map.set(typeId, [...(map.get(typeId) || []), room]);
    });
    return map;
  }, [rooms]);

  const activeRoomAmenities = useMemo(
    () => (settings?.amenities || []).filter((amenity) => amenity.scope === "room" && amenity.enabled),
    [settings?.amenities],
  );

  const filteredAmenityPresets = useMemo(
    () =>
      amenityPresets.filter((preset) => {
        const matchesQuery = preset.name.toLowerCase().includes(amenityQuery.toLowerCase());
        const matchesCategory = amenityCategory === "all" || preset.category === amenityCategory;
        return matchesQuery && matchesCategory;
      }),
    [amenityCategory, amenityQuery],
  );

  if (loading || !settingsReadyForActiveProperty) {
    return (
      <div className="flex min-h-[420px] items-center justify-center rounded-lg border border-border-subtle bg-white">
        <div className="flex items-center gap-3 text-sm font-bold text-text-muted">
          <RefreshSpinner />
          Carregando configuracao property-scoped do Roomix Direct...
        </div>
      </div>
    );
  }

  if (!settings || loadError) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6">
        <div className="flex items-start gap-3 text-red-900">
          <ShieldAlert size={22} />
          <div>
            <h2 className="text-lg font-black">Roomix Direct indisponivel para esta propriedade</h2>
            <p className="mt-2 text-sm font-medium">
              A resposta 401/403 nao recebe fallback local. Corrija o acesso e recarregue para evitar vazamento entre propriedades.
            </p>
            <p className="mt-2 text-sm font-mono">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadData()}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-red-900 px-4 py-2 text-sm font-bold text-white"
            >
              <Rocket size={16} />
              Recarregar
            </button>
          </div>
        </div>
      </div>
    );
  }

  const getRoomDisplay = (roomType: DirectRoomType, index: number): BookingEngineRoomDisplay => {
    const existing = settings.roomsDisplay.find((item) => item.roomTypeId === roomType.id);
    const capacity = roomType.maxOccupancy || roomType.maxCapacity || roomType.totalCapacity || roomType.capacidadeMaxima || roomType.defaultOccupancy;
    return {
      roomTypeId: roomType.id,
      publicName: existing?.publicName || "",
      publicDescription: existing?.publicDescription || "",
      displayOrder: existing?.displayOrder ?? index + 1,
      enabled: existing?.enabled ?? false,
      photos: existing?.photos || [],
      amenityIds: existing?.amenityIds || [],
      displayCapacity: existing?.displayCapacity || (capacity ? `${capacity} hospede(s)` : ""),
      specificRules: existing?.specificRules || "",
      featured: existing?.featured || false,
    };
  };

  const upsertRoomDisplay = (roomType: DirectRoomType, patch: Partial<BookingEngineRoomDisplay>) => {
    const current = settings.roomsDisplay;
    const existing = current.find((item) => item.roomTypeId === roomType.id);
    const nextItem: BookingEngineRoomDisplay = {
      ...(existing || {
        roomTypeId: roomType.id,
        publicName: "",
        publicDescription: "",
        displayOrder: current.length + 1,
        enabled: false,
        photos: [],
        amenityIds: [],
      }),
      ...patch,
      roomTypeId: roomType.id,
    };
    replaceSection(
      "roomsDisplay",
      existing ? current.map((item) => (item.roomTypeId === roomType.id ? nextItem : item)) : [...current, nextItem],
    );
  };

  const toggleAmenityPreset = (preset: (typeof amenityPresets)[number], scope: "property" | "room") => {
    const id = `${scope}-${preset.key}`;
    const current = settings.amenities;
    const existing = current.find((amenity) => amenity.id === id);
    const next = existing
      ? current.map((amenity) => (amenity.id === id ? { ...amenity, enabled: !amenity.enabled } : amenity))
      : [
          ...current,
          {
            id,
            name: preset.name,
            icon: preset.icon,
            category: preset.category,
            enabled: true,
            custom: false,
            scope,
          } as BookingEngineAmenity,
        ];
    replaceSection("amenities", next);
  };

  const addCustomAmenity = () => {
    if (!customAmenity.name.trim()) return;
    replaceSection("amenities", [
      ...settings.amenities,
      {
        id: `custom-${customAmenity.scope}-${slugify(customAmenity.name)}-${Date.now()}`,
        name: customAmenity.name.trim(),
        icon: customAmenity.icon,
        category: customAmenity.category,
        enabled: true,
        custom: true,
        scope: customAmenity.scope,
      },
    ]);
    setCustomAmenity({ name: "", icon: "Sparkles", category: "services", scope: "property" });
  };

  const addGalleryImages = () => {
    const urls = splitLines(galleryDraft.urls);
    if (!urls.length) return;
    const sectionCount = settings.gallery.filter((image) => image.section === galleryDraft.section).length;
    const additions: BookingEngineGalleryImage[] = urls.map((url, index) => ({
      id: `gallery-${galleryDraft.section}-${Date.now()}-${index}`,
      url,
      caption: "",
      altText: "",
      section: galleryDraft.section,
      order: sectionCount + index + 1,
      isCover: settings.gallery.length === 0 && index === 0,
    }));
    replaceSection("gallery", [...settings.gallery, ...additions]);
    setGalleryDraft({ ...galleryDraft, urls: "" });
  };

  const addTax = () => {
    if (!taxDraft.name.trim()) return;
    replaceSection("taxes", [
      ...settings.taxes,
      {
        id: `tax-${slugify(taxDraft.name)}-${Date.now()}`,
        name: taxDraft.name.trim(),
        type: taxDraft.type,
        value: taxDraft.value,
        frequency: taxDraft.frequency,
        enabled: true,
        visibleToGuest: true,
        includedInTotal: true,
        publicDescription: "",
      },
    ]);
    setTaxDraft({ name: "", type: "fixed", value: 0, frequency: "per_reservation" });
  };

  const addPackage = () => {
    if (!packageDraft.name.trim()) return;
    const packages = settings.salesRules.packages || [];
    replaceSection("salesRules", {
      ...settings.salesRules,
      packages: [
        ...packages,
        {
          id: `package-${slugify(packageDraft.name)}-${Date.now()}`,
          name: packageDraft.name.trim(),
          description: packageDraft.description.trim(),
          includedItems: [],
          active: true,
        },
      ],
    });
    setPackageDraft({ name: "", description: "" });
  };

  return (
    <div
      data-testid="roomix-direct-scroll"
      tabIndex={0}
      aria-label="Conteudo rolavel do Roomix Direct"
      className="h-full min-h-0 overflow-y-auto bg-surface-muted/5 p-4 pb-24 outline-none custom-scrollbar lg:p-5"
    >
      <div className="mx-auto max-w-[1500px] space-y-5">
      <div className="rounded-lg border border-border-subtle bg-white">
        <div className="flex flex-col gap-4 px-5 py-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-text-main text-white">
              <Rocket size={22} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-2xl font-black tracking-tight text-text-main">Roomix Direct</h2>
                <span className="rounded-full bg-emerald-50 px-3 py-1 text-sm font-bold text-emerald-700">Canal direto nativo</span>
              </div>
              <p className="mt-1 text-sm font-medium text-text-muted">
                Configuracao administrativa do motor proprio da Roomix para <strong>{propertyName}</strong>.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <StatusPill icon={Lock} label={statusLabels[settings.publicationStatus]} tone="neutral" />
            <StatusPill icon={CheckCircle2} label={`${readinessScore}% pronto`} tone={readinessScore >= 70 ? "good" : "warn"} />
            <StatusPill icon={ShieldCheck} label={`Plano ${plan}`} tone="neutral" />
          </div>
        </div>
        <div className="border-t border-border-subtle bg-amber-50 px-5 py-3 text-sm font-medium text-amber-900">
          <div className="flex items-start gap-2">
            <Info size={18} className="mt-0.5" />
            <p>
              Publicacao publica, checkout real, disponibilidade real e gateway integrado continuam bloqueados nesta etapa.
              Esta area salva apenas configuracoes por propriedade.
            </p>
          </div>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[260px_minmax(0,1fr)]">
        <nav className="rounded-lg border border-border-subtle bg-white p-2 xl:sticky xl:top-4 xl:self-start">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                type="button"
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={cx(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-bold transition",
                  active ? "bg-text-main text-white" : "text-text-muted hover:bg-surface-muted hover:text-text-main",
                )}
              >
                <Icon size={18} />
                <span className="min-w-0 flex-1">{tab.label}</span>
                {active && <ChevronMarker />}
              </button>
            );
          })}
        </nav>

        <div className="space-y-5">
          {activeTab === "overview" && (
            <SectionShell
              title="Visao Geral"
              description="Status, prontidao, link reservado e proximos passos sem abrir publicacao real."
              icon={Rocket}
            >
              <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
                <div className="space-y-4">
                  <div className="rounded-lg border border-border-subtle bg-surface-muted/40 p-4">
                    <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                      <div>
                        <p className="text-sm font-bold text-text-muted">Status atual</p>
                        <h4 className="mt-1 text-2xl font-black text-text-main">{statusLabels[settings.publicationStatus]}</h4>
                      </div>
                      <div className="text-left md:text-right">
                        <p className="text-sm font-bold text-text-muted">Link futuro reservado</p>
                        <p className="mt-1 break-all text-base font-black text-text-main">{publicLink}</p>
                      </div>
                    </div>
                  </div>
                  <div>
                    <h4 className="text-base font-black text-text-main">Readiness checklist</h4>
                    <div className="mt-3 divide-y divide-border-subtle rounded-lg border border-border-subtle">
                      {(readiness?.items || []).map((item) => (
                        <div key={item.id} className="flex items-center gap-3 bg-white px-4 py-3">
                          {item.passed ? (
                            <CheckCircle2 size={18} className="text-emerald-600" />
                          ) : item.required ? (
                            <AlertCircle size={18} className="text-amber-600" />
                          ) : (
                            <Clock size={18} className="text-text-muted" />
                          )}
                          <span className="min-w-0 flex-1 text-sm font-bold text-text-main">{item.label}</span>
                          <span className={cx("rounded-full px-2 py-1 text-sm font-bold", item.required ? "bg-amber-50 text-amber-800" : "bg-surface-muted text-text-muted")}>
                            {item.required ? "Obrigatorio" : "Opcional"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="space-y-4">
                  <div className="rounded-lg border border-border-subtle bg-white p-4">
                    <h4 className="text-base font-black text-text-main">Template real Motor 1 classico</h4>
                    <p className="mt-1 text-sm font-medium text-text-muted">
                      Campos que alimentarao o template oficial existente na pasta do projeto.
                    </p>
                    <div className="mt-3 space-y-2">
                      {templateFindings.map((item) => (
                        <div key={item} className="flex items-center gap-2 text-sm font-medium text-text-muted">
                          <CheckCircle2 size={16} className="text-emerald-600" />
                          {item}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
                    <h4 className="text-base font-black text-amber-900">Proximos passos</h4>
                    <ol className="mt-3 space-y-2 text-sm font-medium text-amber-900">
                      <li>1. Completar conteudo, politicas e pagamento manual.</li>
                      <li>2. Vincular tipos de quarto reais ao motor.</li>
                      <li>3. Revisar preview interno.</li>
                      <li>4. Aguardar liberacao do motor publico.</li>
                    </ol>
                  </div>
                </div>
              </div>
            </SectionShell>
          )}

          {activeTab === "link" && (
            <SectionShell
              title="Link e Integracao"
              description="Contrato administrativo para link, widget, GTM e pixels futuros, sem script real ativo."
              icon={LinkIcon}
            >
              <div className="space-y-5">
                <div className="grid gap-4 lg:grid-cols-2">
                  <TextField
                    label="Slug do link direto"
                    value={settings.linkIntegration.slug || ""}
                    placeholder={suggestedSlug}
                    disabled={!canEdit}
                    onChange={(value) => updateObjectSection("linkIntegration", "slug", slugify(value))}
                    hint="Padrao conceitual: roomixdirect.com.br/nome-da-propriedade."
                  />
                  <div className="rounded-lg border border-border-subtle bg-surface-muted/40 p-4">
                    <p className="text-sm font-bold text-text-muted">Preview futuro reservado</p>
                    <p className="mt-2 break-all text-base font-black text-text-main">{publicLink}</p>
                    <button
                      type="button"
                      disabled={!canEdit}
                      onClick={() => updateObjectSection("linkIntegration", "slug", suggestedSlug)}
                      className="mt-3 inline-flex items-center gap-2 rounded-lg border border-border-subtle bg-white px-3 py-2 text-sm font-bold text-text-main hover:bg-surface-muted disabled:opacity-50"
                    >
                      <Copy size={16} />
                      Usar sugestao
                    </button>
                  </div>
                </div>

                <PlanGate allowed={planAllows(plan, "Starter")} minimum="Starter">
                  <div className="grid gap-4 lg:grid-cols-2">
                    <ToggleField
                      label="Buscador incorporavel futuro"
                      checked={settings.linkIntegration.widgetEnabled}
                      disabled={!canEdit}
                      onChange={(value) => updateObjectSection("linkIntegration", "widgetEnabled", value)}
                      hint="Disponivel em todos os planos como preparacao de contrato; script final ainda bloqueado."
                    />
                    <TextField
                      label="Texto do botao do widget"
                      value={settings.linkIntegration.widgetButtonText || ""}
                      placeholder="Reservar agora"
                      disabled={!canEdit}
                      onChange={(value) => updateObjectSection("linkIntegration", "widgetButtonText", value)}
                    />
                  </div>
                  <pre className="mt-4 overflow-auto rounded-lg bg-text-main p-4 text-sm font-medium text-white">
{`<!-- Contrato futuro, ainda nao publico -->
<script src="https://roomixdirect.com.br/embed.js" data-roomix-property="${propertyId}"></script>`}
                  </pre>
                </PlanGate>

                <div className="grid gap-4 lg:grid-cols-2">
                  <PlanGate allowed={planAllows(plan, "Growth")} minimum="Growth">
                    <ToggleField
                      label="Google Tag Manager"
                      checked={settings.linkIntegration.gtmEnabled}
                      disabled={!canEdit || !planAllows(plan, "Growth")}
                      onChange={(value) => updateObjectSection("linkIntegration", "gtmEnabled", value)}
                      hint="Ativacao conforme plano. Nenhuma tag e injetada nesta etapa."
                    />
                    <div className="mt-3">
                      <TextField
                        label="GTM ID"
                        value={settings.linkIntegration.gtmId || ""}
                        placeholder="GTM-XXXXXXX"
                        disabled={!canEdit || !planAllows(plan, "Growth")}
                        onChange={(value) => updateObjectSection("linkIntegration", "gtmId", value)}
                      />
                    </div>
                  </PlanGate>
                  <PlanGate allowed={planAllows(plan, "Growth")} minimum="Growth">
                    <div className="grid gap-4">
                      <TextField
                        label="Google Analytics futuro"
                        value={settings.linkIntegration.analyticsId || ""}
                        disabled={!canEdit || !planAllows(plan, "Growth")}
                        onChange={(value) => updateObjectSection("linkIntegration", "analyticsId", value)}
                      />
                      <TextField
                        label="Meta Pixel futuro"
                        value={settings.linkIntegration.metaPixelId || ""}
                        disabled={!canEdit || !planAllows(plan, "Growth")}
                        onChange={(value) => updateObjectSection("linkIntegration", "metaPixelId", value)}
                      />
                      <TextField
                        label="Google Ads futuro"
                        value={settings.linkIntegration.googleAdsId || ""}
                        disabled={!canEdit || !planAllows(plan, "Growth")}
                        onChange={(value) => updateObjectSection("linkIntegration", "googleAdsId", value)}
                      />
                    </div>
                  </PlanGate>
                </div>
                <SaveBar section="Link e Integracao" dirty={isDirty("linkIntegration")} saving={savingSection === "linkIntegration"} disabled={!canEdit} onSave={() => void saveSection("linkIntegration", settings.linkIntegration)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "appearance" && (
            <SectionShell
              title="Aparencia"
              description="Paleta flexivel, logos e selecao do template real usado pelo preview interno."
              icon={Palette}
            >
              <div className="space-y-5">
                <div className="grid gap-4 lg:grid-cols-2">
                  <TextField label="Logo da propriedade" value={settings.appearance.logoUrl || ""} placeholder="URL temporaria ou asset futuro" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "logoUrl", value)} />
                  <TextField label="Favicon futuro" value={settings.appearance.faviconUrl || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "faviconUrl", value)} />
                  <SelectField
                    label="Template visual"
                    value={settings.appearance.selectedTemplate || "motor-1-classico"}
                    disabled={!canEdit}
                    onChange={(value) => updateObjectSection("appearance", "selectedTemplate", value)}
                    options={availableTemplateOptions}
                    hint="Somente templates existentes podem ser selecionados."
                  />
                  <SelectField
                    label="Fonte / tipografia"
                    value={settings.appearance.fontFamily || "roomix-default"}
                    disabled={!canEdit}
                    onChange={(value) => updateObjectSection("appearance", "fontFamily", value)}
                    options={[
                      { value: "roomix-default", label: "Padrao Roomix" },
                      { value: "montserrat-playfair", label: "Montserrat + Playfair" },
                      { value: "serif-boutique", label: "Boutique serifada" },
                    ]}
                  />
                </div>
                <TemplateRegistryPanel
                  selectedTemplate={selectedTemplateId}
                  disabled={!canEdit}
                  onSelect={(templateId) => updateObjectSection("appearance", "selectedTemplate", templateId)}
                />
                <div className="rounded-lg border border-border-subtle bg-surface-muted/40 p-4">
                  <div className="mb-3 flex items-center gap-2 text-sm font-bold text-text-main">
                    <UploadCloud size={18} />
                    Upload de imagens
                  </div>
                  <p className="text-sm font-medium text-text-muted">
                    A UI ja reserva logo e favicon, mas storage/upload definitivo deve ser conectado no backend antes de aceitar arquivos reais.
                  </p>
                </div>
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  <ColorField label="Cor principal" value={settings.appearance.primaryColor} fallback="#1B3022" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "primaryColor", value)} />
                  <ColorField label="Cor secundaria" value={settings.appearance.secondaryColor} fallback="#D9B382" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "secondaryColor", value)} />
                  <ColorField label="Cor de destaque" value={settings.appearance.accentColor} fallback="#B7791F" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "accentColor", value)} />
                  <ColorField label="Fundo" value={settings.appearance.backgroundColor} fallback="#F8FAF7" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "backgroundColor", value)} />
                  <ColorField label="Botoes" value={settings.appearance.buttonColor} fallback="#1B3022" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "buttonColor", value)} />
                  <ColorField label="Textos" value={settings.appearance.textColor} fallback="#1F2937" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "textColor", value)} />
                  <ColorField label="Calendario" value={settings.appearance.calendarColor} fallback="#D9B382" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "calendarColor", value)} />
                  <ColorField label="Cards / areas" value={settings.appearance.cardColor} fallback="#FFFFFF" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "cardColor", value)} />
                  <ColorField label="Rodape" value={settings.appearance.footerColor} fallback="#1B3022" disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "footerColor", value)} />
                </div>
                <div className="grid gap-4 lg:grid-cols-3">
                  <ToggleField label="Modo escuro futuro" checked={settings.appearance.darkMode} disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "darkMode", value)} />
                  <SelectField
                    label="Estilo de borda"
                    value={settings.appearance.borderStyle || "rounded"}
                    disabled={!canEdit}
                    onChange={(value) => updateObjectSection("appearance", "borderStyle", value)}
                    options={[
                      { value: "rounded", label: "Levemente arredondado" },
                      { value: "sharp", label: "Reto" },
                      { value: "pill", label: "Pill em botoes" },
                    ]}
                  />
                  <NumberField label="Raio de borda" value={settings.appearance.borderRadius} min={0} max={32} disabled={!canEdit} onChange={(value) => updateObjectSection("appearance", "borderRadius", value)} />
                </div>
                <AppearancePreview settings={settings} propertyName={contentName} />
                <SaveBar section="Aparencia" dirty={isDirty("appearance")} saving={savingSection === "appearance"} disabled={!canEdit} onSave={() => void saveSection("appearance", settings.appearance)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "content" && (
            <SectionShell
              title="Conteudo"
              description="Textos comerciais e contatos exibidos ao hospede no motor."
              icon={FileText}
            >
              <div className="space-y-5">
                <div className="grid gap-4 lg:grid-cols-2">
                  <TextField label="Nome comercial" value={settings.content.commercialName || ""} placeholder={propertyName} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "commercialName", value)} />
                  <TextField label="Slogan" value={settings.content.slogan || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "slogan", value)} />
                  <TextAreaField label="Descricao curta" value={settings.content.shortDescription || ""} rows={3} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "shortDescription", value)} />
                  <TextAreaField label="Mensagem de boas-vindas" value={settings.content.welcomeMessage || ""} rows={3} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "welcomeMessage", value)} />
                  <TextAreaField label="Descricao completa" value={settings.content.fullDescription || ""} rows={6} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "fullDescription", value)} />
                  <TextAreaField label="Instrucoes gerais para hospedes" value={settings.content.guestInstructions || ""} rows={6} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "guestInstructions", value)} />
                  <TextField label="Localizacao exibida" value={settings.content.displayLocation || ""} placeholder={property.city || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "displayLocation", value)} />
                  <TextField label="Endereco exibido" value={settings.content.displayAddress || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "displayAddress", value)} />
                  <TextField label="WhatsApp" value={settings.content.contactWhatsapp || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "contactWhatsapp", value)} />
                  <TextField label="Telefone" value={settings.content.contactPhone || ""} placeholder={property.phone || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "contactPhone", value)} />
                  <TextField label="E-mail de contato" value={settings.content.contactEmail || ""} placeholder={property.email || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "contactEmail", value)} />
                  <TextField label="Texto de rodape" value={settings.content.footerText || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "footerText", value)} />
                  <TextField label="Instagram" value={settings.content.socialInstagram || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "socialInstagram", value)} />
                  <TextField label="Facebook" value={settings.content.socialFacebook || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "socialFacebook", value)} />
                  <TextField label="Site" value={settings.content.socialWebsite || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("content", "socialWebsite", value)} />
                </div>
                <div>
                  <FieldLabel label="Diferenciais" hint="Itens curtos que alimentam secoes comerciais do template." />
                  <div className="mt-2">
                    <StringListEditor
                      values={settings.content.differentials}
                      disabled={!canEdit}
                      placeholder="Ex: Cafe colonial incluso"
                      onChange={(values) => updateObjectSection("content", "differentials", values)}
                    />
                  </div>
                </div>
                <SaveBar section="Conteudo" dirty={isDirty("content")} saving={savingSection === "content"} disabled={!canEdit} onSave={() => void saveSection("content", settings.content)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "rooms" && (
            <SectionShell
              title="Quartos no Motor"
              description="Le roomTypes e unidades reais; configura somente a exibicao publica por tipo de quarto."
              icon={Bed}
            >
              {roomTypes.length === 0 ? (
                <EmptyState icon={Bed} title="Cadastre tipos de quarto antes de configurar o motor." body="Nenhum quarto fake foi criado. O Roomix Direct precisa vincular a exibicao a roomTypes reais da propriedade." />
              ) : (
                <div className="space-y-4">
                  {roomTypes.map((roomType, index) => {
                    const display = getRoomDisplay(roomType, index);
                    const linkedRooms = linkedRoomsByType.get(roomType.id) || [];
                    return (
                      <div key={roomType.id} className="rounded-lg border border-border-subtle bg-white p-4">
                        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                          <div>
                            <p className="text-sm font-bold text-text-muted">Nome interno: {roomType.name}</p>
                            <h4 className="mt-1 text-lg font-black text-text-main">{display.publicName || roomType.name}</h4>
                            <p className="mt-1 text-sm font-medium text-text-muted">{linkedRooms.length} unidade(s) vinculada(s) a este tipo.</p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <ToggleField label="Ativo no motor" checked={display.enabled} disabled={!canEdit} onChange={(value) => upsertRoomDisplay(roomType, { enabled: value })} />
                            <ToggleField label="Destaque" checked={display.featured} disabled={!canEdit} onChange={(value) => upsertRoomDisplay(roomType, { featured: value })} />
                          </div>
                        </div>
                        <div className="mt-4 grid gap-4 lg:grid-cols-2">
                          <TextField label="Nome publico" value={display.publicName} disabled={!canEdit} placeholder={roomType.name} onChange={(value) => upsertRoomDisplay(roomType, { publicName: value })} />
                          <NumberField label="Ordem de exibicao" value={display.displayOrder} disabled={!canEdit} onChange={(value) => upsertRoomDisplay(roomType, { displayOrder: value })} />
                          <TextField label="Capacidade exibida" value={display.displayCapacity} disabled={!canEdit} onChange={(value) => upsertRoomDisplay(roomType, { displayCapacity: value })} />
                          <TextAreaField label="Descricao publica" value={display.publicDescription} rows={4} disabled={!canEdit} onChange={(value) => upsertRoomDisplay(roomType, { publicDescription: value })} />
                          <TextAreaField label="Regras especificas" value={display.specificRules} rows={4} disabled={!canEdit} onChange={(value) => upsertRoomDisplay(roomType, { specificRules: value })} />
                          <RoomPhotosField
                            photos={display.photos || []}
                            disabled={!canEdit}
                            onChange={(photos) => upsertRoomDisplay(roomType, { photos })}
                          />
                        </div>
                        <div className="mt-4">
                          <FieldLabel label="Comodidades especificas do quarto" />
                          <div className="mt-2 flex flex-wrap gap-2">
                            {activeRoomAmenities.length === 0 && <span className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-text-muted">Ative amenidades de escopo quarto na aba Servicos.</span>}
                            {activeRoomAmenities.map((amenity) => {
                              const Icon = getIcon(amenity.icon);
                              const selected = display.amenityIds?.includes(amenity.id);
                              return (
                                <button
                                  key={amenity.id}
                                  type="button"
                                  disabled={!canEdit}
                                  onClick={() => {
                                    const ids = new Set(display.amenityIds || []);
                                    selected ? ids.delete(amenity.id) : ids.add(amenity.id);
                                    upsertRoomDisplay(roomType, { amenityIds: [...ids] });
                                  }}
                                  className={cx(
                                    "inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold",
                                    selected ? "border-text-main bg-text-main text-white" : "border-border-subtle bg-white text-text-main hover:bg-surface-muted",
                                  )}
                                >
                                  <Icon size={16} />
                                  {amenity.name}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <SaveBar section="Quartos" dirty={isDirty("roomsDisplay")} saving={savingSection === "roomsDisplay"} disabled={!canEdit} onSave={() => void saveSection("roomsDisplay", settings.roomsDisplay)} />
                </div>
              )}
            </SectionShell>
          )}

          {activeTab === "amenities" && (
            <SectionShell
              title="Servicos e Comodidades"
              description="Amenidades padrao e personalizadas separadas por propriedade e tipo de quarto."
              icon={Sparkles}
            >
              <div className="space-y-5">
                <div className="grid gap-3 lg:grid-cols-[1fr_220px_220px]">
                  <div className="relative">
                    <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                    <input
                      value={amenityQuery}
                      onChange={(event) => setAmenityQuery(event.target.value)}
                      placeholder="Buscar amenidade..."
                      className="w-full rounded-lg border border-border-subtle bg-white py-2.5 pl-10 pr-3 text-sm font-medium"
                    />
                  </div>
                  <select value={amenityScope} onChange={(event) => setAmenityScope(event.target.value as "property" | "room")} className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold">
                    <option value="property">Propriedade</option>
                    <option value="room">Quarto / tipo</option>
                  </select>
                  <select value={amenityCategory} onChange={(event) => setAmenityCategory(event.target.value)} className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold">
                    <option value="all">Todas categorias</option>
                    {Object.entries(categoryLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {filteredAmenityPresets.map((preset) => {
                    const id = `${amenityScope}-${preset.key}`;
                    const saved = settings.amenities.find((amenity) => amenity.id === id);
                    const Icon = getIcon(preset.icon);
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={!canEdit}
                        onClick={() => toggleAmenityPreset(preset, amenityScope)}
                        className={cx(
                          "flex items-center gap-3 rounded-lg border px-4 py-3 text-left transition disabled:opacity-60",
                          saved?.enabled ? "border-text-main bg-text-main text-white" : "border-border-subtle bg-white text-text-main hover:bg-surface-muted",
                        )}
                      >
                        <Icon size={20} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-black">{preset.name}</span>
                          <span className={cx("block text-sm", saved?.enabled ? "text-white/70" : "text-text-muted")}>{categoryLabels[preset.category]}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="rounded-lg border border-border-subtle bg-surface-muted/40 p-4">
                  <h4 className="text-base font-black text-text-main">Amenidade personalizada</h4>
                  <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_180px_180px_180px_auto]">
                    <input value={customAmenity.name} disabled={!canEdit} onChange={(event) => setCustomAmenity({ ...customAmenity, name: event.target.value })} placeholder="Nome da amenidade" className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium" />
                    <select value={customAmenity.scope} disabled={!canEdit} onChange={(event) => setCustomAmenity({ ...customAmenity, scope: event.target.value as "property" | "room" })} className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold">
                      <option value="property">Propriedade</option>
                      <option value="room">Quarto</option>
                    </select>
                    <select value={customAmenity.category} disabled={!canEdit} onChange={(event) => setCustomAmenity({ ...customAmenity, category: event.target.value })} className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold">
                      {Object.entries(categoryLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <select value={customAmenity.icon} disabled={!canEdit} onChange={(event) => setCustomAmenity({ ...customAmenity, icon: event.target.value })} className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold">
                      {amenityIconOptions.map((icon) => (
                        <option key={icon} value={icon}>
                          {icon}
                        </option>
                      ))}
                    </select>
                    <button type="button" disabled={!canEdit || !customAmenity.name.trim()} onClick={addCustomAmenity} className="inline-flex items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted">
                      <Plus size={16} />
                      Adicionar
                    </button>
                  </div>
                </div>
                {(() => {
                  const propertyAmenities = settings.amenities.filter((a) => a.enabled !== false && a.scope !== "room");
                  const highlightedCount = propertyAmenities.filter((a) => a.highlighted).length;
                  return (
                    <div className="rounded-lg border border-border-subtle bg-surface-muted/40 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <h4 className="text-base font-black text-text-main">Comodidades em destaque</h4>
                        <span className="text-sm font-bold text-text-muted">{highlightedCount}/12 em destaque</span>
                      </div>
                      <p className="mt-1 text-sm font-medium text-text-muted">
                        Selecione ate 12 comodidades da propriedade para a faixa de destaque no topo do motor.
                      </p>
                      <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                        {propertyAmenities.length === 0 && (
                          <p className="text-sm text-text-muted">Ative comodidades de propriedade acima para destaca-las.</p>
                        )}
                        {propertyAmenities.map((amenity) => {
                          const Icon = getIcon(amenity.icon);
                          const isHighlighted = Boolean(amenity.highlighted);
                          const limitReached = highlightedCount >= 12 && !isHighlighted;
                          return (
                            <button
                              key={amenity.id}
                              type="button"
                              disabled={!canEdit || limitReached}
                              onClick={() =>
                                replaceSection(
                                  "amenities",
                                  settings.amenities.map((item) =>
                                    item.id === amenity.id ? { ...item, highlighted: !item.highlighted } : item,
                                  ),
                                )
                              }
                              className={cx(
                                "flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-bold transition disabled:opacity-50",
                                isHighlighted ? "border-text-main bg-text-main text-white" : "border-border-subtle bg-white text-text-main hover:bg-surface-muted",
                              )}
                            >
                              <Icon size={16} />
                              <span className="min-w-0 flex-1 truncate">{amenity.name}</span>
                              {isHighlighted && <Star size={14} />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
                <SaveBar section="Comodidades" dirty={isDirty("amenities")} saving={savingSection === "amenities"} disabled={!canEdit} onSave={() => void saveSection("amenities", settings.amenities)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "gallery" && (
            <SectionShell
              title="Galeria"
              description="Imagens por secao, com capa, legenda, alt text, ordem e remocao."
              icon={ImageIcon}
            >
              <div className="space-y-5">
                <div className="rounded-lg border border-border-subtle bg-surface-muted/40 p-4">
                  <div className="flex items-start gap-3">
                    <UploadCloud size={20} className="mt-1 text-text-vibrant" />
                    <div>
                      <h4 className="text-base font-black text-text-main">Upload real pendente</h4>
                      <p className="mt-1 text-sm font-medium text-text-muted">
                        Use URLs temporarias ou assets existentes para preview. O envio para storage definitivo ainda deve ser conectado no backend.
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 grid gap-3 lg:grid-cols-[220px_1fr_auto]">
                    <select value={galleryDraft.section} disabled={!canEdit} onChange={(event) => setGalleryDraft({ ...galleryDraft, section: event.target.value })} className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-bold">
                      {gallerySections.map((section) => (
                        <option key={section.id} value={section.id}>
                          {section.label}
                        </option>
                      ))}
                    </select>
                    <textarea value={galleryDraft.urls} disabled={!canEdit} onChange={(event) => setGalleryDraft({ ...galleryDraft, urls: event.target.value })} rows={3} placeholder="Cole uma ou varias URLs, uma por linha." className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium" />
                    <button type="button" disabled={!canEdit || !splitLines(galleryDraft.urls).length} onClick={addGalleryImages} className="inline-flex items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted">
                      <Plus size={16} />
                      Inserir
                    </button>
                  </div>
                  <div className="mt-3 flex flex-col gap-2 rounded-lg border border-dashed border-border-subtle bg-white px-3 py-3 text-sm font-medium text-text-muted md:flex-row md:items-center md:justify-between">
                    <span>Selecao multipla de arquivos ficara disponivel quando o storage real for conectado.</span>
                    <label className="inline-flex cursor-not-allowed items-center justify-center gap-2 rounded-lg bg-surface-hover px-3 py-2 text-sm font-bold text-text-muted">
                      <UploadCloud size={16} />
                      Selecionar varias fotos
                      <input type="file" multiple disabled className="hidden" />
                    </label>
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    {gallerySections.map((section) => (
                      <button
                        key={section.id}
                        type="button"
                        onClick={() => setGalleryDraft({ ...galleryDraft, section: section.id })}
                        className={cx(
                          "rounded-lg border px-3 py-2 text-left text-sm font-bold",
                          galleryDraft.section === section.id
                            ? "border-text-main bg-text-main text-white"
                            : "border-border-subtle bg-white text-text-main hover:bg-surface-muted",
                        )}
                      >
                        {section.label}
                        <span className="ml-2 text-xs opacity-70">
                          {settings.gallery.filter((image) => image.section === section.id).length}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                {gallerySections.map((section) => {
                  const images = settings.gallery.filter((image) => image.section === section.id).sort((a, b) => a.order - b.order);
                  return (
                    <div key={section.id} className="rounded-lg border border-border-subtle bg-white p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <h4 className="text-base font-black text-text-main">{section.label}</h4>
                        <span className="text-sm font-bold text-text-muted">{images.length} imagem(ns)</span>
                      </div>
                      {images.length === 0 ? (
                        <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-text-muted">Nenhuma imagem nesta secao.</p>
                      ) : (
                        <div className="space-y-3">
                          {images.map((image) => (
                            <GalleryImageRow
                              key={image.id}
                              image={image}
                              disabled={!canEdit}
                              onChange={(patch) =>
                                replaceSection(
                                  "gallery",
                                  settings.gallery.map((item) => (item.id === image.id ? { ...item, ...patch } : item)),
                                )
                              }
                              onRemove={() => replaceSection("gallery", settings.gallery.filter((item) => item.id !== image.id))}
                              onCover={() =>
                                replaceSection(
                                  "gallery",
                                  settings.gallery.map((item) => ({ ...item, isCover: item.id === image.id })),
                                )
                              }
                              onMove={(direction) => {
                                const nextOrder = Math.max(1, image.order + direction);
                                replaceSection(
                                  "gallery",
                                  settings.gallery.map((item) => (item.id === image.id ? { ...item, order: nextOrder } : item)),
                                );
                              }}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                <SaveBar section="Galeria" dirty={isDirty("gallery")} saving={savingSection === "gallery"} disabled={!canEdit} onSave={() => void saveSection("gallery", settings.gallery)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "sales" && (
            <SectionShell
              title="Vendas, Pacotes e Regras"
              description="Regras comerciais do motor com referencia a Tarifas e Disponibilidade, sem duplicar tarifario."
              icon={Package}
            >
              <div className="space-y-5">
                <div className="rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm font-medium text-blue-900">
                  O Roomix Direct deve ler tarifas, disponibilidade, minimos e restricoes ja definidos em Tarifas e Disponibilidade sempre que esses dados existirem. Esta aba configura somente comportamento comercial do motor.
                </div>
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                  <NumberField label="Antecedencia minima (dias)" value={settings.salesRules.advanceBookingDays} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "advanceBookingDays", value)} />
                  <NumberField label="Maximo de noites" value={settings.salesRules.maxNights} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "maxNights", value)} />
                  <NumberField label="Maximo de unidades" value={settings.salesRules.maxUnitsPerBooking} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "maxUnitsPerBooking", value)} />
                  <NumberField label="Disponibilidade em meses" value={settings.salesRules.availabilityMonths} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "availabilityMonths", value)} />
                  <NumberField label="Minimo de noites padrao" value={settings.salesRules.minNights} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "minNights", value)} />
                  <NumberField label="Idade minima crianca" value={settings.salesRules.childMinAge} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "childMinAge", value)} />
                  <NumberField label="Maximo de criancas" value={settings.salesRules.maxChildren} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "maxChildren", value)} />
                  <NumberField label="Acrescimo pessoa extra" value={settings.salesRules.extraGuestFee} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "extraGuestFee", value)} />
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <ToggleField label="Mostrar proxima data disponivel" checked={settings.salesRules.showNextAvailable} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "showNextAvailable", value)} />
                  <ToggleField label="Coletar dados dos hospedes" checked={settings.salesRules.collectGuestData} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "collectGuestData", value)} />
                  <ToggleField label="Permitir criancas" checked={settings.salesRules.allowChildren} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "allowChildren", value)} />
                  <ToggleField label="Aceitar pets" checked={settings.salesRules.allowPets} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "allowPets", value)} />
                  <SelectField
                    label="Cafe da manha"
                    value={settings.salesRules.breakfastOption || "not_available"}
                    disabled={!canEdit}
                    onChange={(value) => updateObjectSection("salesRules", "breakfastOption", value)}
                    options={[
                      { value: "included", label: "Incluso" },
                      { value: "optional", label: "Opcional" },
                      { value: "not_available", label: "Nao disponivel" },
                    ]}
                  />
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <TextAreaField label="Alta/baixa temporada e regras por periodo" value={settings.salesRules.seasonRules || ""} rows={5} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "seasonRules", value)} />
                  <TextAreaField label="Regras de ocupacao e regras especiais" value={settings.salesRules.occupancyRules || ""} rows={5} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "occupancyRules", value)} />
                  <TextAreaField label="Politicas comerciais exibidas" value={settings.salesRules.commercialPolicies || ""} rows={5} disabled={!canEdit} onChange={(value) => updateObjectSection("salesRules", "commercialPolicies", value)} />
                  <div>
                    <FieldLabel label="Servicos adicionais" />
                    <div className="mt-2 flex gap-2">
                      <input value={serviceDraft} disabled={!canEdit} onChange={(event) => setServiceDraft(event.target.value)} placeholder="Ex: Traslado aeroporto" className="min-w-0 flex-1 rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium" />
                      <button type="button" disabled={!canEdit || !serviceDraft.trim()} onClick={() => {
                        updateObjectSection("salesRules", "additionalServices", [...(settings.salesRules.additionalServices || []), serviceDraft.trim()]);
                        setServiceDraft("");
                      }} className="inline-flex items-center gap-2 rounded-lg bg-text-main px-3 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted">
                        <Plus size={16} />
                        Adicionar
                      </button>
                    </div>
                    <div className="mt-2 space-y-2">
                      {(settings.salesRules.additionalServices || []).map((item, index) => (
                        <div key={`${item}-${index}`} className="flex items-center gap-2 rounded-lg border border-border-subtle px-3 py-2 text-sm font-medium">
                          <span className="flex-1">{item}</span>
                          <button type="button" disabled={!canEdit} onClick={() => updateObjectSection("salesRules", "additionalServices", (settings.salesRules.additionalServices || []).filter((_, i) => i !== index))} className="p-1 text-text-muted hover:text-state-unpaid">
                            <Trash2 size={16} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="rounded-lg border border-border-subtle p-4">
                  <h4 className="text-base font-black text-text-main">Pacotes</h4>
                  <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_1fr_auto]">
                    <input value={packageDraft.name} disabled={!canEdit} onChange={(event) => setPackageDraft({ ...packageDraft, name: event.target.value })} placeholder="Nome do pacote" className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-medium" />
                    <input value={packageDraft.description} disabled={!canEdit} onChange={(event) => setPackageDraft({ ...packageDraft, description: event.target.value })} placeholder="Descricao curta" className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-medium" />
                    <button type="button" disabled={!canEdit || !packageDraft.name.trim()} onClick={addPackage} className="inline-flex items-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted">
                      <Plus size={16} />
                      Adicionar
                    </button>
                  </div>
                  <div className="mt-3 divide-y divide-border-subtle rounded-lg border border-border-subtle">
                    {(settings.salesRules.packages || []).length === 0 && <p className="px-3 py-2 text-sm text-text-muted">Nenhum pacote cadastrado.</p>}
                    {(settings.salesRules.packages || []).map((item) => (
                      <div key={item.id} className="flex items-center gap-3 px-3 py-2">
                        <Package size={18} className="text-text-vibrant" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-black text-text-main">{item.name}</p>
                          <p className="text-sm text-text-muted">{item.description}</p>
                        </div>
                        <button type="button" disabled={!canEdit} onClick={() => updateObjectSection("salesRules", "packages", (settings.salesRules.packages || []).filter((pkg) => pkg.id !== item.id))} className="p-2 text-text-muted hover:text-state-unpaid">
                          <Trash2 size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
                <SaveBar section="Vendas e Regras" dirty={isDirty("salesRules")} saving={savingSection === "salesRules"} disabled={!canEdit} onSave={() => void saveSection("salesRules", settings.salesRules)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "taxes" && (
            <SectionShell title="Taxas" description="Taxas que aparecerao futuramente no resumo/checkout do hospede." icon={Receipt}>
              <div className="space-y-5">
                <div className="grid gap-3 lg:grid-cols-[1fr_170px_160px_190px_auto]">
                  <input value={taxDraft.name} disabled={!canEdit} onChange={(event) => setTaxDraft({ ...taxDraft, name: event.target.value })} placeholder="Taxa de limpeza" className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-medium" />
                  <select value={taxDraft.type} disabled={!canEdit} onChange={(event) => setTaxDraft({ ...taxDraft, type: event.target.value as "fixed" | "percentage" })} className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-bold">
                    <option value="fixed">Valor fixo</option>
                    <option value="percentage">Percentual</option>
                  </select>
                  <input type="number" value={taxDraft.value} disabled={!canEdit} onChange={(event) => setTaxDraft({ ...taxDraft, value: Number(event.target.value) })} className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-medium" />
                  <select value={taxDraft.frequency} disabled={!canEdit} onChange={(event) => setTaxDraft({ ...taxDraft, frequency: event.target.value as any })} className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-bold">
                    <option value="per_reservation">Por reserva</option>
                    <option value="per_night">Por diaria</option>
                    <option value="per_guest">Por hospede</option>
                  </select>
                  <button type="button" disabled={!canEdit || !taxDraft.name.trim()} onClick={addTax} className="inline-flex items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted">
                    <Plus size={16} />
                    Adicionar
                  </button>
                </div>
                <div className="space-y-3">
                  {settings.taxes.length === 0 && <EmptyState icon={Receipt} title="Nenhuma taxa configurada." body="Adicione taxa de servico, limpeza, garagem, pet, turismo ou taxa personalizada." />}
                  {settings.taxes.map((tax) => (
                    <TaxRow key={tax.id} tax={tax} disabled={!canEdit} onChange={(patch) => replaceSection("taxes", settings.taxes.map((item) => (item.id === tax.id ? { ...item, ...patch } : item)))} onRemove={() => replaceSection("taxes", settings.taxes.filter((item) => item.id !== tax.id))} />
                  ))}
                </div>
                <SaveBar section="Taxas" dirty={isDirty("taxes")} saving={savingSection === "taxes"} disabled={!canEdit} onSave={() => void saveSection("taxes", settings.taxes)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "payments" && (
            <SectionShell title="Pagamentos" description="Gateways futuros e pagamentos manuais sem armazenamento inseguro de cartao." icon={Wallet}>
              <div className="space-y-5">
                <div className="grid gap-4 lg:grid-cols-2">
                  <PlanGate allowed={planAllows(plan, "Evolution")} minimum="Evolution">
                    <h4 className="mb-3 text-base font-black text-text-main">Gateways integrados futuros</h4>
                    <div className="space-y-3">
                      {["Mercado Pago", "InfinitePay", "Outro gateway"].map((gateway) => (
                        <button
                          key={gateway}
                          type="button"
                          disabled={!canEdit || !planAllows(plan, "Evolution")}
                          onClick={() => {
                            updateObjectSection("paymentConfig", "gatewayRequested", gateway);
                            updateObjectSection("paymentConfig", "gatewayStatus", "requested");
                          }}
                          className="flex w-full items-center justify-between rounded-lg border border-border-subtle bg-white px-4 py-3 text-left text-sm font-bold hover:bg-surface-muted disabled:opacity-60"
                        >
                          <span className="flex items-center gap-2"><CreditCard size={18} />{gateway}</span>
                          <span className="text-text-muted">Solicitar integracao</span>
                        </button>
                      ))}
                    </div>
                  </PlanGate>
                  <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-900">
                    <div className="flex items-start gap-3">
                      <ShieldAlert size={22} className="mt-0.5" />
                      <div>
                        <h4 className="text-base font-black">Alerta de seguranca PCI</h4>
                        <p className="mt-1 text-sm font-medium">
                          Esta etapa nao coleta, armazena ou exibe PAN/CVV. Cartao manual significa pagamento presencial ou futuro recurso seguro.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <ToggleField label="Pix manual" checked={settings.paymentConfig.pixManual} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "pixManual", value)} />
                  <ToggleField label="Transferencia bancaria" checked={settings.paymentConfig.bankTransfer} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "bankTransfer", value)} />
                  <ToggleField label="Deposito antecipado" checked={settings.paymentConfig.deposit} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "deposit", value)} />
                  <ToggleField label="Pagamento na propriedade" checked={settings.paymentConfig.payAtProperty} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "payAtProperty", value)} />
                  <ToggleField label="Cartao presencial" checked={settings.paymentConfig.cardAtProperty} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "cardAtProperty", value)} hint="Nao habilita coleta de cartao no checkout." />
                  <TextField label="Link externo de pagamento" value={settings.paymentConfig.externalPaymentLink || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "externalPaymentLink", value)} />
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <SelectField
                    label="Percentual de deposito"
                    value={String(settings.paymentConfig.depositPercent ?? 0)}
                    disabled={!canEdit}
                    onChange={(value) => updateObjectSection("paymentConfig", "depositPercent", Number(value))}
                    options={[0, 25, 30, 50, 100].map((value) => ({ value: String(value), label: `${value}%` }))}
                  />
                  <NumberField label="Valor customizado de deposito" value={settings.paymentConfig.depositCustomValue} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "depositCustomValue", value)} />
                  <TextField label="Chave Pix" value={settings.paymentConfig.pixKey || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "pixKey", value)} />
                  <TextField label="Imagem/QR Code Pix" value={settings.paymentConfig.pixQrCodeUrl || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "pixQrCodeUrl", value)} />
                  <NumberField label="Prazo para pagamento (horas)" value={settings.paymentConfig.paymentDeadlineHours} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "paymentDeadlineHours", value)} />
                  <NumberField label="Cancelar se nao pagar (horas)" value={settings.paymentConfig.autoCancelHours} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "autoCancelHours", value)} />
                  <TextField label="WhatsApp para comprovante" value={settings.paymentConfig.proofWhatsapp || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "proofWhatsapp", value)} />
                  <TextField label="E-mail para comprovante" value={settings.paymentConfig.proofEmail || ""} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "proofEmail", value)} />
                  <TextAreaField label="Dados bancarios" value={settings.paymentConfig.bankDetails || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "bankDetails", value)} />
                  <TextAreaField label="Instrucoes para pagamento" value={settings.paymentConfig.paymentInstructions || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("paymentConfig", "paymentInstructions", value)} />
                </div>
                <div className="rounded-lg border border-border-subtle bg-white p-4">
                  <h4 className="text-base font-black text-text-main">Formas de pagamento exibidas</h4>
                  <p className="mt-1 text-sm font-medium text-text-muted">
                    Bandeiras e metodos aceitos mostrados no motor — somente exibicao. Nao processa pagamento nem integra gateway. Sem configuracao, nada e exibido.
                  </p>
                  <div className="mt-3">
                    <PaymentMethodsEditor
                      methods={settings.paymentMethods}
                      disabled={!canEdit}
                      onChange={(value) => replaceSection("paymentMethods", value)}
                    />
                  </div>
                  <SectionSaveButton
                    label="Formas de pagamento"
                    dirty={isDirty("paymentMethods")}
                    saving={savingSection === "paymentMethods"}
                    disabled={!canEdit}
                    onSave={() => void saveSection("paymentMethods", settings.paymentMethods)}
                  />
                </div>
                <SaveBar section="Pagamentos" dirty={isDirty("paymentConfig")} saving={savingSection === "paymentConfig"} disabled={!canEdit} onSave={() => void saveSection("paymentConfig", settings.paymentConfig)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "policies" && (
            <SectionShell title="Politicas e Termos" description="Textos legais e operacionais que serao exibidos no motor publico." icon={Shield}>
              <div className="space-y-5">
                <div className="grid gap-4 lg:grid-cols-2">
                  <TextAreaField label="Politica de cancelamento" value={settings.policies.cancellationPolicy || ""} rows={5} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "cancellationPolicy", value)} />
                  <TextAreaField label="Termos e condicoes" value={settings.policies.termsAndConditions || ""} rows={5} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "termsAndConditions", value)} />
                </div>
                <div className="rounded-lg border border-border-subtle bg-white p-4">
                  <h4 className="text-base font-black text-text-main">Check-in e Check-out</h4>
                  <div className="mt-4 grid gap-4 lg:grid-cols-2">
                    <TextField label="Horario de check-in" value={settings.policies.checkInTime || ""} placeholder={property.checkInTime || "15:00"} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "checkInTime", value)} />
                    <TextField label="Horario de check-out" value={settings.policies.checkOutTime || ""} placeholder={property.checkOutTime || "12:00"} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "checkOutTime", value)} />
                    <TextAreaField label="Instrucoes de check-in" value={settings.policies.checkInDetails || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "checkInDetails", value)} />
                    <TextAreaField label="Instrucoes de check-out" value={settings.policies.checkOutDetails || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "checkOutDetails", value)} />
                    <div className="lg:col-span-2">
                      <TextAreaField label="Observacoes adicionais" value={settings.policies.generalInstructions || ""} rows={3} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "generalInstructions", value)} />
                    </div>
                  </div>
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <TextAreaField label="Politica para criancas" value={settings.policies.childrenPolicy || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "childrenPolicy", value)} />
                  <TextAreaField label="Politica para pets" value={settings.policies.petPolicy || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "petPolicy", value)} />
                  <TextAreaField label="LGPD / consentimento" value={settings.policies.lgpdConsent || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "lgpdConsent", value)} />
                  <TextAreaField label="Politica de pagamento" value={settings.policies.paymentPolicy || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "paymentPolicy", value)} />
                  <TextAreaField label="Politica de no-show" value={settings.policies.noShowPolicy || ""} rows={4} disabled={!canEdit} onChange={(value) => updateObjectSection("policies", "noShowPolicy", value)} />
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                  <div>
                    <FieldLabel label="Regras da casa" />
                    <div className="mt-2">
                      <StringListEditor values={settings.policies.houseRules} disabled={!canEdit} placeholder="Ex: Ambiente nao fumante" onChange={(values) => updateObjectSection("policies", "houseRules", values)} />
                    </div>
                  </div>
                  <div>
                    <FieldLabel label="Documentos obrigatorios" />
                    <div className="mt-2">
                      <StringListEditor values={settings.policies.requiredDocuments} disabled={!canEdit} placeholder="Ex: Documento com foto" onChange={(values) => updateObjectSection("policies", "requiredDocuments", values)} />
                    </div>
                  </div>
                </div>
                <div className="rounded-lg border border-border-subtle bg-white p-4">
                  <h4 className="text-base font-black text-text-main">Regras da casa com icones</h4>
                  <p className="mt-1 text-sm font-medium text-text-muted">
                    Regras estruturadas exibidas com icones no motor. Check-in e check-out ganham destaque. Apenas regras ativas aparecem.
                  </p>
                  <div className="mt-3">
                    <HouseRulesEditor
                      rules={settings.houseRulesV2}
                      disabled={!canEdit}
                      onChange={(value) => replaceSection("houseRulesV2", value)}
                    />
                  </div>
                  <SectionSaveButton
                    label="Regras da casa"
                    dirty={isDirty("houseRulesV2")}
                    saving={savingSection === "houseRulesV2"}
                    disabled={!canEdit}
                    onSave={() => void saveSection("houseRulesV2", settings.houseRulesV2)}
                  />
                </div>
                <SaveBar section="Politicas" dirty={isDirty("policies")} saving={savingSection === "policies"} disabled={!canEdit} onSave={() => void saveSection("policies", settings.policies)} />
              </div>
            </SectionShell>
          )}

          {activeTab === "trust" && (
            <SectionShell
              title="Selos e Confianca"
              description="Classificacao por estrelas, selos da propriedade e painel de confianca do motor. Apenas dados reais — nenhuma avaliacao inventada."
              icon={Star}
            >
              <div className="space-y-6">
                <div className="rounded-lg border border-border-subtle bg-white p-4">
                  <h4 className="text-base font-black text-text-main">Classificacao e selos</h4>
                  <p className="mt-1 text-sm font-medium text-text-muted">
                    A classificacao por estrelas e uma categoria da propriedade, nao uma nota de avaliacao de hospedes.
                  </p>
                  <div className="mt-4 grid gap-4 lg:grid-cols-2">
                    <SelectField
                      label="Classificacao por estrelas"
                      value={String(settings.badges.starRating ?? 0)}
                      disabled={!canEdit}
                      onChange={(value) => updateObjectSection("badges", "starRating", Number(value))}
                      options={[
                        { value: "0", label: "Sem classificacao" },
                        { value: "1", label: "1 estrela" },
                        { value: "2", label: "2 estrelas" },
                        { value: "3", label: "3 estrelas" },
                        { value: "3.5", label: "3.5 estrelas" },
                        { value: "4", label: "4 estrelas" },
                        { value: "4.5", label: "4.5 estrelas" },
                        { value: "5", label: "5 estrelas" },
                      ]}
                    />
                    <ToggleField
                      label="Exibir estrelas no motor"
                      checked={settings.badges.showStarRating}
                      disabled={!canEdit}
                      onChange={(value) => updateObjectSection("badges", "showStarRating", value)}
                    />
                  </div>
                  <div className="mt-4">
                    <FieldLabel label="Selos da propriedade" hint="Ex.: melhor preco direto, sustentavel, acessivel. Sem marcas de terceiros." />
                    <div className="mt-2">
                      <BadgeSealsEditor
                        seals={settings.badges.seals}
                        disabled={!canEdit}
                        onChange={(seals) => updateObjectSection("badges", "seals", seals)}
                      />
                    </div>
                  </div>
                  <SectionSaveButton
                    label="Selos"
                    dirty={isDirty("badges")}
                    saving={savingSection === "badges"}
                    disabled={!canEdit}
                    onSave={() => void saveSection("badges", settings.badges)}
                  />
                </div>

                <div className="rounded-lg border border-border-subtle bg-white p-4">
                  <h4 className="text-base font-black text-text-main">Painel de confianca</h4>
                  <p className="mt-1 text-sm font-medium text-text-muted">
                    Controla o painel lateral do motor: localizacao, pagamento e politicas. Avaliacoes ficam ocultas ate existir dado real.
                  </p>
                  <div className="mt-4 grid gap-4 lg:grid-cols-2">
                    <ToggleField label="Mostrar localizacao e mapa" checked={settings.trustPanel.showLocation} disabled={!canEdit} onChange={(value) => updateObjectSection("trustPanel", "showLocation", value)} />
                    <SelectField
                      label="Link do mapa"
                      value={settings.trustPanel.mapLinkMode || "address_search"}
                      disabled={!canEdit}
                      onChange={(value) => updateObjectSection("trustPanel", "mapLinkMode", value)}
                      options={[
                        { value: "address_search", label: "Abrir mapa pelo endereco" },
                        { value: "off", label: "Sem link de mapa" },
                      ]}
                    />
                    <ToggleField label="Mostrar formas de pagamento" checked={settings.trustPanel.showPaymentMethods} disabled={!canEdit} onChange={(value) => updateObjectSection("trustPanel", "showPaymentMethods", value)} />
                    <ToggleField label="Mostrar resumo de politica" checked={settings.trustPanel.showPolicySummary} disabled={!canEdit} onChange={(value) => updateObjectSection("trustPanel", "showPolicySummary", value)} />
                    <SelectField
                      label="Avaliacoes"
                      value={settings.trustPanel.reviewsMode || "hidden"}
                      disabled={!canEdit}
                      onChange={(value) => updateObjectSection("trustPanel", "reviewsMode", value)}
                      options={[
                        { value: "hidden", label: "Ocultar (sem dado real)" },
                        { value: "coming_soon", label: "Mostrar 'Avaliacoes em breve'" },
                      ]}
                    />
                  </div>
                  <SectionSaveButton
                    label="Painel de confianca"
                    dirty={isDirty("trustPanel")}
                    saving={savingSection === "trustPanel"}
                    disabled={!canEdit}
                    onSave={() => void saveSection("trustPanel", settings.trustPanel)}
                  />
                </div>
              </div>
            </SectionShell>
          )}

          {activeTab === "languages" && (
            <SectionShell title="Idiomas" description="Ativacao de PT-BR, EN e ES para seletor futuro de idiomas." icon={Languages}>
              <div className="space-y-4">
                {settings.languages.map((language) => (
                  <div key={language.code} className="grid gap-3 rounded-lg border border-border-subtle bg-white p-4 md:grid-cols-[1fr_auto_auto] md:items-center">
                    <div>
                      <h4 className="text-base font-black text-text-main">{language.label}</h4>
                      <p className="text-sm font-medium text-text-muted">{language.code === "pt-BR" ? "Ativo por padrao" : "Pode ser ativado quando o conteudo estiver pronto."}</p>
                    </div>
                    <ToggleField
                      label="Ativo"
                      checked={language.enabled}
                      disabled={!canEdit || language.code === "pt-BR"}
                      onChange={(value) =>
                        replaceSection(
                          "languages",
                          settings.languages.map((item) =>
                            item.code === language.code
                              ? { ...item, enabled: value, isDefault: value ? item.isDefault : false }
                              : item,
                          ),
                        )
                      }
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!canEdit || !language.enabled}
                        onClick={() =>
                          replaceSection(
                            "languages",
                            settings.languages.map((item) => ({ ...item, isDefault: item.code === language.code })),
                          )
                        }
                        className={cx(
                          "rounded-lg border px-3 py-2 text-sm font-bold",
                          language.isDefault ? "border-text-main bg-text-main text-white" : "border-border-subtle text-text-main",
                        )}
                      >
                        Idioma padrao
                      </button>
                      <button
                        type="button"
                        disabled={!canEdit || !language.enabled}
                        onClick={() =>
                          replaceSection(
                            "languages",
                            settings.languages.map((item) =>
                              item.code === language.code ? { ...item, contentComplete: !item.contentComplete } : item,
                            ),
                          )
                        }
                        className={cx(
                          "rounded-lg border px-3 py-2 text-sm font-bold",
                          language.contentComplete ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-border-subtle text-text-muted",
                        )}
                      >
                        Conteudo completo
                      </button>
                    </div>
                  </div>
                ))}
                <SaveBar section="Idiomas" dirty={isDirty("languages")} saving={savingSection === "languages"} disabled={!canEdit} onSave={() => void saveSection("languages", normalizeLanguages(settings.languages))} />
              </div>
            </SectionShell>
          )}

          {activeTab === "preview" && (
            <SectionShell title="Preview Interno" description="Abre o template real Motor 1 classico em rota local, sem publicacao e sem checkout real." icon={Eye}>
              <div className="space-y-4">
                <div className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-900 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <h4 className="text-base font-black">Preview interno - nao publicado</h4>
                    <p className="mt-1 text-sm font-medium">
                      Abre o template real da pasta Motor 1 classico em tela inteira. Publicacao, disponibilidade real, checkout e pagamento continuam bloqueados.
                    </p>
                    <p className="mt-2 break-all text-sm font-mono">{internalPreviewPath}</p>
                  </div>
                  <a
                    href={internalPreviewPath}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white"
                  >
                    <ExternalLink size={16} />
                    Abrir preview em tela inteira
                  </a>
                </div>
                <TemplateRegistryPanel selectedTemplate={selectedTemplateId} disabled />
                <div className="rounded-lg border border-border-subtle bg-white p-4">
                  <h4 className="text-base font-black text-text-main">Motor 1 classico e a fonte visual oficial</h4>
                  <p className="mt-1 text-sm font-medium text-text-muted">
                    Este painel administrativo apenas envia configuracoes property-scoped para o template real. O preview completo abre na rota local acima, sem moldura administrativa.
                  </p>
                </div>
              </div>
            </SectionShell>
          )}

          {activeTab === "publication" && (
            <SectionShell title="Publicacao" description="Publicacao bloqueada ate o motor publico estar pronto." icon={Lock}>
              <div className="space-y-5">
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-5 text-amber-900">
                  <div className="flex items-start gap-3">
                    <Lock size={24} />
                    <div>
                      <h4 className="text-lg font-black">A publicacao esta bloqueada</h4>
                      <p className="mt-1 text-sm font-medium">
                        A publicacao sera liberada quando o motor publico estiver pronto. O botao de publicar permanece indisponivel nesta etapa.
                      </p>
                    </div>
                  </div>
                  <button type="button" disabled className="mt-4 inline-flex items-center gap-2 rounded-lg bg-surface-hover px-4 py-2.5 text-sm font-bold text-text-muted">
                    <Lock size={16} />
                    Publicar indisponivel
                  </button>
                </div>
                <div className="grid gap-4 lg:grid-cols-4">
                  <StatusBox label="Status" value={statusLabels[settings.publicationStatus]} />
                  <StatusBox label="Readiness" value={`${readinessScore}%`} />
                  <StatusBox label="Link futuro" value={settings.linkIntegration.slug ? "Reservado" : "Sugerido"} />
                  <StatusBox label="Checkout" value="Nao implementado" />
                </div>
                {isSuperadmin ? (
                  <div className="rounded-lg border border-border-subtle bg-text-main p-4 text-white">
                    <h4 className="text-base font-black">Diagnostico tecnico superadmin</h4>
                    <div className="mt-3 grid gap-2 text-sm font-mono md:grid-cols-2">
                      <p>propertyId: {settings.propertyId}</p>
                      <p>settings.updatedAt: {settings.updatedAt}</p>
                      <p>endpoint: /booking-engine/settings</p>
                      <p>publish: backend retorna 403 controlado</p>
                      <p>readiness.required: {readiness?.items.filter((item) => item.required && !item.passed).length ?? 0} pendente(s)</p>
                      <p>scope: sem tenantId/organizationId vindo do frontend</p>
                    </div>
                  </div>
                ) : (
                  <p className="rounded-lg border border-border-subtle bg-white p-4 text-sm font-medium text-text-muted">
                    Detalhes tecnicos ficam ocultos para clientes. Voce pode continuar preenchendo as abas e revisar o preview interno.
                  </p>
                )}
              </div>
            </SectionShell>
          )}
        </div>
      </div>
    </div>
    </div>
  );
};

export const BookingEngineInternalPreviewPage = ({
  propertyId,
  propertyName,
  property,
  roomTypes = [],
  templateId,
  onBack,
}: {
  propertyId: string;
  propertyName: string;
  property?: DirectProperty;
  roomTypes?: DirectRoomType[];
  templateId?: string;
  onBack?: () => void;
}) => {
  const [settings, setSettings] = useState<BookingEngineSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rateCalendar, setRateCalendar] = useState<RateCalendarCell[]>([]);
  const [ratesStatus, setRatesStatus] = useState<"loading" | "loaded" | "empty" | "error">("loading");
  const [ratesError, setRatesError] = useState<string | null>(null);
  const previewRateRange = useMemo(() => {
    const start = new Date();
    return {
      startDate: toIsoDate(start),
      endDate: toIsoDate(addMonths(start, 6)),
    };
  }, [propertyId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSettings(null);
    bookingEngineService
      .getSettings(propertyId)
      .then((loaded) => {
        if (!cancelled) setSettings(loaded);
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Preview indisponivel.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [propertyId]);

  useEffect(() => {
    let cancelled = false;
    setRateCalendar([]);
    setRatesError(null);
    setRatesStatus("loading");
    ratesApiService
      .getRateCalendar(propertyId, previewRateRange, { fallback: "none" })
      .then((cells) => {
        if (cancelled) return;
        setRateCalendar(cells);
        setRatesStatus(cells.length > 0 ? "loaded" : "empty");
      })
      .catch((loadError) => {
        if (cancelled) return;
        setRatesStatus("error");
        setRatesError(loadError instanceof Error ? loadError.message : "Tarifas indisponiveis.");
      });
    return () => {
      cancelled = true;
    };
  }, [previewRateRange, propertyId]);

  const displayName = settings?.content?.commercialName || propertyName || property?.name || "Propriedade";
  const resolvedTemplateId = resolveTemplateId(templateId || settings?.appearance?.selectedTemplate);
  const localPath = getInternalPreviewPath(propertyId, resolvedTemplateId);
  const framePath = getTemplateRuntimePath(propertyId, resolvedTemplateId);
  const handleBack = onBack || (() => window.close());

  return (
    <div className="h-screen w-screen overflow-hidden bg-white text-text-main">
      <div className="flex h-10 items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-3 text-amber-900 md:px-5">
        <div className="flex min-w-0 items-center gap-2 text-xs font-black uppercase tracking-widest">
          <Eye size={15} className="shrink-0" />
          <span className="shrink-0">Preview interno - nao publicado</span>
          <span className="hidden truncate font-mono normal-case tracking-normal text-amber-800 md:block">{localPath}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden rounded-full bg-white px-2.5 py-1 text-xs font-black text-amber-900 sm:inline-flex">
            {directTemplateRegistry.find((template) => template.id === resolvedTemplateId)?.name || "Motor 1 classico"}
          </span>
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-black text-amber-900 hover:bg-amber-100"
          >
            <ArrowLeft size={14} />
            Voltar
          </button>
        </div>
      </div>

      {loading && (
        <div className="flex h-[calc(100vh-2.5rem)] items-center justify-center bg-white">
          <div className="flex items-center gap-3 text-sm font-bold text-text-muted">
            <RefreshSpinner />
            Carregando preview interno desta propriedade...
          </div>
        </div>
      )}

      {!loading && error && (
        <div className="h-[calc(100vh-2.5rem)] overflow-auto bg-red-50 p-6 text-red-900">
          <div className="mx-auto max-w-3xl rounded-lg border border-red-200 bg-white p-6">
            <div className="flex items-start gap-3">
              <ShieldAlert size={22} />
              <div>
                <h2 className="text-lg font-black">Preview interno indisponivel</h2>
                <p className="mt-2 text-sm font-medium">
                  A rota nao usa fallback local em erro 401/403, para evitar vazamento entre propriedades.
                </p>
                <p className="mt-2 text-sm font-mono">{error}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {!loading && settings && (
        <TemplatePreviewFrame
          src={framePath}
          propertyId={propertyId}
          templateId={resolvedTemplateId}
          settings={settings}
          propertyName={displayName}
          roomTypes={roomTypes}
          rateCalendar={rateCalendar}
          ratesStatus={ratesStatus}
          ratesError={ratesError}
          rateRange={previewRateRange}
        />
      )}
    </div>
  );
};

const TemplatePreviewFrame = ({
  src,
  propertyId,
  templateId,
  settings,
  propertyName,
  roomTypes = [],
  rateCalendar = [],
  ratesStatus = "empty",
  ratesError,
  rateRange,
}: {
  src: string;
  propertyId: string;
  templateId: string;
  settings: BookingEngineSettings;
  propertyName?: string;
  roomTypes?: DirectRoomType[];
  rateCalendar?: RateCalendarCell[];
  ratesStatus?: "loading" | "loaded" | "empty" | "error";
  ratesError?: string | null;
  rateRange?: { startDate: string; endDate: string };
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const bridgePayload = useMemo(
    () => ({
      type: "ROOMIX_DIRECT_PREVIEW_CONFIG",
      payload: {
        propertyId,
        templateId,
        preview: true,
        published: false,
        checkoutEnabled: false,
        reservationEnabled: false,
        propertyName: propertyName || settings.content.commercialName || "Propriedade",
        settings,
        roomTypes,
        rateCalendar,
        rates: {
          status: ratesStatus,
          error: ratesError || null,
          range: rateRange,
        },
      },
    }),
    [propertyId, propertyName, rateCalendar, rateRange, ratesError, ratesStatus, roomTypes, settings, templateId],
  );

  const sendBridgePayload = useCallback(() => {
    iframeRef.current?.contentWindow?.postMessage(bridgePayload, window.location.origin);
  }, [bridgePayload]);

  useEffect(() => {
    sendBridgePayload();
  }, [sendBridgePayload]);

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title="Preview interno do template real Roomix Direct"
      sandbox="allow-scripts allow-same-origin"
      onLoad={sendBridgePayload}
      className="block h-[calc(100vh-2.5rem)] w-full border-0 bg-white"
    />
  );
};

const normalizeLanguages = (languages: BookingEngineLanguageConfig[]) => {
  const firstEnabled = languages.find((language) => language.enabled)?.code || "pt-BR";
  const hasDefault = languages.some((language) => language.enabled && language.isDefault);
  return languages.map((language) => ({
    ...language,
    enabled: language.code === "pt-BR" ? true : language.enabled,
    isDefault: hasDefault ? language.enabled && language.isDefault : language.code === firstEnabled,
  }));
};

const RefreshSpinner = () => (
  <span className="h-5 w-5 animate-spin rounded-full border-2 border-text-vibrant border-t-transparent" />
);

const ChevronMarker = () => <span className="h-2 w-2 rounded-full bg-white" />;

const StatusPill = ({ icon: Icon, label, tone }: { icon: IconComponent; label: string; tone: "good" | "warn" | "neutral" }) => (
  <span
    className={cx(
      "inline-flex items-center justify-center gap-2 rounded-full px-3 py-2 text-sm font-bold",
      tone === "good" && "bg-emerald-50 text-emerald-700",
      tone === "warn" && "bg-amber-50 text-amber-800",
      tone === "neutral" && "bg-surface-muted text-text-main",
    )}
  >
    <Icon size={16} />
    {label}
  </span>
);

const EmptyState = ({ icon: Icon, title, body }: { icon: IconComponent; title: string; body: string }) => (
  <div className="rounded-lg border border-dashed border-border-strong bg-surface-muted/50 p-6 text-center">
    <Icon size={32} className="mx-auto text-text-muted" />
    <h4 className="mt-3 text-lg font-black text-text-main">{title}</h4>
    <p className="mx-auto mt-2 max-w-2xl text-sm font-medium text-text-muted">{body}</p>
  </div>
);

const StatusBox = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-lg border border-border-subtle bg-white p-4">
    <p className="text-sm font-bold text-text-muted">{label}</p>
    <p className="mt-1 break-words text-base font-black text-text-main">{value}</p>
  </div>
);

const AppearancePreview = ({ settings, propertyName }: { settings: BookingEngineSettings; propertyName: string }) => {
  const appearance = settings.appearance;
  const primary = appearance.primaryColor || "#1B3022";
  const secondary = appearance.secondaryColor || "#D9B382";
  const background = appearance.backgroundColor || "#F8FAF7";
  const card = appearance.cardColor || "#FFFFFF";
  const text = appearance.textColor || "#1F2937";
  return (
    <div className="rounded-lg border border-border-subtle p-4" style={{ background }}>
      <div className="rounded-lg p-4" style={{ background: primary, color: "#fff" }}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {appearance.logoUrl ? (
              <img src={appearance.logoUrl} alt="Logo preview" className="h-10 w-10 rounded-lg bg-white object-cover" />
            ) : (
              <Building2 size={28} />
            )}
            <strong>{propertyName}</strong>
          </div>
          <span className="rounded-lg px-3 py-2 text-sm font-black" style={{ background: secondary, color: primary }}>
            Reservar
          </span>
        </div>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        {["Busca", "Quarto", "Politicas"].map((item) => (
          <div key={item} className="rounded-lg border border-black/5 p-3" style={{ background: card, color: text }}>
            <p className="text-sm font-black">{item}</p>
            <p className="mt-1 text-sm opacity-70">Resumo das cores configuradas para o template selecionado.</p>
          </div>
        ))}
      </div>
    </div>
  );
};

const RoomPhotosField = ({
  photos,
  disabled,
  onChange,
}: {
  photos: string[];
  disabled?: boolean;
  onChange: (photos: string[]) => void;
}) => {
  const [draft, setDraft] = useState("");
  const addPhotos = () => {
    const additions = splitLines(draft);
    if (!additions.length) return;
    onChange([...photos, ...additions]);
    setDraft("");
  };
  const movePhoto = (index: number, direction: number) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= photos.length) return;
    const next = [...photos];
    [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
    onChange(next);
  };
  return (
    <div className="space-y-3 lg:col-span-2">
      <div>
        <FieldLabel
          label="Fotos do quarto"
          hint="Cole uma ou varias URLs, uma por linha. Upload real para storage segue pendente."
        />
        <div className="mt-2 grid gap-2 md:grid-cols-[1fr_auto]">
          <textarea
            value={draft}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
            rows={3}
            placeholder="https://.../quarto-1.jpg&#10;https://.../quarto-2.jpg"
            className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium disabled:opacity-60"
          />
          <button
            type="button"
            disabled={disabled || !splitLines(draft).length}
            onClick={addPhotos}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2.5 text-sm font-bold text-white disabled:bg-surface-hover disabled:text-text-muted"
          >
            <Plus size={16} />
            Adicionar fotos
          </button>
        </div>
      </div>
      {photos.length === 0 ? (
        <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-text-muted">Nenhuma foto vinculada a este tipo de quarto.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {photos.map((photo, index) => (
            <div key={`${photo}-${index}`} className="rounded-lg border border-border-subtle bg-surface-muted/20 p-3">
              <div className="aspect-[4/3] overflow-hidden rounded-lg bg-white">
                <img src={photo} alt={`Foto ${index + 1} do quarto`} className="h-full w-full object-cover" />
              </div>
              <input
                value={photo}
                disabled={disabled}
                onChange={(event) => onChange(photos.map((item, itemIndex) => (itemIndex === index ? event.target.value : item)))}
                className="mt-3 w-full rounded-lg border border-border-subtle bg-white px-3 py-2 text-sm font-medium"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={disabled || index === 0} onClick={() => movePhoto(index, -1)} className="rounded-lg border border-border-subtle bg-white p-2 text-text-main disabled:opacity-40">
                  <ArrowUp size={16} />
                </button>
                <button type="button" disabled={disabled || index === photos.length - 1} onClick={() => movePhoto(index, 1)} className="rounded-lg border border-border-subtle bg-white p-2 text-text-main disabled:opacity-40">
                  <ArrowDown size={16} />
                </button>
                <button type="button" disabled={disabled} onClick={() => onChange(photos.filter((_, itemIndex) => itemIndex !== index))} className="rounded-lg border border-red-100 bg-white p-2 text-state-unpaid hover:bg-red-50 disabled:opacity-40">
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const GalleryImageRow = ({
  image,
  disabled,
  onChange,
  onRemove,
  onCover,
  onMove,
}: {
  key?: React.Key;
  image: BookingEngineGalleryImage;
  disabled?: boolean;
  onChange: (patch: Partial<BookingEngineGalleryImage>) => void;
  onRemove: () => void;
  onCover: () => void;
  onMove: (direction: number) => void;
}) => (
  <div className="grid gap-3 rounded-lg border border-border-subtle bg-surface-muted/30 p-3 lg:grid-cols-[96px_1fr_auto]">
    <div className="h-24 w-24 overflow-hidden rounded-lg bg-white">
      {image.url ? <img src={image.url} alt={image.altText || image.caption || "Imagem da galeria"} className="h-full w-full object-cover" /> : <ImageIcon className="m-8 text-text-muted" />}
    </div>
    <div className="grid gap-3 md:grid-cols-2">
      <input value={image.url || ""} disabled={disabled} onChange={(event) => onChange({ url: event.target.value })} placeholder="URL da imagem" className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium" />
      <input value={image.caption || ""} disabled={disabled} onChange={(event) => onChange({ caption: event.target.value })} placeholder="Legenda" className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium" />
      <input value={image.altText || ""} disabled={disabled} onChange={(event) => onChange({ altText: event.target.value })} placeholder="Alt text" className="rounded-lg border border-border-subtle bg-white px-3 py-2.5 text-sm font-medium md:col-span-2" />
    </div>
    <div className="flex flex-wrap items-center gap-2 lg:flex-col">
      <button type="button" disabled={disabled} onClick={() => onMove(-1)} className="rounded-lg border border-border-subtle bg-white p-2 text-text-main hover:bg-surface-muted"><ArrowUp size={16} /></button>
      <button type="button" disabled={disabled} onClick={() => onMove(1)} className="rounded-lg border border-border-subtle bg-white p-2 text-text-main hover:bg-surface-muted"><ArrowDown size={16} /></button>
      <button type="button" disabled={disabled} onClick={onCover} className={cx("rounded-lg border px-3 py-2 text-sm font-bold", image.isCover ? "border-text-main bg-text-main text-white" : "border-border-subtle bg-white text-text-main")}>Capa</button>
      <button type="button" disabled={disabled} onClick={onRemove} className="rounded-lg border border-red-100 bg-white p-2 text-state-unpaid hover:bg-red-50"><Trash2 size={16} /></button>
    </div>
  </div>
);

const TaxRow = ({
  tax,
  disabled,
  onChange,
  onRemove,
}: {
  key?: React.Key;
  tax: BookingEngineTax;
  disabled?: boolean;
  onChange: (patch: Partial<BookingEngineTax>) => void;
  onRemove: () => void;
}) => (
  <div className="grid gap-3 rounded-lg border border-border-subtle bg-white p-3 lg:grid-cols-[1fr_150px_120px_160px_160px_auto]">
    <input value={tax.name} disabled={disabled} onChange={(event) => onChange({ name: event.target.value })} className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-medium" />
    <select value={tax.type} disabled={disabled} onChange={(event) => onChange({ type: event.target.value as "fixed" | "percentage" })} className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-bold">
      <option value="fixed">Valor fixo</option>
      <option value="percentage">Percentual</option>
    </select>
    <input type="number" value={tax.value} disabled={disabled} onChange={(event) => onChange({ value: Number(event.target.value) })} className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-medium" />
    <select value={tax.frequency} disabled={disabled} onChange={(event) => onChange({ frequency: event.target.value as any })} className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-bold">
      <option value="per_reservation">Por reserva</option>
      <option value="per_night">Por diaria</option>
      <option value="per_guest">Por hospede</option>
    </select>
    <div className="flex gap-2">
      <button type="button" disabled={disabled} onClick={() => onChange({ enabled: !tax.enabled })} className={cx("rounded-lg px-3 py-2 text-sm font-bold", tax.enabled ? "bg-emerald-50 text-emerald-700" : "bg-surface-muted text-text-muted")}>{tax.enabled ? "Ativa" : "Inativa"}</button>
      <button type="button" disabled={disabled} onClick={() => onChange({ visibleToGuest: !tax.visibleToGuest })} className={cx("rounded-lg px-3 py-2 text-sm font-bold", tax.visibleToGuest ? "bg-blue-50 text-blue-700" : "bg-surface-muted text-text-muted")}>Visivel</button>
    </div>
    <button type="button" disabled={disabled} onClick={onRemove} className="rounded-lg border border-red-100 p-2 text-state-unpaid hover:bg-red-50"><Trash2 size={16} /></button>
    <input value={tax.publicDescription || ""} disabled={disabled} onChange={(event) => onChange({ publicDescription: event.target.value })} placeholder="Descricao publica" className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm font-medium lg:col-span-6" />
  </div>
);
