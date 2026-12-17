import "server-only";
import { desc, sql, type SQLWrapper } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { runWithActorContext, type TransactionActorAal } from "@/db/context";
import {
  auditLogs,
  type AuditActorRole,
  type AuditLogRow,
} from "@/db/schema/audit-logs";
import { redactSensitiveData } from "@/lib/logger";

export interface AuditLogEntry {
  id: bigint;
  actorUserId: string | null;
  actorRole: AuditActorRole;
  establishmentId: bigint | null;
  action: string;
  targetType: string;
  targetId: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface RecordAuditLogPayload {
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
  establishmentId?: bigint | null;
}

export interface RecordAuditLogInput extends RecordAuditLogPayload {
  actorUserId: string | null;
  actorAal?: TransactionActorAal;
}

export interface AuditTransactionExecutor {
  execute: (query: SQLWrapper) => Promise<unknown>;
}

function mapAuditRow(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    actorUserId: row.actorUserId,
    actorRole: row.actorRole,
    establishmentId: row.establishmentId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadataJson: row.metadataJson,
    createdAt: row.createdAt,
  };
}

/**
 * Registra un evento de auditoría append-only reutilizando la transacción activa
 * (mismo contexto verificado de actor y atomicidad con la mutación de negocio, 2.3-H01).
 * Sanea automáticamente `metadata` con `redactSensitiveData`.
 */
export async function recordAuditLogInTransaction(
  tx: AuditTransactionExecutor,
  input: RecordAuditLogPayload,
): Promise<bigint> {
  const safeMetadata = redactSensitiveData(input.metadata ?? {});
  const metadataJsonString = JSON.stringify(safeMetadata);
  const establishmentIdParam =
    input.establishmentId !== undefined && input.establishmentId !== null
      ? input.establishmentId.toString()
      : null;

  const rows = (await tx.execute(sql`
    SELECT private.record_audit_log(
      ${input.action},
      ${input.targetType},
      ${input.targetId},
      ${metadataJsonString}::text::jsonb,
      ${establishmentIdParam}::bigint
    ) AS id
  `)) as Array<{ id: string | number | bigint }>;

  const row = rows[0];
  if (!row) {
    throw new Error("No se obtuvo ID de private.record_audit_log");
  }
  return BigInt(row.id);
}

/**
 * Registra un evento de auditoría append-only mediante `private.record_audit_log(...)`.
 * - Saneado automático con `redactSensitiveData` (nunca persiste contraseñas, secretos TOTP, QR, tokens ni PII sensible).
 * - `actor_user_id` y `actor_role` son derivados en PostgreSQL desde el contexto transaccional verificado.
 */
export async function recordAuditLog<TSchema extends Record<string, unknown>>(
  db: PostgresJsDatabase<TSchema>,
  input: RecordAuditLogInput,
): Promise<bigint> {
  if (input.actorUserId) {
    return runWithActorContext(
      db,
      {
        userId: input.actorUserId,
        aal: input.actorAal ?? "aal1",
      },
      async (tx) => recordAuditLogInTransaction(tx, input),
    );
  }

  // Evento anónimo (actor_user_id = NULL -> actor_role derivado en BD como 'public_guest')
  return recordAuditLogInTransaction(db, input);
}

/**
 * Lista eventos recientes de `public.audit_logs` bajo FORCE RLS (`private.is_platform_admin()`).
 * Solo un `platform_admin` con `aal = 'aal2'` verificado en servidor obtiene registros.
 */
export async function listRecentAuditLogs<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    actorUserId: string;
    actorAal: TransactionActorAal;
    limit?: number;
  },
): Promise<AuditLogEntry[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(params.limit ?? 25)));

  return runWithActorContext(
    db,
    { userId: params.actorUserId, aal: params.actorAal },
    async (tx) => {
      const rows = await tx
        .select()
        .from(auditLogs)
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(safeLimit);

      return rows.map(mapAuditRow);
    },
  );
}
