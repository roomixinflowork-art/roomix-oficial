import crypto from "node:crypto";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, permissionsForRole, type AuthContext, type QaAuthUser } from "../security.ts";
import { getEmailProviderInfo, sendEmail } from "../email/emailProvider.ts";

export const COMMUNICATION_EVENT_TYPES = [
  "reservation.created",
  "reservation.confirmed",
  "reservation.cancelled",
  "reservation.payment_pending",
  "reservation.payment_confirmed",
  "reservation.payment_timeout",
  "reservation.checkin_due",
  "reservation.checked_in",
  "reservation.checkout_due",
  "reservation.checked_out",
  "reservation.no_show",
  "room.cleaning_required",
  "room.cleaning_completed",
] as const;

export type CommunicationEventType = (typeof COMMUNICATION_EVENT_TYPES)[number];

export const COMMUNICATION_CHANNELS = [
  "in_app",
  "email",
  "whatsapp_future",
  "push_future",
] as const;

export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];

export const COMMUNICATION_RECIPIENT_TYPES = [
  "guest",
  "property_staff",
  "owner",
  "manager",
] as const;

export type CommunicationRecipientType = (typeof COMMUNICATION_RECIPIENT_TYPES)[number];
export type CommunicationNotificationRecipientType = CommunicationRecipientType | "platform";

export const COMMUNICATION_OUTBOX_STATUSES = [
  "pending",
  "ready",
  "sent",
  "failed",
  "skipped",
  "disabled",
  "disabled_provider",
] as const;

export type CommunicationOutboxStatus = (typeof COMMUNICATION_OUTBOX_STATUSES)[number];

export type CommunicationTemplateVariable = {
  key: string;
  label: string;
  description: string;
  category: "guest" | "reservation" | "payment" | "property" | "policy";
};

export const OFFICIAL_TEMPLATE_VARIABLES: CommunicationTemplateVariable[] = [
  { key: "guest_name", label: "Nome do hospede", description: "Nome completo do hospede principal.", category: "guest" },
  { key: "booking_id", label: "Codigo da reserva", description: "Codigo comercial da reserva.", category: "reservation" },
  { key: "reservation_id", label: "ID da reserva", description: "Identificador interno da reserva.", category: "reservation" },
  { key: "property_name", label: "Nome da propriedade", description: "Nome publico da propriedade.", category: "property" },
  { key: "room_name", label: "Unidade", description: "Nome ou numero da unidade.", category: "reservation" },
  { key: "room_type_name", label: "Tipo de acomodacao", description: "Nome do tipo de quarto.", category: "reservation" },
  { key: "check_in_date", label: "Check-in", description: "Data de entrada.", category: "reservation" },
  { key: "check_out_date", label: "Check-out", description: "Data de saida.", category: "reservation" },
  { key: "nights", label: "Noites", description: "Quantidade de noites.", category: "reservation" },
  { key: "adults", label: "Adultos", description: "Quantidade de adultos.", category: "reservation" },
  { key: "children", label: "Criancas", description: "Quantidade de criancas.", category: "reservation" },
  { key: "total_amount", label: "Total", description: "Valor total formatado.", category: "payment" },
  { key: "paid_amount", label: "Pago", description: "Valor pago formatado.", category: "payment" },
  { key: "balance_due", label: "Saldo", description: "Saldo pendente formatado.", category: "payment" },
  { key: "payment_due_at", label: "Prazo de pagamento", description: "Data/hora limite para pagamento.", category: "payment" },
  { key: "payment_link", label: "Link de pagamento", description: "Link seguro de pagamento, quando existir.", category: "payment" },
  { key: "pix_key", label: "Chave Pix", description: "Chave Pix configurada ou instruida pela propriedade.", category: "payment" },
  { key: "property_whatsapp", label: "WhatsApp da propriedade", description: "Contato WhatsApp publico.", category: "property" },
  { key: "property_email", label: "E-mail da propriedade", description: "E-mail publico da propriedade.", category: "property" },
  { key: "cancellation_policy", label: "Politica de cancelamento", description: "Politica configurada no Roomix Direct.", category: "policy" },
  { key: "checkin_instructions", label: "Instrucoes de check-in", description: "Instrucoes de chegada.", category: "policy" },
  { key: "checkout_instructions", label: "Instrucoes de check-out", description: "Instrucoes de saida.", category: "policy" },
];

const OFFICIAL_VARIABLE_KEYS = new Set(OFFICIAL_TEMPLATE_VARIABLES.map((variable) => variable.key));
const VARIABLE_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const UNSAFE_VARIABLE_RE = /\{\{\s*([^}]+?)\s*\}\}/g;
const DANGEROUS_VARIABLE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type CommunicationTemplateRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  title: string;
  type: string;
  eventType: string;
  language: string;
  subject: string;
  body: string;
  active: boolean;
  variables: string[];
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CommunicationAutomationRuleRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  eventType: CommunicationEventType;
  channel: CommunicationChannel;
  templateId: string | null;
  recipientType: CommunicationRecipientType;
  active: boolean;
  delayMinutes: number;
  conditions: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type CommunicationNotificationRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  reservationId: string | null;
  eventType: string;
  source: string | null;
  title: string;
  summary: string;
  linkUrl: string | null;
  recipientType: CommunicationNotificationRecipientType;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type CommunicationOutboxRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  reservationId: string | null;
  eventType: CommunicationEventType;
  channel: CommunicationChannel;
  recipientType: CommunicationRecipientType;
  recipientEmail: string | null;
  recipientPhone: string | null;
  templateId: string | null;
  subject: string | null;
  bodyRendered: string | null;
  status: CommunicationOutboxStatus;
  scheduledAt: string;
  sentAt: string | null;
  failedReason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type CommunicationPreviewResult = {
  subject: string;
  body: string;
  variablesUsed: string[];
  missingVariables: string[];
  unknownVariables: string[];
  unsafeVariables: string[];
  warnings: Array<{ code: string; message: string; variables: string[] }>;
};

export type CommunicationTemplateInput = {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  eventType?: unknown;
  event_type?: unknown;
  language?: unknown;
  lang?: unknown;
  subject?: unknown;
  body?: unknown;
  active?: unknown;
};

export type CommunicationAutomationRuleInput = {
  id?: unknown;
  eventType?: unknown;
  event_type?: unknown;
  channel?: unknown;
  templateId?: unknown;
  template_id?: unknown;
  recipientType?: unknown;
  recipient_type?: unknown;
  active?: unknown;
  delayMinutes?: unknown;
  delay_minutes?: unknown;
  offsetValue?: unknown;
  offsetUnit?: unknown;
  conditions?: unknown;
};

export type CommunicationEventInput = {
  eventType: CommunicationEventType;
  reservationId?: string | null;
  source?: string | null;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string | null;
};

export type CommunicationEventResult = {
  eventId: string;
  eventCreated: boolean;
  idempotencyKey: string | null;
  notifications: CommunicationNotificationRecord[];
  outbox: CommunicationOutboxRecord[];
  skippedRules: Array<{ ruleId: string; reason: string }>;
};

export type CommunicationAutomationDrainOptions = {
  now?: Date | string;
  lookaheadHours?: number;
  batchSize?: number;
  triggeredBy?: "manual" | "worker" | "api";
};

export type CommunicationEmailDeliveryOptions = {
  now?: Date | string;
  limit?: number;
};

export type CommunicationAutomationDrainEventSummary = {
  eventType: CommunicationEventType;
  propertyId: string;
  reservationId: string;
  schedulerKey: string;
  status: "emitted" | "duplicate" | "failed";
  notificationsCreated: number;
  outboxCreated: number;
  skippedRules: number;
  error?: string;
};

export type CommunicationAutomationDrainSummary = {
  startedAt: string;
  finishedAt: string;
  provider: DatabaseProvider;
  lookaheadHours: number;
  batchSize: number;
  scanned: number;
  eligible: number;
  emitted: number;
  duplicates: number;
  failed: number;
  notificationsCreated: number;
  outboxCreated: number;
  events: CommunicationAutomationDrainEventSummary[];
  emailDelivery: CommunicationEmailDeliverySummary;
};

export type CommunicationEmailDeliverySummary = {
  scanned: number;
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
  provider: string;
  realSendEnabled: boolean;
  events: Array<{
    outboxId: string;
    propertyId: string;
    eventType: CommunicationEventType;
    status: "sent" | "failed" | "skipped";
    reason?: string;
  }>;
};

export type CommunicationAutomationWorkerOptions = {
  enabled: boolean;
  intervalMs: number;
  batchSize: number;
  lookaheadHours: number;
};

export type CommunicationAutomationPropertyStatus = {
  propertyId: string;
  lastDrainAt: string | null;
  recentEventsCount: number;
  outboxByStatus: Record<CommunicationOutboxStatus, number>;
  channels: {
    email: { configured: boolean; realSendEnabled: boolean };
    whatsapp: { status: "future_disabled" };
    push: { status: "future_disabled" };
  };
};

export type NotificationPreferenceRecord = {
  propertyId: string;
  userId: string;
  soundEnabled: boolean;
  updatedAt: string;
};

export type CommunicationAutomationStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  getCatalog(): Promise<{
    events: CommunicationEventType[];
    variables: CommunicationTemplateVariable[];
    channels: CommunicationChannel[];
    recipientTypes: CommunicationRecipientType[];
    defaultTemplates: Array<Omit<DefaultCommunicationTemplate, "id">>;
    futureContracts: {
      whatsapp: Record<string, unknown>;
      push: Record<string, unknown>;
    };
    agent: Record<string, unknown>;
  }>;
  listTemplates(context: AuthContext, propertyId: string): Promise<CommunicationTemplateRecord[]>;
  createTemplate(context: AuthContext, propertyId: string, input: CommunicationTemplateInput): Promise<CommunicationTemplateRecord>;
  updateTemplate(context: AuthContext, propertyId: string, templateId: string, input: CommunicationTemplateInput): Promise<CommunicationTemplateRecord>;
  deleteTemplate(context: AuthContext, propertyId: string, templateId: string): Promise<{ id: string; deleted: true }>;
  previewTemplate(
    context: AuthContext,
    propertyId: string,
    input: CommunicationTemplateInput & { templateId?: unknown; reservationId?: unknown },
  ): Promise<CommunicationPreviewResult>;
  listAutomationRules(context: AuthContext, propertyId: string): Promise<CommunicationAutomationRuleRecord[]>;
  createAutomationRule(
    context: AuthContext,
    propertyId: string,
    input: CommunicationAutomationRuleInput,
  ): Promise<CommunicationAutomationRuleRecord>;
  updateAutomationRule(
    context: AuthContext,
    propertyId: string,
    ruleId: string,
    input: CommunicationAutomationRuleInput,
  ): Promise<CommunicationAutomationRuleRecord>;
  deleteAutomationRule(context: AuthContext, propertyId: string, ruleId: string): Promise<{ id: string; deleted: true }>;
  getAutomationStatus(context: AuthContext, propertyId: string): Promise<CommunicationAutomationPropertyStatus>;
  listOutbox(context: AuthContext, propertyId: string, limit?: number): Promise<CommunicationOutboxRecord[]>;
  listNotifications(context: AuthContext, propertyId: string, limit?: number): Promise<CommunicationNotificationRecord[]>;
  getNotificationPreference(context: AuthContext, propertyId: string): Promise<NotificationPreferenceRecord>;
  updateNotificationPreference(context: AuthContext, propertyId: string, soundEnabled: boolean): Promise<NotificationPreferenceRecord>;
  emitReservationEvent(context: AuthContext, propertyId: string, input: CommunicationEventInput): Promise<CommunicationEventResult>;
  drainScheduledEvents(context: AuthContext, options?: CommunicationAutomationDrainOptions): Promise<CommunicationAutomationDrainSummary>;
  deliverReadyEmailOutbox(context: AuthContext, options?: CommunicationEmailDeliveryOptions): Promise<CommunicationEmailDeliverySummary>;
};

type DefaultCommunicationTemplate = {
  id: string;
  title: string;
  type: string;
  eventType: CommunicationEventType;
  language: string;
  subject: string;
  body: string;
  active: boolean;
};

