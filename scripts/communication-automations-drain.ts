import dotenv from "dotenv";
import { getDatabaseProvider } from "../server/db/database.ts";
import { runConfiguredMigrations } from "../server/db/migrate.ts";
import {
  drainCommunicationAutomationsOnce,
} from "../server/communicationAutomationWorker.ts";
import { readCommunicationAutomationWorkerOptions } from "../server/db/communicationAutomationRepository.ts";

dotenv.config();

try {
  const options = readCommunicationAutomationWorkerOptions();
  const migrations = await runConfiguredMigrations();
  const summary = await drainCommunicationAutomationsOnce({
    batchSize: options.batchSize,
    lookaheadHours: options.lookaheadHours,
    triggeredBy: "manual",
  });
  console.log(
    `[communication:automations:drain] Provider ${getDatabaseProvider()}. Applied ${migrations.applied.length} migration(s), skipped ${migrations.skipped.length}.`,
  );
  console.log(
    `[communication:automations:drain] scanned=${summary.scanned} eligible=${summary.eligible} emitted=${summary.emitted} duplicates=${summary.duplicates} failed=${summary.failed} notifications=${summary.notificationsCreated} outbox=${summary.outboxCreated}`,
  );
  console.log(
    `[communication:automations:drain] email provider=${summary.emailDelivery.provider} realSend=${summary.emailDelivery.realSendEnabled} scanned=${summary.emailDelivery.scanned} attempted=${summary.emailDelivery.attempted} sent=${summary.emailDelivery.sent} failed=${summary.emailDelivery.failed} skipped=${summary.emailDelivery.skipped}`,
  );
  for (const event of summary.events) {
    console.log(
      `  ${event.status}: ${event.eventType} property=${event.propertyId} reservation=${event.reservationId} notifications=${event.notificationsCreated} outbox=${event.outboxCreated}`,
    );
  }
  process.exit(summary.failed > 0 ? 1 : 0);
} catch (error) {
  console.error("[communication:automations:drain] Failed.", error instanceof Error ? error.message : "unknown error");
  process.exit(1);
}
