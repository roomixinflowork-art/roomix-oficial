import React, { useEffect } from "react";
import { X } from "lucide-react";

type Props = {
  title: string;
  eyebrow?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
  widthClass?: string;
};

export const InventoryModalShell: React.FC<Props> = ({
  title,
  eyebrow,
  children,
  footer,
  onClose,
  widthClass = "max-w-[920px]",
}) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]" onMouseDown={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
        className={`flex max-h-[calc(100vh-32px)] w-full ${widthClass} flex-col overflow-hidden rounded-lg border border-white/60 bg-white shadow-2xl`}
      >
        <header className="flex shrink-0 items-start justify-between gap-5 border-b border-border-subtle px-7 py-5">
          <div>
            <h2 className="text-[22px] font-extrabold leading-tight text-text-main">{title}</h2>
            {eyebrow && <p className="mt-1 text-[10px] font-bold text-text-muted">{eyebrow}</p>}
          </div>
          <button type="button" onClick={onClose} title="Fechar" aria-label="Fechar" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border-subtle text-text-muted transition hover:bg-surface-muted hover:text-text-main">
            <X size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">{children}</div>
        {footer && <footer className="flex shrink-0 items-center justify-end gap-3 border-t border-border-subtle bg-white px-7 py-4">{footer}</footer>}
      </section>
    </div>
  );
};

export const InventoryField = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <label className="block min-w-0">
    <span className="mb-2 block text-[10px] font-bold text-text-muted">{label}</span>
    {children}
    {hint && <span className="mt-1.5 block text-[10px] font-medium text-text-muted">{hint}</span>}
  </label>
);

export const inventoryInputClass = "h-11 w-full rounded-lg border border-border-subtle bg-white px-3.5 text-[12px] font-semibold text-text-main outline-none transition placeholder:text-text-muted/70 focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-text-muted";

export const InventoryToggle = ({ checked, onChange, label, description, disabled = false }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className="flex min-w-0 items-start gap-3 text-left disabled:cursor-not-allowed disabled:opacity-55"
  >
    <span className={`mt-0.5 flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition ${checked ? "bg-blue-600" : "bg-slate-200"}`}>
      <span className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${checked ? "translate-x-4" : "translate-x-0"}`} />
    </span>
    <span className="min-w-0">
      <span className="block text-[11px] font-bold text-text-main">{label}</span>
      {description && <span className="mt-1 block text-[10px] font-medium leading-relaxed text-text-muted">{description}</span>}
    </span>
  </button>
);
