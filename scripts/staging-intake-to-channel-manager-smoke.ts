import fs from "node:fs";
import path from "node:path";

type Json = Record<string, any>;

const SAAS_URL = (process.env.ROOMIX_STAGING_SAAS_URL || "https://roomix-oficial-production.up.railway.app").replace(/\/$/, "");
const CM_URL = (process.env.ROOMIX_STAGING_CHANNEL_MANAGER_URL || "https://roomix-channel-manager-production.up.railway.app").replace(/\/$/, "");
const QA_EMAIL = process.env.ROOMIX_STAGING_QA_EMAIL || "owner.demo@roomix.test";
const QA_PASSWORD = process.env.ROOMIX_STAGING_QA_PASSWORD || "";
const COOKIE_FILE = process.env.ROOMIX_STAGING_COOKIE_FILE || path.resolve(".codex-cookie.txt");
const CREATE_DB_SESSION = process.env.ROOMIX_STAGING_CREATE_AUTH_SESSION_FROM_DB === "true";
const PILOT_PROPERTY_NAME = "Roomix Piloto Booking";
const PILOT_PROPERTY_ID = "prop-roomix-piloto-booking";

const dateOffset = (days: number) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

class ApiClient {
  private cookie = "";

  constructor(private readonly baseUrl: string) {}

  setCookie(cookie: string) {
    this.cookie = cookie.replace(/\r?\n/g, "; ").trim();
  }

  async request<T = Json>(pathName: string, init: RequestInit = {}) {
    const response = await fetch(`${this.baseUrl}${pathName}`, {
      ...init,
      headers: {
        Origin: this.baseUrl,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...(init.headers || {}),
      },
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) {
      this.cookie = setCookie
        .split(/,(?=[^;,]+=[^;,]+)/)
        .map((item) => item.split(";")[0])
        .join("; ");
    }
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new Error(`${init.method || "GET"} ${pathName} failed with ${response.status}: ${data.error || text}`);
    }
    return data as T;
  }
}

const ensureLoggedIn = async (client: ApiClient) => {
  if (QA_PASSWORD) {
    await client.request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: QA_EMAIL, password: QA_PASSWORD }),
    });
  } else if (CREATE_DB_SESSION) {
    const [{ createConfiguredAuthStore }, { AUTH_COOKIE_NAME }] = await Promise.all([
      import("../server/db/authRepository.ts"),
      import("../server/security.ts"),
    ]);
    const authStore = createConfiguredAuthStore();
    const row = await authStore.findActiveUserByEmail(QA_EMAIL);
    if (!row) throw new Error(`QA user ${QA_EMAIL} was not found in the staging auth database.`);
    const user = await authStore.buildAuthUser(row.id);
    if (!user) throw new Error(`QA user ${QA_EMAIL} could not be resolved with property access.`);
    const session = await authStore.createSession(user);
    client.setCookie(`${AUTH_COOKIE_NAME}=${encodeURIComponent(session.token)}`);
  } else if (fs.existsSync(COOKIE_FILE)) {
    client.setCookie(fs.readFileSync(COOKIE_FILE, "utf8"));
  } else {
    throw new Error(
      "Set ROOMIX_STAGING_QA_PASSWORD, ROOMIX_STAGING_COOKIE_FILE, or ROOMIX_STAGING_CREATE_AUTH_SESSION_FROM_DB=true before running the staging smoke.",
    );
  }
  const me = await client.request<{ user: Json }>("/api/auth/me");
  return me.user;
};

const ensurePilotProperty = async (client: ApiClient): Promise<Json> => {
  const listed = await client.request<{ properties: Json[] }>("/api/properties");
  const existing = listed.properties.find((property) => property.name === PILOT_PROPERTY_NAME || property.id === PILOT_PROPERTY_ID);
  if (existing) return existing;
  const created = await client.request<{ property: Json }>("/api/properties", {
    method: "POST",
    body: JSON.stringify({
      sourcePropertyId: PILOT_PROPERTY_ID,
      name: PILOT_PROPERTY_NAME,
      propertyCode: "ROOMIX-PILOTO-BOOKING",
      timezone: "America/Sao_Paulo",
      currency: "BRL",
      locale: "pt-BR",
      checkInTime: "14:00",
      checkOutTime: "11:00",
      city: "Sao Paulo",
      state: "SP",
      country: "BR",
    }),
  });
  return created.property;
};

