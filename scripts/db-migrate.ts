import { getDatabaseProvider } from "../server/db/database.ts";
import { runConfiguredMigrations } from "../server/db/migrate.ts";

try {
  const result = await runConfiguredMigrations();
  console.log(
    `[db:migrate] Provider ${getDatabaseProvider()}. Applied ${result.applied.length} migration(s), skipped ${result.skipped.length}.`,
  );
  for (const migration of result.applied) console.log(`  applied: ${migration}`);
  process.exit(0);
} catch (error) {
  console.error("[db:migrate] Failed.", error instanceof Error ? error.message : "unknown error");
  process.exit(1);
}
