import crypto from "node:crypto";
import type { Request, RequestHandler } from "express";

export type RuntimeDiagnosticEnvironment = Partial<Pick<
  NodeJS.ProcessEnv,
  | "ROOMIX_RUNTIME_DIAGNOSTICS_ENABLED"
  | "ROOMIX_RUNTIME_DIAGNOSTIC_SECRET"
  | "ROOMIX_DATABASE_PROVIDER"
  | "DATABASE_URL"
  | "VERCEL_ENV"
  | "VERCEL_DEPLOYMENT_ID"
  | "VERCEL_GIT_COMMIT_SHA"
>>;

type RuntimeDiagnosticOptions = {
  environment?: RuntimeDiagnosticEnvironment;
  audit: (request: Request) => Promise<void> | void;
  rateLimit?: {
    windowMs: number;
    max: number;
  };
};

type RateBucket = {
  count: number;
  resetAt: number;
};

const fingerprint = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);

const extractProjectIdentity = (username: string, hostname: string) => {
  if (username.includes(".")) return username.split(".").at(-1) || "";
  if (hostname.endsWith(".supabase.co")) return hostname.split(".")[0] || "";
  return "";
};

export const buildRuntimeDatabaseFingerprint = (databaseUrl: string) => {
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("RUNTIME_DIAGNOSTIC_DATABASE_UNSUPPORTED");
  }

  const hostname = parsed.hostname.toLowerCase();
  const port = parsed.port || "5432";
  const username = decodeURIComponent(parsed.username);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, "")) || username;
  const projectIdentity = extractProjectIdentity(username, hostname);
  const canonicalIdentity = JSON.stringify({
    protocol: "postgresql",
    hostname,
    port,
    databaseName,
    projectIdentity,
  });

  return fingerprint(canonicalIdentity);
};

const requestKey = (request: Request) =>
  String(request.headers["x-forwarded-for"] || request.socket.remoteAddress || "unknown")
    .split(",")[0]
    .trim();

const constantTimeMatch = (candidate: string, reference: string) => {
  const candidateDigest = crypto.createHash("sha256").update(candidate).digest();
  const referenceDigest = crypto.createHash("sha256").update(reference).digest();
  return crypto.timingSafeEqual(candidateDigest, referenceDigest);
};

export const createRuntimeDbFingerprintHandler = ({
  environment = process.env,
  audit,
  rateLimit = { windowMs: 60_000, max: 5 },
}: RuntimeDiagnosticOptions): RequestHandler => {
  const buckets = new Map<string, RateBucket>();

  return async (request, response) => {
    response.setHeader("Cache-Control", "no-store");

    const now = Date.now();
    const key = requestKey(request);
    if (!buckets.has(key) && buckets.size >= 1_000) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey) buckets.delete(oldestKey);
    }
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + rateLimit.windowMs });
    } else if (existing.count >= rateLimit.max) {
      response.status(404).json({ error: "NOT_FOUND" });
      return;
    } else {
      existing.count += 1;
    }

    const enabled = environment.ROOMIX_RUNTIME_DIAGNOSTICS_ENABLED === "true";
    const configuredSecret = String(environment.ROOMIX_RUNTIME_DIAGNOSTIC_SECRET || "");
    const authorization = String(request.headers.authorization || "");
    const candidate = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const secretMatches = constantTimeMatch(candidate, configuredSecret);
    if (!enabled || configuredSecret.length < 32 || !secretMatches) {
      response.status(404).json({ error: "NOT_FOUND" });
      return;
    }

    try {
      const databaseUrl = String(environment.DATABASE_URL || "");
      const databaseFingerprint = buildRuntimeDatabaseFingerprint(databaseUrl);
      await audit(request);
      response.json({
        vercelEnvironment: ["preview", "production", "development"].includes(
          String(environment.VERCEL_ENV || ""),
        )
          ? String(environment.VERCEL_ENV)
          : "unknown",
        deploymentId: String(
          environment.VERCEL_DEPLOYMENT_ID ||
          environment.VERCEL_GIT_COMMIT_SHA ||
          "unknown",
        ),
        databaseProvider: "postgres",
        databaseFingerprint,
      });
    } catch {
      response.status(503).json({ error: "RUNTIME_DIAGNOSTIC_UNAVAILABLE" });
    }
  };
};
