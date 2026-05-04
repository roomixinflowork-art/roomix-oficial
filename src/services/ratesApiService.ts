import type {
  ApplyRatePayload,
  ConfirmRatePreviewPayload,
  CopyRatePeriodPayload,
  CreateRateRestrictionPayload,
  CreateRateTemplatePayload,
  CreateSeasonPayload,
  GenerateRatePreviewPayload,
  RateApplication,
  RateCalendarCell,
  RateCalendarFilters,
  RateChangeHistory,
  RateException,
  RatePreview,
  RateRestriction,
  RateTemplate,
  Season,
  UpdateRateTemplatePayload,
} from "../types/rates";
import {
  buildMockRateHistory,
  buildMockRateTemplates,
  buildMockRestrictions,
  buildMockSeasons,
  buildRatesMockWorkspace,
  calendarDatesMock,
  confirmMockRatePreview,
  generateMockRatePreview,
  getMockRateCalendar,
  launchWeekdaysMock,
  toRateHistoryMock,
  toRateTemplateMock,
  toSeasonMock,
  toSpecialPeriodMock,
  type CalendarDateMock,
  type LaunchWeekdayMock,
  type RateHistoryMock,
  type RateTemplateMock,
  type SeasonMock,
  type SpecialPeriodMock,
} from "./ratesMockService";

const DEFAULT_CURRENCY = "BRL";
const DEFAULT_ACTOR = "Operador ROOMIX";
const NO_FALLBACK_STATUS = new Set([401, 403, 404, 409]);
const RATES_MOCK_FALLBACK_ENV = "ROOMIX_ALLOW_RATES_MOCK_FALLBACK";

type RatesFallbackMode = "mock" | "none";

export class RatesApiError extends Error {
  readonly status?: number;
  readonly code: string;
  readonly fallbackAllowed: boolean;

  constructor(message: string, options: { status?: number; code?: string; fallbackAllowed?: boolean } = {}) {
    super(message);
    this.name = "RatesApiError";
    this.status = options.status;
    this.code = options.code || "RATES_API_ERROR";
    this.fallbackAllowed = options.fallbackAllowed ?? !NO_FALLBACK_STATUS.has(options.status || 0);
  }
}

export interface RatesRequestOptions {
  fallback?: RatesFallbackMode;
}

export interface RatesWorkspaceViewData {
  propertyId: string;
  source: "backend" | "mock" | "empty";
  isLoading: boolean;
  isFallback: boolean;
  isEmpty: boolean;
  fallbackReason?: string;
  accessError?: string;
  templates: RateTemplate[];
  seasons: Season[];
  restrictions: RateRestriction[];
  exceptions: RateException[];
  calendarCells: RateCalendarCell[];
  history: RateChangeHistory[];
  rateTemplates: RateTemplateMock[];
  seasonCards: SeasonMock[];
  specialPeriods: SpecialPeriodMock[];
  historyRows: RateHistoryMock[];
  calendarDates: CalendarDateMock[];
  launchWeekdays: LaunchWeekdayMock[];
}

type JsonInit = Omit<RequestInit, "body"> & {
  body?: unknown;
};

const encodeQuery = (params: Record<string, string | string[] | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      if (value.length) query.set(key, value.join(","));
    } else if (value) {
      query.set(key, value);
    }
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
};

const extractErrorCode = async (response: Response) => {
  try {
    const payload = await response.clone().json();
    if (payload && typeof payload.error === "string") return payload.error;
    if (payload && typeof payload.code === "string") return payload.code;
  } catch {
    // Keep the HTTP status as the source of truth if the response is not JSON.
  }
  return `HTTP_${response.status}`;
};

const isLocalBrowserHost = () => {
  if (typeof window === "undefined") return false;
  return ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname.toLowerCase());
};

const isExplicitMockFallbackEnabled = () => {
  if (typeof process === "undefined") return false;
  return process.env?.[RATES_MOCK_FALLBACK_ENV] === "true";
};

export const isRatesMockFallbackAllowed = () =>
  isLocalBrowserHost() || isExplicitMockFallbackEnabled();

