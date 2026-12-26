import "server-only";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { getRuntimeEnv, isLoopbackHostname } from "@/lib/env";
import * as schema from "./schema";

export type RuntimeDb = PostgresJsDatabase<typeof schema>;

let runtimeSqlClient: Sql | null = null;
let runtimeDrizzleDb: RuntimeDb | null = null;

/**
 * Cliente PostgreSQL exclusivo del runtime web (H-02).
 * Utiliza únicamente DATABASE_URL (rol turnosbahia_app sin BYPASSRLS ni propiedad de tablas)
 * y prepare: false para compatibilidad con Transaction Pooler (Supavisor / PgBouncer).
 */
export function getRuntimeSql(): Sql {
  if (!runtimeSqlClient) {
    const env = getRuntimeEnv();
    runtimeSqlClient = postgres(env.DATABASE_URL, {
      // postgres.js interpreta "require" sin comprobar el certificado. Forzar verificación remota.
      ...(!isLoopbackHostname(new URL(env.DATABASE_URL).hostname) && {
        ssl: {rejectUnauthorized: true, ...(env.DATABASE_CA_BASE64 && {ca: env.DATABASE_CA_BASE64})},
      }),
      prepare: false,
      // El pooler transaccional compartido no admite pipelining.
      ...(process.env.VERCEL === "1" ? {max: 3, max_pipeline: 1} : {max: 10}),
      idle_timeout: 20,
      connect_timeout: 5,
    });
  }
  return runtimeSqlClient;
}

export function getRuntimeDb(): RuntimeDb {
  if (!runtimeDrizzleDb) {
    runtimeDrizzleDb = drizzle(getRuntimeSql(), { schema });
  }
  return runtimeDrizzleDb;
}

export async function checkDatabaseHealth(): Promise<{ ok: boolean }> {
  const db = getRuntimeDb();
  const rows = await db.execute(sql`SELECT 1 AS alive`);
  return { ok: rows.length === 1 };
}