const DEFAULT_TEMPLATES: DefaultCommunicationTemplate[] = [
  {
    id: "reservation-confirmed",
    title: "Confirmacao de reserva",
    type: "new-reservation",
    eventType: "reservation.confirmed",
    language: "pt-BR",
    subject: "Reserva confirmada - {{property_name}}",
    body:
      "Ola {{guest_name}},\n\nSua reserva {{booking_id}} esta confirmada em {{property_name}}.\n\nCheck-in: {{check_in_date}}\nCheck-out: {{check_out_date}}\nAcomodacao: {{room_type_name}} - {{room_name}}\nTotal: {{total_amount}}\n\nPolitica: {{cancellation_policy}}\nContato: {{property_email}} {{property_whatsapp}}\n\nAte breve.",
    active: true,
  },
  {
    id: "reservation-payment-pending",
    title: "Reserva aguardando pagamento",
    type: "payment-pending",
    eventType: "reservation.payment_pending",
    language: "pt-BR",
    subject: "Pagamento pendente da reserva {{booking_id}}",
    body:
      "Ola {{guest_name}},\n\nRecebemos sua reserva {{booking_id}} em {{property_name}} e ela aguarda pagamento.\n\nPrazo: {{payment_due_at}}\nPix/instrucoes: {{pix_key}}\nLink de pagamento: {{payment_link}}\nSaldo: {{balance_due}}\n\nSe precisar de ajuda, fale com {{property_email}} {{property_whatsapp}}.",
    active: true,
  },
  {
    id: "reservation-payment-confirmed",
    title: "Pagamento confirmado",
    type: "payment-confirmed",
    eventType: "reservation.payment_confirmed",
    language: "pt-BR",
    subject: "Pagamento confirmado - reserva {{booking_id}}",
    body:
      "Ola {{guest_name}},\n\nConfirmamos o recebimento do pagamento da reserva {{booking_id}}.\n\nCheck-in: {{check_in_date}}\nCheck-out: {{check_out_date}}\nTotal: {{total_amount}}\nPago: {{paid_amount}}\n\nObrigado por escolher {{property_name}}.",
    active: true,
  },
  {
    id: "reservation-payment-timeout",
    title: "Reserva cancelada por falta de pagamento",
    type: "payment-timeout",
    eventType: "reservation.payment_timeout",
    language: "pt-BR",
    subject: "Reserva {{booking_id}} cancelada",
    body:
      "Ola {{guest_name}},\n\nA reserva {{booking_id}} foi cancelada porque o pagamento nao foi confirmado ate {{payment_due_at}}.\n\nVoce pode fazer uma nova reserva com {{property_name}} quando desejar.\n\nContato: {{property_email}} {{property_whatsapp}}.",
    active: true,
  },
  {
    id: "checkin-reminder",
    title: "Lembrete de check-in",
    type: "welcome",
    eventType: "reservation.checkin_due",
    language: "pt-BR",
    subject: "Seu check-in em {{property_name}}",
    body:
      "Ola {{guest_name}},\n\nSeu check-in esta previsto para {{check_in_date}}.\n\nInstrucoes: {{checkin_instructions}}\nAcomodacao: {{room_type_name}} - {{room_name}}\n\nEstamos esperando voce.",
    active: true,
  },
  {
    id: "checkout-reminder",
    title: "Lembrete de check-out",
    type: "pre-check-out",
    eventType: "reservation.checkout_due",
    language: "pt-BR",
    subject: "Check-out da reserva {{booking_id}}",
    body:
      "Ola {{guest_name}},\n\nSeu check-out esta previsto para {{check_out_date}}.\n\nInstrucoes: {{checkout_instructions}}\n\nObrigado por se hospedar em {{property_name}}.",
    active: true,
  },
  {
    id: "post-stay",
    title: "Pos-estadia",
    type: "goodbye",
    eventType: "reservation.checked_out",
    language: "pt-BR",
    subject: "Obrigado pela estadia em {{property_name}}",
    body:
      "Ola {{guest_name}},\n\nObrigado por escolher {{property_name}}. Esperamos que sua estadia da reserva {{booking_id}} tenha sido excelente.\n\nEm breve poderemos enviar um convite de avaliacao.\n\nAte a proxima.",
    active: true,
  },
];

const DEFAULT_RULES: Array<Omit<CommunicationAutomationRuleRecord, "tenantId" | "organizationId" | "propertyId" | "createdAt" | "updatedAt">> = [
  {
    id: "rule-in-app-reservation-created",
    eventType: "reservation.created",
    channel: "in_app",
    templateId: null,
    recipientType: "property_staff",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-email-reservation-created-confirmed",
    eventType: "reservation.created",
    channel: "email",
    templateId: "reservation-confirmed",
    recipientType: "guest",
    active: true,
    delayMinutes: 0,
    conditions: { status: "confirmed" },
  },
  {
    id: "rule-email-reservation-payment-pending",
    eventType: "reservation.created",
    channel: "email",
    templateId: "reservation-payment-pending",
    recipientType: "guest",
    active: true,
    delayMinutes: 0,
    conditions: { payment_status: "manual_pending" },
  },
  {
    id: "rule-email-payment-confirmed",
    eventType: "reservation.payment_confirmed",
    channel: "email",
    templateId: "reservation-payment-confirmed",
    recipientType: "guest",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-email-payment-timeout",
    eventType: "reservation.payment_timeout",
    channel: "email",
    templateId: "reservation-payment-timeout",
    recipientType: "guest",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-in-app-payment-timeout",
    eventType: "reservation.payment_timeout",
    channel: "in_app",
    templateId: null,
    recipientType: "property_staff",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-in-app-checkin-due",
    eventType: "reservation.checkin_due",
    channel: "in_app",
    templateId: null,
    recipientType: "property_staff",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-email-checkin-due",
    eventType: "reservation.checkin_due",
    channel: "email",
    templateId: "checkin-reminder",
    recipientType: "guest",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-in-app-checkout-due",
    eventType: "reservation.checkout_due",
    channel: "in_app",
    templateId: null,
    recipientType: "property_staff",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-email-checkout-due",
    eventType: "reservation.checkout_due",
    channel: "email",
    templateId: "checkout-reminder",
    recipientType: "guest",
    active: true,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-whatsapp-future-reservation-created",
    eventType: "reservation.created",
    channel: "whatsapp_future",
    templateId: "reservation-confirmed",
    recipientType: "guest",
    active: false,
    delayMinutes: 0,
    conditions: {},
  },
  {
    id: "rule-push-future-checkin",
    eventType: "reservation.checkin_due",
    channel: "push_future",
    templateId: "checkin-reminder",
    recipientType: "guest",
    active: false,
    delayMinutes: 0,
    conditions: {},
  },
];

type PropertyScopeRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id?: string;
  name?: string;
  currency?: string;
};

type ReservationContextRow = {
  reservation_id: string | null;
  reservation_code: string | null;
  reservation_status: string | null;
  source: string | null;
  check_in_date: string | Date | null;
  check_out_date: string | Date | null;
  adults: number | string | null;
  children: number | string | null;
  total_amount: number | string | null;
  paid_amount: number | string | null;
  payment_status: string | null;
  payment_due_at: string | Date | null;
  guest_name: string | null;
  guest_email: string | null;
  guest_phone: string | null;
  room_name: string | null;
  room_number: string | null;
  room_type_name: string | null;
  property_name: string | null;
  property_currency: string | null;
  settings_json?: string | Record<string, unknown> | null;
  metadata?: string | Record<string, unknown> | null;
};

type SchedulerCandidateRow = {
  tenant_id: string;
  organization_id: string;
  workspace_id?: string | null;
  property_id: string;
  reservation_id: string;
  event_type: CommunicationEventType;
  scheduled_for: string | Date | null;
  window_key: string | Date | null;
  source?: string | null;
};

type EmailOutboxDeliveryRow = {
  id: string;
  property_id: string;
  event_type: CommunicationEventType;
  recipient_email: string | null;
  subject: string | null;
  body_rendered: string | null;
  metadata_json?: string | Record<string, unknown> | null;
};

const nowIso = () => new Date().toISOString();

const cleanText = (value: unknown, max = 2000) => {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\u0000/g, "").trim().slice(0, max);
};

const cleanNullableText = (value: unknown, max = 2000) => {
  const text = cleanText(value, max);
  return text || null;
};

const parseJsonObject = (value: unknown): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

const parseStringArray = (value: unknown): string[] => {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
};

const toDateString = (value: string | Date | null | undefined) => {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

const toIsoString = (value: string | Date | null | undefined) => {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
};

const daysBetween = (start: string, end: string) => {
  const startMs = new Date(`${start}T00:00:00.000Z`).getTime();
  const endMs = new Date(`${end}T00:00:00.000Z`).getTime();
  const days = Math.round((endMs - startMs) / 86400000);
  return Number.isFinite(days) && days > 0 ? days : 0;
};

const formatMoney = (amount: number | null, currency = "BRL") => {
  if (amount === null || !Number.isFinite(amount)) return "";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(amount);
};

const toNumberOrNull = (value: unknown) => {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
};

const normalizeLanguageCode = (value: unknown) => {
  const text = cleanText(value, 16);
  return ["pt-BR", "en", "es"].includes(text) ? text : "pt-BR";
};

const isCommunicationEventType = (value: unknown): value is CommunicationEventType =>
  COMMUNICATION_EVENT_TYPES.includes(value as CommunicationEventType);

const isCommunicationChannel = (value: unknown): value is CommunicationChannel =>
  COMMUNICATION_CHANNELS.includes(value as CommunicationChannel);

const isRecipientType = (value: unknown): value is CommunicationRecipientType =>
  COMMUNICATION_RECIPIENT_TYPES.includes(value as CommunicationRecipientType);

const assertSafeVariableReferences = (subject: string, body: string) => {
  const unsafe = findUnsafeVariableReferences(`${subject}\n${body}`);
  if (unsafe.length > 0) {
    throw new SecurityError(400, "COMMUNICATION_TEMPLATE_VARIABLE_INVALID");
  }
};

const extractVariables = (text: string) => {
  const variables = new Set<string>();
  for (const match of text.matchAll(VARIABLE_RE)) {
    variables.add(match[1]);
  }
  return [...variables];
};

const findUnsafeVariableReferences = (text: string) => {
  const unsafe = new Set<string>();
  for (const match of text.matchAll(UNSAFE_VARIABLE_RE)) {
    const raw = String(match[1] || "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) || DANGEROUS_VARIABLE_KEYS.has(raw)) {
      unsafe.add(raw);
    }
  }
  return [...unsafe];
};

const normalizeTemplateInput = (
  context: AuthContext,
  property: PropertyScopeRow,
  input: CommunicationTemplateInput,
  existing?: CommunicationTemplateRecord,
) => {
  const eventType = input.eventType ?? input.event_type ?? existing?.eventType ?? "reservation.confirmed";
  if (!isCommunicationEventType(eventType)) throw new SecurityError(400, "COMMUNICATION_EVENT_INVALID");
  const title = cleanText(input.title ?? existing?.title, 160);
  if (!title) throw new SecurityError(400, "COMMUNICATION_TEMPLATE_TITLE_REQUIRED");
  const subject = cleanText(input.subject ?? existing?.subject, 300);
  const body = cleanText(input.body ?? existing?.body, 12000);
  if (!body) throw new SecurityError(400, "COMMUNICATION_TEMPLATE_BODY_REQUIRED");
  assertSafeVariableReferences(subject, body);
  const variables = extractVariables(`${subject}\n${body}`).filter((variable) => OFFICIAL_VARIABLE_KEYS.has(variable));
  const id =
    existing?.id ||
    cleanText(input.id, 120) ||
    `tpl-${property.id}-${crypto.randomUUID().slice(0, 8)}`;
  return {
    id,
    tenantId: property.tenant_id || context.tenantId,
    organizationId: property.organization_id || context.organizationId,
    propertyId: property.id,
    title,
    type: cleanText(input.type ?? existing?.type ?? "other", 80) || "other",
    eventType,
    language: normalizeLanguageCode(input.language ?? input.lang ?? existing?.language),
    subject,
    body,
    active:
      input.active === undefined
        ? existing?.active ?? true
        : input.active === true || input.active === "true" || input.active === 1,
    variables,
  };
};

const delayToMinutes = (value: unknown, unit: unknown) => {
  const raw = Number(value || 0);
  const amount = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  const unitText = cleanText(unit, 20);
  if (unitText === "days") return amount * 1440;
  if (unitText === "hours") return amount * 60;
  return amount;
};

const sanitizeConditions = (value: unknown) => {
  const source = parseJsonObject(value);
  const allowed = new Set(["source", "payment_status", "status"]);
  return Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => allowed.has(key))
      .map(([key, entry]) => {
        if (Array.isArray(entry)) {
          return [key, entry.map((item) => cleanText(item, 80)).filter(Boolean).slice(0, 20)];
        }
        return [key, cleanText(entry, 80)];
      })
      .filter(([, entry]) => Array.isArray(entry) ? entry.length > 0 : Boolean(entry)),
  );
};

const normalizeRuleInput = (
  context: AuthContext,
  property: PropertyScopeRow,
  input: CommunicationAutomationRuleInput,
  existing?: CommunicationAutomationRuleRecord,
) => {
  const eventType = input.eventType ?? input.event_type ?? existing?.eventType ?? "reservation.created";
  if (!isCommunicationEventType(eventType)) throw new SecurityError(400, "COMMUNICATION_EVENT_INVALID");
  const channel = input.channel ?? existing?.channel ?? "email";
  if (!isCommunicationChannel(channel)) throw new SecurityError(400, "COMMUNICATION_CHANNEL_INVALID");
  const recipientType = input.recipientType ?? input.recipient_type ?? existing?.recipientType ?? "guest";
  if (!isRecipientType(recipientType)) throw new SecurityError(400, "COMMUNICATION_RECIPIENT_INVALID");
  const delayMinutes =
    input.delayMinutes !== undefined || input.delay_minutes !== undefined
      ? Math.max(0, Math.min(60 * 24 * 30, Math.round(Number(input.delayMinutes ?? input.delay_minutes) || 0)))
      : input.offsetValue !== undefined
        ? delayToMinutes(input.offsetValue, input.offsetUnit)
        : existing?.delayMinutes ?? 0;
  return {
    id: existing?.id || cleanText(input.id, 120) || `rule-${property.id}-${crypto.randomUUID().slice(0, 8)}`,
    tenantId: property.tenant_id || context.tenantId,
    organizationId: property.organization_id || context.organizationId,
    propertyId: property.id,
    eventType,
    channel,
    templateId: cleanNullableText(input.templateId ?? input.template_id ?? existing?.templateId, 160),
    recipientType,
    active:
      input.active === undefined
        ? existing?.active ?? true
        : input.active === true || input.active === "true" || input.active === 1,
    delayMinutes,
    conditions: input.conditions === undefined ? existing?.conditions || {} : sanitizeConditions(input.conditions),
  };
};

