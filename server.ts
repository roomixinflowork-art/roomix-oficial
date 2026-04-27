import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { channelManagerClient } from "./server/channelManagerClient.ts";
import { directChannelOutbox } from "./server/directChannelOutbox.ts";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
