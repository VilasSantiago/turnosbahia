import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getMigrationEnv } from "@/lib/env.migration";
import { toSafeErrorMetadata, type SafeErrorMetadata } from "@/lib/logger";

if (typeof window !== "undefined") {
  throw new Error(
    "src/db/migrator.ts es exclusivo de procesos CLI/migración en servidor.",
  );
}

/**
 * Extrae metadatos técnicos seguros ante fallos de migración sin exponer
 * credenciales, URIs, consultas SQL, parámetros ni Error.cause crudos (HIGH-03).
 */
export function buildMigratorErrorMetadata(err: unknown): SafeErrorMetadata {
  return toSafeErrorMetadata(err);
}

/**
 * Cliente PostgreSQL exclusivo para migraciones y setup autorizado de tests (H-02 / HIGH-01).
 * Compatible con ejecución CLI vía tsx sin depender de `server-only`.
 * Prohibido importar desde el runtime web (reforzado por ESLint).
 */
export function createMigratorClient() {
  const { DATABASE_MIGRATION_URL } = getMigrationEnv();
  const client = postgres(DATABASE_MIGRATION_URL, {
    max: 1,
    prepare: false,
    connect_timeout: 10,
  });
  const db = drizzle(client);
  return { client, db };
}
