import { channelManagerClient } from "./channelManagerClient.ts";

/**
 * M4: Roomix Direct Channel Outbox
 * 
 * Handles reliable delivery of direct reservation events to the Channel Manager.
 */

export interface OutboxMessage {
  id: string;
  tenantId: string;
  propertyId: string;
  workspaceId: string;
  externalPropertyId: string;
  eventType: 'created' | 'modified' | 'cancelled';
  payload: any;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  lastError?: string;
  createdAt: Date;
}

// In-memory outbox for the prototype. In production, this would be a database table.
let memoryOutbox: OutboxMessage[] = [];

export const directChannelOutbox = {
  addEvent: async (message: Omit<OutboxMessage, 'id' | 'status' | 'attempts' | 'createdAt' | 'lastError'>) => {
    const newMessage: OutboxMessage = {
      ...message,
      id: Math.random().toString(36).substring(7),
      status: 'pending',
      attempts: 0,
      createdAt: new Date(),
    };
    
    memoryOutbox.push(newMessage);
    console.log(`[OUTBOX] Event ${message.eventType} added for reservation ${message.payload.externalReservationId}`);
    
    // Attempt immediate delivery
    await directChannelOutbox.processQueue();
  },

  processQueue: async () => {
    const pending = memoryOutbox.filter(m => m.status === 'pending' || m.status === 'failed');
    
    for (const msg of pending) {
      msg.attempts++;
      try {
        await channelManagerClient.sendReservationEvent(msg.tenantId, msg.workspaceId, msg.externalPropertyId, msg.eventType, msg.payload);
        msg.status = 'sent';
      } catch (error: any) {
        msg.status = 'failed';
        msg.lastError = error.message;
        console.error(`[OUTBOX] Failed to send event ${msg.id}:`, error.message);
      }
    }
  },

  getStats: () => {
    return {
      total: memoryOutbox.length,
      pending: memoryOutbox.filter(m => m.status === 'pending').length,
      sent: memoryOutbox.filter(m => m.status === 'sent').length,
      failed: memoryOutbox.filter(m => m.status === 'failed').length,
    };
  }
};
