import type { LucideIcon } from "lucide-react";

export type InventoryPosTab = "items" | "stock" | "sales" | "history" | "reports";

export type InventoryTabDefinition = {
  id: InventoryPosTab;
  label: string;
  icon: LucideIcon;
  locked?: boolean;
  lockLabel?: string;
};