const templateFromRow = (row: {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  title: string;
  type: string;
  event_type: string;
  language: string;
  subject: string;
  body: string;
  active: boolean | number;
  variables_json?: string | string[] | null;
  is_default: boolean | number;
  created_at: string | Date;
  updated_at: string | Date;
}): CommunicationTemplateRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  title: row.title,
  type: row.type,
  eventType: isCommunicationEventType(row.event_type) ? row.event_type : "reservation.confirmed",
  language: row.language || "pt-BR",
  subject: row.subject,
  body: row.body,
  active: row.active === true || row.active === 1,
  variables: parseStringArray(row.variables_json),
  isDefault: row.is_default === true || row.is_default === 1,
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const ruleFromRow = (row: {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  event_type: string;
  channel: string;
  template_id?: string | null;
  recipient_type: string;
  active: boolean | number;
  delay_minutes: number | string;
  conditions_json?: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
}): CommunicationAutomationRuleRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  eventType: isCommunicationEventType(row.event_type) ? row.event_type : "reservation.created",
  channel: isCommunicationChannel(row.channel) ? row.channel : "email",
  templateId: row.template_id || null,
  recipientType: isRecipientType(row.recipient_type) ? row.recipient_type : "guest",
  active: row.active === true || row.active === 1,
  delayMinutes: Number(row.delay_minutes || 0),
  conditions: parseJsonObject(row.conditions_json),
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const notificationFromRow = (row: {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  reservation_id?: string | null;
  event_type: string;
  source?: string | null;
  title: string;
  summary: string;
  link_url?: string | null;
  recipient_type: string;
  metadata_json?: string | Record<string, unknown> | null;
  created_at: string | Date;
}): CommunicationNotificationRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  reservationId: row.reservation_id || null,
  eventType: row.event_type || "reservation.created",
  source: row.source || null,
  title: row.title,
  summary: row.summary,
  linkUrl: row.link_url || null,
  recipientType: row.recipient_type === "platform" ? "platform" : isRecipientType(row.recipient_type) ? row.recipient_type : "property_staff",
  metadata: parseJsonObject(row.metadata_json),
  createdAt: toIsoString(row.created_at),
});

const outboxFromRow = (row: {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  reservation_id?: string | null;
  event_type: string;
  channel: string;
  recipient_type: string;
  recipient_email?: string | null;
  recipient_phone?: string | null;
  template_id?: string | null;
  subject?: string | null;
  body_rendered?: string | null;
  status: string;
  scheduled_at: string | Date;
  sent_at?: string | Date | null;
  failed_reason?: string | null;
  metadata_json?: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
}): CommunicationOutboxRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  reservationId: row.reservation_id || null,
  eventType: isCommunicationEventType(row.event_type) ? row.event_type : "reservation.created",
  channel: isCommunicationChannel(row.channel) ? row.channel : "email",
  recipientType: isRecipientType(row.recipient_type) ? row.recipient_type : "guest",
  recipientEmail: row.recipient_email || null,
  recipientPhone: row.recipient_phone || null,
  templateId: row.template_id || null,
  subject: row.subject || null,
  bodyRendered: row.body_rendered || null,
  status: COMMUNICATION_OUTBOX_STATUSES.includes(row.status as CommunicationOutboxStatus)
    ? row.status as CommunicationOutboxStatus
    : "pending",
  scheduledAt: toIsoString(row.scheduled_at),
  sentAt: row.sent_at ? toIsoString(row.sent_at) : null,
  failedReason: row.failed_reason || null,
  metadata: parseJsonObject(row.metadata_json),
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const isEmailProviderConfigured = () => getEmailProviderInfo().configured;

const canUseRealEmailProvider = () => {
  const providerConfigured = isEmailProviderConfigured();
  const explicitRealSend =
    process.env.ROOMIX_EMAIL_REAL_SEND === "true" &&
    (process.env.ROOMIX_ALLOW_REAL_EMAIL === "true" ||
      process.env.ROOMIX_ALLOW_STAGING_REAL_EMAIL === "true");
  return providerConfigured && explicitRealSend;
};

const emailOutboxStatus = (): CommunicationOutboxStatus =>
  canUseRealEmailProvider() ? "ready" : "disabled_provider";

const emailDisabledReason = () =>
  canUseRealEmailProvider() ? null : "EMAIL_PROVIDER_NOT_CONFIGURED_OR_REAL_SEND_DISABLED";

const getCommunicationChannelStatus = (): CommunicationAutomationPropertyStatus["channels"] => ({
  email: { configured: isEmailProviderConfigured(), realSendEnabled: canUseRealEmailProvider() },
  whatsapp: { status: "future_disabled" },
  push: { status: "future_disabled" },
});

const emptyEmailDeliverySummary = (): CommunicationEmailDeliverySummary => ({
  scanned: 0,
  attempted: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
  provider: getEmailProviderInfo().provider,
  realSendEnabled: canUseRealEmailProvider(),
  events: [],
});

const emptyOutboxStatusCounts = (): Record<CommunicationOutboxStatus, number> =>
  COMMUNICATION_OUTBOX_STATUSES.reduce(
    (counts, status) => ({ ...counts, [status]: 0 }),
    {} as Record<CommunicationOutboxStatus, number>,
  );

const buildOutboxStatusCounts = (
  rows: Array<{ status: string; count: number | string | bigint }>,
): Record<CommunicationOutboxStatus, number> => {
  const counts = emptyOutboxStatusCounts();
  for (const row of rows) {
    if (COMMUNICATION_OUTBOX_STATUSES.includes(row.status as CommunicationOutboxStatus)) {
      counts[row.status as CommunicationOutboxStatus] = Number(row.count || 0);
    }
  }
  return counts;
};

const buildAutomationPropertyStatus = (
  property: PropertyScopeRow,
  outboxRows: Array<{ status: string; count: number | string | bigint }>,
  recentEventsCount: number | string | bigint | null | undefined,
  lastDrainAt: string | Date | null | undefined,
): CommunicationAutomationPropertyStatus => ({
  propertyId: property.id,
  lastDrainAt: lastDrainAt ? toIsoString(lastDrainAt) : null,
  recentEventsCount: Number(recentEventsCount || 0),
  outboxByStatus: buildOutboxStatusCounts(outboxRows),
  channels: getCommunicationChannelStatus(),
});

const futureContractMetadata = (channel: CommunicationChannel) =>
  channel === "whatsapp_future"
    ? {
        whatsapp_enabled: false,
        provider: null,
        templateName: null,
        language: "pt_BR",
        variables: [],
        opt_in_required: true,
        status: "future_disabled",
      }
    : channel === "push_future"
      ? {
          push_enabled: false,
          device_tokens: [],
          supported_events: ["reservation.created", "reservation.payment_pending", "reservation.checkin_due"],
          status: "future_disabled",
        }
      : {};

const addMinutes = (date: Date, minutes: number) => {
  const next = new Date(date);
  next.setMinutes(next.getMinutes() + minutes);
  return next;
};

const addHours = (date: Date, hours: number) => {
  const next = new Date(date);
  next.setHours(next.getHours() + hours);
  return next;
};

const parseWorkerBoolean = (value: unknown, fallback = false) => {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
};

const parseWorkerNumber = (value: unknown, fallback: number, min: number, max: number) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
};

export const readCommunicationAutomationWorkerOptions = (
  env: NodeJS.ProcessEnv = process.env,
): CommunicationAutomationWorkerOptions => ({
  enabled: parseWorkerBoolean(env.COMMUNICATION_AUTOMATION_WORKER_ENABLED, false),
  intervalMs: parseWorkerNumber(env.COMMUNICATION_AUTOMATION_WORKER_INTERVAL_MS, 60_000, 5_000, 60 * 60 * 1000),
  batchSize: parseWorkerNumber(env.COMMUNICATION_AUTOMATION_WORKER_BATCH_SIZE, 50, 1, 500),
  lookaheadHours: parseWorkerNumber(env.COMMUNICATION_AUTOMATION_LOOKAHEAD_HOURS, 48, 1, 24 * 14),
});

const renderText = (
  text: string,
  values: Record<string, string>,
  missingVariables: Set<string>,
  unknownVariables: Set<string>,
  unsafeVariables: Set<string>,
) =>
  text.replace(UNSAFE_VARIABLE_RE, (full, raw) => {
    const variable = String(raw || "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable) || DANGEROUS_VARIABLE_KEYS.has(variable)) {
      unsafeVariables.add(variable);
      return full;
    }
    if (!OFFICIAL_VARIABLE_KEYS.has(variable)) {
      unknownVariables.add(variable);
      return full;
    }
    const value = values[variable];
    if (value === undefined || value === null || value === "") {
      missingVariables.add(variable);
      return "";
    }
    return value;
  });

const buildWarnings = (missingVariables: Set<string>, unknownVariables: Set<string>, unsafeVariables: Set<string>) => {
  const warnings: CommunicationPreviewResult["warnings"] = [];
  if (missingVariables.size > 0) {
    warnings.push({
      code: "COMMUNICATION_VARIABLE_MISSING",
      message: "Uma ou mais variaveis oficiais nao possuem valor para este preview.",
      variables: [...missingVariables],
    });
  }
  if (unknownVariables.size > 0) {
    warnings.push({
      code: "COMMUNICATION_VARIABLE_UNKNOWN",
      message: "O template usa variaveis que nao fazem parte da biblioteca oficial.",
      variables: [...unknownVariables],
    });
  }
  if (unsafeVariables.size > 0) {
    warnings.push({
      code: "COMMUNICATION_VARIABLE_UNSAFE",
      message: "O template contem variaveis inseguras e elas nao serao resolvidas.",
      variables: [...unsafeVariables],
    });
  }
  return warnings;
};

const renderTemplate = (
  subject: string,
  body: string,
  values: Record<string, string>,
): CommunicationPreviewResult => {
  const missingVariables = new Set<string>();
  const unknownVariables = new Set<string>();
  const unsafeVariables = new Set<string>();
  const renderedSubject = renderText(subject, values, missingVariables, unknownVariables, unsafeVariables);
  const renderedBody = renderText(body, values, missingVariables, unknownVariables, unsafeVariables);
  const variablesUsed = extractVariables(`${subject}\n${body}`).filter((variable) => OFFICIAL_VARIABLE_KEYS.has(variable));
  return {
    subject: renderedSubject,
    body: renderedBody,
    variablesUsed: [...new Set(variablesUsed)],
    missingVariables: [...missingVariables],
    unknownVariables: [...unknownVariables],
    unsafeVariables: [...unsafeVariables],
    warnings: buildWarnings(missingVariables, unknownVariables, unsafeVariables),
  };
};

