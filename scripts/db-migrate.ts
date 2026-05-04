import { getDatabaseProvider } from "../server/db/database.ts";
import { runConfiguredMigrations } from "../server/db/migrate.ts";

const result = await runConfiguredMigrations();
console.log(
  `[db:migrate] Provider ${getDatabaseProvider()}. Applied ${result.applied.length} migration(s), skipped ${result.skipped.length}.`,
);
for (const migration of result.applied) console.log(`  applied: ${migration}`);
