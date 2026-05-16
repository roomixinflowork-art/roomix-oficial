import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import {
  permissionsForRole,
  type AuthContext,
  type Permission,
  type SecurityRole,
} from "../security.ts";

export type UsersPermissionsStatus =
  | "configured"
  | "partially_configured"
  | "missing"
  | "unavailable";

export type AuthorizedPropertyScope = {
  id: string;
  tenantId: string;
  organizationId: string;
  name?: string;
};

export type UsersPermissionsRoleSummary = {
  role: string;
  usersCount: number;
  activeUsersCount: number;
  broadAccess: boolean;
  permissionsCount: number;
};

export type UsersPermissionsAccessEntry = {
  userId: string;
  displayName: string;
  emailMasked?: string;
  securityRole: string;
  accessRole: string;
  status: string;
  accessStatus: string;
  permissionCount: number;
  flags: string[];
};

export type PropertyUsersPermissionsHealth = {
  status: UsersPermissionsStatus;
  summary: string;
  usersCount: number;
  activeUsersCount: number;
  roles: UsersPermissionsRoleSummary[];
  accessEntries: UsersPermissionsAccessEntry[];
  risks: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
};

export type UsersPermissionsStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  getPropertyUsersPermissionsHealth(
    context: AuthContext,
    property: AuthorizedPropertyScope,
  ): Promise<PropertyUsersPermissionsHealth>;
};

type UserAccessRow = {
  access_id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  user_id: string;
  access_role: string;
  permissions_json?: unknown;
  access_status: string;
  access_deleted_at?: string | null;
  user_email?: string | null;
  user_name?: string | null;
  user_security_role?: string | null;
  user_status?: string | null;
  user_deleted_at?: string | null;
};

const OPERATIONAL_ADMIN_ROLES = new Set(["TENANT_OWNER", "PROPERTY_ADMIN", "MANAGER"]);
const BROAD_ROLES = new Set(["SUPER_ADMIN_ROOMIX", "TENANT_OWNER", "PROPERTY_ADMIN"]);

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const parsePermissions = (value: unknown): Permission[] => {
  if (!value) return [];
  const raw = typeof value === "string"
    ? (() => {
        try {
          return JSON.parse(value) as unknown;
        } catch {
          return [];
        }
      })()
    : value;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => String(item || "").trim())
    .filter(Boolean) as Permission[];
};

const maskEmail = (value?: string | null) => {
  const email = String(value || "").trim().toLowerCase();
  const [local, domain] = email.split("@");
  if (!local || !domain) return undefined;
  const maskedLocal = local.length <= 2
    ? `${local[0] || "*"}*`
    : `${local[0]}***${local[local.length - 1]}`;
  return `${maskedLocal}@${domain}`;
};