const getNestedText = (source: Record<string, unknown>, keys: string[]) => {
  let cursor: unknown = source;
  for (const key of keys) {
    if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return "";
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cleanText(cursor, 1000);
};

const valuesFromReservationContext = (row: ReservationContextRow | null, property?: PropertyScopeRow) => {
  const settings = parseJsonObject(row?.settings_json);
  const metadata = parseJsonObject(row?.metadata);
  const policies = parseJsonObject(settings.policies);
  const content = parseJsonObject(settings.content);
  const paymentConfig = parseJsonObject(settings.paymentConfig);
  const checkIn = toDateString(row?.check_in_date);
  const checkOut = toDateString(row?.check_out_date);
  const currency = row?.property_currency || property?.currency || "BRL";
  const total = toNumberOrNull(row?.total_amount);
  const paid = toNumberOrNull(row?.paid_amount) || 0;
  const balance = total === null ? null : Math.max(0, Math.round((total - paid) * 100) / 100);

  if (!row) {
    return {
      guest_name: "Hospede Exemplo",
      booking_id: "RES-EXEMPLO",
      reservation_id: "res-exemplo",
      property_name: property?.name || "Roomix Demo",
      room_name: "Suite Master",
      room_type_name: "Suite",
      check_in_date: "2026-07-12",
      check_out_date: "2026-07-15",
      nights: "3",
      adults: "2",
      children: "0",
      total_amount: formatMoney(850, property?.currency || "BRL"),
      paid_amount: formatMoney(0, property?.currency || "BRL"),
      balance_due: formatMoney(850, property?.currency || "BRL"),
      payment_due_at: "2026-07-10T18:00:00.000Z",
      payment_link: "",
      pix_key: "",
      property_whatsapp: "",
      property_email: "",
      cancellation_policy: "",
      checkin_instructions: "",
      checkout_instructions: "",
    };
  }

  return {
    guest_name: row.guest_name || "",
    booking_id: row.reservation_code || row.reservation_id || "",
    reservation_id: row.reservation_id || "",
    property_name: row.property_name || property?.name || "",
    room_name: row.room_name || row.room_number || "",
    room_type_name: row.room_type_name || "",
    check_in_date: checkIn,
    check_out_date: checkOut,
    nights: String(daysBetween(checkIn, checkOut)),
    adults: String(Number(row.adults || 0)),
    children: String(Number(row.children || 0)),
    total_amount: formatMoney(total, currency),
    paid_amount: formatMoney(paid, currency),
    balance_due: formatMoney(balance, currency),
    payment_due_at: toIsoString(row.payment_due_at),
    payment_link:
      cleanText(metadata.paymentLink || metadata.payment_link || paymentConfig.externalPaymentLink, 1000),
    pix_key:
      cleanText(metadata.pixKey || metadata.pix_key || paymentConfig.pixKey || paymentConfig.paymentInstructions, 1000),
    property_whatsapp:
      cleanText(content.contactWhatsapp || paymentConfig.proofWhatsapp || content.contactPhone, 120),
    property_email:
      cleanText(content.contactEmail || paymentConfig.proofEmail, 200),
    cancellation_policy:
      cleanText(policies.cancellationPolicy, 2000),
    checkin_instructions:
      cleanText(policies.checkInDetails || policies.generalInstructions || getNestedText(settings, ["content", "guestInstructions"]), 2000),
    checkout_instructions:
      cleanText(policies.checkOutDetails || policies.generalInstructions, 2000),
  };
};

const snapshotMatchesConditions = (snapshot: Record<string, unknown>, conditions: Record<string, unknown>) =>
  Object.entries(conditions).every(([key, expected]) => {
    const actual = cleanText(snapshot[key], 100).toLowerCase();
    const values = Array.isArray(expected) ? expected : [expected];
    return values.map((value) => cleanText(value, 100).toLowerCase()).includes(actual);
  });

const buildNotificationTitle = (eventType: CommunicationEventType) => {
  if (eventType === "reservation.created") return "Nova reserva recebida";
  if (eventType === "reservation.cancelled") return "Reserva cancelada";
  if (eventType === "reservation.payment_confirmed") return "Pagamento confirmado";
  if (eventType === "reservation.payment_timeout") return "Pagamento expirado";
  if (eventType === "reservation.checkin_due") return "Check-in proximo";
  if (eventType === "reservation.checkout_due") return "Check-out proximo";
  if (eventType === "room.cleaning_required") return "Limpeza requerida";
  if (eventType === "room.cleaning_completed") return "Limpeza concluida";
  return "Atualizacao de reserva";
};

const buildNotificationSummary = (row: ReservationContextRow | null, eventType: CommunicationEventType) => {
  if (!row) return eventType;
  const room = row.room_type_name || row.room_name || row.room_number || "Reserva";
  const period = `${toDateString(row.check_in_date)} a ${toDateString(row.check_out_date)}`;
  const total = formatMoney(toNumberOrNull(row.total_amount), row.property_currency || "BRL");
  const source = String(row.source || "roomix").toLowerCase() === "roomix_direct" ? "Roomix Direct" : cleanText(row.source || "PMS", 80);
  return [source, room, period, total].filter(Boolean).join(" · ");
};

const templateIdForProperty = (propertyId: string, defaultTemplateId: string) =>
  `tpl-${propertyId}-${defaultTemplateId}`;

const ruleIdForProperty = (propertyId: string, defaultRuleId: string) =>
  `${defaultRuleId}-${propertyId}`;

const normalizeSchedulerWindowKey = (value: string | Date | null | undefined) => {
  const text = toIsoString(value);
  return text || "unscheduled";
};

const schedulerKeyForCandidate = (candidate: SchedulerCandidateRow) =>
  [
    "scheduler",
    candidate.event_type,
    candidate.property_id,
    candidate.reservation_id,
    normalizeSchedulerWindowKey(candidate.window_key),
  ].join(":");

const createSchedulerContext = (
  candidate: Pick<SchedulerCandidateRow, "tenant_id" | "organization_id" | "workspace_id" | "property_id">,
  actor?: AuthContext,
): AuthContext => {
  const user: QaAuthUser = {
    id: actor?.actorUserId || "communication-automation-worker",
    name: actor?.user?.name || "Communication Automation Worker",
    email: actor?.user?.email || "communication-worker@roomix.system",
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    passwordHash: "",
    tenantId: candidate.tenant_id,
    organizationId: candidate.organization_id,
    workspaceId: candidate.workspace_id || `ws-${candidate.property_id}`,
    propertyIds: [candidate.property_id],
    activePropertyId: candidate.property_id,
    preferredLanguage: "pt-BR",
    sessionVersion: 1,
  };
  return {
    user,
    actorUserId: user.id,
    tenantId: user.tenantId,
    organizationId: user.organizationId,
    workspaceId: user.workspaceId,
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    permissions: permissionsForRole("SUPER_ADMIN_ROOMIX"),
    allowedPropertyIds: [candidate.property_id],
    activePropertyId: candidate.property_id,
    canAccessAllProperties: true,
    resolvedPropertyId: candidate.property_id,
  };
};

const normalizeDrainOptions = (options: CommunicationAutomationDrainOptions = {}) => {
  const envOptions = readCommunicationAutomationWorkerOptions();
  const now = options.now instanceof Date ? options.now : options.now ? new Date(String(options.now)) : new Date();
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  return {
    now: safeNow,
    lookaheadHours: parseWorkerNumber(options.lookaheadHours, envOptions.lookaheadHours, 1, 24 * 14),
    batchSize: parseWorkerNumber(options.batchSize, envOptions.batchSize, 1, 500),
    triggeredBy: options.triggeredBy || "manual" as const,
  };
};

const normalizeEmailDeliveryOptions = (options: CommunicationEmailDeliveryOptions = {}) => {
  const envOptions = readCommunicationAutomationWorkerOptions();
  const now = options.now instanceof Date ? options.now : options.now ? new Date(String(options.now)) : new Date();
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  return {
    now: safeNow,
    limit: parseWorkerNumber(options.limit, envOptions.batchSize, 1, 500),
  };
};

const cleanDeliveryReason = (value: unknown) =>
  cleanText(value, 300) || "EMAIL_DELIVERY_FAILED";

const withEmailDeliveryMetadata = (
  rawMetadata: string | Record<string, unknown> | null | undefined,
  patch: Record<string, unknown>,
) =>
  JSON.stringify({
    ...parseJsonObject(rawMetadata),
    emailDelivery: {
      provider: getEmailProviderInfo().provider,
      ...patch,
    },
  });

const emailDeliveryEvent = (
  row: EmailOutboxDeliveryRow,
  status: "sent" | "failed" | "skipped",
  reason?: string,
): CommunicationEmailDeliverySummary["events"][number] => ({
  outboxId: row.id,
  propertyId: row.property_id,
  eventType: isCommunicationEventType(row.event_type) ? row.event_type : "reservation.created",
  status,
  ...(reason ? { reason } : {}),
});

const emptyDrainSummary = (
  provider: DatabaseProvider,
  startedAt: string,
  lookaheadHours: number,
  batchSize: number,
): CommunicationAutomationDrainSummary => ({
  startedAt,
  finishedAt: startedAt,
  provider,
  lookaheadHours,
  batchSize,
  scanned: 0,
  eligible: 0,
  emitted: 0,
  duplicates: 0,
  failed: 0,
  notificationsCreated: 0,
  outboxCreated: 0,
  events: [],
  emailDelivery: emptyEmailDeliverySummary(),
});

const assertDrainAllowed = (context: AuthContext) => {
  if (context.securityRole !== "SUPER_ADMIN_ROOMIX") {
    throw new SecurityError(403, "SUPERADMIN_REQUIRED");
  }
};

const scopedDefaultTemplate = (property: PropertyScopeRow, template: DefaultCommunicationTemplate) => ({
  ...template,
  id: templateIdForProperty(property.id, template.id),
  tenantId: property.tenant_id,
  organizationId: property.organization_id,
  propertyId: property.id,
  variables: extractVariables(`${template.subject}\n${template.body}`).filter((variable) => OFFICIAL_VARIABLE_KEYS.has(variable)),
});

const scopedDefaultRule = (
  property: PropertyScopeRow,
  rule: Omit<CommunicationAutomationRuleRecord, "tenantId" | "organizationId" | "propertyId" | "createdAt" | "updatedAt">,
) => ({
  ...rule,
  id: ruleIdForProperty(property.id, rule.id),
  tenantId: property.tenant_id,
  organizationId: property.organization_id,
  propertyId: property.id,
  templateId: rule.templateId ? templateIdForProperty(property.id, rule.templateId) : null,
});

export function createSqliteCommunicationAutomationStore(db = openRoomixDatabase()): CommunicationAutomationStore {
  const getPropertyRow = (context: AuthContext, propertyId: string): PropertyScopeRow => {
    const row = db
      .prepare(
        `SELECT id, tenant_id, organization_id, workspace_id, name, currency
         FROM properties
         WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      )
      .get(propertyId, context.tenantId) as PropertyScopeRow | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const getTemplateRow = (context: AuthContext, propertyId: string, templateId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT * FROM communication_templates
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      )
      .get(templateId, propertyId, context.tenantId) as Parameters<typeof templateFromRow>[0] | undefined;
    if (!row) throw new SecurityError(404, "COMMUNICATION_TEMPLATE_NOT_FOUND");
    return templateFromRow(row);
  };

  const getRuleRow = (context: AuthContext, propertyId: string, ruleId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT * FROM communication_automation_rules
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      )
      .get(ruleId, propertyId, context.tenantId) as Parameters<typeof ruleFromRow>[0] | undefined;
    if (!row) throw new SecurityError(404, "COMMUNICATION_RULE_NOT_FOUND");
    return ruleFromRow(row);
  };

  const insertDefaultTemplate = (property: PropertyScopeRow, template: DefaultCommunicationTemplate) => {
    const scoped = scopedDefaultTemplate(property, template);
    db.prepare(
      `INSERT INTO communication_templates (
        id, tenant_id, organization_id, property_id, title, type, event_type, language,
        subject, body, active, variables_json, is_default, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(
      scoped.id,
      scoped.tenantId,
      scoped.organizationId,
      scoped.propertyId,
      scoped.title,
      scoped.type,
      scoped.eventType,
      scoped.language,
      scoped.subject,
      scoped.body,
      scoped.active ? 1 : 0,
      JSON.stringify(scoped.variables),
      nowIso(),
      nowIso(),
    );
  };

  const insertDefaultRule = (property: PropertyScopeRow, rule: typeof DEFAULT_RULES[number]) => {
    const scoped = scopedDefaultRule(property, rule);
    db.prepare(
      `INSERT INTO communication_automation_rules (
        id, tenant_id, organization_id, property_id, event_type, channel, template_id,
        recipient_type, active, delay_minutes, conditions_json, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(
      scoped.id,
      scoped.tenantId,
      scoped.organizationId,
      scoped.propertyId,
      scoped.eventType,
      scoped.channel,
      scoped.templateId,
      scoped.recipientType,
      scoped.active ? 1 : 0,
      scoped.delayMinutes,
      JSON.stringify(scoped.conditions),
      nowIso(),
      nowIso(),
    );
  };

  const ensureDefaults = (context: AuthContext, propertyId: string) => {
    const property = getPropertyRow(context, propertyId);
    for (const template of DEFAULT_TEMPLATES) insertDefaultTemplate(property, template);
    for (const rule of DEFAULT_RULES) insertDefaultRule(property, rule);
    return property;
  };

  const reservationContext = (context: AuthContext, propertyId: string, reservationId?: string | null) => {
    const property = getPropertyRow(context, propertyId);
    if (!reservationId) return { property, row: null };
    const row = db
      .prepare(
        `SELECT
           r.id AS reservation_id, r.reservation_code, r.status AS reservation_status, r.source,
           r.check_in_date, r.check_out_date, r.adults, r.children, r.total_amount, r.paid_amount,
           r.payment_status, r.payment_due_at, r.metadata,
           g.full_name AS guest_name, g.email AS guest_email, g.phone AS guest_phone,
           rooms.name AS room_name, rooms.number AS room_number,
           rt.name AS room_type_name,
           p.name AS property_name, p.currency AS property_currency,
           bes.settings_json AS settings_json
         FROM reservations r
         JOIN properties p ON p.id = r.property_id AND p.tenant_id = r.tenant_id AND p.organization_id = r.organization_id
         JOIN guests g ON g.id = r.guest_id AND g.property_id = r.property_id AND g.tenant_id = r.tenant_id
         JOIN rooms ON rooms.id = r.room_id AND rooms.property_id = r.property_id AND rooms.tenant_id = r.tenant_id
         JOIN room_types rt ON rt.id = r.room_type_id AND rt.property_id = r.property_id AND rt.tenant_id = r.tenant_id
         LEFT JOIN booking_engine_settings bes ON bes.property_id = r.property_id
         WHERE r.id = ? AND r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL`,
      )
      .get(reservationId, propertyId, context.tenantId) as ReservationContextRow | undefined;
    if (!row) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return { property, row };
  };

  const createNotification = (
    property: PropertyScopeRow,
    row: ReservationContextRow | null,
    eventType: CommunicationEventType,
    recipientType: CommunicationRecipientType,
    metadata: Record<string, unknown>,
    idempotencyKey: string,
  ) => {
    const id = `note-${crypto.randomUUID()}`;
    const title = buildNotificationTitle(eventType);
    const summary = buildNotificationSummary(row, eventType);
    db.prepare(
      `INSERT INTO communication_notifications (
        id, tenant_id, organization_id, property_id, reservation_id, event_type, source,
        title, summary, link_url, recipient_type, metadata_json, idempotency_key, created_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    ).run(
      id,
      property.tenant_id,
      property.organization_id,
      property.id,
      row?.reservation_id || null,
      eventType,
      row?.source || cleanNullableText(metadata.source, 80),
      title,
      summary,
      row?.reservation_id ? `/reservations/${row.reservation_id}` : null,
      recipientType,
      JSON.stringify(metadata),
      idempotencyKey,
      nowIso(),
    );
    const inserted = db
      .prepare("SELECT * FROM communication_notifications WHERE idempotency_key = ?")
      .get(idempotencyKey) as Parameters<typeof notificationFromRow>[0] | undefined;
    return inserted ? notificationFromRow(inserted) : null;
  };

  const createOutbox = (
    property: PropertyScopeRow,
    row: ReservationContextRow | null,
    rule: CommunicationAutomationRuleRecord,
    preview: CommunicationPreviewResult | null,
    scheduledAt: string,
    status: CommunicationOutboxStatus,
    failedReason: string | null,
    idempotencyKey: string,
    metadata: Record<string, unknown>,
  ) => {
    const id = `comm-out-${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO communication_outbox (
        id, tenant_id, organization_id, property_id, reservation_id, event_type, channel,
        recipient_type, recipient_email, recipient_phone, template_id, subject, body_rendered,
        status, scheduled_at, sent_at, failed_reason, metadata_json, idempotency_key, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    ).run(
      id,
      property.tenant_id,
      property.organization_id,
      property.id,
      row?.reservation_id || null,
      rule.eventType,
      rule.channel,
      rule.recipientType,
      rule.recipientType === "guest" ? row?.guest_email || null : null,
      rule.recipientType === "guest" ? row?.guest_phone || null : null,
      rule.templateId,
      preview?.subject || null,
      preview?.body || null,
      status,
      scheduledAt,
      status === "sent" ? nowIso() : null,
      failedReason,
      JSON.stringify(metadata),
      idempotencyKey,
      nowIso(),
      nowIso(),
    );
    const inserted = db
      .prepare("SELECT * FROM communication_outbox WHERE idempotency_key = ?")
      .get(idempotencyKey) as Parameters<typeof outboxFromRow>[0] | undefined;
    return inserted ? outboxFromRow(inserted) : null;
  };

  const listSchedulerCandidates = (now: Date, lookaheadHours: number, batchSize: number): SchedulerCandidateRow[] => {
    const today = now.toISOString().slice(0, 10);
    const lookaheadDate = addHours(now, lookaheadHours).toISOString().slice(0, 10);
    const nowValue = now.toISOString();
    const baseSelect = `
      SELECT
        p.tenant_id,
        p.organization_id,
        p.workspace_id,
        p.id AS property_id,
        r.id AS reservation_id,
        r.source AS source`;
    const baseJoin = `
      FROM reservations r
      JOIN properties p ON p.id = r.property_id AND p.tenant_id = r.tenant_id AND p.organization_id = r.organization_id
      WHERE r.deleted_at IS NULL AND p.deleted_at IS NULL`;
    const checkin = db.prepare(
      `${baseSelect},
        'reservation.checkin_due' AS event_type,
        r.check_in_date AS scheduled_for,
        r.check_in_date AS window_key
       ${baseJoin}
         AND r.status IN ('confirmed', 'pre_checkin')
         AND r.check_in_date >= ? AND r.check_in_date <= ?
       ORDER BY r.check_in_date ASC
       LIMIT ?`,
    ).all(today, lookaheadDate, batchSize) as SchedulerCandidateRow[];
    const checkout = db.prepare(
      `${baseSelect},
        'reservation.checkout_due' AS event_type,
        r.check_out_date AS scheduled_for,
        r.check_out_date AS window_key
       ${baseJoin}
         AND r.status IN ('confirmed', 'checked_in', 'in_stay')
         AND r.check_out_date >= ? AND r.check_out_date <= ?
       ORDER BY r.check_out_date ASC
       LIMIT ?`,
    ).all(today, lookaheadDate, batchSize) as SchedulerCandidateRow[];
    const paymentTimeout = db.prepare(
      `${baseSelect},
        'reservation.payment_timeout' AS event_type,
        r.payment_due_at AS scheduled_for,
        r.payment_due_at AS window_key
       ${baseJoin}
         AND r.payment_status IN ('pending', 'manual_pending')
         AND r.payment_due_at IS NOT NULL
         AND r.payment_due_at <= ?
         AND r.status NOT IN ('cancelled', 'no_show', 'checked_out')
       ORDER BY r.payment_due_at ASC
       LIMIT ?`,
    ).all(nowValue, batchSize) as SchedulerCandidateRow[];
    return [...paymentTimeout, ...checkin, ...checkout]
      .sort((a, b) => normalizeSchedulerWindowKey(a.scheduled_for).localeCompare(normalizeSchedulerWindowKey(b.scheduled_for)))
      .slice(0, batchSize);
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async getCatalog() {
      return {
        events: [...COMMUNICATION_EVENT_TYPES],
        variables: OFFICIAL_TEMPLATE_VARIABLES,
        channels: [...COMMUNICATION_CHANNELS],
        recipientTypes: [...COMMUNICATION_RECIPIENT_TYPES],
        defaultTemplates: DEFAULT_TEMPLATES.map(({ id: _id, ...template }) => template),
        futureContracts: {
          whatsapp: futureContractMetadata("whatsapp_future"),
          push: futureContractMetadata("push_future"),
        },
        agent: {
          code: "messaging-automation",
          name: "Messaging Automation Agent",
          status: "documented",
          allowedActions: ["recommend_templates", "detect_missing_automations", "warn_broken_variables", "suggest_copy"],
          forbiddenActions: ["send_message", "activate_rule_without_approval"],
          requiresHumanApproval: true,
        },
      };
    },
    async listTemplates(context, propertyId) {
      ensureDefaults(context, propertyId);
      return (db
        .prepare(
          `SELECT * FROM communication_templates
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           ORDER BY is_default DESC, title ASC`,
        )
        .all(propertyId, context.tenantId) as Parameters<typeof templateFromRow>[0][]).map(templateFromRow);
    },
    async createTemplate(context, propertyId, input) {
      const property = ensureDefaults(context, propertyId);
      const data = normalizeTemplateInput(context, property, input);
      db.prepare(
        `INSERT INTO communication_templates (
          id, tenant_id, organization_id, property_id, title, type, event_type, language,
          subject, body, active, variables_json, is_default, created_by_user_id, created_at, updated_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      ).run(
        data.id,
        data.tenantId,
        data.organizationId,
        data.propertyId,
        data.title,
        data.type,
        data.eventType,
        data.language,
        data.subject,
        data.body,
        data.active ? 1 : 0,
        JSON.stringify(data.variables),
        context.actorUserId,
        nowIso(),
        nowIso(),
      );
      return getTemplateRow(context, propertyId, data.id);
    },
    async updateTemplate(context, propertyId, templateId, input) {
      const property = ensureDefaults(context, propertyId);
      const existing = getTemplateRow(context, propertyId, templateId);
      const data = normalizeTemplateInput(context, property, input, existing);
      db.prepare(
        `UPDATE communication_templates
         SET title = ?, type = ?, event_type = ?, language = ?, subject = ?, body = ?,
             active = ?, variables_json = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.title,
        data.type,
        data.eventType,
        data.language,
        data.subject,
        data.body,
        data.active ? 1 : 0,
        JSON.stringify(data.variables),
        nowIso(),
        templateId,
        propertyId,
        context.tenantId,
      );
      return getTemplateRow(context, propertyId, templateId);
    },
    async deleteTemplate(context, propertyId, templateId) {
      getTemplateRow(context, propertyId, templateId);
      db.prepare(
        `UPDATE communication_templates SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ?`,
      ).run(nowIso(), nowIso(), templateId, propertyId, context.tenantId);
      return { id: templateId, deleted: true };
    },
    async previewTemplate(context, propertyId, input) {
      ensureDefaults(context, propertyId);
      const templateId = cleanText(input.templateId, 160);
      const template = templateId ? getTemplateRow(context, propertyId, templateId) : null;
      const { property, row } = reservationContext(context, propertyId, cleanNullableText(input.reservationId, 160));
      const subject = cleanText(input.subject ?? template?.subject ?? "", 300);
      const body = cleanText(input.body ?? template?.body ?? "", 12000);
      return renderTemplate(subject, body, valuesFromReservationContext(row, property));
    },
    async listAutomationRules(context, propertyId) {
      ensureDefaults(context, propertyId);
      return (db
        .prepare(
          `SELECT * FROM communication_automation_rules
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           ORDER BY active DESC, event_type ASC, channel ASC`,
        )
        .all(propertyId, context.tenantId) as Parameters<typeof ruleFromRow>[0][]).map(ruleFromRow);
    },
    async createAutomationRule(context, propertyId, input) {
      const property = ensureDefaults(context, propertyId);
      const data = normalizeRuleInput(context, property, input);
      db.prepare(
        `INSERT INTO communication_automation_rules (
          id, tenant_id, organization_id, property_id, event_type, channel, template_id,
          recipient_type, active, delay_minutes, conditions_json, created_by_user_id, created_at, updated_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        data.id,
        data.tenantId,
        data.organizationId,
        data.propertyId,
        data.eventType,
        data.channel,
        data.templateId,
        data.recipientType,
        data.active ? 1 : 0,
        data.delayMinutes,
        JSON.stringify(data.conditions),
        context.actorUserId,
        nowIso(),
        nowIso(),
      );
      return getRuleRow(context, propertyId, data.id);
    },
    async updateAutomationRule(context, propertyId, ruleId, input) {
      const property = ensureDefaults(context, propertyId);
      const existing = getRuleRow(context, propertyId, ruleId);
      const data = normalizeRuleInput(context, property, input, existing);
      db.prepare(
        `UPDATE communication_automation_rules
         SET event_type = ?, channel = ?, template_id = ?, recipient_type = ?,
             active = ?, delay_minutes = ?, conditions_json = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.eventType,
        data.channel,
        data.templateId,
        data.recipientType,
        data.active ? 1 : 0,
        data.delayMinutes,
        JSON.stringify(data.conditions),
        nowIso(),
        ruleId,
        propertyId,
        context.tenantId,
      );
      return getRuleRow(context, propertyId, ruleId);
    },
    async deleteAutomationRule(context, propertyId, ruleId) {
      getRuleRow(context, propertyId, ruleId);
      db.prepare(
        `UPDATE communication_automation_rules SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ?`,
      ).run(nowIso(), nowIso(), ruleId, propertyId, context.tenantId);
      return { id: ruleId, deleted: true };
    },
    async getAutomationStatus(context, propertyId) {
      const property = getPropertyRow(context, propertyId);
      const recentSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const outboxRows = db
        .prepare(
          `SELECT status, COUNT(*) AS count
           FROM communication_outbox
           WHERE property_id = ? AND tenant_id = ?
           GROUP BY status`,
        )
        .all(propertyId, context.tenantId) as Array<{ status: string; count: number }>;
      const recentRow = db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM communication_events
           WHERE property_id = ? AND tenant_id = ? AND created_at >= ?`,
        )
        .get(propertyId, context.tenantId, recentSince) as { count: number } | undefined;
      const drainRow = db
        .prepare(
          `SELECT MAX(created_at) AS last_drain_at
           FROM communication_events
           WHERE property_id = ? AND tenant_id = ? AND source = 'communication_scheduler'`,
        )
        .get(propertyId, context.tenantId) as { last_drain_at?: string | null } | undefined;
      return buildAutomationPropertyStatus(
        property,
        outboxRows,
        recentRow?.count,
        drainRow?.last_drain_at || null,
      );
    },
    async listOutbox(context, propertyId, limit = 50) {
      getPropertyRow(context, propertyId);
      return (db
        .prepare(
          `SELECT * FROM communication_outbox
           WHERE property_id = ? AND tenant_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(propertyId, context.tenantId, Math.max(1, Math.min(200, Math.round(limit)))) as Parameters<typeof outboxFromRow>[0][]).map(outboxFromRow);
    },
    async listNotifications(context, propertyId, limit = 50) {
      getPropertyRow(context, propertyId);
      return (db
        .prepare(
          `SELECT * FROM communication_notifications
           WHERE property_id = ? AND tenant_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(propertyId, context.tenantId, Math.max(1, Math.min(200, Math.round(limit)))) as Parameters<typeof notificationFromRow>[0][]).map(notificationFromRow);
    },
    async getNotificationPreference(context, propertyId) {
      const property = getPropertyRow(context, propertyId);
      const row = db
        .prepare(
          `SELECT property_id, user_id, sound_enabled, updated_at
           FROM communication_notification_preferences
           WHERE property_id = ? AND tenant_id = ? AND user_id = ?`,
        )
        .get(propertyId, context.tenantId, context.actorUserId) as { property_id: string; user_id: string; sound_enabled: boolean | number; updated_at: string | Date } | undefined;
      if (row) {
        return {
          propertyId: row.property_id,
          userId: row.user_id,
          soundEnabled: row.sound_enabled === true || row.sound_enabled === 1,
          updatedAt: toIsoString(row.updated_at),
        };
      }
      return { propertyId: property.id, userId: context.actorUserId, soundEnabled: true, updatedAt: nowIso() };
    },
    async updateNotificationPreference(context, propertyId, soundEnabled) {
      const property = getPropertyRow(context, propertyId);
      db.prepare(
        `INSERT INTO communication_notification_preferences (
          id, tenant_id, organization_id, property_id, user_id, sound_enabled, created_at, updated_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(property_id, user_id) DO UPDATE SET sound_enabled = excluded.sound_enabled, updated_at = excluded.updated_at`,
      ).run(
        `notif-pref-${property.id}-${context.actorUserId}`,
        property.tenant_id,
        property.organization_id,
        property.id,
        context.actorUserId,
        soundEnabled ? 1 : 0,
        nowIso(),
        nowIso(),
      );
      return { propertyId: property.id, userId: context.actorUserId, soundEnabled, updatedAt: nowIso() };
    },
    async emitReservationEvent(context, propertyId, input) {
      if (!isCommunicationEventType(input.eventType)) throw new SecurityError(400, "COMMUNICATION_EVENT_INVALID");
      const property = ensureDefaults(context, propertyId);
      const { row } = reservationContext(context, propertyId, input.reservationId || null);
      const metadata = parseJsonObject(input.metadata);
      const idempotencyKey = cleanNullableText(input.idempotencyKey, 500);
      const eventId = `comm-evt-${crypto.randomUUID()}`;
      const insertResult = db.prepare(
        `INSERT INTO communication_events (
          id, tenant_id, organization_id, property_id, reservation_id, event_type, source, metadata_json, idempotency_key, created_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(idempotency_key) DO NOTHING`,
      ).run(
        eventId,
        property.tenant_id,
        property.organization_id,
        property.id,
        row?.reservation_id || null,
        input.eventType,
        input.source || row?.source || null,
        JSON.stringify(metadata),
        idempotencyKey,
        nowIso(),
      );
      const eventCreated = insertResult.changes > 0;
      const persistedEvent = idempotencyKey
        ? db
            .prepare("SELECT id FROM communication_events WHERE idempotency_key = ?")
            .get(idempotencyKey) as { id: string } | undefined
        : { id: eventId };
      if (!eventCreated && idempotencyKey) {
        return {
          eventId: persistedEvent?.id || eventId,
          eventCreated: false,
          idempotencyKey,
          notifications: [],
          outbox: [],
          skippedRules: [{ ruleId: "scheduler", reason: "duplicate_event" }],
        };
      }
      const rules = (db
        .prepare(
          `SELECT * FROM communication_automation_rules
           WHERE property_id = ? AND tenant_id = ? AND event_type = ? AND deleted_at IS NULL
           ORDER BY active DESC, channel ASC`,
        )
        .all(propertyId, context.tenantId, input.eventType) as Parameters<typeof ruleFromRow>[0][]).map(ruleFromRow);
      const snapshot = {
        source: row?.source || input.source || "",
        payment_status: row?.payment_status || "",
        status: row?.reservation_status || "",
      };
      const notifications: CommunicationNotificationRecord[] = [];
      const outbox: CommunicationOutboxRecord[] = [];
      const skippedRules: CommunicationEventResult["skippedRules"] = [];
      const values = valuesFromReservationContext(row, property);

      for (const rule of rules) {
        if (!rule.active) {
          skippedRules.push({ ruleId: rule.id, reason: "inactive" });
          continue;
        }
        if (!snapshotMatchesConditions(snapshot, rule.conditions)) {
          skippedRules.push({ ruleId: rule.id, reason: "conditions_not_matched" });
          continue;
        }
        const template = rule.templateId ? getTemplateRow(context, propertyId, rule.templateId) : null;
        const preview = template ? renderTemplate(template.subject, template.body, values) : null;
        const scheduledAt = addMinutes(new Date(), rule.delayMinutes).toISOString();
        const idempotencyBase = `${idempotencyKey || `${property.id}:${input.eventType}:${row?.reservation_id || "none"}`}:${rule.id}`;

        if (rule.channel === "in_app") {
          const notification = createNotification(
            property,
            row,
            input.eventType,
            rule.recipientType,
            metadata,
            `${idempotencyBase}:notification`,
          );
          if (notification) notifications.push(notification);
          const outboxRecord = createOutbox(
            property,
            row,
            rule,
            preview || { subject: buildNotificationTitle(input.eventType), body: buildNotificationSummary(row, input.eventType), variablesUsed: [], missingVariables: [], unknownVariables: [], unsafeVariables: [], warnings: [] },
            scheduledAt,
            "sent",
            null,
            `${idempotencyBase}:outbox`,
            { ...metadata, internalNotification: true },
          );
          if (outboxRecord) outbox.push(outboxRecord);
          continue;
        }

        if (rule.channel === "email") {
          const status = emailOutboxStatus();
          const outboxRecord = createOutbox(
            property,
            row,
            rule,
            preview,
            scheduledAt,
            status,
            emailDisabledReason(),
            `${idempotencyBase}:outbox`,
            { ...metadata, providerRequired: "email", previewWarnings: preview?.warnings || [] },
          );
          if (outboxRecord) outbox.push(outboxRecord);
          continue;
        }

        const outboxRecord = createOutbox(
          property,
          row,
          rule,
          preview,
          scheduledAt,
          "disabled",
          `${rule.channel.toUpperCase()}_DISABLED_FUTURE_CHANNEL`,
          `${idempotencyBase}:outbox`,
          { ...metadata, ...futureContractMetadata(rule.channel), previewWarnings: preview?.warnings || [] },
        );
        if (outboxRecord) outbox.push(outboxRecord);
      }

      return { eventId: persistedEvent?.id || eventId, eventCreated, idempotencyKey, notifications, outbox, skippedRules };
    },
    async deliverReadyEmailOutbox(context, options = {}) {
      assertDrainAllowed(context);
      const normalized = normalizeEmailDeliveryOptions(options);
      const nowValue = normalized.now.toISOString();
      const summary = emptyEmailDeliverySummary();
      const rows = db
        .prepare(
          `SELECT id, property_id, event_type, recipient_email, subject, body_rendered, metadata_json
           FROM communication_outbox
           WHERE channel = 'email'
             AND status = 'ready'
             AND scheduled_at <= ?
           ORDER BY scheduled_at ASC, created_at ASC
           LIMIT ?`,
        )
        .all(nowValue, normalized.limit) as EmailOutboxDeliveryRow[];
      summary.scanned = rows.length;
      if (rows.length === 0) return summary;

      if (!summary.realSendEnabled) {
        summary.skipped = rows.length;
        for (const row of rows) {
          summary.events.push(emailDeliveryEvent(row, "skipped", "EMAIL_REAL_SEND_DISABLED"));
        }
        return summary;
      }

      const claimRow = db.prepare(
        `UPDATE communication_outbox
         SET status = 'pending',
             failed_reason = 'EMAIL_DELIVERY_IN_PROGRESS',
             metadata_json = ?,
             updated_at = ?
         WHERE id = ? AND status = 'ready'`,
      );
      const finishRow = db.prepare(
        `UPDATE communication_outbox
         SET status = ?,
             sent_at = ?,
             failed_reason = ?,
             metadata_json = ?,
             updated_at = ?
         WHERE id = ? AND status = 'pending'`,
      );

      for (const row of rows) {
        const claimed = claimRow.run(
          withEmailDeliveryMetadata(row.metadata_json, { status: "pending", claimedAt: nowValue }),
          nowValue,
          row.id,
        );
        if (claimed.changes === 0) {
          summary.skipped += 1;
          summary.events.push(emailDeliveryEvent(row, "skipped", "EMAIL_OUTBOX_ALREADY_CLAIMED"));
          continue;
        }

        summary.attempted += 1;
        if (!row.recipient_email || !row.subject || !row.body_rendered) {
          const reason = "EMAIL_OUTBOX_FIELDS_MISSING";
          finishRow.run(
            "failed",
            null,
            reason,
            withEmailDeliveryMetadata(row.metadata_json, { status: "failed", reason, attemptedAt: nowValue }),
            nowValue,
            row.id,
          );
          summary.failed += 1;
          summary.events.push(emailDeliveryEvent(row, "failed", reason));
          continue;
        }

        const result = await sendEmail({
          to: row.recipient_email,
          subject: row.subject,
          text: row.body_rendered,
        });
        if (result.delivered) {
          finishRow.run(
            "sent",
            nowValue,
            null,
            withEmailDeliveryMetadata(row.metadata_json, {
              status: "sent",
              delivered: true,
              attemptedAt: nowValue,
              providerMessageId: result.providerMessageId || null,
            }),
            nowValue,
            row.id,
          );
          summary.sent += 1;
          summary.events.push(emailDeliveryEvent(row, "sent"));
          continue;
        }

        const reason = cleanDeliveryReason(result.reason || "EMAIL_PROVIDER_REJECTED");
        finishRow.run(
          "failed",
          null,
          reason,
          withEmailDeliveryMetadata(row.metadata_json, {
            status: "failed",
            delivered: false,
            attemptedAt: nowValue,
            reason,
          }),
          nowValue,
          row.id,
        );
        summary.failed += 1;
        summary.events.push(emailDeliveryEvent(row, "failed", reason));
      }

      return summary;
    },
    async drainScheduledEvents(context, options = {}) {
      assertDrainAllowed(context);
      const normalized = normalizeDrainOptions(options);
      const startedAt = new Date().toISOString();
      const summary = emptyDrainSummary("sqlite", startedAt, normalized.lookaheadHours, normalized.batchSize);
      const candidates = listSchedulerCandidates(normalized.now, normalized.lookaheadHours, normalized.batchSize);
      summary.scanned = candidates.length;
      summary.eligible = candidates.length;

      for (const candidate of candidates) {
        const schedulerKey = schedulerKeyForCandidate(candidate);
        try {
          const candidateContext = createSchedulerContext(candidate, context);
          const result = await this.emitReservationEvent(candidateContext, candidate.property_id, {
            eventType: candidate.event_type,
            reservationId: candidate.reservation_id,
            source: "communication_scheduler",
            idempotencyKey: schedulerKey,
            metadata: {
              schedulerKey,
              scheduler: "communication_automation",
              triggeredBy: normalized.triggeredBy,
              scheduledFor: toIsoString(candidate.scheduled_for),
              lookaheadHours: normalized.lookaheadHours,
              realSend: false,
            },
          });
          const status = result.eventCreated ? "emitted" : "duplicate";
          if (result.eventCreated) summary.emitted += 1;
          else summary.duplicates += 1;
          summary.notificationsCreated += result.notifications.length;
          summary.outboxCreated += result.outbox.length;
          summary.events.push({
            eventType: candidate.event_type,
            propertyId: candidate.property_id,
            reservationId: candidate.reservation_id,
            schedulerKey,
            status,
            notificationsCreated: result.notifications.length,
            outboxCreated: result.outbox.length,
            skippedRules: result.skippedRules.length,
          });
        } catch (error) {
          summary.failed += 1;
          summary.events.push({
            eventType: candidate.event_type,
            propertyId: candidate.property_id,
            reservationId: candidate.reservation_id,
            schedulerKey,
            status: "failed",
            notificationsCreated: 0,
            outboxCreated: 0,
            skippedRules: 0,
            error: error instanceof Error ? error.message : "COMMUNICATION_DRAIN_EVENT_FAILED",
          });
        }
      }

      summary.emailDelivery = await this.deliverReadyEmailOutbox(context, {
        now: new Date(),
        limit: normalized.batchSize,
      });
      summary.finishedAt = new Date().toISOString();
      return summary;
    },
  };
}

export function createPostgresCommunicationAutomationStore(pool = openPostgresPool()): CommunicationAutomationStore {
  const getPropertyRow = async (context: AuthContext, propertyId: string): Promise<PropertyScopeRow> => {
    const result = await pool.query<PropertyScopeRow>(
      `SELECT id, tenant_id, organization_id, workspace_id, name, currency
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
      [propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const getTemplateRow = async (context: AuthContext, propertyId: string, templateId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<Parameters<typeof templateFromRow>[0]>(
      `SELECT * FROM communication_templates
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
      [templateId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "COMMUNICATION_TEMPLATE_NOT_FOUND");
    return templateFromRow(row);
  };

  const getRuleRow = async (context: AuthContext, propertyId: string, ruleId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<Parameters<typeof ruleFromRow>[0]>(
      `SELECT * FROM communication_automation_rules
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
      [ruleId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "COMMUNICATION_RULE_NOT_FOUND");
    return ruleFromRow(row);
  };

  const insertDefaultTemplate = async (property: PropertyScopeRow, template: DefaultCommunicationTemplate) => {
    const scoped = scopedDefaultTemplate(property, template);
    await pool.query(
      `INSERT INTO communication_templates (
        id, tenant_id, organization_id, property_id, title, type, event_type, language,
        subject, body, active, variables_json, is_default, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, true, now(), now())
       ON CONFLICT(id) DO NOTHING`,
      [
        scoped.id,
        scoped.tenantId,
        scoped.organizationId,
        scoped.propertyId,
        scoped.title,
        scoped.type,
        scoped.eventType,
        scoped.language,
        scoped.subject,
        scoped.body,
        scoped.active,
        JSON.stringify(scoped.variables),
      ],
    );
  };

  const insertDefaultRule = async (property: PropertyScopeRow, rule: typeof DEFAULT_RULES[number]) => {
    const scoped = scopedDefaultRule(property, rule);
    await pool.query(
      `INSERT INTO communication_automation_rules (
        id, tenant_id, organization_id, property_id, event_type, channel, template_id,
        recipient_type, active, delay_minutes, conditions_json, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, now(), now())
       ON CONFLICT(id) DO NOTHING`,
      [
        scoped.id,
        scoped.tenantId,
        scoped.organizationId,
        scoped.propertyId,
        scoped.eventType,
        scoped.channel,
        scoped.templateId,
        scoped.recipientType,
        scoped.active,
        scoped.delayMinutes,
        JSON.stringify(scoped.conditions),
      ],
    );
  };

  const ensureDefaults = async (context: AuthContext, propertyId: string) => {
    const property = await getPropertyRow(context, propertyId);
    for (const template of DEFAULT_TEMPLATES) await insertDefaultTemplate(property, template);
    for (const rule of DEFAULT_RULES) await insertDefaultRule(property, rule);
    return property;
  };

  const reservationContext = async (context: AuthContext, propertyId: string, reservationId?: string | null) => {
    const property = await getPropertyRow(context, propertyId);
    if (!reservationId) return { property, row: null as ReservationContextRow | null };
    const result = await pool.query<ReservationContextRow>(
      `SELECT
         r.id AS reservation_id, r.reservation_code, r.status AS reservation_status, r.source,
         r.check_in_date, r.check_out_date, r.adults, r.children, r.total_amount, r.paid_amount,
         r.payment_status, r.payment_due_at, r.metadata,
         g.full_name AS guest_name, g.email AS guest_email, g.phone AS guest_phone,
         rooms.name AS room_name, rooms.number AS room_number,
         rt.name AS room_type_name,
         p.name AS property_name, p.currency AS property_currency,
         bes.settings_json AS settings_json
       FROM reservations r
       JOIN properties p ON p.id = r.property_id AND p.tenant_id = r.tenant_id AND p.organization_id = r.organization_id
       JOIN guests g ON g.id = r.guest_id AND g.property_id = r.property_id AND g.tenant_id = r.tenant_id
       JOIN rooms ON rooms.id = r.room_id AND rooms.property_id = r.property_id AND rooms.tenant_id = r.tenant_id
       JOIN room_types rt ON rt.id = r.room_type_id AND rt.property_id = r.property_id AND rt.tenant_id = r.tenant_id
       LEFT JOIN booking_engine_settings bes ON bes.property_id = r.property_id
       WHERE r.id = $1 AND r.property_id = $2 AND r.tenant_id = $3 AND r.deleted_at IS NULL`,
      [reservationId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return { property, row };
  };

  const createNotification = async (
    property: PropertyScopeRow,
    row: ReservationContextRow | null,
    eventType: CommunicationEventType,
    recipientType: CommunicationRecipientType,
    metadata: Record<string, unknown>,
    idempotencyKey: string,
  ) => {
    const id = `note-${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO communication_notifications (
        id, tenant_id, organization_id, property_id, reservation_id, event_type, source,
        title, summary, link_url, recipient_type, metadata_json, idempotency_key, created_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, now())
       ON CONFLICT(idempotency_key) DO NOTHING`,
      [
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        row?.reservation_id || null,
        eventType,
        row?.source || cleanNullableText(metadata.source, 80),
        buildNotificationTitle(eventType),
        buildNotificationSummary(row, eventType),
        row?.reservation_id ? `/reservations/${row.reservation_id}` : null,
        recipientType,
        JSON.stringify(metadata),
        idempotencyKey,
      ],
    );
    const result = await pool.query<Parameters<typeof notificationFromRow>[0]>(
      "SELECT * FROM communication_notifications WHERE idempotency_key = $1",
      [idempotencyKey],
    );
    return result.rows[0] ? notificationFromRow(result.rows[0]) : null;
  };

  const createOutbox = async (
    property: PropertyScopeRow,
    row: ReservationContextRow | null,
    rule: CommunicationAutomationRuleRecord,
    preview: CommunicationPreviewResult | null,
    scheduledAt: string,
    status: CommunicationOutboxStatus,
    failedReason: string | null,
    idempotencyKey: string,
    metadata: Record<string, unknown>,
  ) => {
    const id = `comm-out-${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO communication_outbox (
        id, tenant_id, organization_id, property_id, reservation_id, event_type, channel,
        recipient_type, recipient_email, recipient_phone, template_id, subject, body_rendered,
        status, scheduled_at, sent_at, failed_reason, metadata_json, idempotency_key, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::timestamptz, $16::timestamptz, $17, $18::jsonb, $19, now(), now())
       ON CONFLICT(idempotency_key) DO NOTHING`,
      [
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        row?.reservation_id || null,
        rule.eventType,
        rule.channel,
        rule.recipientType,
        rule.recipientType === "guest" ? row?.guest_email || null : null,
        rule.recipientType === "guest" ? row?.guest_phone || null : null,
        rule.templateId,
        preview?.subject || null,
        preview?.body || null,
        status,
        scheduledAt,
        status === "sent" ? nowIso() : null,
        failedReason,
        JSON.stringify(metadata),
        idempotencyKey,
      ],
    );
    const result = await pool.query<Parameters<typeof outboxFromRow>[0]>(
      "SELECT * FROM communication_outbox WHERE idempotency_key = $1",
      [idempotencyKey],
    );
    return result.rows[0] ? outboxFromRow(result.rows[0]) : null;
  };

  const listSchedulerCandidates = async (now: Date, lookaheadHours: number, batchSize: number): Promise<SchedulerCandidateRow[]> => {
    const today = now.toISOString().slice(0, 10);
    const lookaheadDate = addHours(now, lookaheadHours).toISOString().slice(0, 10);
    const nowValue = now.toISOString();
    const baseSelect = `
      SELECT
        p.tenant_id,
        p.organization_id,
        p.workspace_id,
        p.id AS property_id,
        r.id AS reservation_id,
        r.source AS source`;
    const baseJoin = `
      FROM reservations r
      JOIN properties p ON p.id = r.property_id AND p.tenant_id = r.tenant_id AND p.organization_id = r.organization_id
      WHERE r.deleted_at IS NULL AND p.deleted_at IS NULL`;
    const checkin = await pool.query<SchedulerCandidateRow>(
      `${baseSelect},
        'reservation.checkin_due' AS event_type,
        r.check_in_date AS scheduled_for,
        r.check_in_date AS window_key
       ${baseJoin}
         AND r.status IN ('confirmed', 'pre_checkin')
         AND r.check_in_date >= $1::date AND r.check_in_date <= $2::date
       ORDER BY r.check_in_date ASC
       LIMIT $3`,
      [today, lookaheadDate, batchSize],
    );
    const checkout = await pool.query<SchedulerCandidateRow>(
      `${baseSelect},
        'reservation.checkout_due' AS event_type,
        r.check_out_date AS scheduled_for,
        r.check_out_date AS window_key
       ${baseJoin}
         AND r.status IN ('confirmed', 'checked_in', 'in_stay')
         AND r.check_out_date >= $1::date AND r.check_out_date <= $2::date
       ORDER BY r.check_out_date ASC
       LIMIT $3`,
      [today, lookaheadDate, batchSize],
    );
    const paymentTimeout = await pool.query<SchedulerCandidateRow>(
      `${baseSelect},
        'reservation.payment_timeout' AS event_type,
        r.payment_due_at AS scheduled_for,
        r.payment_due_at AS window_key
       ${baseJoin}
         AND r.payment_status IN ('pending', 'manual_pending')
         AND r.payment_due_at IS NOT NULL
         AND r.payment_due_at <= $1::timestamptz
         AND r.status NOT IN ('cancelled', 'no_show', 'checked_out')
       ORDER BY r.payment_due_at ASC
       LIMIT $2`,
      [nowValue, batchSize],
    );
    return [...paymentTimeout.rows, ...checkin.rows, ...checkout.rows]
      .sort((a, b) => normalizeSchedulerWindowKey(a.scheduled_for).localeCompare(normalizeSchedulerWindowKey(b.scheduled_for)))
      .slice(0, batchSize);
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async getCatalog() {
      return {
        events: [...COMMUNICATION_EVENT_TYPES],
        variables: OFFICIAL_TEMPLATE_VARIABLES,
        channels: [...COMMUNICATION_CHANNELS],
        recipientTypes: [...COMMUNICATION_RECIPIENT_TYPES],
        defaultTemplates: DEFAULT_TEMPLATES.map(({ id: _id, ...template }) => template),
        futureContracts: {
          whatsapp: futureContractMetadata("whatsapp_future"),
          push: futureContractMetadata("push_future"),
        },
        agent: {
          code: "messaging-automation",
          name: "Messaging Automation Agent",
          status: "documented",
          allowedActions: ["recommend_templates", "detect_missing_automations", "warn_broken_variables", "suggest_copy"],
          forbiddenActions: ["send_message", "activate_rule_without_approval"],
          requiresHumanApproval: true,
        },
      };
    },
    async listTemplates(context, propertyId) {
      await ensureDefaults(context, propertyId);
      const result = await pool.query<Parameters<typeof templateFromRow>[0]>(
        `SELECT * FROM communication_templates
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         ORDER BY is_default DESC, title ASC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(templateFromRow);
    },
    async createTemplate(context, propertyId, input) {
      const property = await ensureDefaults(context, propertyId);
      const data = normalizeTemplateInput(context, property, input);
      await pool.query(
        `INSERT INTO communication_templates (
          id, tenant_id, organization_id, property_id, title, type, event_type, language,
          subject, body, active, variables_json, is_default, created_by_user_id, created_at, updated_at
        )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, false, $13, now(), now())`,
        [
          data.id,
          data.tenantId,
          data.organizationId,
          data.propertyId,
          data.title,
          data.type,
          data.eventType,
          data.language,
          data.subject,
          data.body,
          data.active,
          JSON.stringify(data.variables),
          context.actorUserId,
        ],
      );
      return getTemplateRow(context, propertyId, data.id);
    },
    async updateTemplate(context, propertyId, templateId, input) {
      const property = await ensureDefaults(context, propertyId);
      const existing = await getTemplateRow(context, propertyId, templateId);
      const data = normalizeTemplateInput(context, property, input, existing);
      await pool.query(
        `UPDATE communication_templates
         SET title = $1, type = $2, event_type = $3, language = $4, subject = $5, body = $6,
             active = $7, variables_json = $8::jsonb, updated_at = now()
         WHERE id = $9 AND property_id = $10 AND tenant_id = $11 AND deleted_at IS NULL`,
        [
          data.title,
          data.type,
          data.eventType,
          data.language,
          data.subject,
          data.body,
          data.active,
          JSON.stringify(data.variables),
          templateId,
          propertyId,
          context.tenantId,
        ],
      );
      return getTemplateRow(context, propertyId, templateId);
    },
    async deleteTemplate(context, propertyId, templateId) {
      await getTemplateRow(context, propertyId, templateId);
      await pool.query(
        `UPDATE communication_templates SET deleted_at = now(), updated_at = now()
         WHERE id = $1 AND property_id = $2 AND tenant_id = $3`,
        [templateId, propertyId, context.tenantId],
      );
      return { id: templateId, deleted: true };
    },
    async previewTemplate(context, propertyId, input) {
      await ensureDefaults(context, propertyId);
      const templateId = cleanText(input.templateId, 160);
      const template = templateId ? await getTemplateRow(context, propertyId, templateId) : null;
      const { property, row } = await reservationContext(context, propertyId, cleanNullableText(input.reservationId, 160));
      const subject = cleanText(input.subject ?? template?.subject ?? "", 300);
      const body = cleanText(input.body ?? template?.body ?? "", 12000);
      return renderTemplate(subject, body, valuesFromReservationContext(row, property));
    },
    async listAutomationRules(context, propertyId) {
      await ensureDefaults(context, propertyId);
      const result = await pool.query<Parameters<typeof ruleFromRow>[0]>(
        `SELECT * FROM communication_automation_rules
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         ORDER BY active DESC, event_type ASC, channel ASC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(ruleFromRow);
    },
    async createAutomationRule(context, propertyId, input) {
      const property = await ensureDefaults(context, propertyId);
      const data = normalizeRuleInput(context, property, input);
      await pool.query(
        `INSERT INTO communication_automation_rules (
          id, tenant_id, organization_id, property_id, event_type, channel, template_id,
          recipient_type, active, delay_minutes, conditions_json, created_by_user_id, created_at, updated_at
        )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, now(), now())`,
        [
          data.id,
          data.tenantId,
          data.organizationId,
          data.propertyId,
          data.eventType,
          data.channel,
          data.templateId,
          data.recipientType,
          data.active,
          data.delayMinutes,
          JSON.stringify(data.conditions),
          context.actorUserId,
        ],
      );
      return getRuleRow(context, propertyId, data.id);
    },
    async updateAutomationRule(context, propertyId, ruleId, input) {
      const property = await ensureDefaults(context, propertyId);
      const existing = await getRuleRow(context, propertyId, ruleId);
      const data = normalizeRuleInput(context, property, input, existing);
      await pool.query(
        `UPDATE communication_automation_rules
         SET event_type = $1, channel = $2, template_id = $3, recipient_type = $4,
             active = $5, delay_minutes = $6, conditions_json = $7::jsonb, updated_at = now()
         WHERE id = $8 AND property_id = $9 AND tenant_id = $10 AND deleted_at IS NULL`,
        [
          data.eventType,
          data.channel,
          data.templateId,
          data.recipientType,
          data.active,
          data.delayMinutes,
          JSON.stringify(data.conditions),
          ruleId,
          propertyId,
          context.tenantId,
        ],
      );
      return getRuleRow(context, propertyId, ruleId);
    },
    async deleteAutomationRule(context, propertyId, ruleId) {
      await getRuleRow(context, propertyId, ruleId);
      await pool.query(
        `UPDATE communication_automation_rules SET deleted_at = now(), updated_at = now()
         WHERE id = $1 AND property_id = $2 AND tenant_id = $3`,
        [ruleId, propertyId, context.tenantId],
      );
      return { id: ruleId, deleted: true };
    },
    async getAutomationStatus(context, propertyId) {
      const property = await getPropertyRow(context, propertyId);
      const recentSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const [outboxResult, recentResult, drainResult] = await Promise.all([
        pool.query<{ status: string; count: string }>(
          `SELECT status, COUNT(*)::text AS count
           FROM communication_outbox
           WHERE property_id = $1 AND tenant_id = $2
           GROUP BY status`,
          [propertyId, context.tenantId],
        ),
        pool.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM communication_events
           WHERE property_id = $1 AND tenant_id = $2 AND created_at >= $3`,
          [propertyId, context.tenantId, recentSince],
        ),
        pool.query<{ last_drain_at: string | Date | null }>(
          `SELECT MAX(created_at) AS last_drain_at
           FROM communication_events
           WHERE property_id = $1 AND tenant_id = $2 AND source = 'communication_scheduler'`,
          [propertyId, context.tenantId],
        ),
      ]);
      return buildAutomationPropertyStatus(
        property,
        outboxResult.rows,
        recentResult.rows[0]?.count,
        drainResult.rows[0]?.last_drain_at || null,
      );
    },
    async listOutbox(context, propertyId, limit = 50) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<Parameters<typeof outboxFromRow>[0]>(
        `SELECT * FROM communication_outbox
         WHERE property_id = $1 AND tenant_id = $2
         ORDER BY created_at DESC
         LIMIT $3`,
        [propertyId, context.tenantId, Math.max(1, Math.min(200, Math.round(limit)))],
      );
      return result.rows.map(outboxFromRow);
    },
    async listNotifications(context, propertyId, limit = 50) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<Parameters<typeof notificationFromRow>[0]>(
        `SELECT * FROM communication_notifications
         WHERE property_id = $1 AND tenant_id = $2
         ORDER BY created_at DESC
         LIMIT $3`,
        [propertyId, context.tenantId, Math.max(1, Math.min(200, Math.round(limit)))],
      );
      return result.rows.map(notificationFromRow);
    },
    async getNotificationPreference(context, propertyId) {
      const property = await getPropertyRow(context, propertyId);
      const result = await pool.query<{ property_id: string; user_id: string; sound_enabled: boolean; updated_at: string | Date }>(
        `SELECT property_id, user_id, sound_enabled, updated_at
         FROM communication_notification_preferences
         WHERE property_id = $1 AND tenant_id = $2 AND user_id = $3`,
        [propertyId, context.tenantId, context.actorUserId],
      );
      const row = result.rows[0];
      if (row) {
        return {
          propertyId: row.property_id,
          userId: row.user_id,
          soundEnabled: row.sound_enabled,
          updatedAt: toIsoString(row.updated_at),
        };
      }
      return { propertyId: property.id, userId: context.actorUserId, soundEnabled: true, updatedAt: nowIso() };
    },
    async updateNotificationPreference(context, propertyId, soundEnabled) {
      const property = await getPropertyRow(context, propertyId);
      await pool.query(
        `INSERT INTO communication_notification_preferences (
          id, tenant_id, organization_id, property_id, user_id, sound_enabled, created_at, updated_at
        )
         VALUES ($1, $2, $3, $4, $5, $6, now(), now())
         ON CONFLICT(property_id, user_id) DO UPDATE SET sound_enabled = excluded.sound_enabled, updated_at = excluded.updated_at`,
        [
          `notif-pref-${property.id}-${context.actorUserId}`,
          property.tenant_id,
          property.organization_id,
          property.id,
          context.actorUserId,
          soundEnabled,
        ],
      );
      return { propertyId: property.id, userId: context.actorUserId, soundEnabled, updatedAt: nowIso() };
    },
    async emitReservationEvent(context, propertyId, input) {
      if (!isCommunicationEventType(input.eventType)) throw new SecurityError(400, "COMMUNICATION_EVENT_INVALID");
      const property = await ensureDefaults(context, propertyId);
      const { row } = await reservationContext(context, propertyId, input.reservationId || null);
      const metadata = parseJsonObject(input.metadata);
      const idempotencyKey = cleanNullableText(input.idempotencyKey, 500);
      const eventId = `comm-evt-${crypto.randomUUID()}`;
      const eventInsert = await pool.query<{ id: string }>(
        `INSERT INTO communication_events (
          id, tenant_id, organization_id, property_id, reservation_id, event_type, source, metadata_json, idempotency_key, created_at
        )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, now())
         ON CONFLICT(idempotency_key) DO NOTHING
         RETURNING id`,
        [
          eventId,
          property.tenant_id,
          property.organization_id,
          property.id,
          row?.reservation_id || null,
          input.eventType,
          input.source || row?.source || null,
          JSON.stringify(metadata),
          idempotencyKey,
        ],
      );
      const eventCreated = eventInsert.rowCount === 1;
      const persistedEvent = idempotencyKey && !eventCreated
        ? (await pool.query<{ id: string }>("SELECT id FROM communication_events WHERE idempotency_key = $1", [idempotencyKey])).rows[0]
        : eventInsert.rows[0] || { id: eventId };
      if (!eventCreated && idempotencyKey) {
        return {
          eventId: persistedEvent?.id || eventId,
          eventCreated: false,
          idempotencyKey,
          notifications: [],
          outbox: [],
          skippedRules: [{ ruleId: "scheduler", reason: "duplicate_event" }],
        };
      }
      const rulesResult = await pool.query<Parameters<typeof ruleFromRow>[0]>(
        `SELECT * FROM communication_automation_rules
         WHERE property_id = $1 AND tenant_id = $2 AND event_type = $3 AND deleted_at IS NULL
         ORDER BY active DESC, channel ASC`,
        [propertyId, context.tenantId, input.eventType],
      );
      const rules = rulesResult.rows.map(ruleFromRow);
      const snapshot = {
        source: row?.source || input.source || "",
        payment_status: row?.payment_status || "",
        status: row?.reservation_status || "",
      };
      const notifications: CommunicationNotificationRecord[] = [];
      const outbox: CommunicationOutboxRecord[] = [];
      const skippedRules: CommunicationEventResult["skippedRules"] = [];
      const values = valuesFromReservationContext(row, property);

      for (const rule of rules) {
        if (!rule.active) {
          skippedRules.push({ ruleId: rule.id, reason: "inactive" });
          continue;
        }
        if (!snapshotMatchesConditions(snapshot, rule.conditions)) {
          skippedRules.push({ ruleId: rule.id, reason: "conditions_not_matched" });
          continue;
        }
        const template = rule.templateId ? await getTemplateRow(context, propertyId, rule.templateId) : null;
        const preview = template ? renderTemplate(template.subject, template.body, values) : null;
        const scheduledAt = addMinutes(new Date(), rule.delayMinutes).toISOString();
        const idempotencyBase = `${idempotencyKey || `${property.id}:${input.eventType}:${row?.reservation_id || "none"}`}:${rule.id}`;

        if (rule.channel === "in_app") {
          const notification = await createNotification(
            property,
            row,
            input.eventType,
            rule.recipientType,
            metadata,
            `${idempotencyBase}:notification`,
          );
          if (notification) notifications.push(notification);
          const outboxRecord = await createOutbox(
            property,
            row,
            rule,
            preview || { subject: buildNotificationTitle(input.eventType), body: buildNotificationSummary(row, input.eventType), variablesUsed: [], missingVariables: [], unknownVariables: [], unsafeVariables: [], warnings: [] },
            scheduledAt,
            "sent",
            null,
            `${idempotencyBase}:outbox`,
            { ...metadata, internalNotification: true },
          );
          if (outboxRecord) outbox.push(outboxRecord);
          continue;
        }

        if (rule.channel === "email") {
          const status = emailOutboxStatus();
          const outboxRecord = await createOutbox(
            property,
            row,
            rule,
            preview,
            scheduledAt,
            status,
            emailDisabledReason(),
            `${idempotencyBase}:outbox`,
            { ...metadata, providerRequired: "email", previewWarnings: preview?.warnings || [] },
          );
          if (outboxRecord) outbox.push(outboxRecord);
          continue;
        }

        const outboxRecord = await createOutbox(
          property,
          row,
          rule,
          preview,
          scheduledAt,
          "disabled",
          `${rule.channel.toUpperCase()}_DISABLED_FUTURE_CHANNEL`,
          `${idempotencyBase}:outbox`,
          { ...metadata, ...futureContractMetadata(rule.channel), previewWarnings: preview?.warnings || [] },
        );
        if (outboxRecord) outbox.push(outboxRecord);
      }

      return { eventId: persistedEvent?.id || eventId, eventCreated, idempotencyKey, notifications, outbox, skippedRules };
    },
    async deliverReadyEmailOutbox(context, options = {}) {
      assertDrainAllowed(context);
      const normalized = normalizeEmailDeliveryOptions(options);
      const nowValue = normalized.now.toISOString();
      const summary = emptyEmailDeliverySummary();
      const result = await pool.query<EmailOutboxDeliveryRow>(
        `SELECT id, property_id, event_type, recipient_email, subject, body_rendered, metadata_json
         FROM communication_outbox
         WHERE channel = 'email'
           AND status = 'ready'
           AND scheduled_at <= $1::timestamptz
         ORDER BY scheduled_at ASC, created_at ASC
         LIMIT $2`,
        [nowValue, normalized.limit],
      );
      const rows = result.rows;
      summary.scanned = rows.length;
      if (rows.length === 0) return summary;

      if (!summary.realSendEnabled) {
        summary.skipped = rows.length;
        for (const row of rows) {
          summary.events.push(emailDeliveryEvent(row, "skipped", "EMAIL_REAL_SEND_DISABLED"));
        }
        return summary;
      }

      for (const row of rows) {
        const claimed = await pool.query(
          `UPDATE communication_outbox
           SET status = 'pending',
               failed_reason = 'EMAIL_DELIVERY_IN_PROGRESS',
               metadata_json = $1::jsonb,
               updated_at = $2::timestamptz
           WHERE id = $3 AND status = 'ready'`,
          [
            withEmailDeliveryMetadata(row.metadata_json, { status: "pending", claimedAt: nowValue }),
            nowValue,
            row.id,
          ],
        );
        if (claimed.rowCount !== 1) {
          summary.skipped += 1;
          summary.events.push(emailDeliveryEvent(row, "skipped", "EMAIL_OUTBOX_ALREADY_CLAIMED"));
          continue;
        }

        summary.attempted += 1;
        if (!row.recipient_email || !row.subject || !row.body_rendered) {
          const reason = "EMAIL_OUTBOX_FIELDS_MISSING";
          await pool.query(
            `UPDATE communication_outbox
             SET status = 'failed',
                 sent_at = NULL,
                 failed_reason = $1,
                 metadata_json = $2::jsonb,
                 updated_at = $3::timestamptz
             WHERE id = $4 AND status = 'pending'`,
            [
              reason,
              withEmailDeliveryMetadata(row.metadata_json, { status: "failed", reason, attemptedAt: nowValue }),
              nowValue,
              row.id,
            ],
          );
          summary.failed += 1;
          summary.events.push(emailDeliveryEvent(row, "failed", reason));
          continue;
        }

        const delivery = await sendEmail({
          to: row.recipient_email,
          subject: row.subject,
          text: row.body_rendered,
        });
        if (delivery.delivered) {
          await pool.query(
            `UPDATE communication_outbox
             SET status = 'sent',
                 sent_at = $1::timestamptz,
                 failed_reason = NULL,
                 metadata_json = $2::jsonb,
                 updated_at = $1::timestamptz
             WHERE id = $3 AND status = 'pending'`,
            [
              nowValue,
              withEmailDeliveryMetadata(row.metadata_json, {
                status: "sent",
                delivered: true,
                attemptedAt: nowValue,
                providerMessageId: delivery.providerMessageId || null,
              }),
              row.id,
            ],
          );
          summary.sent += 1;
          summary.events.push(emailDeliveryEvent(row, "sent"));
          continue;
        }

        const reason = cleanDeliveryReason(delivery.reason || "EMAIL_PROVIDER_REJECTED");
        await pool.query(
          `UPDATE communication_outbox
           SET status = 'failed',
               sent_at = NULL,
               failed_reason = $1,
               metadata_json = $2::jsonb,
               updated_at = $3::timestamptz
           WHERE id = $4 AND status = 'pending'`,
          [
            reason,
            withEmailDeliveryMetadata(row.metadata_json, {
              status: "failed",
              delivered: false,
              attemptedAt: nowValue,
              reason,
            }),
            nowValue,
            row.id,
          ],
        );
        summary.failed += 1;
        summary.events.push(emailDeliveryEvent(row, "failed", reason));
      }

      return summary;
    },
    async drainScheduledEvents(context, options = {}) {
      assertDrainAllowed(context);
      const normalized = normalizeDrainOptions(options);
      const startedAt = new Date().toISOString();
      const summary = emptyDrainSummary("postgres", startedAt, normalized.lookaheadHours, normalized.batchSize);
      const candidates = await listSchedulerCandidates(normalized.now, normalized.lookaheadHours, normalized.batchSize);
      summary.scanned = candidates.length;
      summary.eligible = candidates.length;

      for (const candidate of candidates) {
        const schedulerKey = schedulerKeyForCandidate(candidate);
        try {
          const candidateContext = createSchedulerContext(candidate, context);
          const result = await this.emitReservationEvent(candidateContext, candidate.property_id, {
            eventType: candidate.event_type,
            reservationId: candidate.reservation_id,
            source: "communication_scheduler",
            idempotencyKey: schedulerKey,
            metadata: {
              schedulerKey,
              scheduler: "communication_automation",
              triggeredBy: normalized.triggeredBy,
              scheduledFor: toIsoString(candidate.scheduled_for),
              lookaheadHours: normalized.lookaheadHours,
              realSend: false,
            },
          });
          const status = result.eventCreated ? "emitted" : "duplicate";
          if (result.eventCreated) summary.emitted += 1;
          else summary.duplicates += 1;
          summary.notificationsCreated += result.notifications.length;
          summary.outboxCreated += result.outbox.length;
          summary.events.push({
            eventType: candidate.event_type,
            propertyId: candidate.property_id,
            reservationId: candidate.reservation_id,
            schedulerKey,
            status,
            notificationsCreated: result.notifications.length,
            outboxCreated: result.outbox.length,
            skippedRules: result.skippedRules.length,
          });
        } catch (error) {
          summary.failed += 1;
          summary.events.push({
            eventType: candidate.event_type,
            propertyId: candidate.property_id,
            reservationId: candidate.reservation_id,
            schedulerKey,
            status: "failed",
            notificationsCreated: 0,
            outboxCreated: 0,
            skippedRules: 0,
            error: error instanceof Error ? error.message : "COMMUNICATION_DRAIN_EVENT_FAILED",
          });
        }
      }

      summary.emailDelivery = await this.deliverReadyEmailOutbox(context, {
        now: new Date(),
        limit: normalized.batchSize,
      });
      summary.finishedAt = new Date().toISOString();
      return summary;
    },
  };
}

export const createConfiguredCommunicationAutomationStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresCommunicationAutomationStore()
    : createSqliteCommunicationAutomationStore();
