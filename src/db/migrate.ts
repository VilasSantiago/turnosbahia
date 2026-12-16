import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { logger } from "@/lib/logger";
import { buildMigratorErrorMetadata, createMigratorClient } from "./migrator";

async function main(): Promise<void> {
  const { client, db } = createMigratorClient();
  const migrationsFolder = path.resolve(process.cwd(), "src/db/migrations");

  try {
    await migrate(db, { migrationsFolder });
    process.stdout.write("Migraciones aplicadas correctamente.\n");
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((err: unknown) => {
  logger.error("db.migrate_failed", buildMigratorErrorMetadata(err));
  process.exit(1);
});
