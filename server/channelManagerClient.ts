import axios from "axios";

/**
 * M1: Roomix Channel Manager Client (Server-side Only)
 * 
 * Never expose the CHANNEL_MANAGER_SERVICE_TOKEN to the frontend.
 */

const BASE_URL = process.env.CHANNEL_MANAGER_BASE_URL;
const SERVICE_TOKEN = process.env.CHANNEL_MANAGER_SERVICE_TOKEN;
const MODE = process.env.CHANNEL_MANAGER_MODE || 'mock';
const TIMEOUT = parseInt(process.env.CHANNEL_MANAGER_TIMEOUT_MS || '10000');

const client = axios.create({
  baseURL: BASE_URL,
  headers: {
    'x-roomix-service-token': SERVICE_TOKEN,
    'x-roomix-actor-id': 'roomix-saas',
    'x-roomix-permissions': 'admin',
    'Content-Type': 'application/json',
  },
  timeout: TIMEOUT,
});

/**
 * Helper to get contextual headers for multi-tenant isolation.
 */
const getHeaders = (tenantId: string, workspaceId: string, permissions = 'admin') => ({
  'x-roomix-tenant-id': tenantId,
  'x-roomix-workspace-id': workspaceId,
  'x-roomix-permissions': permissions,
});

export const channelManagerClient = {
  // M2: Provisioning - Workspace
  provisionWorkspace: async (data: {
    tenantId: string;
    externalWorkspaceId: string;
    externalAccountId: string;
    name: string;
    plan?: string;
  }) => {
    if (MODE === 'mock') {
      console.log("[MOCK] Provisioning workspace:", data);
      return {
        id: `cm_ws_${data.externalWorkspaceId}`,
        tenantId: data.tenantId,
        workspaceId: data.externalWorkspaceId,
        externalAccountId: data.externalAccountId,
        status: "ACTIVE",
        idempotent: true
      };
    }
    const response = await client.post('/api/internal/roomix/workspaces/provision', {
      ...data,
      plan: data.plan || 'default',
      metadata: {}
    }, { headers: getHeaders(data.tenantId, data.externalWorkspaceId) });
    return response.data;
  },

  // M2: Provisioning - Property
  provisionProperty: async (data: {
    tenantId: string;
    externalWorkspaceId: string;
    externalAccountId: string;
    externalPropertyId: string;
    internalPropertyCode: string;
    propertyName: string;
    ownerName: string;
    city: string;
    state: string;
    country: string;
    propertyType?: string;
    units: any[];
    enabledChannels?: string[];
    metadata?: any;
  }) => {
    if (MODE === 'mock') {
      console.log("[MOCK] Provisioning property:", data);
      return {
        tenantId: data.tenantId,
        workspaceId: data.externalWorkspaceId,
        externalAccountId: data.externalAccountId,
        externalPropertyId: data.externalPropertyId,
        internalPropertyId: data.internalPropertyCode,
        directChannelStatus: "active",
        idempotent: true
      };
    }
    const response = await client.post('/api/internal/roomix/properties/provision', {
      ...data,
      propertyType: data.propertyType || "Roomix SaaS Property",
      source: "roomix",
      directBookingEnabled: true,
      enabledChannels: data.enabledChannels || ["BOOKING", "AIRBNB"],
      metadata: data.metadata || {}
    }, { headers: getHeaders(data.tenantId, data.externalWorkspaceId) });
    return response.data;
  },

  // M5: Summary & Data fetching
  getSummary: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === 'mock') {
      return {
        status: 'active',
        readinessScore: 92,
        activeChannels: 3,
        alerts: []
      };
    }
    const response = await client.get(`/api/internal/roomix/properties/${externalPropertyId}/summary`, {
      headers: getHeaders(tenantId, workspaceId, 'view')
    });
    return response.data;
  },

  getMappingSummary: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === 'mock') return [];
    const response = await client.get(`/api/internal/roomix/properties/${externalPropertyId}/mapping-summary`, {
      headers: getHeaders(tenantId, workspaceId, 'view')
    });
    return response.data;
  },

  getAlerts: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === 'mock') return [];
    const response = await client.get(`/api/internal/roomix/properties/${externalPropertyId}/alerts`, {
      headers: getHeaders(tenantId, workspaceId, 'view_alerts')
    });
    return response.data;
  },

  // M6: Request Channel
  requestChannel: async (tenantId: string, workspaceId: string, userId: string, externalPropertyId: string, channelId: string, notes?: string) => {
    const requestedChannel = channelId.toUpperCase(); // Ensure uppercase matching contract
    if (MODE === 'mock') {
      console.log(`[MOCK] Channel ${requestedChannel} requested for ${externalPropertyId}`);
      return { id: `CHR_${Math.random().toString(36).substring(7)}`, status: "REQUESTED", requestedChannel };
    }
    const response = await client.post(`/api/internal/roomix/properties/${externalPropertyId}/channel-requests`, { 
      requestedChannel,
      requestedByUserId: userId,
      notes: notes || `Solicitação via Roomix SaaS para ${requestedChannel}`
    }, { headers: getHeaders(tenantId, workspaceId, 'request_channel') });
    return response.data;
  },

  // Operations
  runHealthCheck: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === 'mock') return { status: 'healthy' };
    const response = await client.post(`/api/internal/roomix/properties/${externalPropertyId}/health-check`, {}, {
      headers: getHeaders(tenantId, workspaceId, 'health_check')
    });
    return response.data;
  },

  // M4: Send Direct Reservation Events
  sendReservationEvent: async (tenantId: string, workspaceId: string, externalPropertyId: string, eventType: 'created' | 'modified' | 'cancelled', payload: any) => {
    if (MODE === 'mock') {
      console.log(`[MOCK] Event ${eventType} sent to Channel Manager for ${externalPropertyId}`);
      return { 
        id: `DCE-${Math.random().toString(36).substring(7)}`, 
        status: payload.status || "CONFIRMED",
        reservationCode: `DR-${payload.externalReservationId}`
      };
    }
    const response = await client.post(`/api/internal/roomix/direct-reservations/${eventType}`, {
      externalPropertyId,
      ...payload
    }, { headers: getHeaders(tenantId, workspaceId, 'direct_reservation') });
    return response.data;
  },

  // M7: Pricing Rules
  getPricingRules: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === 'mock') {
      return [
        { channelCode: 'ROOMIX_DIRECT', percentageValue: 0, ruleType: 'PERCENTAGE_MARKUP' },
        { channelCode: 'BOOKING', percentageValue: 15, ruleType: 'PERCENTAGE_MARKUP' },
        { channelCode: 'AIRBNB', percentageValue: 10, ruleType: 'PERCENTAGE_MARKUP' }
      ];
    }
    const response = await client.get(`/api/internal/roomix/properties/${externalPropertyId}/pricing-rules`, {
      headers: getHeaders(tenantId, workspaceId, 'pricing_rules')
    });
    return response.data;
  },

  updatePricingRule: async (tenantId: string, workspaceId: string, externalPropertyId: string, rule: any) => {
    if (MODE === 'mock') return { success: true };
    const response = await client.post(`/api/internal/roomix/properties/${externalPropertyId}/pricing-rules`, rule, {
      headers: getHeaders(tenantId, workspaceId, 'pricing_rules')
    });
    return response.data;
  },

  // M8: Advanced Session
  requestAdvancedSession: async (tenantId: string, workspaceId: string, externalPropertyId: string, userId: string) => {
    if (MODE === 'mock') {
      return { 
        url: `${process.env.CHANNEL_MANAGER_ADVANCED_PANEL_URL || "http://localhost:5173"}?advancedSession=MOCK_OAS_TOKEN&property=${externalPropertyId}` 
      };
    }
    const response = await client.post(`/api/internal/roomix/sessions/channel-manager`, { 
      externalPropertyId,
      scope: ["property:read", "channel-manager:advanced"],
      permissions: ["view", "preflight", "test_connection"],
      ttlMinutes: 30
    }, { headers: getHeaders(tenantId, workspaceId, 'open_advanced_panel') });
    return response.data;
  }
};
