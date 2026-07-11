import { useMemo } from "react";
import type { StaffUser } from "../../../App";

export type ReportPermission = "reports:view" | "reports:export" | "reports:view_financial";

export const useReportPermissions = (user?: StaffUser) => {
  const role = user?.role;

  const permissions = useMemo(() => {
    const canView =
      role === "SUPER_ADMIN" ||
      role === "ACCOUNT_OWNER" ||
      role === "Property Admin" ||
      role === "MANAGER" ||
      role === "FINANCE" ||
      role === "RECEPTION" ||
      role === "VIEWER";

    const canExport =
      role === "SUPER_ADMIN" ||
      role === "ACCOUNT_OWNER" ||
      role === "Property Admin" ||
      role === "MANAGER" ||
      role === "FINANCE";

    const canViewFinancial =
      role === "SUPER_ADMIN" ||
      role === "ACCOUNT_OWNER" ||
      role === "Property Admin" ||
      role === "MANAGER" ||
      role === "FINANCE";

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