const ensureRoomType = async (client: ApiClient, propertyId: string, payload: Json) => {
  const listed = await client.request<{ roomTypes: Json[] }>(`/api/properties/${propertyId}/room-types`);
  const existing = listed.roomTypes.find((roomType) => roomType.name === payload.name);
  if (existing) return existing;
  const created = await client.request<{ roomType: Json }>(`/api/properties/${propertyId}/room-types`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return created.roomType;
};

const ensureRoom = async (client: ApiClient, propertyId: string, payload: Json) => {
  const listed = await client.request<{ rooms: Json[] }>(`/api/properties/${propertyId}/rooms`);
  const existing = listed.rooms.find((room) => room.number === payload.number || room.name === payload.name);
  if (existing) return existing;
  const created = await client.request<{ room: Json }>(`/api/properties/${propertyId}/rooms`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return created.room;
};

const ensureRateTemplate = async (client: ApiClient, propertyId: string, payload: Json) => {
  const listed = await client.request<{ rateTemplates: Json[] }>(`/api/properties/${propertyId}/rate-templates`);
  const existing = listed.rateTemplates.find((rate) => rate.name === payload.name);
  if (existing) return existing;
  const created = await client.request<{ rateTemplate: Json }>(`/api/properties/${propertyId}/rate-templates`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return created.rateTemplate;
};

const ensureAvailabilityRule = async (client: ApiClient, propertyId: string) => {
  const listed = await client.request<{ rateRestrictions: Json[] }>(`/api/properties/${propertyId}/rate-restrictions`);
  const existing = listed.rateRestrictions.find((rule) => rule.packageName === "Piloto Booking minimo");
  if (existing) return existing;
  const created = await client.request<{ rateRestriction: Json }>(`/api/properties/${propertyId}/rate-restrictions`, {
    method: "POST",
    body: JSON.stringify({
      startDate: dateOffset(1),
      endDate: dateOffset(120),
      minNights: 2,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: false,
      packageName: "Piloto Booking minimo",
      holidayName: "QA",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
    }),
  });
  return created.rateRestriction;
};

const ensureRoomixDirect = async (client: ApiClient, propertyId: string) => {
  await client.request(`/api/properties/${propertyId}/booking-engine/settings/content`, {
    method: "PATCH",
    body: JSON.stringify({
      commercialName: PILOT_PROPERTY_NAME,
      shortDescription: "Propriedade QA para validar intake SaaS para Channel Manager.",
      fullDescription: "Ambiente piloto sem dados reais de cliente e sem ativacao real de OTA.",
      displayLocation: "Sao Paulo, SP",
      contactEmail: "qa-piloto-booking@roomix.test",
      contactPhone: "+5511999000999",
    }),
  });
  await client.request(`/api/properties/${propertyId}/booking-engine/settings/policies`, {
    method: "PATCH",
    body: JSON.stringify({
      cancellationPolicy: "Cancelamento QA flexivel ate 24h antes do check-in.",
      checkInTime: "14:00",
      checkOutTime: "11:00",
      houseRules: ["Uso exclusivo para QA Roomix."],
    }),
  });
  await client.request(`/api/properties/${propertyId}/booking-engine/settings/paymentConfig`, {
    method: "PATCH",
    body: JSON.stringify({
      payAtProperty: true,
      pixManual: false,
      cardAtProperty: false,
      gatewayConfigured: false,
      gatewayStatus: "none",
    }),
  });
  return client.request(`/api/properties/${propertyId}/booking-engine/readiness`);
};

const postBookingIntake = async (client: ApiClient, propertyId: string, roomTypes: Json[], rooms: Json[]) => {
  const payload = {
    requesterName: "Proprietario QA Roomix",
    requesterWhatsapp: "+5511999000999",
    requesterEmail: "proprietario.qa.booking@roomix.test",
    desiredChannels: ["BOOKING"],
    channelCode: "booking",
    observations: "Piloto SaaS para Channel Manager staging. Sem credenciais de OTA e sem ativacao real.",
    listingMappings: [
      {
        channelCode: "BOOKING",
        listingName: "Roomix Piloto Booking - Hotel QA",
        externalListingId: "BK-PILOT-ROOMIX-001",
        listingUrl: "",
        notes: "Hotel ID ficticio de QA. Nao usar credenciais reais.",
        roomTypeId: roomTypes[0]?.id || "",
        roomTypeName: roomTypes[0]?.name || "",
        roomId: rooms[0]?.id || "",
        roomName: rooms[0]?.name || rooms[0]?.number || "",
      },
    ],
  };
  const intake = await client.request<Json>(`/api/properties/${propertyId}/channel-manager/intakes`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const submitted =
    String(intake.status || "").toUpperCase() === "SUBMITTED"
      ? intake
      : await client.request<Json>(`/api/properties/${propertyId}/channel-manager/intakes/${intake.id}/submit`, {
          method: "POST",
          body: JSON.stringify({}),
        });
  const intakes = await client.request<{ intakes: Json[] }>(`/api/properties/${propertyId}/channel-manager/intakes`);
  return {
    intake: submitted,
    appearedInSaasList: intakes.intakes.some((item) => item.id === submitted.id),
  };
};

const readChannelManagerHealth = async () => {
  for (const pathName of ["/api/health", "/health"]) {
    const response = await fetch(`${CM_URL}${pathName}`).catch(() => null);
    if (!response?.ok) continue;
    const text = await response.text();
    try {
      return { path: pathName, data: JSON.parse(text) };
    } catch {
      return { path: pathName, data: { raw: text.slice(0, 500) } };
    }
  }
  return null;
};

const main = async () => {
  const client = new ApiClient(SAAS_URL);
  const user = await ensureLoggedIn(client);
  const property = await ensurePilotProperty(client);
  const standard = await ensureRoomType(client, property.id, {
    name: "Apartamento Piloto Standard",
    description: "Categoria QA realista para piloto Booking.",
    capacityAdults: 2,
    capacityChildren: 1,
    maxOccupancy: 3,
    baseOccupancy: 2,
    status: "active",
  });
  const suite = await ensureRoomType(client, property.id, {
    name: "Suite Piloto Familia",
    description: "Categoria QA familia para validar multiplos tipos de quarto.",
    capacityAdults: 2,
    capacityChildren: 2,
    maxOccupancy: 4,
    baseOccupancy: 2,
    status: "active",
  });
  const rooms = [
    await ensureRoom(client, property.id, { roomTypeId: standard.id, number: "101", name: "Piloto 101", floor: "1", status: "active" }),
    await ensureRoom(client, property.id, { roomTypeId: standard.id, number: "102", name: "Piloto 102", floor: "1", status: "active" }),
    await ensureRoom(client, property.id, { roomTypeId: suite.id, number: "201", name: "Suite Piloto 201", floor: "2", status: "active" }),
  ];
  const rates = [
    await ensureRateTemplate(client, property.id, {
      name: "Piloto Flexivel",
      description: "Tarifa QA flexivel para piloto Booking.",
      baseAmount: 420,
      currency: "BRL",
      status: "active",
    }),
    await ensureRateTemplate(client, property.id, {
      name: "Piloto Familia",
      description: "Tarifa QA familia para piloto Booking.",
      baseAmount: 690,
      currency: "BRL",
      status: "active",
    }),
  ];
  const availabilityRule = await ensureAvailabilityRule(client, property.id);
  const directReadiness = await ensureRoomixDirect(client, property.id);
  const { intake, appearedInSaasList } = await postBookingIntake(client, property.id, [standard, suite], rooms);
  const cmHealth = await readChannelManagerHealth();

  console.log(
    JSON.stringify(
      {
        ok: true,
        user: { email: user.email, role: user.securityRole || user.role },
        property: { id: property.id, name: property.name },
        inventory: {
          roomTypes: [standard.name, suite.name],
          rooms: rooms.map((room) => room.name || room.number),
          rates: rates.map((rate) => rate.name),
          availabilityRule: availabilityRule.packageName || availabilityRule.id,
        },
        roomixDirect: {
          ready: Boolean(directReadiness.ready),
          score: directReadiness.total ? Math.round((directReadiness.passed / directReadiness.total) * 100) : 0,
        },
        intake: {
          id: intake.id,
          status: intake.status,
          desiredChannels: intake.desiredChannels,
          mode: intake.mode,
          appearedInSaasList,
        },
        channelManagerHealth: cmHealth
          ? {
              path: cmHealth.path,
              dryRun: cmHealth.data.dryRun ?? cmHealth.data.DRY_RUN ?? cmHealth.data.dry_run ?? "not_reported",
              killSwitch: cmHealth.data.killSwitch ?? cmHealth.data.KILL_SWITCH ?? cmHealth.data.kill_switch ?? "not_reported",
            }
          : "not_publicly_available",
        otaRealCall: false,
        safety: "No OTA credentials were sent by this smoke script.",
      },
      null,
      2,
    ),
  );
};

main().catch((error) => {
  console.error(`[staging-intake-smoke] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
