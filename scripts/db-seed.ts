import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import {
  closePostgresPool,
  getDatabaseProvider,
  openOwnedPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../server/db/database.ts";
import { runMigrations, runPostgresMigrations } from "../server/db/migrate.ts";

dotenv.config();

const now = () => new Date().toISOString();
const dateOffset = (days: number) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const makeScryptHash = (password: string) => {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
};

const getSeedPasswordHash = () =>
  process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH ||
  process.env.ROOMIX_SEED_DEFAULT_PASSWORD_HASH ||
  makeScryptHash(crypto.randomBytes(32).toString("base64url"));

const hasExplicitSeedPasswordHash = () =>
  Boolean(process.env.ROOMIX_SEED_DEFAULT_PASSWORD_HASH || process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH);

const upsert = (
  db: RoomixDatabase,
  sql: string,
  params: (string | number | null)[],
) => {
  db.prepare(sql).run(...params);
};

const QA_TENANT_ID = "tenant-roomix-qa";
const QA_GROWTH_ORG_ID = "org-roomix-qa";
const QA_STARTER_ORG_ID = "org-roomix-starter-qa";
const QA_ALPHA_PROPERTY_ID = "prop-qa-alpha";
const QA_BETA_PROPERTY_ID = "prop-qa-beta";
const QA_STARTER_PROPERTY_ID = "prop-qa-starter";

const propertyOrganizationIds: Record<string, string> = {
  [QA_ALPHA_PROPERTY_ID]: QA_GROWTH_ORG_ID,
  [QA_BETA_PROPERTY_ID]: QA_GROWTH_ORG_ID,
  [QA_STARTER_PROPERTY_ID]: QA_STARTER_ORG_ID,
};

const organizationForProperty = (propertyId: string | number | null | undefined) =>
  propertyOrganizationIds[String(propertyId || "")] || QA_GROWTH_ORG_ID;

export const seedQaFoundation = (db: RoomixDatabase) => {
  runMigrations(db);
  const passwordHash = getSeedPasswordHash();
  const shouldUpdatePasswordHash = hasExplicitSeedPasswordHash() ? 1 : 0;

  upsert(
    db,
    `INSERT INTO tenants (id, name, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status, updated_at = excluded.updated_at`,
    ["tenant-roomix-qa", "Roomix QA Tenant", "active", now(), now()],
  );

  upsert(
    db,
    `INSERT INTO organizations (id, tenant_id, name, plan_code, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, plan_code = excluded.plan_code, status = excluded.status, updated_at = excluded.updated_at`,
    [QA_GROWTH_ORG_ID, QA_TENANT_ID, "Roomix QA Account Group", "growth", "active", now(), now()],
  );

  upsert(
    db,
    `INSERT INTO organizations (id, tenant_id, name, plan_code, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, plan_code = excluded.plan_code, status = excluded.status, updated_at = excluded.updated_at`,
    [QA_STARTER_ORG_ID, QA_TENANT_ID, "Roomix QA Starter Account", "starter", "active", now(), now()],
  );

  const plans = [
    ["plan-starter", "starter", "Starter", JSON.stringify({ properties: 1, modules: ["core"] })],
    ["plan-growth", "growth", "Growth", JSON.stringify({ properties: 1, modules: ["core", "housekeeping", "messages", "inventory"] })],
    ["plan-evolution", "evolution", "Evolution", JSON.stringify({ properties: 2, modules: ["core", "inventory", "reports"] })],
    ["plan-enterprise", "enterprise", "Enterprise", JSON.stringify({ properties: "custom", modules: ["all"], channelManager: true })],
  ];

  for (const [id, code, name, limits] of plans) {
    upsert(
      db,
      `INSERT INTO plans (id, code, name, limits_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET name = excluded.name, limits_json = excluded.limits_json, updated_at = excluded.updated_at`,
      [id, code, name, limits, now(), now()],
    );
  }

  const properties = [
    [QA_ALPHA_PROPERTY_ID, "Roomix QA Alpha Hotel", "QA-ALPHA"],
    [QA_BETA_PROPERTY_ID, "Roomix QA Beta Inn", "QA-BETA"],
    [QA_STARTER_PROPERTY_ID, "Roomix QA Starter Lodge", "QA-STARTER"],
  ];

  for (const [id, name, code] of properties) {
    upsert(
      db,
      `INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, status, timezone, currency, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET workspace_id = excluded.workspace_id, name = excluded.name, code = excluded.code, status = excluded.status, updated_at = excluded.updated_at`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(id),
        `ws-${id}`,
        name,
        code,
        "active",
        "America/Sao_Paulo",
        "BRL",
        now(),
        now(),
      ],
    );
  }

  const users = [
    ["user-roomix-superadmin", "superadmin.seed@roomix.test", "Superadmin Interno QA", "SUPER_ADMIN_ROOMIX"],
    ["user-roomix-superadmin-staging", "superadmin@roomix.test", "Superadmin Interno", "SUPER_ADMIN_ROOMIX"],
    ["user-roomix-qa-maryna", "maryna.qa@roomix.test", "QA Maryna", "SUPER_ADMIN_ROOMIX"],
    ["user-roomix-owner", "owner@roomix.test", "Proprietario Teste", "TENANT_OWNER"],
    ["user-roomix-reception", "reception@roomix.test", "Recepcao Teste", "FRONT_DESK"],
    ["user-roomix-housekeeping", "housekeeping@roomix.test", "Governanca Teste", "HOUSEKEEPING"],
    ["user-roomix-alpha-admin", "admin.alpha@roomix.test", "Admin Propriedade Alpha", "PROPERTY_ADMIN"],
    ["user-roomix-alpha-frontdesk", "frontdesk.alpha@roomix.test", "Recepcao Alpha Sem Acesso Beta", "FRONT_DESK"],
    ["user-roomix-alpha-viewer", "viewer.alpha@roomix.test", "Leitor Alpha Sem Escrita", "VIEWER"],
    ["user-roomix-starter-owner", "owner.starter@roomix.test", "Proprietario Starter QA", "TENANT_OWNER"],
  ];

  for (const [id, email, name, role] of users) {
    upsert(
      db,
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, email) DO UPDATE SET
         name = excluded.name,
         password_hash = CASE WHEN ? = 1 THEN excluded.password_hash ELSE users.password_hash END,
         security_role = excluded.security_role,
         status = excluded.status,
         updated_at = excluded.updated_at`,
      [id, "tenant-roomix-qa", email, name, passwordHash, role, "active", 1, now(), now(), shouldUpdatePasswordHash],
    );
  }

  const accessRows = [
    ["access-super-alpha", "prop-qa-alpha", "user-roomix-superadmin", "SUPER_ADMIN_ROOMIX"],
    ["access-super-beta", "prop-qa-beta", "user-roomix-superadmin", "SUPER_ADMIN_ROOMIX"],
    ["access-super-starter", QA_STARTER_PROPERTY_ID, "user-roomix-superadmin", "SUPER_ADMIN_ROOMIX"],
    ["access-super-staging-alpha", "prop-qa-alpha", "user-roomix-superadmin-staging", "SUPER_ADMIN_ROOMIX"],
    ["access-super-staging-beta", "prop-qa-beta", "user-roomix-superadmin-staging", "SUPER_ADMIN_ROOMIX"],
    ["access-super-staging-starter", QA_STARTER_PROPERTY_ID, "user-roomix-superadmin-staging", "SUPER_ADMIN_ROOMIX"],
    ["access-qa-maryna-alpha", "prop-qa-alpha", "user-roomix-qa-maryna", "SUPER_ADMIN_ROOMIX"],
    ["access-qa-maryna-beta", "prop-qa-beta", "user-roomix-qa-maryna", "SUPER_ADMIN_ROOMIX"],
    ["access-qa-maryna-starter", QA_STARTER_PROPERTY_ID, "user-roomix-qa-maryna", "SUPER_ADMIN_ROOMIX"],
    ["access-owner-alpha", "prop-qa-alpha", "user-roomix-owner", "TENANT_OWNER"],
    ["access-owner-starter", QA_STARTER_PROPERTY_ID, "user-roomix-starter-owner", "TENANT_OWNER"],
    ["access-reception-alpha", "prop-qa-alpha", "user-roomix-reception", "FRONT_DESK"],
    ["access-housekeeping-alpha", "prop-qa-alpha", "user-roomix-housekeeping", "HOUSEKEEPING"],
    ["access-admin-alpha", "prop-qa-alpha", "user-roomix-alpha-admin", "PROPERTY_ADMIN"],
    ["access-frontdesk-alpha", "prop-qa-alpha", "user-roomix-alpha-frontdesk", "FRONT_DESK"],
    ["access-viewer-alpha", "prop-qa-alpha", "user-roomix-alpha-viewer", "VIEWER"],
  ];

  for (const [id, propertyId, userId, role] of accessRows) {
    upsert(
      db,
      `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, property_id) DO UPDATE SET role = excluded.role, permissions_json = excluded.permissions_json, status = excluded.status, updated_at = excluded.updated_at`,
      [id, QA_TENANT_ID, organizationForProperty(propertyId), propertyId, userId, role, "[]", "active", now(), now()],
    );
  }

  upsert(
    db,
    `INSERT INTO feature_flags (
      id, tenant_id, organization_id, property_id, flag_key, enabled, value_json, created_at, updated_at
    )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tenant_id, organization_id, property_id, flag_key) DO UPDATE SET
       enabled = excluded.enabled,
       value_json = excluded.value_json,
       updated_at = excluded.updated_at,
       deleted_at = NULL`,
    [
      "feature-alpha-channel-manager",
      "tenant-roomix-qa",
      "org-roomix-qa",
      "prop-qa-alpha",
      "channel_manager",
      1,
      JSON.stringify({ source: "qa-seed", included: true }),
      now(),
      now(),
    ],
  );

  const roomTypes = [
    ["rt-qa-alpha-standard", "prop-qa-alpha", "Quarto Padrao Alpha", "Categoria QA padrao da propriedade Alpha", 2, 0, 2, 2],
    ["rt-qa-alpha-family", "prop-qa-alpha", "Suite Familia Alpha", "Categoria QA familiar da propriedade Alpha", 2, 2, 4, 2],
    ["rt-qa-beta-suite", "prop-qa-beta", "Suite Beta", "Categoria QA exclusiva da propriedade Beta", 2, 1, 3, 2],
    ["rt-qa-starter-standard", QA_STARTER_PROPERTY_ID, "Quarto Starter QA", "Categoria simples para validar plano Starter", 2, 0, 2, 2],
  ];

  for (const [id, propertyId, name, description, capacityAdults, capacityChildren, maxOccupancy, baseOccupancy] of roomTypes) {
    upsert(
      db,
      `INSERT INTO room_types (
        id, tenant_id, organization_id, property_id, name, description, capacity_adults,
        capacity_children, max_occupancy, base_occupancy, status, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         capacity_adults = excluded.capacity_adults,
         capacity_children = excluded.capacity_children,
         max_occupancy = excluded.max_occupancy,
         base_occupancy = excluded.base_occupancy,
         status = excluded.status,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(propertyId),
        propertyId,
        name,
        description,
        capacityAdults,
        capacityChildren,
        maxOccupancy,
        baseOccupancy,
        "active",
        now(),
        now(),
      ],
    );
  }

  const rooms = [
    ["room-qa-alpha-101", "prop-qa-alpha", "rt-qa-alpha-standard", "101", "Quarto 101 Alpha", "1"],
    ["room-qa-alpha-102", "prop-qa-alpha", "rt-qa-alpha-standard", "102", "Quarto 102 Alpha", "1"],
    ["room-qa-alpha-201", "prop-qa-alpha", "rt-qa-alpha-family", "201", "Suite Familia 201 Alpha", "2"],
    ["room-qa-beta-301", "prop-qa-beta", "rt-qa-beta-suite", "301", "Suite 301 Beta", "3"],
    ["room-qa-beta-302", "prop-qa-beta", "rt-qa-beta-suite", "302", "Suite 302 Beta", "3"],
    ["room-qa-starter-101", QA_STARTER_PROPERTY_ID, "rt-qa-starter-standard", "101", "Quarto Starter 101", "1"],
  ];

  for (const [id, propertyId, roomTypeId, number, name, floor] of rooms) {
    upsert(
      db,
      `INSERT INTO rooms (
        id, tenant_id, organization_id, property_id, room_type_id, number, name, floor,
        status, housekeeping_status, maintenance_status, is_active, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         room_type_id = excluded.room_type_id,
         number = excluded.number,
         name = excluded.name,
         floor = excluded.floor,
         status = excluded.status,
         housekeeping_status = excluded.housekeeping_status,
         maintenance_status = excluded.maintenance_status,
         is_active = excluded.is_active,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(propertyId),
        propertyId,
        roomTypeId,
        number,
        name,
        floor,
        "active",
        "clean",
        "ok",
        1,
        now(),
        now(),
      ],
    );
  }

  const guests = [
    ["guest-qa-alpha-ana", "prop-qa-alpha", "Ana QA Alpha", "ana.alpha@roomix.test", "+55 11 90000-0001", "cpf", "12345678900", "BR", "Hospede QA Alpha"],
    ["guest-qa-alpha-bruno", "prop-qa-alpha", "Bruno QA Alpha", "bruno.alpha@roomix.test", "+55 11 90000-0002", "passport", "QA1234567", "BR", "Hospede QA Alpha 2"],
    ["guest-qa-beta-carla", "prop-qa-beta", "Carla QA Beta", "carla.beta@roomix.test", "+55 21 90000-0003", "cpf", "98765432100", "BR", "Hospede QA Beta"],
  ];

  for (const [id, propertyId, fullName, email, phone, documentType, documentNumber, country, notes] of guests) {
    upsert(
      db,
      `INSERT INTO guests (
        id, tenant_id, organization_id, property_id, full_name, email, phone,
        document_type, document_number, country, notes, status, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         full_name = excluded.full_name,
         email = excluded.email,
         phone = excluded.phone,
         document_type = excluded.document_type,
         document_number = excluded.document_number,
         country = excluded.country,
         notes = excluded.notes,
         status = excluded.status,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        fullName,
        email,
        phone,
        documentType,
        documentNumber,
        country,
        notes,
        "active",
        now(),
        now(),
      ],
    );
  }

  const reservations = [
    [
      "res-qa-alpha-101-confirmed",
      "prop-qa-alpha",
      "guest-qa-alpha-ana",
      "room-qa-alpha-101",
      "rt-qa-alpha-standard",
      "QA-ALPHA-001",
      dateOffset(3),
      dateOffset(5),
      "confirmed",
      "direct",
      2,
      0,
      780,
      390,
      "Reserva QA Alpha sem conflito",
    ],
    [
      "res-qa-alpha-201-pending",
      "prop-qa-alpha",
      "guest-qa-alpha-bruno",
      "room-qa-alpha-201",
      "rt-qa-alpha-family",
      "QA-ALPHA-002",
      dateOffset(7),
      dateOffset(10),
      "pending",
      "booking",
      2,
      1,
      1350,
      0,
      "Reserva familiar QA Alpha",
    ],
    [
      "res-qa-beta-301-confirmed",
      "prop-qa-beta",
      "guest-qa-beta-carla",
      "room-qa-beta-301",
      "rt-qa-beta-suite",
      "QA-BETA-001",
      dateOffset(4),
      dateOffset(6),
      "confirmed",
      "direct",
      2,
      0,
      920,
      920,
      "Reserva QA Beta isolada",
    ],
  ];

  for (
    const [
      id,
      propertyId,
      guestId,
      roomId,
      roomTypeId,
      reservationCode,
      checkInDate,
      checkOutDate,
      status,
      source,
      adults,
      children,
      totalAmount,
      paidAmount,
      notes,
    ] of reservations
  ) {
    upsert(
      db,
      `INSERT INTO reservations (
        id, tenant_id, organization_id, property_id, guest_id, room_id, room_type_id,
        reservation_code, check_in_date, check_out_date, status, source, adults, children,
        total_amount, paid_amount, notes, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         guest_id = excluded.guest_id,
         room_id = excluded.room_id,
         room_type_id = excluded.room_type_id,
         reservation_code = excluded.reservation_code,
         check_in_date = excluded.check_in_date,
         check_out_date = excluded.check_out_date,
         status = excluded.status,
         source = excluded.source,
         adults = excluded.adults,
         children = excluded.children,
         total_amount = excluded.total_amount,
         paid_amount = excluded.paid_amount,
         notes = excluded.notes,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        guestId,
        roomId,
        roomTypeId,
        reservationCode,
        checkInDate,
        checkOutDate,
        status,
        source,
        adults,
        children,
        totalAmount,
        paidAmount,
        notes,
        now(),
      now(),
    ],
  );
  }

  const rateTemplates = [
    ["rate-template-alpha-standard", "prop-qa-alpha", "Tarifa Padrao", "Tarifa base operacional Alpha", 219, "BRL", "active"],
    ["rate-template-alpha-high", "prop-qa-alpha", "Alta Temporada", "Modelo de alta temporada Alpha", 320, "BRL", "active"],
    ["rate-template-alpha-holiday", "prop-qa-alpha", "Feriado", "Modelo de feriado Alpha", 390, "BRL", "active"],
    ["rate-template-alpha-newyear", "prop-qa-alpha", "Reveillon", "Modelo de Ano Novo Alpha", 650, "BRL", "active"],
    ["rate-template-alpha-low", "prop-qa-alpha", "Baixa Temporada", "Modelo de baixa temporada Alpha", 189, "BRL", "active"],
    ["rate-template-beta-standard", "prop-qa-beta", "Tarifa Padrao Beta", "Tarifa base operacional Beta", 179, "BRL", "active"],
    ["rate-template-beta-event", "prop-qa-beta", "Evento Beta", "Modelo de evento Beta", 280, "BRL", "active"],
  ];

  for (const [id, propertyId, name, description, baseAmount, currency, status] of rateTemplates) {
    upsert(
      db,
      `INSERT INTO rate_templates (
        id, tenant_id, organization_id, property_id, name, description, base_amount,
        currency, status, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         base_amount = excluded.base_amount,
         currency = excluded.currency,
         status = excluded.status,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [id, "tenant-roomix-qa", "org-roomix-qa", propertyId, name, description, baseAmount, currency, status, now(), now()],
    );
  }

  const rateApplications = [
    [
      "rate-app-alpha-standard-2026",
      "prop-qa-alpha",
      "rate-template-alpha-standard",
      "template",
      "2026-06-01",
      "2026-12-31",
      "property",
      219,
      1,
      0,
      0,
      0,
      0,
      [250, 219, 219, 219, 239, 320, 320],
    ],
    [
      "rate-app-alpha-low-2026",
      "prop-qa-alpha",
      "rate-template-alpha-low",
      "template",
      "2026-03-01",
      "2026-03-31",
      "room_type",
      189,
      1,
      0,
      1,
      0,
      0,
      [189, 189, 189, 189, 189, 199, 199],
    ],
    [
      "rate-app-beta-standard-2026",
      "prop-qa-beta",
      "rate-template-beta-standard",
      "template",
      "2026-06-01",
      "2026-12-31",
      "property",
      179,
      1,
      0,
      0,
      0,
      0,
      [179, 179, 179, 179, 189, 219, 219],
    ],
  ] as const;

  for (
    const [
      id,
      propertyId,
      templateId,
      sourceType,
      startDate,
      endDate,
      scopeType,
      defaultPrice,
      preserveExceptions,
      replaceExisting,
      applyOnlyEmptyDates,
      includeMinNights,
      includeRestrictions,
      weekdayAmounts,
    ] of rateApplications
  ) {
    upsert(
      db,
      `INSERT INTO rate_applications (
        id, tenant_id, organization_id, property_id, rate_template_id, source_type,
        start_date, end_date, scope_type, default_price, preserve_exceptions, replace_existing,
        apply_only_empty_dates, include_min_nights, include_restrictions, created_by_user_id,
        created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         rate_template_id = excluded.rate_template_id,
         source_type = excluded.source_type,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         scope_type = excluded.scope_type,
         default_price = excluded.default_price,
         preserve_exceptions = excluded.preserve_exceptions,
         replace_existing = excluded.replace_existing,
         apply_only_empty_dates = excluded.apply_only_empty_dates,
         include_min_nights = excluded.include_min_nights,
         include_restrictions = excluded.include_restrictions,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        templateId,
        sourceType,
        startDate,
        endDate,
        scopeType,
        defaultPrice,
        preserveExceptions,
        replaceExisting,
        applyOnlyEmptyDates,
        includeMinNights,
        includeRestrictions,
        "user-roomix-alpha-admin",
        now(),
        now(),
      ],
    );
    weekdayAmounts.forEach((amount, weekday) => {
      upsert(
        db,
        `INSERT INTO rate_weekday_prices (id, rate_application_id, weekday, amount, enabled)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(rate_application_id, weekday) DO UPDATE SET amount = excluded.amount, enabled = excluded.enabled`,
        [`rwp-${id}-${weekday}`, id, weekday, amount, 1],
      );
    });
  }

  upsert(
    db,
    `INSERT INTO rate_application_room_types (rate_application_id, room_type_id)
     VALUES (?, ?)
     ON CONFLICT(rate_application_id, room_type_id) DO NOTHING`,
    ["rate-app-alpha-low-2026", "rt-qa-alpha-standard"],
  );

  const seasons = [
    ["season-alpha-high-2026", "prop-qa-alpha", "Alta Temporada Julho", "2026-07-01", "2026-08-31", "rate-template-alpha-high", "#2563eb", "active", "property"],
    ["season-alpha-holiday-2026", "prop-qa-alpha", "Feriado Maio", "2026-05-01", "2026-05-03", "rate-template-alpha-holiday", "#f59e0b", "active", "property"],
    ["season-alpha-newyear-2026", "prop-qa-alpha", "Reveillon 2026", "2026-12-28", "2027-01-03", "rate-template-alpha-newyear", "#7c3aed", "active", "property"],
    ["season-beta-event-2026", "prop-qa-beta", "Evento Beta Agosto", "2026-08-10", "2026-08-20", "rate-template-beta-event", "#0f766e", "active", "property"],
  ];

  for (const [id, propertyId, name, startDate, endDate, templateId, color, status, scopeType] of seasons) {
    upsert(
      db,
      `INSERT INTO seasons (
        id, tenant_id, organization_id, property_id, name, start_date, end_date,
        rate_template_id, color, status, scope_type, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         rate_template_id = excluded.rate_template_id,
         color = excluded.color,
         status = excluded.status,
         scope_type = excluded.scope_type,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [id, "tenant-roomix-qa", "org-roomix-qa", propertyId, name, startDate, endDate, templateId, color, status, scopeType, now(), now()],
    );
  }

  const restrictions = [
    ["restriction-alpha-independencia", "prop-qa-alpha", "2026-09-03", "2026-09-07", 3, 0, 0, 0, "Independencia", "Independencia", "property"],
    ["restriction-alpha-natal", "prop-qa-alpha", "2026-12-19", "2026-12-27", 3, 0, 0, 0, "Natal", "Natal", "property"],
    ["restriction-alpha-ano-novo", "prop-qa-alpha", "2026-12-28", "2027-01-03", 4, 1, 1, 0, "Ano Novo", "Ano Novo", "property"],
    ["restriction-beta-event", "prop-qa-beta", "2026-08-10", "2026-08-20", 2, 0, 0, 1, "Evento Beta", "Evento Beta", "property"],
  ];

  for (const [id, propertyId, startDate, endDate, minNights, closedToArrival, closedToDeparture, stopSell, packageName, holidayName, scopeType] of restrictions) {
    upsert(
      db,
      `INSERT INTO rate_restrictions (
        id, tenant_id, organization_id, property_id, start_date, end_date, min_nights,
        closed_to_arrival, closed_to_departure, stop_sell, package_name, holiday_name,
        scope_type, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         min_nights = excluded.min_nights,
         closed_to_arrival = excluded.closed_to_arrival,
         closed_to_departure = excluded.closed_to_departure,
         stop_sell = excluded.stop_sell,
         package_name = excluded.package_name,
         holiday_name = excluded.holiday_name,
         scope_type = excluded.scope_type,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        startDate,
        endDate,
        minNights,
        closedToArrival,
        closedToDeparture,
        stopSell,
        packageName,
        holidayName,
        scopeType,
        now(),
        now(),
      ],
    );
  }

  const rateExceptions = [
    ["rate-exception-alpha-standard-2026-07-15", "prop-qa-alpha", "2026-07-15", "room_type", "rt-qa-alpha-standard", null, 279, "Ajuste manual QA", "manual"],
    ["rate-exception-alpha-room-2026-12-31", "prop-qa-alpha", "2026-12-31", "room", null, "room-qa-alpha-201", 720, "Suite familia Reveillon", "manual"],
    ["rate-exception-beta-2026-08-15", "prop-qa-beta", "2026-08-15", "property", null, null, 310, "Evento local Beta", "manual"],
  ];

  for (const [id, propertyId, date, scopeType, roomTypeId, roomId, amount, reason, source] of rateExceptions) {
    upsert(
      db,
      `INSERT INTO rate_exceptions (
        id, tenant_id, organization_id, property_id, date, scope_type, room_type_id,
        room_id, amount, reason, source, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         date = excluded.date,
         scope_type = excluded.scope_type,
         room_type_id = excluded.room_type_id,
         room_id = excluded.room_id,
         amount = excluded.amount,
         reason = excluded.reason,
         source = excluded.source,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [id, "tenant-roomix-qa", "org-roomix-qa", propertyId, date, scopeType, roomTypeId, roomId, amount, reason, source, now(), now()],
    );
  }

  const rateHistory = [
    ["rate-history-alpha-seed-standard", "prop-qa-alpha", "apply_rate", "2026-06-01", "2026-12-31", "Toda a propriedade", "Tarifa Padrao aplicada no seed QA"],
    ["rate-history-alpha-seed-restrictions", "prop-qa-alpha", "create_restriction", "2026-12-28", "2027-01-03", "Toda a propriedade", "Minimo de Ano Novo criado no seed QA"],
    ["rate-history-beta-seed-standard", "prop-qa-beta", "apply_rate", "2026-06-01", "2026-12-31", "Toda a propriedade", "Tarifa Padrao Beta aplicada no seed QA"],
  ];

  for (const [id, propertyId, actionType, periodStart, periodEnd, scopeSummary, summary] of rateHistory) {
    upsert(
      db,
      `INSERT INTO rate_change_history (
        id, tenant_id, organization_id, property_id, action_type, actor_user_id,
        actor_name, actor_role, period_start, period_end, scope_summary, summary,
        metadata_json, created_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET summary = excluded.summary, metadata_json = excluded.metadata_json`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        actionType,
        "user-roomix-alpha-admin",
        "Admin Propriedade Alpha",
        "PROPERTY_ADMIN",
        periodStart,
        periodEnd,
        scopeSummary,
        summary,
        JSON.stringify({ source: "qa-seed", scope: { scopeType: "property", roomTypeIds: [], roomIds: [] } }),
        now(),
      ],
    );
  }

  upsert(
    db,
    `INSERT INTO subscriptions (id, tenant_id, organization_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, current_period_end = excluded.current_period_end, updated_at = excluded.updated_at`,
    ["sub-roomix-qa", QA_TENANT_ID, QA_GROWTH_ORG_ID, "plan-growth", "trial", now(), dateOffset(30), now(), now()],
  );

  upsert(
    db,
    `INSERT INTO subscriptions (id, tenant_id, organization_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, current_period_end = excluded.current_period_end, updated_at = excluded.updated_at`,
    ["sub-roomix-starter-qa", QA_TENANT_ID, QA_STARTER_ORG_ID, "plan-starter", "trial", now(), dateOffset(30), now(), now()],
  );

  const billingInvoices = [
    [
      "billing-invoice-qa-alpha-2026-001",
      QA_GROWTH_ORG_ID,
      QA_ALPHA_PROPERTY_ID,
      "QA-ALPHA-2026-001",
      "Plano Growth",
      "monthly",
      299,
      "BRL",
      "paid",
      dateOffset(-35),
      dateOffset(-5),
      dateOffset(-4),
      "qa-alpha-billing-001",
      "manual",
      null,
      null,
      JSON.stringify({ paymentMethod: "manual_qa", source: "qa-seed" }),
    ],
    [
      "billing-invoice-qa-starter-2026-001",
      QA_STARTER_ORG_ID,
      QA_STARTER_PROPERTY_ID,
      "QA-STARTER-2026-001",
      "Plano Starter",
      "monthly",
      199,
      "BRL",
      "open",
      dateOffset(-10),
      dateOffset(20),
      null,
      "qa-starter-billing-001",
      null,
      null,
      null,
      JSON.stringify({ paymentMethod: null, source: "qa-seed" }),
    ],
  ];

  for (const [
    id,
    organizationId,
    propertyId,
    invoiceNumber,
    planName,
    billingCycle,
    amount,
    currency,
    status,
    issuedAt,
    dueAt,
    paidAt,
    externalReference,
    gatewayProvider,
    externalInvoiceUrl,
    pdfUrl,
    metadataJson,
  ] of billingInvoices) {
    upsert(
      db,
      `INSERT INTO billing_invoices (
        id, tenant_id, organization_id, property_id, invoice_number, plan_name, billing_cycle,
        amount, currency, status, issued_at, due_at, paid_at, external_reference,
        gateway_provider, external_invoice_url, pdf_url, metadata_json, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(property_id, invoice_number) DO UPDATE SET
         plan_name = excluded.plan_name,
         billing_cycle = excluded.billing_cycle,
         amount = excluded.amount,
         currency = excluded.currency,
         status = excluded.status,
         due_at = excluded.due_at,
         paid_at = excluded.paid_at,
         external_reference = excluded.external_reference,
         gateway_provider = excluded.gateway_provider,
         external_invoice_url = excluded.external_invoice_url,
         pdf_url = excluded.pdf_url,
         metadata_json = excluded.metadata_json,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationId,
        propertyId,
        invoiceNumber,
        planName,
        billingCycle,
        amount,
        currency,
        status,
        issuedAt,
        dueAt,
        paidAt,
        externalReference,
        gatewayProvider,
        externalInvoiceUrl,
        pdfUrl,
        metadataJson,
        now(),
        now(),
      ],
    );
  }

  console.log("[db:seed] Seeded Roomix QA tenant, 3 properties and scoped users.");
};

const queryPostgres = async (
  pool: RoomixPostgresPool,
  sql: string,
  params: (string | number | null)[],
) => {
  await pool.query(sql, params);
};

export const seedPostgresQaFoundation = async (pool: RoomixPostgresPool) => {
  await runPostgresMigrations(pool);
  const passwordHash = getSeedPasswordHash();
  const shouldUpdatePasswordHash = hasExplicitSeedPasswordHash();

  await queryPostgres(
    pool,
    `INSERT INTO tenants (id, name, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status, updated_at = excluded.updated_at`,
    ["tenant-roomix-qa", "Roomix QA Tenant", "active", now(), now()],
  );

  await queryPostgres(
    pool,
    `INSERT INTO organizations (id, tenant_id, name, plan_code, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, plan_code = excluded.plan_code, status = excluded.status, updated_at = excluded.updated_at`,
    [QA_GROWTH_ORG_ID, QA_TENANT_ID, "Roomix QA Account Group", "growth", "active", now(), now()],
  );

  await queryPostgres(
    pool,
    `INSERT INTO organizations (id, tenant_id, name, plan_code, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, plan_code = excluded.plan_code, status = excluded.status, updated_at = excluded.updated_at`,
    [QA_STARTER_ORG_ID, QA_TENANT_ID, "Roomix QA Starter Account", "starter", "active", now(), now()],
  );

  const plans = [
    ["plan-starter", "starter", "Starter", JSON.stringify({ properties: 1, modules: ["core"] })],
    ["plan-growth", "growth", "Growth", JSON.stringify({ properties: 1, modules: ["core", "housekeeping", "messages", "inventory"] })],
    ["plan-evolution", "evolution", "Evolution", JSON.stringify({ properties: 2, modules: ["core", "inventory", "reports"] })],
    ["plan-enterprise", "enterprise", "Enterprise", JSON.stringify({ properties: "custom", modules: ["all"], channelManager: true })],
  ];

  for (const [id, code, name, limits] of plans) {
    await queryPostgres(
      pool,
      `INSERT INTO plans (id, code, name, limits_json, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT(code) DO UPDATE SET name = excluded.name, limits_json = excluded.limits_json, updated_at = excluded.updated_at`,
      [id, code, name, limits, now(), now()],
    );
  }

  const properties = [
    [QA_ALPHA_PROPERTY_ID, "Roomix QA Alpha Hotel", "QA-ALPHA"],
    [QA_BETA_PROPERTY_ID, "Roomix QA Beta Inn", "QA-BETA"],
    [QA_STARTER_PROPERTY_ID, "Roomix QA Starter Lodge", "QA-STARTER"],
  ];

  for (const [id, name, code] of properties) {
    await queryPostgres(
      pool,
      `INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, status, timezone, currency, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT(id) DO UPDATE SET workspace_id = excluded.workspace_id, name = excluded.name, code = excluded.code, status = excluded.status, updated_at = excluded.updated_at`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(id),
        `ws-${id}`,
        name,
        code,
        "active",
        "America/Sao_Paulo",
        "BRL",
        now(),
        now(),
      ],
    );
  }

  const users = [
    ["user-roomix-superadmin", "superadmin.seed@roomix.test", "Superadmin Interno QA", "SUPER_ADMIN_ROOMIX"],
    ["user-roomix-superadmin-staging", "superadmin@roomix.test", "Superadmin Interno", "SUPER_ADMIN_ROOMIX"],
    ["user-roomix-qa-maryna", "maryna.qa@roomix.test", "QA Maryna", "SUPER_ADMIN_ROOMIX"],
    ["user-roomix-owner", "owner@roomix.test", "Proprietario Teste", "TENANT_OWNER"],
    ["user-roomix-reception", "reception@roomix.test", "Recepcao Teste", "FRONT_DESK"],
    ["user-roomix-housekeeping", "housekeeping@roomix.test", "Governanca Teste", "HOUSEKEEPING"],
    ["user-roomix-alpha-admin", "admin.alpha@roomix.test", "Admin Propriedade Alpha", "PROPERTY_ADMIN"],
    ["user-roomix-alpha-frontdesk", "frontdesk.alpha@roomix.test", "Recepcao Alpha Sem Acesso Beta", "FRONT_DESK"],
    ["user-roomix-alpha-viewer", "viewer.alpha@roomix.test", "Leitor Alpha Sem Escrita", "VIEWER"],
    ["user-roomix-starter-owner", "owner.starter@roomix.test", "Proprietario Starter QA", "TENANT_OWNER"],
  ];

  for (const [id, email, name, role] of users) {
    await queryPostgres(
      pool,
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT(tenant_id, email) DO UPDATE SET
         name = excluded.name,
         password_hash = CASE WHEN $11::boolean THEN excluded.password_hash ELSE users.password_hash END,
         security_role = excluded.security_role,
         status = excluded.status,
         updated_at = excluded.updated_at`,
      [id, "tenant-roomix-qa", email, name, passwordHash, role, "active", 1, now(), now(), shouldUpdatePasswordHash ? "true" : "false"],
    );
  }

  const accessRows = [
    ["access-super-alpha", "prop-qa-alpha", "user-roomix-superadmin", "SUPER_ADMIN_ROOMIX"],
    ["access-super-beta", "prop-qa-beta", "user-roomix-superadmin", "SUPER_ADMIN_ROOMIX"],
    ["access-super-starter", QA_STARTER_PROPERTY_ID, "user-roomix-superadmin", "SUPER_ADMIN_ROOMIX"],
    ["access-super-staging-alpha", "prop-qa-alpha", "user-roomix-superadmin-staging", "SUPER_ADMIN_ROOMIX"],
    ["access-super-staging-beta", "prop-qa-beta", "user-roomix-superadmin-staging", "SUPER_ADMIN_ROOMIX"],
    ["access-super-staging-starter", QA_STARTER_PROPERTY_ID, "user-roomix-superadmin-staging", "SUPER_ADMIN_ROOMIX"],
    ["access-qa-maryna-alpha", "prop-qa-alpha", "user-roomix-qa-maryna", "SUPER_ADMIN_ROOMIX"],
    ["access-qa-maryna-beta", "prop-qa-beta", "user-roomix-qa-maryna", "SUPER_ADMIN_ROOMIX"],
    ["access-qa-maryna-starter", QA_STARTER_PROPERTY_ID, "user-roomix-qa-maryna", "SUPER_ADMIN_ROOMIX"],
    ["access-owner-alpha", "prop-qa-alpha", "user-roomix-owner", "TENANT_OWNER"],
    ["access-owner-starter", QA_STARTER_PROPERTY_ID, "user-roomix-starter-owner", "TENANT_OWNER"],
    ["access-reception-alpha", "prop-qa-alpha", "user-roomix-reception", "FRONT_DESK"],
    ["access-housekeeping-alpha", "prop-qa-alpha", "user-roomix-housekeeping", "HOUSEKEEPING"],
    ["access-admin-alpha", "prop-qa-alpha", "user-roomix-alpha-admin", "PROPERTY_ADMIN"],
    ["access-frontdesk-alpha", "prop-qa-alpha", "user-roomix-alpha-frontdesk", "FRONT_DESK"],
    ["access-viewer-alpha", "prop-qa-alpha", "user-roomix-alpha-viewer", "VIEWER"],
  ];

  for (const [id, propertyId, userId, role] of accessRows) {
    await queryPostgres(
      pool,
      `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
       ON CONFLICT(user_id, property_id) DO UPDATE SET role = excluded.role, permissions_json = excluded.permissions_json, status = excluded.status, updated_at = excluded.updated_at`,
      [id, QA_TENANT_ID, organizationForProperty(propertyId), propertyId, userId, role, "[]", "active", now(), now()],
    );
  }

  const earlyRoomTypesForRates = [
    ["rt-qa-alpha-standard", "prop-qa-alpha", "Quarto Padrao Alpha", "Categoria QA padrao da propriedade Alpha", 2, 0, 2, 2],
    ["rt-qa-alpha-family", "prop-qa-alpha", "Suite Familia Alpha", "Categoria QA familiar da propriedade Alpha", 2, 2, 4, 2],
    ["rt-qa-beta-suite", "prop-qa-beta", "Suite Beta", "Categoria QA exclusiva da propriedade Beta", 2, 1, 3, 2],
    ["rt-qa-starter-standard", QA_STARTER_PROPERTY_ID, "Quarto Starter QA", "Categoria simples para validar plano Starter", 2, 0, 2, 2],
  ];

  for (const [id, propertyId, name, description, capacityAdults, capacityChildren, maxOccupancy, baseOccupancy] of earlyRoomTypesForRates) {
    await queryPostgres(
      pool,
      `INSERT INTO room_types (
        id, tenant_id, organization_id, property_id, name, description, capacity_adults,
        capacity_children, max_occupancy, base_occupancy, status, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         capacity_adults = excluded.capacity_adults,
         capacity_children = excluded.capacity_children,
         max_occupancy = excluded.max_occupancy,
         base_occupancy = excluded.base_occupancy,
         status = excluded.status,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(propertyId),
        propertyId,
        name,
        description,
        capacityAdults,
        capacityChildren,
        maxOccupancy,
        baseOccupancy,
        "active",
        now(),
        now(),
      ],
    );
  }

  const earlyRoomsForRates = [
    ["room-qa-alpha-101", "prop-qa-alpha", "rt-qa-alpha-standard", "101", "Quarto 101 Alpha", "1"],
    ["room-qa-alpha-102", "prop-qa-alpha", "rt-qa-alpha-standard", "102", "Quarto 102 Alpha", "1"],
    ["room-qa-alpha-201", "prop-qa-alpha", "rt-qa-alpha-family", "201", "Suite Familia 201 Alpha", "2"],
    ["room-qa-beta-301", "prop-qa-beta", "rt-qa-beta-suite", "301", "Suite 301 Beta", "3"],
    ["room-qa-beta-302", "prop-qa-beta", "rt-qa-beta-suite", "302", "Suite 302 Beta", "3"],
    ["room-qa-starter-101", QA_STARTER_PROPERTY_ID, "rt-qa-starter-standard", "101", "Quarto Starter 101", "1"],
  ];

  for (const [id, propertyId, roomTypeId, number, name, floor] of earlyRoomsForRates) {
    await queryPostgres(
      pool,
      `INSERT INTO rooms (
        id, tenant_id, organization_id, property_id, room_type_id, number, name, floor,
        status, housekeeping_status, maintenance_status, is_active, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT(id) DO UPDATE SET
         room_type_id = excluded.room_type_id,
         number = excluded.number,
         name = excluded.name,
         floor = excluded.floor,
         status = excluded.status,
         housekeeping_status = excluded.housekeeping_status,
         maintenance_status = excluded.maintenance_status,
         is_active = excluded.is_active,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(propertyId),
        propertyId,
        roomTypeId,
        number,
        name,
        floor,
        "active",
        "clean",
        "ok",
        "true",
        now(),
        now(),
      ],
    );
  }

  const rateTemplates = [
    ["rate-template-alpha-standard", "prop-qa-alpha", "Tarifa Padrao", "Tarifa base operacional Alpha", 219, "BRL", "active"],
    ["rate-template-alpha-high", "prop-qa-alpha", "Alta Temporada", "Modelo de alta temporada Alpha", 320, "BRL", "active"],
    ["rate-template-alpha-holiday", "prop-qa-alpha", "Feriado", "Modelo de feriado Alpha", 390, "BRL", "active"],
    ["rate-template-alpha-newyear", "prop-qa-alpha", "Reveillon", "Modelo de Ano Novo Alpha", 650, "BRL", "active"],
    ["rate-template-alpha-low", "prop-qa-alpha", "Baixa Temporada", "Modelo de baixa temporada Alpha", 189, "BRL", "active"],
    ["rate-template-beta-standard", "prop-qa-beta", "Tarifa Padrao Beta", "Tarifa base operacional Beta", 179, "BRL", "active"],
    ["rate-template-beta-event", "prop-qa-beta", "Evento Beta", "Modelo de evento Beta", 280, "BRL", "active"],
  ];

  for (const [id, propertyId, name, description, baseAmount, currency, status] of rateTemplates) {
    await queryPostgres(
      pool,
      `INSERT INTO rate_templates (
        id, tenant_id, organization_id, property_id, name, description, base_amount,
        currency, status, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         base_amount = excluded.base_amount,
         currency = excluded.currency,
         status = excluded.status,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [id, "tenant-roomix-qa", "org-roomix-qa", propertyId, name, description, baseAmount, currency, status, now(), now()],
    );
  }

  const rateApplications = [
    ["rate-app-alpha-standard-2026", "prop-qa-alpha", "rate-template-alpha-standard", "template", "2026-06-01", "2026-12-31", "property", 219, true, false, false, false, false, [250, 219, 219, 219, 239, 320, 320]],
    ["rate-app-alpha-low-2026", "prop-qa-alpha", "rate-template-alpha-low", "template", "2026-03-01", "2026-03-31", "room_type", 189, true, false, true, false, false, [189, 189, 189, 189, 189, 199, 199]],
    ["rate-app-beta-standard-2026", "prop-qa-beta", "rate-template-beta-standard", "template", "2026-06-01", "2026-12-31", "property", 179, true, false, false, false, false, [179, 179, 179, 179, 189, 219, 219]],
  ] as const;

  for (
    const [
      id,
      propertyId,
      templateId,
      sourceType,
      startDate,
      endDate,
      scopeType,
      defaultPrice,
      preserveExceptions,
      replaceExisting,
      applyOnlyEmptyDates,
      includeMinNights,
      includeRestrictions,
      weekdayAmounts,
    ] of rateApplications
  ) {
    await queryPostgres(
      pool,
      `INSERT INTO rate_applications (
        id, tenant_id, organization_id, property_id, rate_template_id, source_type,
        start_date, end_date, scope_type, default_price, preserve_exceptions, replace_existing,
        apply_only_empty_dates, include_min_nights, include_restrictions, created_by_user_id,
        created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       ON CONFLICT(id) DO UPDATE SET
         rate_template_id = excluded.rate_template_id,
         source_type = excluded.source_type,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         scope_type = excluded.scope_type,
         default_price = excluded.default_price,
         preserve_exceptions = excluded.preserve_exceptions,
         replace_existing = excluded.replace_existing,
         apply_only_empty_dates = excluded.apply_only_empty_dates,
         include_min_nights = excluded.include_min_nights,
         include_restrictions = excluded.include_restrictions,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        templateId,
        sourceType,
        startDate,
        endDate,
        scopeType,
        defaultPrice,
        preserveExceptions ? "true" : "false",
        replaceExisting ? "true" : "false",
        applyOnlyEmptyDates ? "true" : "false",
        includeMinNights ? "true" : "false",
        includeRestrictions ? "true" : "false",
        "user-roomix-alpha-admin",
        now(),
        now(),
      ],
    );
    for (let weekday = 0; weekday < weekdayAmounts.length; weekday += 1) {
      await queryPostgres(
        pool,
        `INSERT INTO rate_weekday_prices (id, rate_application_id, weekday, amount, enabled)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT(rate_application_id, weekday) DO UPDATE SET amount = excluded.amount, enabled = excluded.enabled`,
        [`rwp-${id}-${weekday}`, id, weekday, weekdayAmounts[weekday], "true"],
      );
    }
  }

  await queryPostgres(
    pool,
    `INSERT INTO rate_application_room_types (rate_application_id, room_type_id)
     VALUES ($1, $2)
     ON CONFLICT(rate_application_id, room_type_id) DO NOTHING`,
    ["rate-app-alpha-low-2026", "rt-qa-alpha-standard"],
  );

  const seasons = [
    ["season-alpha-high-2026", "prop-qa-alpha", "Alta Temporada Julho", "2026-07-01", "2026-08-31", "rate-template-alpha-high", "#2563eb", "active", "property"],
    ["season-alpha-holiday-2026", "prop-qa-alpha", "Feriado Maio", "2026-05-01", "2026-05-03", "rate-template-alpha-holiday", "#f59e0b", "active", "property"],
    ["season-alpha-newyear-2026", "prop-qa-alpha", "Reveillon 2026", "2026-12-28", "2027-01-03", "rate-template-alpha-newyear", "#7c3aed", "active", "property"],
    ["season-beta-event-2026", "prop-qa-beta", "Evento Beta Agosto", "2026-08-10", "2026-08-20", "rate-template-beta-event", "#0f766e", "active", "property"],
  ];

  for (const [id, propertyId, name, startDate, endDate, templateId, color, status, scopeType] of seasons) {
    await queryPostgres(
      pool,
      `INSERT INTO seasons (
        id, tenant_id, organization_id, property_id, name, start_date, end_date,
        rate_template_id, color, status, scope_type, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10, $11, $12, $13)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         rate_template_id = excluded.rate_template_id,
         color = excluded.color,
         status = excluded.status,
         scope_type = excluded.scope_type,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [id, "tenant-roomix-qa", "org-roomix-qa", propertyId, name, startDate, endDate, templateId, color, status, scopeType, now(), now()],
    );
  }

  const restrictions = [
    ["restriction-alpha-independencia", "prop-qa-alpha", "2026-09-03", "2026-09-07", 3, false, false, false, "Independencia", "Independencia", "property"],
    ["restriction-alpha-natal", "prop-qa-alpha", "2026-12-19", "2026-12-27", 3, false, false, false, "Natal", "Natal", "property"],
    ["restriction-alpha-ano-novo", "prop-qa-alpha", "2026-12-28", "2027-01-03", 4, true, true, false, "Ano Novo", "Ano Novo", "property"],
    ["restriction-beta-event", "prop-qa-beta", "2026-08-10", "2026-08-20", 2, false, false, true, "Evento Beta", "Evento Beta", "property"],
  ];

  for (const [id, propertyId, startDate, endDate, minNights, closedToArrival, closedToDeparture, stopSell, packageName, holidayName, scopeType] of restrictions) {
    await queryPostgres(
      pool,
      `INSERT INTO rate_restrictions (
        id, tenant_id, organization_id, property_id, start_date, end_date, min_nights,
        closed_to_arrival, closed_to_departure, stop_sell, package_name, holiday_name,
        scope_type, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT(id) DO UPDATE SET
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         min_nights = excluded.min_nights,
         closed_to_arrival = excluded.closed_to_arrival,
         closed_to_departure = excluded.closed_to_departure,
         stop_sell = excluded.stop_sell,
         package_name = excluded.package_name,
         holiday_name = excluded.holiday_name,
         scope_type = excluded.scope_type,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        String(id),
        "tenant-roomix-qa",
        "org-roomix-qa",
        String(propertyId),
        String(startDate),
        String(endDate),
        Number(minNights),
        closedToArrival ? "true" : "false",
        closedToDeparture ? "true" : "false",
        stopSell ? "true" : "false",
        String(packageName),
        String(holidayName),
        String(scopeType),
        now(),
        now(),
      ],
    );
  }

  const rateExceptions = [
    ["rate-exception-alpha-standard-2026-07-15", "prop-qa-alpha", "2026-07-15", "room_type", "rt-qa-alpha-standard", null, 279, "Ajuste manual QA", "manual"],
    ["rate-exception-alpha-room-2026-12-31", "prop-qa-alpha", "2026-12-31", "room", null, "room-qa-alpha-201", 720, "Suite familia Reveillon", "manual"],
    ["rate-exception-beta-2026-08-15", "prop-qa-beta", "2026-08-15", "property", null, null, 310, "Evento local Beta", "manual"],
  ];

  for (const [id, propertyId, date, scopeType, roomTypeId, roomId, amount, reason, source] of rateExceptions) {
    await queryPostgres(
      pool,
      `INSERT INTO rate_exceptions (
        id, tenant_id, organization_id, property_id, date, scope_type, room_type_id,
        room_id, amount, reason, source, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT(id) DO UPDATE SET
         date = excluded.date,
         scope_type = excluded.scope_type,
         room_type_id = excluded.room_type_id,
         room_id = excluded.room_id,
         amount = excluded.amount,
         reason = excluded.reason,
         source = excluded.source,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [id, "tenant-roomix-qa", "org-roomix-qa", propertyId, date, scopeType, roomTypeId, roomId, amount, reason, source, now(), now()],
    );
  }

  const rateHistory = [
    ["rate-history-alpha-seed-standard", "prop-qa-alpha", "apply_rate", "2026-06-01", "2026-12-31", "Toda a propriedade", "Tarifa Padrao aplicada no seed QA"],
    ["rate-history-alpha-seed-restrictions", "prop-qa-alpha", "create_restriction", "2026-12-28", "2027-01-03", "Toda a propriedade", "Minimo de Ano Novo criado no seed QA"],
    ["rate-history-beta-seed-standard", "prop-qa-beta", "apply_rate", "2026-06-01", "2026-12-31", "Toda a propriedade", "Tarifa Padrao Beta aplicada no seed QA"],
  ];

  for (const [id, propertyId, actionType, periodStart, periodEnd, scopeSummary, summary] of rateHistory) {
    await queryPostgres(
      pool,
      `INSERT INTO rate_change_history (
        id, tenant_id, organization_id, property_id, action_type, actor_user_id,
        actor_name, actor_role, period_start, period_end, scope_summary, summary,
        metadata_json, created_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::date, $11, $12, $13::jsonb, $14)
       ON CONFLICT(id) DO UPDATE SET summary = excluded.summary, metadata_json = excluded.metadata_json`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        actionType,
        "user-roomix-alpha-admin",
        "Admin Propriedade Alpha",
        "PROPERTY_ADMIN",
        periodStart,
        periodEnd,
        scopeSummary,
        summary,
        JSON.stringify({ source: "qa-seed", scope: { scopeType: "property", roomTypeIds: [], roomIds: [] } }),
        now(),
      ],
    );
  }

  await queryPostgres(
    pool,
    `INSERT INTO feature_flags (
      id, tenant_id, organization_id, property_id, flag_key, enabled, value_json, created_at, updated_at
    )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
     ON CONFLICT ON CONSTRAINT feature_flags_pkey DO UPDATE SET
       enabled = excluded.enabled,
       value_json = excluded.value_json,
       updated_at = excluded.updated_at,
       deleted_at = NULL`,
    [
      "feature-alpha-channel-manager",
      "tenant-roomix-qa",
      "org-roomix-qa",
      "prop-qa-alpha",
      "channel_manager",
      1,
      JSON.stringify({ source: "qa-seed", included: true }),
      now(),
      now(),
    ],
  );

  const roomTypes = [
    ["rt-qa-alpha-standard", "prop-qa-alpha", "Quarto Padrao Alpha", "Categoria QA padrao da propriedade Alpha", 2, 0, 2, 2],
    ["rt-qa-alpha-family", "prop-qa-alpha", "Suite Familia Alpha", "Categoria QA familiar da propriedade Alpha", 2, 2, 4, 2],
    ["rt-qa-beta-suite", "prop-qa-beta", "Suite Beta", "Categoria QA exclusiva da propriedade Beta", 2, 1, 3, 2],
    ["rt-qa-starter-standard", QA_STARTER_PROPERTY_ID, "Quarto Starter QA", "Categoria simples para validar plano Starter", 2, 0, 2, 2],
  ];

  for (const [id, propertyId, name, description, capacityAdults, capacityChildren, maxOccupancy, baseOccupancy] of roomTypes) {
    await queryPostgres(
      pool,
      `INSERT INTO room_types (
        id, tenant_id, organization_id, property_id, name, description, capacity_adults,
        capacity_children, max_occupancy, base_occupancy, status, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         capacity_adults = excluded.capacity_adults,
         capacity_children = excluded.capacity_children,
         max_occupancy = excluded.max_occupancy,
         base_occupancy = excluded.base_occupancy,
         status = excluded.status,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(propertyId),
        propertyId,
        name,
        description,
        capacityAdults,
        capacityChildren,
        maxOccupancy,
        baseOccupancy,
        "active",
        now(),
        now(),
      ],
    );
  }

  const rooms = [
    ["room-qa-alpha-101", "prop-qa-alpha", "rt-qa-alpha-standard", "101", "Quarto 101 Alpha", "1"],
    ["room-qa-alpha-102", "prop-qa-alpha", "rt-qa-alpha-standard", "102", "Quarto 102 Alpha", "1"],
    ["room-qa-alpha-201", "prop-qa-alpha", "rt-qa-alpha-family", "201", "Suite Familia 201 Alpha", "2"],
    ["room-qa-beta-301", "prop-qa-beta", "rt-qa-beta-suite", "301", "Suite 301 Beta", "3"],
    ["room-qa-beta-302", "prop-qa-beta", "rt-qa-beta-suite", "302", "Suite 302 Beta", "3"],
    ["room-qa-starter-101", QA_STARTER_PROPERTY_ID, "rt-qa-starter-standard", "101", "Quarto Starter 101", "1"],
  ];

  for (const [id, propertyId, roomTypeId, number, name, floor] of rooms) {
    await queryPostgres(
      pool,
      `INSERT INTO rooms (
        id, tenant_id, organization_id, property_id, room_type_id, number, name, floor,
        status, housekeeping_status, maintenance_status, is_active, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT(id) DO UPDATE SET
         room_type_id = excluded.room_type_id,
         number = excluded.number,
         name = excluded.name,
         floor = excluded.floor,
         status = excluded.status,
         housekeeping_status = excluded.housekeeping_status,
         maintenance_status = excluded.maintenance_status,
         is_active = excluded.is_active,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationForProperty(propertyId),
        propertyId,
        roomTypeId,
        number,
        name,
        floor,
        "active",
        "clean",
        "ok",
        "true",
        now(),
        now(),
      ],
    );
  }

  const guests = [
    ["guest-qa-alpha-ana", "prop-qa-alpha", "Ana QA Alpha", "ana.alpha@roomix.test", "+55 11 90000-0001", "cpf", "12345678900", "BR", "Hospede QA Alpha"],
    ["guest-qa-alpha-bruno", "prop-qa-alpha", "Bruno QA Alpha", "bruno.alpha@roomix.test", "+55 11 90000-0002", "passport", "QA1234567", "BR", "Hospede QA Alpha 2"],
    ["guest-qa-beta-carla", "prop-qa-beta", "Carla QA Beta", "carla.beta@roomix.test", "+55 21 90000-0003", "cpf", "98765432100", "BR", "Hospede QA Beta"],
  ];

  for (const [id, propertyId, fullName, email, phone, documentType, documentNumber, country, notes] of guests) {
    await queryPostgres(
      pool,
      `INSERT INTO guests (
        id, tenant_id, organization_id, property_id, full_name, email, phone,
        document_type, document_number, country, notes, status, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT(id) DO UPDATE SET
         full_name = excluded.full_name,
         email = excluded.email,
         phone = excluded.phone,
         document_type = excluded.document_type,
         document_number = excluded.document_number,
         country = excluded.country,
         notes = excluded.notes,
         status = excluded.status,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        fullName,
        email,
        phone,
        documentType,
        documentNumber,
        country,
        notes,
        "active",
        now(),
        now(),
      ],
    );
  }

  const reservations = [
    [
      "res-qa-alpha-101-confirmed",
      "prop-qa-alpha",
      "guest-qa-alpha-ana",
      "room-qa-alpha-101",
      "rt-qa-alpha-standard",
      "QA-ALPHA-001",
      dateOffset(3),
      dateOffset(5),
      "confirmed",
      "direct",
      2,
      0,
      780,
      390,
      "Reserva QA Alpha sem conflito",
    ],
    [
      "res-qa-alpha-201-pending",
      "prop-qa-alpha",
      "guest-qa-alpha-bruno",
      "room-qa-alpha-201",
      "rt-qa-alpha-family",
      "QA-ALPHA-002",
      dateOffset(7),
      dateOffset(10),
      "pending",
      "booking",
      2,
      1,
      1350,
      0,
      "Reserva familiar QA Alpha",
    ],
    [
      "res-qa-beta-301-confirmed",
      "prop-qa-beta",
      "guest-qa-beta-carla",
      "room-qa-beta-301",
      "rt-qa-beta-suite",
      "QA-BETA-001",
      dateOffset(4),
      dateOffset(6),
      "confirmed",
      "direct",
      2,
      0,
      920,
      920,
      "Reserva QA Beta isolada",
    ],
  ];

  for (
    const [
      id,
      propertyId,
      guestId,
      roomId,
      roomTypeId,
      reservationCode,
      checkInDate,
      checkOutDate,
      status,
      source,
      adults,
      children,
      totalAmount,
      paidAmount,
      notes,
    ] of reservations
  ) {
    await queryPostgres(
      pool,
      `INSERT INTO reservations (
        id, tenant_id, organization_id, property_id, guest_id, room_id, room_type_id,
        reservation_code, check_in_date, check_out_date, status, source, adults, children,
        total_amount, paid_amount, notes, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::date, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       ON CONFLICT(id) DO UPDATE SET
         guest_id = excluded.guest_id,
         room_id = excluded.room_id,
         room_type_id = excluded.room_type_id,
         reservation_code = excluded.reservation_code,
         check_in_date = excluded.check_in_date,
         check_out_date = excluded.check_out_date,
         status = excluded.status,
         source = excluded.source,
         adults = excluded.adults,
         children = excluded.children,
         total_amount = excluded.total_amount,
         paid_amount = excluded.paid_amount,
         notes = excluded.notes,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        propertyId,
        guestId,
        roomId,
        roomTypeId,
        reservationCode,
        checkInDate,
        checkOutDate,
        status,
        source,
        adults,
        children,
        totalAmount,
        paidAmount,
        notes,
        now(),
        now(),
      ],
    );
  }

  await queryPostgres(
    pool,
    `INSERT INTO subscriptions (id, tenant_id, organization_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT(id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, current_period_end = excluded.current_period_end, updated_at = excluded.updated_at`,
    ["sub-roomix-qa", QA_TENANT_ID, QA_GROWTH_ORG_ID, "plan-growth", "trial", now(), dateOffset(30), now(), now()],
  );

  await queryPostgres(
    pool,
    `INSERT INTO subscriptions (id, tenant_id, organization_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT(id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, current_period_end = excluded.current_period_end, updated_at = excluded.updated_at`,
    ["sub-roomix-starter-qa", QA_TENANT_ID, QA_STARTER_ORG_ID, "plan-starter", "trial", now(), dateOffset(30), now(), now()],
  );

  const billingInvoices = [
    [
      "billing-invoice-qa-alpha-2026-001",
      QA_GROWTH_ORG_ID,
      QA_ALPHA_PROPERTY_ID,
      "QA-ALPHA-2026-001",
      "Plano Growth",
      "monthly",
      299,
      "BRL",
      "paid",
      dateOffset(-35),
      dateOffset(-5),
      dateOffset(-4),
      "qa-alpha-billing-001",
      "manual",
      null,
      null,
      JSON.stringify({ paymentMethod: "manual_qa", source: "qa-seed" }),
    ],
    [
      "billing-invoice-qa-starter-2026-001",
      QA_STARTER_ORG_ID,
      QA_STARTER_PROPERTY_ID,
      "QA-STARTER-2026-001",
      "Plano Starter",
      "monthly",
      199,
      "BRL",
      "open",
      dateOffset(-10),
      dateOffset(20),
      null,
      "qa-starter-billing-001",
      null,
      null,
      null,
      JSON.stringify({ paymentMethod: null, source: "qa-seed" }),
    ],
  ];

  for (const [
    id,
    organizationId,
    propertyId,
    invoiceNumber,
    planName,
    billingCycle,
    amount,
    currency,
    status,
    issuedAt,
    dueAt,
    paidAt,
    externalReference,
    gatewayProvider,
    externalInvoiceUrl,
    pdfUrl,
    metadataJson,
  ] of billingInvoices) {
    await queryPostgres(
      pool,
      `INSERT INTO billing_invoices (
        id, tenant_id, organization_id, property_id, invoice_number, plan_name, billing_cycle,
        amount, currency, status, issued_at, due_at, paid_at, external_reference,
        gateway_provider, external_invoice_url, pdf_url, metadata_json, created_at, updated_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19, $20)
       ON CONFLICT(property_id, invoice_number) DO UPDATE SET
         plan_name = excluded.plan_name,
         billing_cycle = excluded.billing_cycle,
         amount = excluded.amount,
         currency = excluded.currency,
         status = excluded.status,
         due_at = excluded.due_at,
         paid_at = excluded.paid_at,
         external_reference = excluded.external_reference,
         gateway_provider = excluded.gateway_provider,
         external_invoice_url = excluded.external_invoice_url,
         pdf_url = excluded.pdf_url,
         metadata_json = excluded.metadata_json,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [
        id,
        QA_TENANT_ID,
        organizationId,
        propertyId,
        invoiceNumber,
        planName,
        billingCycle,
        amount,
        currency,
        status,
        issuedAt,
        dueAt,
        paidAt,
        externalReference,
        gatewayProvider,
        externalInvoiceUrl,
        pdfUrl,
        metadataJson,
        now(),
        now(),
      ],
    );
  }

  console.log("[db:seed] Seeded Roomix QA tenant, 3 properties and scoped users.");
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const provider = getDatabaseProvider();
  if (provider === "postgres") {
    const pool = openOwnedPostgresPool();
    try {
      await seedPostgresQaFoundation(pool);
    } finally {
      await closePostgresPool(pool);
    }
  } else {
    const db = openRoomixDatabase();
    try {
      seedQaFoundation(db);
    } finally {
      db.close();
    }
  }
}
