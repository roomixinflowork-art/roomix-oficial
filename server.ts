import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import crypto from "crypto";
import { channelManagerClient } from "./server/channelManagerClient.ts";
import { directChannelOutbox } from "./server/directChannelOutbox.ts";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type QaAuthRole = "SUPER_ADMIN" | "QA" | "OWNER" | "RECEPTION" | "HOUSEKEEPING";

interface QaAuthUser {
  id: string;
  name: string;
  email: string;
  role: QaAuthRole;
  passwordHash: string;
  propertyIds: string[];
  activePropertyId?: string;
  preferredLanguage?: string;
}

interface SessionPayload {
  sub: string;
  email: string;
  exp: number;
}

const AUTH_COOKIE_NAME = "roomix_session";
const AUTH_SESSION_TTL_SECONDS = Number(process.env.AUTH_SESSION_TTL_SECONDS || 60 * 60 * 8);
const authRuntimeSecret =
  process.env.ROOMIX_AUTH_SECRET ||
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === "production" ? "" : crypto.randomBytes(32).toString("hex"));

const parseListEnv = (value?: string) =>
  (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const authUserDefinitions: {
  suffix: string;
  role: QaAuthRole;
  defaultName: string;
  defaultEmail: string;
  defaultPropertyIds: string[];
  preferredLanguage?: string;
}[] = [
  {
    suffix: "SUPER_ADMIN",
    role: "SUPER_ADMIN",
    defaultName: "Superadmin Interno",
    defaultEmail: "superadmin@roomix.test",
    defaultPropertyIds: ["prop-01", "prop-02", "prop-03"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "QA_MARYNA",
    role: "QA",
    defaultName: "QA Maryna",
    defaultEmail: "maryna.qa@roomix.test",
    defaultPropertyIds: ["prop-01", "prop-02", "prop-03"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "OWNER",
    role: "OWNER",
    defaultName: "Proprietário Teste",
    defaultEmail: "owner@roomix.test",
    defaultPropertyIds: ["prop-01"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "RECEPTION",
    role: "RECEPTION",
    defaultName: "Recepção Teste",
    defaultEmail: "reception@roomix.test",
    defaultPropertyIds: ["prop-01"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "HOUSEKEEPING",
    role: "HOUSEKEEPING",
    defaultName: "Governança Teste",
    defaultEmail: "housekeeping@roomix.test",
    defaultPropertyIds: ["prop-01"],
    preferredLanguage: "pt-BR",
  },
];

const getAuthUsers = (): QaAuthUser[] => {
  const defaultHash = process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "";

  return authUserDefinitions
    .map((definition): QaAuthUser | null => {
      const prefix = `ROOMIX_AUTH_${definition.suffix}`;
      const passwordHash = process.env[`${prefix}_PASSWORD_HASH`] || defaultHash;
      if (!passwordHash) return null;

      const propertyIds =
        parseListEnv(process.env[`${prefix}_PROPERTY_IDS`]).length > 0
          ? parseListEnv(process.env[`${prefix}_PROPERTY_IDS`])
          : definition.defaultPropertyIds;

      return {
        id: process.env[`${prefix}_ID`] || `qa-${definition.role.toLowerCase()}`,
        name: process.env[`${prefix}_NAME`] || definition.defaultName,
        email: (process.env[`${prefix}_EMAIL`] || definition.defaultEmail).toLowerCase(),
        role: definition.role,
        passwordHash,
        propertyIds,
        activePropertyId:
          process.env[`${prefix}_ACTIVE_PROPERTY_ID`] || propertyIds[0] || "prop-01",
        preferredLanguage:
          process.env[`${prefix}_LANGUAGE`] || definition.preferredLanguage || "pt-BR",
      } satisfies QaAuthUser;
    })
    .filter((user): user is QaAuthUser => Boolean(user));
};

const safeAuthUser = (user: QaAuthUser) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  propertyIds: user.propertyIds,
  activePropertyId: user.activePropertyId,
  preferredLanguage: user.preferredLanguage,
  isPlatformUser: user.role === "SUPER_ADMIN" || user.role === "QA",
});

const scryptAsync = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey as Buffer);
    });
  });

const verifyPasswordHash = async (password: string, storedHash: string) => {
  const [algorithm, salt, hash] = storedHash.split(":");
  if (algorithm !== "scrypt" || !salt || !hash) return false;
  const derivedKey = await scryptAsync(password, salt);
  const storedKey = Buffer.from(hash, "hex");
  return storedKey.length === derivedKey.length && crypto.timingSafeEqual(storedKey, derivedKey);
};

const signSession = (payload: SessionPayload) => {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", authRuntimeSecret).update(body).digest("base64url");
  return `${body}.${signature}`;
};

