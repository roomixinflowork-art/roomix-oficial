import React from "react";

type Tone = "blue" | "green" | "amber" | "red" | "purple" | "neutral";
const tones: Record<Tone, string> = {
  blue: "border-blue-200 bg-blue-50 text-blue-700",
  green: "border-emerald-200 bg-emerald-50 text-emerald-700",
  amber: "border-amber-200 bg-amber-50 text-amber-700",
  red: "border-red-200 bg-red-50 text-red-700",
  purple: "border-purple-200 bg-purple-50 text-purple-700",
  neutral: "border-border-subtle bg-surface-muted/60 text-text-muted",
};

export const InventoryStatusBadge = ({ children, tone = "neutral" }: { children: React.ReactNode; tone?: Tone }) => (
  <span className={`inline-flex h-7 max-w-full items-center rounded-full border px-2.5 text-[10px] font-bold ${tones[tone]}`}>
    <span className="truncate">{children}</span>
  </span>
);