const assertJsonResponse = async (response: Response) => {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.toLowerCase().includes("application/json")) return;

  let preview = "";
  try {
    preview = (await response.clone().text()).slice(0, 120);
  } catch {
    preview = "";
  }

  const isHtml = /<!doctype html|<html[\s>]/i.test(preview) || contentType.toLowerCase().includes("text/html");
  throw new RatesApiError(
    isHtml
      ? "A API de tarifas respondeu HTML em vez de JSON."
      : "A API de tarifas respondeu um tipo inesperado.",
    {
      status: response.status,
      code: isHtml ? "RATES_API_HTML_RESPONSE" : "RATES_API_NON_JSON_RESPONSE",
      fallbackAllowed: false,
    },
  );
};

const requestJson = async <T>(path: string, init: JsonInit = {}): Promise<T> => {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      credentials: "include",
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (error) {
    throw new RatesApiError(error instanceof Error ? error.message : "Falha de rede em tarifas.", {
      code: "RATES_NETWORK_ERROR",
      fallbackAllowed: true,
    });
  }

  if (!response.ok) {
    await assertJsonResponse(response);
    const code = await extractErrorCode(response);
    throw new RatesApiError(`Falha na API de tarifas (${response.status}).`, {
      status: response.status,
      code,
      fallbackAllowed: !NO_FALLBACK_STATUS.has(response.status),
    });
  }

  await assertJsonResponse(response);
  try {
    return (await response.json()) as T;
  } catch {
    throw new RatesApiError("A API de tarifas retornou JSON invalido.", {
      status: response.status,
      code: "RATES_API_INVALID_JSON",
      fallbackAllowed: false,
    });
  }
};

export const shouldUseRatesMockFallback = (error: unknown) =>
  isRatesMockFallbackAllowed() && (error instanceof RatesApiError ? error.fallbackAllowed : true);

const withFallback = async <T>(
  request: () => Promise<T>,
  fallback: () => T,
  options: RatesRequestOptions = {},
): Promise<T> => {
  try {
    return await request();
  } catch (error) {
    if (options.fallback === "none" || !shouldUseRatesMockFallback(error)) {
      throw error;
    }
    return fallback();
  }
};

const workspaceFromBackend = ({
  propertyId,
  templates,
  seasons,
  restrictions,
  exceptions,
  calendarCells,
  history,
}: {
  propertyId: string;
  templates: RateTemplate[];
  seasons: Season[];
  restrictions: RateRestriction[];
  exceptions: RateException[];
  calendarCells: RateCalendarCell[];
  history: RateChangeHistory[];
}): RatesWorkspaceViewData => ({
  propertyId,
  source: "backend",
  isLoading: false,
  isFallback: false,
  isEmpty:
    templates.length === 0 &&
    seasons.length === 0 &&
    restrictions.length === 0 &&
    exceptions.length === 0 &&
    history.length === 0,
  templates,
  seasons,
  restrictions,
  exceptions,
  calendarCells,
  history,
  rateTemplates: templates.map(toRateTemplateMock),
  seasonCards: seasons.map((season) => toSeasonMock(season, templates)),
  specialPeriods: restrictions.map((restriction) => toSpecialPeriodMock(restriction, templates)),
  historyRows: history.map(toRateHistoryMock),
  calendarDates: calendarDatesMock,
  launchWeekdays: launchWeekdaysMock,
});

export const buildEmptyRatesWorkspace = (
  propertyId: string,
  options: { isLoading?: boolean; accessError?: string } = {},
): RatesWorkspaceViewData => ({
  propertyId,
  source: "empty",
  isLoading: Boolean(options.isLoading),
  isFallback: false,
  isEmpty: true,
  accessError: options.accessError,
  templates: [],
  seasons: [],
  restrictions: [],
  exceptions: [],
  calendarCells: [],
  history: [],
  rateTemplates: [],
  seasonCards: [],
  specialPeriods: [],
  historyRows: [],
  calendarDates: calendarDatesMock,
  launchWeekdays: launchWeekdaysMock,
});

export const buildMockRatesWorkspace = (
  propertyId: string,
  currency = DEFAULT_CURRENCY,
  actorName = DEFAULT_ACTOR,
  fallbackReason?: string,
): RatesWorkspaceViewData => {
  const workspace = buildRatesMockWorkspace(propertyId, currency, actorName);
  return {
    propertyId,
    source: "mock",
    isLoading: false,
    isFallback: true,
    isEmpty: false,
    fallbackReason,
    templates: workspace.templates,
    seasons: workspace.seasons,
    restrictions: workspace.restrictions,
    exceptions: [],
    calendarCells: getMockRateCalendar(propertyId, {
      startDate: calendarDatesMock[0]?.iso || "2026-04-30",
      endDate: calendarDatesMock[calendarDatesMock.length - 1]?.iso || "2027-01-01",
    }),
    history: workspace.history,
    rateTemplates: workspace.rateTemplates,
    seasonCards: workspace.seasonCards,
    specialPeriods: workspace.specialPeriods,
    historyRows: workspace.historyRows,
    calendarDates: workspace.calendarDates,
    launchWeekdays: workspace.launchWeekdays,
  };
};