const verifySession = (token?: string) => {
  if (!token || !authRuntimeSecret) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expectedSignature = crypto
    .createHmac("sha256", authRuntimeSecret)
    .update(body)
    .digest("base64url");
  const actual = Buffer.from(signature);
  const expected = Buffer.from(expectedSignature);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
  return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
};

const getCookieValue = (cookieHeader: string | undefined, name: string) => {
  if (!cookieHeader) return undefined;
  const cookies = cookieHeader.split(";").map((cookie) => cookie.trim());
  const target = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  return target ? decodeURIComponent(target.slice(name.length + 1)) : undefined;
};

const buildSessionCookie = (token: string) => {
  const secureCookie =
    process.env.APP_URL?.startsWith("https://") || process.env.NODE_ENV === "production";
  return [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${AUTH_SESSION_TTL_SECONDS}`,
    secureCookie ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
};

const clearSessionCookie = () => {
  const secureCookie =
    process.env.APP_URL?.startsWith("https://") || process.env.NODE_ENV === "production";
  return [
    `${AUTH_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    secureCookie ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
};

async function startServer() {
  const app = express();
  const PORT = Number(process.env.API_PORT || process.env.PORT || 3000);
  const frontendOrigin = process.env.FRONTEND_ORIGIN || process.env.APP_URL || "";

  app.use(express.json());

  if (frontendOrigin) {
    app.use((req, res, next) => {
      res.setHeader("Access-Control-Allow-Origin", frontendOrigin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-tenant-id, x-workspace-id");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      if (req.method === "OPTIONS") {
        res.sendStatus(204);
        return;
      }
      next();
    });
  }

  // --- API Routes for Roomix SaaS Backend ---

  app.post("/api/auth/login", async (req, res) => {
    if (!authRuntimeSecret) {
      res.status(503).json({
        error: "AUTH_NOT_CONFIGURED",
        message: "Authentication is not configured for this environment.",
      });
      return;
    }

    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const users = getAuthUsers();
    if (users.length === 0) {
      res.status(503).json({
        error: "AUTH_NOT_CONFIGURED",
        message: "No QA authentication users are configured for this environment.",
      });
      return;
    }
    const user = users.find((candidate) => candidate.email === email);

    if (!user || !(await verifyPasswordHash(password, user.passwordHash))) {
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }

    const token = signSession({
      sub: user.id,
      email: user.email,
      exp: Math.floor(Date.now() / 1000) + AUTH_SESSION_TTL_SECONDS,
    });

    res.setHeader("Set-Cookie", buildSessionCookie(token));
    res.json({ user: safeAuthUser(user) });
  });

  app.post("/api/auth/logout", (_req, res) => {
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.json({ ok: true });
  });

  app.get("/api/auth/me", (req, res) => {
    const session = verifySession(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
    if (!session) {
      res.status(401).json({ error: "UNAUTHENTICATED" });
      return;
    }

    const user = getAuthUsers().find(
      (candidate) => candidate.id === session.sub && candidate.email === session.email,
    );
    if (!user) {
      res.status(401).json({ error: "UNAUTHENTICATED" });
      return;
    }

    res.json({ user: safeAuthUser(user) });
  });

  app.use("/api", (req, res, next) => {
    if (req.path === "/health") {
      next();
      return;
    }

    const session = verifySession(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
    if (!session) {
      res.status(401).json({ error: "UNAUTHENTICATED" });
      return;
    }

    next();
  });

  // M2: Provision Property Workflow
  app.post("/api/properties", async (req, res) => {
    const { name, workspaceId, accountId, tenantId, propertyCode } = req.body;
    const propertyId = "prop_" + Math.random().toString(36).substring(7);

    try {
      // 1. Local logic (Save to db - simulated)
      console.log(`[LOCAL] Property ${name} created locally.`);

      // 2. Call Channel Manager Provisioning
      const cmResult = await channelManagerClient.provisionProperty({
        tenantId: tenantId || "tenant-roomix-demo",
        externalWorkspaceId: workspaceId || "ws-123",
        externalAccountId: accountId || "acc-123",
        externalPropertyId: `ROOMIX-${propertyCode || propertyId.toUpperCase()}`,
        internalPropertyCode: propertyCode || propertyId,
        propertyName: name,
        ownerName: "Roomix Owner",
        city: "Curitiba",
        state: "PR",
        country: "Brasil",
        units: [] // In real app, would extract units from req.body
      });

      res.status(201).json({
        id: propertyId,
        name,
        channelManagerPropertyId: cmResult.externalPropertyId,
        provisioningStatus: cmResult.status || 'provisioned'
      });
    } catch (error: any) {
      // M2: Fallback - Don't break property creation
      console.error("Provisioning failed:", error.message);
      res.status(201).json({
        id: propertyId,
        name,
        provisioningStatus: 'provisioning_failed',
        error: "Channel Manager provisioning delayed."
      });
    }
  });

  // M5: Summary mapping
  app.get("/api/properties/:propertyId/channel-summary", async (req, res) => {
    const tenantId = req.headers['x-tenant-id']?.toString() || "tenant-roomix-demo";
    const workspaceId = req.headers['x-workspace-id']?.toString() || "ws-123";
    const externalPropertyId = "ROOMIX-" + req.params.propertyId.toUpperCase();
    
    try {
      const summary = await channelManagerClient.getSummary(tenantId, workspaceId, externalPropertyId);
      res.json(summary);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // M4: Direct Reservation Events
  app.post("/api/reservations", async (req, res) => {
    const reservation = req.body;
    const tenantId = "tenant-roomix-demo";
    const workspaceId = "ws-123";

    // 1. Save local
    console.log("[LOCAL] Reservation saved.");

    // 2. Add to outbox for Channel Manager
    await directChannelOutbox.addEvent({
      tenantId,
      workspaceId,
      propertyId: reservation.propertyId,
      externalPropertyId: "ROOMIX-" + reservation.propertyId.toUpperCase(),
      eventType: 'created',
      payload: {
        externalReservationId: `ROOMIX-DIRECT-${reservation.id || Date.now()}`,
        externalPropertyId: "ROOMIX-" + reservation.propertyId.toUpperCase(),
        externalUnitId: reservation.unitId || "U-101",
        checkIn: reservation.checkIn,
        checkOut: reservation.checkOut,
        guestName: reservation.guestName,
        guestCount: reservation.guestCount || 2,
        status: "CONFIRMED",
        totalAmount: reservation.totalAmount,
        currency: reservation.currency || "BRL",
        source: "ROOMIX_DIRECT",
        occurredAt: new Date().toISOString()
      }
    });

    res.status(201).json({ success: true, reservation });
  });

  // M6: Request Channel
  app.post("/api/properties/:propertyId/channels/:channelId/request", async (req, res) => {
    const { propertyId, channelId } = req.params;
    const tenantId = "tenant-roomix-demo";
    const workspaceId = "ws-123";
    const externalPropertyId = "ROOMIX-" + propertyId.toUpperCase();
    
    const result = await channelManagerClient.requestChannel(tenantId, workspaceId, "user-123", externalPropertyId, channelId, req.body.notes);
    res.json(result);
  });

  // Pricing Rules
  app.get("/api/properties/:propertyId/pricing-rules", async (req, res) => {
    const tenantId = "tenant-roomix-demo";
    const workspaceId = "ws-123";
    const externalPropertyId = "ROOMIX-" + req.params.propertyId.toUpperCase();
    const rules = await channelManagerClient.getPricingRules(tenantId, workspaceId, externalPropertyId);
    res.json(rules);
  });

  app.post("/api/properties/:propertyId/pricing-rules", async (req, res) => {
    const tenantId = "tenant-roomix-demo";
    const workspaceId = "ws-123";
    const externalPropertyId = "ROOMIX-" + req.params.propertyId.toUpperCase();
    const result = await channelManagerClient.updatePricingRule(tenantId, workspaceId, externalPropertyId, req.body);
    res.json(result);
  });

  // M8: Advanced Session
  app.post("/api/properties/:propertyId/channel-manager/session", async (req, res) => {
    const tenantId = "tenant-roomix-demo";
    const workspaceId = "ws-123";
    const externalPropertyId = "ROOMIX-" + req.params.propertyId.toUpperCase();
    const session = await channelManagerClient.requestAdvancedSession(tenantId, workspaceId, externalPropertyId, "user-123");
    res.json(session);
  });

  // Health check operation
  app.post("/api/properties/:propertyId/health-check", async (req, res) => {
    const tenantId = "tenant-roomix-demo";
    const workspaceId = "ws-123";
    const externalPropertyId = "ROOMIX-" + req.params.propertyId.toUpperCase();
    const result = await channelManagerClient.runHealthCheck(tenantId, workspaceId, externalPropertyId);
    res.json(result);
  });

  // M9: Webhooks from Channel Manager
  app.post("/api/webhooks/channel-manager", (req, res) => {
    // Validate signature, update state based on event
    console.log("Webhook event received:", req.body.eventType);
    res.status(200).send("OK");
  });

  // Health check
  app.get("/api/health", (req, res) => {
    res.json({ 
      status: "ok", 
      mode: process.env.CHANNEL_MANAGER_MODE || "mock",
      outbox: directChannelOutbox.getStats()
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
