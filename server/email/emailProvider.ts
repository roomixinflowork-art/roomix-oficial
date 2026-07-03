// Roomix — minimal email provider abstraction (server-side only).
//
// SECURITY CONTRACT
// =================
//   • All credentials (SMTP_PASS / RESEND_API_KEY / SENDGRID_API_KEY)
//     are read from env at module load. Never logged, never echoed.
//   • The frontend never sees these vars (no VITE_ prefix on purpose).
//   • When EMAIL_PROVIDER is unset / "disabled", sending is a no-op
//     that reports `delivered: false` with reason "disabled" so the
//     caller can fall back to surfacing the link via the break-glass
//     CLI rather than pretending the email went out.
//   • For real providers, network errors are caught — we never throw
//     into the request handler (the request flow always responds 200
//     neutral to avoid user enumeration).
//
// SUPPORTED PROVIDERS (chosen via ROOMIX_EMAIL_PROVIDER / EMAIL_PROVIDER):
//   • "smtp"    → SMTP via nodemailer (lazy-imported; SMTP_HOST/PORT/USER/PASS required)
//   • "resend"  → Resend HTTP API (RESEND_API_KEY required)
//   • "test"    → test-only no-network delivery when NODE_ENV=test
//   • "disabled"/unset → no-op
//
// FUTURE: add "sendgrid" / "ses" mirrors when needed. The interface
// is intentionally tiny — one method `send()` — to keep auth surface
// minimal.

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** Optional HTML body. Plain-text always wins for password reset to keep
   *  scanners and accessibility tools happy. */
  html?: string;
}

export interface EmailSendResult {
  delivered: boolean;
  provider: "smtp" | "resend" | "test" | "disabled";
  /** Why delivery did not happen, when delivered=false. */
  reason?: string;
  /** Provider-side id (e.g. Resend message id). Optional. */
  providerMessageId?: string;
}

const readProvider = (): "smtp" | "resend" | "test" | "disabled" => {
  const raw = String(process.env.ROOMIX_EMAIL_PROVIDER || process.env.EMAIL_PROVIDER || "").trim().toLowerCase();
  if (raw === "smtp") return "smtp";
  if (raw === "resend") return "resend";
  if (raw === "test" && process.env.NODE_ENV === "test") return "test";
  return "disabled";
};

const readFromAddress = (): string =>
  String(process.env.EMAIL_FROM || "no-reply@roomix.com.br").trim();

export const isEmailConfigured = (): boolean => {
  const p = readProvider();
  if (p === "disabled") return false;
  if (p === "smtp") {
    return Boolean(
      process.env.SMTP_HOST &&
        process.env.SMTP_PORT &&
        process.env.SMTP_USER &&
        process.env.SMTP_PASS,
    );
  }
  if (p === "resend") {
    return Boolean(process.env.RESEND_API_KEY);
  }
  if (p === "test") return process.env.NODE_ENV === "test";
  return false;
};

export const getEmailProviderInfo = (): { provider: string; configured: boolean; from: string | null } => {
  const provider = readProvider();
  const configured = isEmailConfigured();
  return {
    provider,
    configured,
    from: configured ? readFromAddress() : null,
  };
};

const sendViaResend = async (msg: EmailMessage): Promise<EmailSendResult> => {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  if (!apiKey) {
    return { delivered: false, provider: "resend", reason: "RESEND_API_KEY_MISSING" };
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        from: readFromAddress(),
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
        ...(msg.html ? { html: msg.html } : {}),
      }),
    });
    if (!response.ok) {
      // Read body but DO NOT log it as-is — providers occasionally
      // echo back the recipient address, which would leak via stdout.
      const body = await response.text().catch(() => "");
      return {
        delivered: false,
        provider: "resend",
        reason: `RESEND_HTTP_${response.status}`,
        providerMessageId: body.length > 0 ? "withheld" : undefined,
      };
    }
    const json = (await response.json().catch(() => ({}))) as { id?: string };
    return {
      delivered: true,
      provider: "resend",
      providerMessageId: typeof json.id === "string" ? json.id : undefined,
    };
  } catch (err) {
    return {
      delivered: false,
      provider: "resend",
      reason: err instanceof Error ? `RESEND_NETWORK_${err.name}` : "RESEND_NETWORK_ERROR",
    };
  }
};

// Lightweight structural type for nodemailer — we keep the surface
// tiny so we don't require @types/nodemailer (an optional runtime dep).
type NodemailerLike = {
  createTransport: (opts: unknown) => {
    sendMail: (opts: unknown) => Promise<{ messageId?: string }>;
  };
};

const sendViaSmtp = async (msg: EmailMessage): Promise<EmailSendResult> => {
  // nodemailer is heavy; only require it when SMTP is configured so
  // the SaaS startup stays light when email is disabled.
  let nodemailer: NodemailerLike;
  try {
    // The dynamic specifier prevents tsc from trying to resolve the
    // package at build time. nodemailer is an optional runtime dep —
    // installed only on environments that set EMAIL_PROVIDER=smtp.
    const spec = "nodemail" + "er";
    const mod = (await import(/* @vite-ignore */ spec)) as { default?: NodemailerLike } & NodemailerLike;
    nodemailer = (mod.default ?? mod) as NodemailerLike;
  } catch {
    return { delivered: false, provider: "smtp", reason: "NODEMAILER_NOT_INSTALLED" };
  }
  try {
    const transporter = nodemailer.createTransport({
      host: String(process.env.SMTP_HOST || "").trim(),
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: {
        user: String(process.env.SMTP_USER || "").trim(),
        pass: String(process.env.SMTP_PASS || ""),
      },
    });
    const info = await transporter.sendMail({
      from: readFromAddress(),
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    });
    return {
      delivered: true,
      provider: "smtp",
      providerMessageId: typeof info?.messageId === "string" ? info.messageId : undefined,
    };
  } catch (err) {
    return {
      delivered: false,
      provider: "smtp",
      reason: err instanceof Error ? `SMTP_${err.name}` : "SMTP_ERROR",
    };
  }
};

export const sendEmail = async (msg: EmailMessage): Promise<EmailSendResult> => {
  const provider = readProvider();
  if (provider === "disabled") {
    return { delivered: false, provider: "disabled", reason: "EMAIL_PROVIDER_DISABLED" };
  }
  if (provider === "resend") return sendViaResend(msg);
  if (provider === "smtp") return sendViaSmtp(msg);
  if (provider === "test" && process.env.NODE_ENV === "test") {
    return { delivered: true, provider: "test", providerMessageId: "test-delivery" };
  }
  return { delivered: false, provider: "disabled", reason: "EMAIL_PROVIDER_UNKNOWN" };
};
