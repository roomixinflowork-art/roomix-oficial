import React from "react";
import { LucideIcon } from "lucide-react";

interface ReportSectionCardProps {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}

export const ReportSectionCard: React.FC<ReportSectionCardProps> = ({
  title,
  description,
  icon: Icon,
  action,
  className = "",
  bodyClassName = "",
  children,
}) => (
  <section className={`min-w-0 rounded-[20px] border border-border-subtle bg-white shadow-sm ${className}`}>
    <header className="flex min-w-0 items-start justify-between gap-4 border-b border-border-subtle px-5 py-4 lg:px-6">
      <div className="flex min-w-0 items-start gap-3">
        {Icon && (
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-text-vibrant">
            <Icon size={17} strokeWidth={2} />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="text-[14px] font-extrabold text-text-main">{title}</h3>
          {description && <p className="mt-1 text-[11px] font-medium leading-relaxed text-text-muted">{description}</p>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
    <div className={`min-w-0 p-5 lg:p-6 ${bodyClassName}`}>{children}</div>
  </section>
);

export default ReportSectionCard;