const shortName = (value?: string | null) => {
  const parts = String(value || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  return parts.slice(0, 2).join(" ") || "Usuario Roomix";
};

const rolePermissions = (role?: string | null) =>
  permissionsForRole(String(role || "VIEWER") as SecurityRole);

const permissionCountFor = (row: UserAccessRow) => {
  const explicitPermissions = parsePermissions(row.permissions_json);
  return explicitPermissions.length > 0
    ? explicitPermissions.length
    : rolePermissions(row.user_security_role || row.access_role).length;
};

const hasUsersManage = (row: UserAccessRow) => {
  const explicitPermissions = parsePermissions(row.permissions_json);
  const permissions = explicitPermissions.length > 0
    ? explicitPermissions
    : rolePermissions(row.user_security_role || row.access_role);
  return permissions.includes("users:manage");
};

const summarizeRows = (
  rows: UserAccessRow[],
  context: AuthContext,
): PropertyUsersPermissionsHealth => {
  const isSuperadmin = context.securityRole === "SUPER_ADMIN_ROOMIX";
  const activeRows = rows.filter((row) =>
    row.access_status === "active" &&
    !row.access_deleted_at &&
    row.user_status === "active" &&
    !row.user_deleted_at,
  );
  const usersCount = new Set(rows.map((row) => row.user_id)).size;
  const activeUsersCount = new Set(activeRows.map((row) => row.user_id)).size;
  const activeCustomerRows = activeRows.filter((row) => row.user_security_role !== "SUPER_ADMIN_ROOMIX");
  const operationalAdmins = activeCustomerRows.filter((row) =>
    OPERATIONAL_ADMIN_ROLES.has(String(row.user_security_role || row.access_role)),
  );
  const usersManageRows = activeCustomerRows.filter(hasUsersManage);
  const broadRows = activeCustomerRows.filter((row) =>
    BROAD_ROLES.has(String(row.user_security_role || row.access_role)) || hasUsersManage(row),
  );
  const duplicateUsers = Array.from(
    rows.reduce<Map<string, number>>((acc, row) => {
      acc.set(row.user_id, (acc.get(row.user_id) || 0) + 1);
      return acc;
    }, new Map<string, number>()),
  ).filter(([, count]) => count > 1);
  const staleRows = rows.filter((row) =>
    row.access_status === "active" && (!row.user_status || row.user_status !== "active" || row.user_deleted_at),
  );
  const roleMismatchRows = activeRows.filter((row) =>
    row.user_security_role &&
    row.access_role &&
    row.user_security_role !== row.access_role &&
    row.user_security_role !== "SUPER_ADMIN_ROOMIX",
  );

  const risks = unique([
    rows.length === 0 ? "Nenhum vinculo de usuario encontrado para a propriedade." : "",
    activeUsersCount === 0 ? "Nenhum usuario ativo com acesso a propriedade." : "",
    activeUsersCount > 0 && operationalAdmins.length === 0
      ? "Nao foi encontrado usuario operacional responsavel/admin vinculado a propriedade."
      : "",
    usersManageRows.length > 3
      ? `${usersManageRows.length} usuario(s) do cliente possuem permissao ampla de gestao de usuarios.`
      : "",
    broadRows.length > 4
      ? `${broadRows.length} acesso(s) amplo(s) de cliente devem ser revisados.`
      : "",
    staleRows.length > 0 ? `${staleRows.length} acesso(s) ativo(s) apontam para usuario inativo ou removido.` : "",
    duplicateUsers.length > 0 ? `${duplicateUsers.length} usuario(s) aparecem em vinculos duplicados.` : "",
    roleMismatchRows.length > 0 ? `${roleMismatchRows.length} vinculo(s) tem role de acesso diferente da security_role.` : "",
  ]);

  const status: UsersPermissionsStatus =
    rows.length === 0 || activeUsersCount === 0
      ? "missing"
      : risks.length > 0
        ? "partially_configured"
        : "configured";

  const roleMap = new Map<string, UsersPermissionsRoleSummary>();
  for (const row of rows) {
    const role = String(row.user_security_role || row.access_role || "unknown");
    const entry = roleMap.get(role) || {
      role,
      usersCount: 0,
      activeUsersCount: 0,
      broadAccess: BROAD_ROLES.has(role) || hasUsersManage(row),
      permissionsCount: rolePermissions(role).length,
    };
    entry.usersCount += 1;
    if (activeRows.includes(row)) entry.activeUsersCount += 1;
    entry.broadAccess ||= BROAD_ROLES.has(role) || hasUsersManage(row);
    entry.permissionsCount = Math.max(entry.permissionsCount, permissionCountFor(row));
    roleMap.set(role, entry);
  }

  const accessEntries = isSuperadmin
    ? rows.slice(0, 50).map((row): UsersPermissionsAccessEntry => {
        const role = String(row.user_security_role || row.access_role || "unknown");
        const flags = unique([
          row.user_security_role === "SUPER_ADMIN_ROOMIX" ? "internal_superadmin" : "",
          OPERATIONAL_ADMIN_ROLES.has(role) ? "operational_admin" : "",
          hasUsersManage(row) ? "users_manage" : "",
          BROAD_ROLES.has(role) ? "broad_role" : "",
          row.user_status !== "active" || row.user_deleted_at ? "inactive_user" : "",
          row.access_status !== "active" || row.access_deleted_at ? "inactive_access" : "",
          row.user_security_role && row.user_security_role !== row.access_role ? "role_mismatch" : "",
        ]);
        return {
          userId: row.user_id,
          displayName: shortName(row.user_name),
          emailMasked: maskEmail(row.user_email),
          securityRole: role,
          accessRole: String(row.access_role || "unknown"),
          status: String(row.user_status || "unknown"),
          accessStatus: String(row.access_status || "unknown"),
          permissionCount: permissionCountFor(row),
          flags,
        };
      })
    : [];

  const recommendations = unique([
    operationalAdmins.length === 0 ? "Adicionar ou revisar um responsavel operacional/admin da propriedade." : "",
    staleRows.length > 0 ? "Remover ou corrigir acessos ativos de usuarios inativos/removidos." : "",
    usersManageRows.length > 3 ? "Revisar usuarios com permissao de gestao de usuarios e reduzir acessos amplos." : "",
    roleMismatchRows.length > 0 ? "Alinhar role do vinculo com a security_role do usuario quando fizer sentido." : "",
    risks.length === 0 ? "Manter revisao periodica de usuarios e permissoes da propriedade." : "",
  ]);

  return {
    status,
    summary:
      status === "configured"
        ? `Permissoes configuradas: ${activeUsersCount} usuario(s) ativo(s) com acesso a propriedade.`
        : `${activeUsersCount} usuario(s) ativo(s) com acesso; ${risks.length} risco(s) de permissionamento detectado(s).`,
    usersCount,
    activeUsersCount,
    roles: Array.from(roleMap.values()).sort((a, b) => b.activeUsersCount - a.activeUsersCount || a.role.localeCompare(b.role)),
    accessEntries,
    risks,
    recommendations,
    evidence: unique([
      `${rows.length} vinculo(s) user_property_access lido(s) para a propriedade autorizada.`,
      `${activeUsersCount} usuario(s) ativo(s) e ${operationalAdmins.length} responsavel(is)/admin(s) operacional(is).`,
      isSuperadmin
        ? "Detalhe nominal limitado a nome curto e email mascarado para SUPER_ADMIN_ROOMIX."
        : "Resposta para usuario comum limitada a agregados, sem lista nominal.",
    ]),
    missingData: rows.length === 0 ? ["user_property_access"] : [],
  };
};

const sqliteRows = (
  db: RoomixDatabase,
  property: AuthorizedPropertyScope,
) =>
  db
    .prepare(
      `SELECT
         a.id AS access_id,
         a.tenant_id,
         a.organization_id,
         a.property_id,
         a.user_id,
         a.role AS access_role,
         a.permissions_json,
         a.status AS access_status,
         a.deleted_at AS access_deleted_at,
         u.email AS user_email,
         u.name AS user_name,
         u.security_role AS user_security_role,
         u.status AS user_status,
         u.deleted_at AS user_deleted_at
       FROM user_property_access a
       LEFT JOIN users u
         ON u.id = a.user_id
        AND u.tenant_id = a.tenant_id
       WHERE a.tenant_id = ?
         AND a.organization_id = ?
         AND a.property_id = ?
         AND a.deleted_at IS NULL
       ORDER BY a.status DESC, u.name ASC, u.email ASC`,
    )
    .all(property.tenantId, property.organizationId, property.id) as UserAccessRow[];

export const createSqliteUsersPermissionsStore = (
  db = openRoomixDatabase(),
): UsersPermissionsStore => ({
  provider: "sqlite",
  async close() {
    db.close();
  },
  async getPropertyUsersPermissionsHealth(context, property) {
    return summarizeRows(sqliteRows(db, property), context);
  },
});

export const createPostgresUsersPermissionsStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): UsersPermissionsStore => ({
  provider: "postgres",
  async close() {
    await closePostgresPool(pool);
  },
  async getPropertyUsersPermissionsHealth(context, property) {
    const result = await pool.query<UserAccessRow>(
      `SELECT
         a.id AS access_id,
         a.tenant_id,
         a.organization_id,
         a.property_id,
         a.user_id,
         a.role AS access_role,
         a.permissions_json,
         a.status AS access_status,
         a.deleted_at AS access_deleted_at,
         u.email AS user_email,
         u.name AS user_name,
         u.security_role AS user_security_role,
         u.status AS user_status,
         u.deleted_at AS user_deleted_at
       FROM user_property_access a
       LEFT JOIN users u
         ON u.id = a.user_id
        AND u.tenant_id = a.tenant_id
       WHERE a.tenant_id = $1
         AND a.organization_id = $2
         AND a.property_id = $3
         AND a.deleted_at IS NULL
       ORDER BY a.status DESC, u.name ASC, u.email ASC`,
      [property.tenantId, property.organizationId, property.id],
    );
    return summarizeRows(result.rows, context);
  },
});

export const createConfiguredUsersPermissionsStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresUsersPermissionsStore()
    : createSqliteUsersPermissionsStore();
