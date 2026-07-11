import { useMemo } from "react";
import type { StaffUser } from "../../../App";

export type ReportPermission = "reports:view" | "reports:export" | "reports:view_financial";

export const useReportPermissions = (user?: StaffUser) => {
  const role = user?.role;

  const permissions = useMemo(() => {
    const normalizedRole = String(role || "");
    const viewRoles = new Set([
      "SUPER_ADMIN",
      "SUPER_ADMIN_ROOMIX",
      "ACCOUNT_OWNER",
      "TENANT_OWNER",
      "OWNER",
      "Property Admin",
      "PROPERTY_ADMIN",
      "MANAGER",
      "FINANCE",
      "RECEPTION",
      "FRONT_DESK",
      "VIEWER",
    ]);
    const financialRoles = new Set([
      "SUPER_ADMIN",
      "SUPER_ADMIN_ROOMIX",
      "ACCOUNT_OWNER",
      "TENANT_OWNER",
      "OWNER",
      "Property Admin",
      "PROPERTY_ADMIN",
      "MANAGER",
      "FINANCE",
    ]);
    const exportRoles = new Set([
      "SUPER_ADMIN",
      "SUPER_ADMIN_ROOMIX",
      "ACCOUNT_OWNER",
      "TENANT_OWNER",
      "OWNER",
      "Property Admin",
      "PROPERTY_ADMIN",
      "MANAGER",
    ]);

    const canView = viewRoles.has(normalizedRole);
    const canExport = exportRoles.has(normalizedRole);
    const canViewFinancial = financialRoles.has(normalizedRole);

    return {
      canView,
      canExport,
      canViewFinancial,
    };
  }, [role]);

  const hasPermission = (permission: ReportPermission): boolean => {
    if (permission === "reports:view") return permissions.canView;
    if (permission === "reports:export") return permissions.canExport;
    if (permission === "reports:view_financial") return permissions.canViewFinancial;
    return false;
  };

  return {
    ...permissions,
    hasPermission,
  };
};