const pathForProperty = (propertyId: string, suffix: string) =>
  `/api/properties/${encodeURIComponent(propertyId)}/${suffix}`;

export const ratesApiService = {
  buildEmptyRatesWorkspace,
  buildMockRatesWorkspace,
  shouldUseMockFallback: shouldUseRatesMockFallback,

  async loadRatesWorkspace(
    propertyId: string,
    options: RatesRequestOptions & {
      currency?: string;
      actorName?: string;
      calendarFilters?: RateCalendarFilters;
    } = {},
  ): Promise<RatesWorkspaceViewData> {
    try {
      const calendarFilters = options.calendarFilters || {
        startDate: calendarDatesMock[0]?.iso || "2026-04-30",
        endDate: calendarDatesMock[calendarDatesMock.length - 1]?.iso || "2027-01-01",
      };
      const [templates, seasons, restrictions, exceptions, calendarCells, history] = await Promise.all([
        this.listRateTemplates(propertyId, options.currency || DEFAULT_CURRENCY, { fallback: "none" }),
        this.listSeasons(propertyId, { fallback: "none" }),
        this.listRestrictions(propertyId, { fallback: "none" }),
        this.listRateExceptions(propertyId, { fallback: "none" }),
        this.getRateCalendar(propertyId, calendarFilters, { fallback: "none" }),
        this.listRateHistory(propertyId, options.actorName || DEFAULT_ACTOR, { fallback: "none" }),
      ]);

      return workspaceFromBackend({
        propertyId,
        templates,
        seasons,
        restrictions,
        exceptions,
        calendarCells,
        history,
      });
    } catch (error) {
      if (options.fallback === "none" || !shouldUseRatesMockFallback(error)) {
        throw error;
      }
      return buildMockRatesWorkspace(
        propertyId,
        options.currency || DEFAULT_CURRENCY,
        options.actorName || DEFAULT_ACTOR,
        error instanceof Error ? error.message : "API de tarifas indisponivel.",
      );
    }
  },

  async listRateTemplates(
    propertyId: string,
    currency = DEFAULT_CURRENCY,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const payload = await requestJson<{ rateTemplates: RateTemplate[] }>(
          pathForProperty(propertyId, "rate-templates"),
        );
        return payload.rateTemplates;
      },
      () => buildMockRateTemplates(propertyId, currency),
      options,
    );
  },

  async createRateTemplate(payload: CreateRateTemplatePayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ rateTemplate: RateTemplate }>(
          pathForProperty(payload.propertyId, "rate-templates"),
          { method: "POST", body: payload },
        );
        return response.rateTemplate;
      },
      () => ({
        ...payload,
        id: `rate-template-${Date.now()}`,
        lastUsedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async updateRateTemplate(
    propertyId: string,
    rateTemplateId: string,
    payload: UpdateRateTemplatePayload,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const response = await requestJson<{ rateTemplate: RateTemplate }>(
          pathForProperty(propertyId, `rate-templates/${encodeURIComponent(rateTemplateId)}`),
          { method: "PATCH", body: payload },
        );
        return response.rateTemplate;
      },
      () => ({
        propertyId,
        id: rateTemplateId,
        name: payload.name || "Tarifa",
        description: payload.description || "",
        baseAmount: payload.baseAmount || 0,
        currency: payload.currency || DEFAULT_CURRENCY,
        status: payload.status || "draft",
        lastUsedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async listSeasons(propertyId: string, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const payload = await requestJson<{ seasons: Season[] }>(pathForProperty(propertyId, "seasons"));
        return payload.seasons;
      },
      () => buildMockSeasons(propertyId),
      options,
    );
  },

  async createSeason(payload: CreateSeasonPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ season: Season }>(
          pathForProperty(payload.propertyId, "seasons"),
          { method: "POST", body: payload },
        );
        return response.season;
      },
      () => ({
        ...payload,
        id: `season-${Date.now()}`,
      }),
      options,
    );
  },

  async listRestrictions(propertyId: string, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const payload = await requestJson<{ rateRestrictions: RateRestriction[] }>(
          pathForProperty(propertyId, "rate-restrictions"),
        );
        return payload.rateRestrictions;
      },
      () => buildMockRestrictions(propertyId),
      options,
    );
  },

  async createRateRestriction(payload: CreateRateRestrictionPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ rateRestriction: RateRestriction }>(
          pathForProperty(payload.propertyId, "rate-restrictions"),
          { method: "POST", body: payload },
        );
        return response.rateRestriction;
      },
      () => ({
        ...payload,
        id: `rate-restriction-${Date.now()}`,
      }),
      options,
    );
  },

  async listRateExceptions(propertyId: string, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const payload = await requestJson<{ rateExceptions: RateException[] }>(
          pathForProperty(propertyId, "rate-exceptions"),
        );
        return payload.rateExceptions;
      },
      () => [],
      options,
    );
  },

  async getRateCalendar(
    propertyId: string,
    filters: RateCalendarFilters,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const payload = await requestJson<{ cells: RateCalendarCell[] }>(
          `${pathForProperty(propertyId, "rate-calendar")}${encodeQuery({
            startDate: filters.startDate,
            endDate: filters.endDate,
            scopeType: filters.scopeType,
            roomTypeIds: filters.roomTypeIds,
            roomIds: filters.roomIds,
          })}`,
        );
        return payload.cells;
      },
      () => getMockRateCalendar(propertyId, filters),
      options,
    );
  },

  async generateRatePreview(payload: GenerateRatePreviewPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ preview: RatePreview }>(
          pathForProperty(payload.propertyId, "rate-preview"),
          { method: "POST", body: payload },
        );
        return response.preview;
      },
      () => generateMockRatePreview(payload),
      options,
    );
  },

  async applyRate(payload: ApplyRatePayload & { previewId?: string }, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ application: RateApplication }>(
          pathForProperty(payload.propertyId, "rate-applications"),
          { method: "POST", body: payload },
        );
        return response.application;
      },
      () => ({
        id: `rate-application-${Date.now()}`,
        propertyId: payload.propertyId,
        rateTemplateId: payload.rateTemplateId,
        sourceType: payload.sourceType,
        startDate: payload.startDate,
        endDate: payload.endDate,
        scopeType: payload.scopeType,
        roomTypeIds: payload.roomTypeIds,
        roomIds: payload.roomIds,
        weekdays: payload.weekdays,
        weekdayPrices: payload.weekdayPrices,
        defaultPrice: payload.defaultPrice,
        preserveExceptions: payload.preserveExceptions,
        replaceExisting: payload.replaceExisting,
        applyOnlyEmptyDates: payload.applyOnlyEmptyDates,
        includeMinNights: payload.includeMinNights,
        includeRestrictions: payload.includeRestrictions,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async copyRatePeriod(
    payload: CopyRatePeriodPayload & { previewId?: string },
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const response = await requestJson<{ application: RateApplication | null }>(
          pathForProperty(payload.propertyId, "rate-copy-period"),
          { method: "POST", body: payload },
        );
        return response.application;
      },
      () => ({
        id: `rate-copy-${Date.now()}`,
        propertyId: payload.propertyId,
        sourceType: "copied_period" as const,
        startDate: payload.targetStartDate,
        endDate: payload.targetEndDate,
        scopeType: payload.scopeType,
        roomTypeIds: payload.roomTypeIds,
        roomIds: payload.roomIds,
        weekdays: [0, 1, 2, 3, 4, 5, 6] as RateApplication["weekdays"],
        weekdayPrices: [],
        defaultPrice: null,
        preserveExceptions: payload.preserveExceptions,
        replaceExisting: payload.replaceExisting,
        applyOnlyEmptyDates: payload.applyOnlyEmptyDates,
        includeMinNights: payload.copyMinNights,
        includeRestrictions: payload.copyRestrictions,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async confirmRatePreview(payload: ConfirmRatePreviewPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => confirmMockRatePreview(payload),
      () => confirmMockRatePreview(payload),
      options,
    );
  },

  async listRateHistory(
    propertyId: string,
    actorName = DEFAULT_ACTOR,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const payload = await requestJson<{ history: RateChangeHistory[] }>(
          pathForProperty(propertyId, "rate-history"),
        );
        return payload.history;
      },
      () => buildMockRateHistory(propertyId, actorName),
      options,
    );
  },
};
