import "server-only";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { RECOVERY_PROOF_TTL_SECONDS } from "@/modules/identity/recovery-proof";

export interface RecoveryAuthorizationParams {
  tokenHash: string;
  userId: string;
  sessionId: string;
}

/**
 * Registra en `private.recovery_authorizations` una autorización de recuperación
 * ligada a `(tokenHash, userId, sessionId)` con vigencia acotada (default 10 min).
 * Serializa emisiones concurrentes para el mismo usuario e invalida pendientes previas.
 */
export async function issueRecoveryAuthorization<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: RecoveryAuthorizationParams & { ttlSeconds?: number },
): Promise<void> {
  const ttlSeconds = params.ttlSeconds ?? RECOVERY_PROOF_TTL_SECONDS;
  await db.execute(sql`
    SELECT private.issue_recovery_authorization(
      ${params.tokenHash},
      ${params.userId}::uuid,
      ${params.sessionId}::uuid,
      ${ttlSeconds}
    )
  `);
}

/**
 * Comprueba en servidor (solo lectura) que la autorización exista, pertenezca a
 * `(userId, sessionId)`, siga vigente y aún no haya sido consumida.
 */
export async function verifyRecoveryAuthorization<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: RecoveryAuthorizationParams,
): Promise<boolean> {
  const rows = await db.execute(sql`
    SELECT private.verify_recovery_authorization(
      ${params.tokenHash},
      ${params.userId}::uuid,
      ${params.sessionId}::uuid
    ) AS valid
  `);
  const row = rows[0] as { valid: boolean } | undefined;
  return Boolean(row?.valid);
}

/**
 * Consume de forma atómica e irreversible la autorización en PostgreSQL ANTES
 * de invocar `supabase.auth.updateUser()`. La transacción SQL finaliza al retornar
 * esta función, sin quedar nunca abierta durante llamadas HTTP externas (HIGH-01).
 */
export async function consumeRecoveryAuthorization<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: RecoveryAuthorizationParams,
): Promise<boolean> {
  const rows = await db.execute(sql`
    SELECT private.consume_recovery_authorization(
      ${params.tokenHash},
      ${params.userId}::uuid,
      ${params.sessionId}::uuid
    ) AS consumed
  `);
  const row = rows[0] as { consumed: boolean } | undefined;
  return Boolean(row?.consumed);
}
