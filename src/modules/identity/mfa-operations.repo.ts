import "server-only";
import { sql } from "drizzle-orm";
import type { RuntimeDb } from "@/db";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MfaOperationKind = "initial_enroll" | "backup_enroll";

export type MfaOperationPhase =
  | "starting_enroll"
  | "awaiting_verification"
  | "verifying"
  | "discarding";

export type MfaOperationStatus =
  | "starting_enroll"
  | "awaiting_verification"
  | "verifying"
  | "discarding"
  | "uncertain_remote"
  | "reconciling"
  | "blocked_inconsistent"
  | "completed"
  | "discarded"
  | "failed"
  | "resolved_admin";

export type MfaOperationClaimAction = "verify" | "discard" | "reconcile";

export interface ActiveMfaOperation {
  readonly operationId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly operationKind: MfaOperationKind;
  readonly status: MfaOperationStatus;
  readonly expectedVerifiedCount: number;
  readonly factorId: string | null;
  readonly baselineVerifiedIds: readonly string[];
  readonly baselineUnverifiedIds: readonly string[];
  readonly lastPhase: MfaOperationPhase;
  readonly reconcileAttempts: number;
  readonly inFlightExpiresAt: Date | null;
  readonly awaitingExpiresAt: Date | null;
  readonly lastErrorCode: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type BeginMfaEnrollResult =
  | {
      readonly outcome: "acquired";
      readonly operationId: string;
      readonly attemptToken: string;
    }
  | {
      readonly outcome: "conflict" | "blocked_inconsistent";
      readonly operationId: string;
      readonly existingStatus: MfaOperationStatus;
      readonly existingSessionId: string;
      readonly existingFactorId: string | null;
      readonly existingKind: MfaOperationKind;
      readonly existingInFlightExpiresAt: Date | null;
      readonly existingAwaitingExpiresAt: Date | null;
      readonly existingReconcileAttempts: number;
    };

export type ClaimMfaStepOutcome =
  | "acquired"
  | "not_found"
  | "blocked_inconsistent"
  | "already_terminal"
  | "session_mismatch"
  | "invalid_state"
  | "factor_mismatch"
  | "expired"
  | "conflict_in_flight";

export interface ClaimMfaStepResult {
  readonly outcome: ClaimMfaStepOutcome;
  readonly attemptToken: string | null;
  readonly operationKind: MfaOperationKind | null;
  readonly currentStatus: MfaOperationStatus | null;
  readonly lastPhase: MfaOperationPhase | null;
  readonly factorId: string | null;
  readonly baselineVerifiedIds: readonly string[];
  readonly baselineUnverifiedIds: readonly string[];
  readonly expectedVerifiedCount: number;
  readonly reconcileAttempts: number;
}

export interface FinalizeMfaStepResult {
  readonly applied: boolean;
  readonly finalStatus: MfaOperationStatus | null;
}

function assertValidUuid(value: string, label: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new Error(`${label} debe ser un UUID válido.`);
  }
}

function formatUuidArrayLiteral(ids: readonly string[], label: string): string {
  for (const id of ids) {
    assertValidUuid(id, label);
  }
  return `{${ids.join(",")}}`;
}

function parseUuidArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && v.length > 0);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "{}" || trimmed.length === 0) {
      return [];
    }
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      return trimmed
        .slice(1, -1)
        .split(",")
        .map((part) => part.replace(/^"|"$/g, "").trim())
        .filter((part) => part.length > 0);
    }
  }
  return [];
}

function toNullableDate(raw: unknown): Date | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (raw instanceof Date) {
    return raw;
  }
  const parsed = new Date(String(raw));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Consulta en solo lectura la operación MFA activa o bloqueada (`blocked_inconsistent`)
 * asociada a un usuario en `private.mfa_operations` (ADR-017).
 */
export async function getActiveMfaOperation(
  db: RuntimeDb,
  userId: string,
): Promise<ActiveMfaOperation | null> {
  assertValidUuid(userId, "userId");

  const rows = (await db.execute(sql`
    SELECT
      operation_id,
      user_id,
      session_id,
      operation_kind,
      status,
      expected_verified_count,
      factor_id,
      baseline_verified_ids,
      baseline_unverified_ids,
      last_phase,
      reconcile_attempts,
      in_flight_expires_at,
      awaiting_expires_at,
      last_error_code,
      created_at,
      updated_at
    FROM private.get_active_mfa_operation(${userId}::uuid)
  `)) as unknown as Array<Record<string, unknown>>;

  const row = rows[0];
  if (!row || typeof row.operation_id !== "string") {
    return null;
  }

  return {
    operationId: row.operation_id,
    userId: String(row.user_id),
    sessionId: String(row.session_id),
    operationKind: row.operation_kind as MfaOperationKind,
    status: row.status as MfaOperationStatus,
    expectedVerifiedCount: Number(row.expected_verified_count ?? 0),
    factorId: typeof row.factor_id === "string" ? row.factor_id : null,
    baselineVerifiedIds: parseUuidArray(row.baseline_verified_ids),
    baselineUnverifiedIds: parseUuidArray(row.baseline_unverified_ids),
    lastPhase: row.last_phase as MfaOperationPhase,
    reconcileAttempts: Number(row.reconcile_attempts ?? 0),
    inFlightExpiresAt: toNullableDate(row.in_flight_expires_at),
    awaitingExpiresAt: toNullableDate(row.awaiting_expires_at),
    lastErrorCode:
      typeof row.last_error_code === "string" ? row.last_error_code : null,
    createdAt: toNullableDate(row.created_at) ?? new Date(0),
    updatedAt: toNullableDate(row.updated_at) ?? new Date(0),
  };
}

/**
 * Adquiere atómicamente una operación `starting_enroll` por `user_id` en PostgreSQL
 * (`pg_advisory_xact_lock` + índice único parcial), devolviendo `conflict` o
 * `blocked_inconsistent` si ya existe una operación activa o un bloqueo persistente.
 */
export async function beginMfaEnrollOperation(
  db: RuntimeDb,
  input: {
    userId: string;
    sessionId: string;
    kind: MfaOperationKind;
    baselineVerifiedIds: readonly string[];
    baselineUnverifiedIds: readonly string[];
    inFlightSeconds?: number;
  },
): Promise<BeginMfaEnrollResult> {
  assertValidUuid(input.userId, "userId");
  assertValidUuid(input.sessionId, "sessionId");
  const verifiedLit = formatUuidArrayLiteral(
    input.baselineVerifiedIds,
    "baselineVerifiedIds",
  );
  const unverifiedLit = formatUuidArrayLiteral(
    input.baselineUnverifiedIds,
    "baselineUnverifiedIds",
  );
  const inFlightSeconds = input.inFlightSeconds ?? 45;

  const rows = (await db.execute(sql`
    SELECT
      outcome,
      operation_id,
      attempt_token,
      existing_status,
      existing_session_id,
      existing_factor_id,
      existing_kind,
      existing_in_flight_expires_at,
      existing_awaiting_expires_at,
      existing_reconcile_attempts
    FROM private.begin_mfa_enroll_operation(
      ${input.userId}::uuid,
      ${input.sessionId}::uuid,
      ${input.kind}::text,
      ${verifiedLit}::uuid[],
      ${unverifiedLit}::uuid[],
      ${inFlightSeconds}::integer
    )
  `)) as unknown as Array<Record<string, unknown>>;

  const row = rows[0];
  if (!row || typeof row.outcome !== "string") {
    throw new Error("Respuesta vacía de private.begin_mfa_enroll_operation.");
  }

  if (row.outcome === "acquired") {
    return {
      outcome: "acquired",
      operationId: String(row.operation_id),
      attemptToken: String(row.attempt_token),
    };
  }

  return {
    outcome:
      row.outcome === "blocked_inconsistent"
        ? "blocked_inconsistent"
        : "conflict",
    operationId: String(row.operation_id),
    existingStatus: row.existing_status as MfaOperationStatus,
    existingSessionId: String(row.existing_session_id),
    existingFactorId:
      typeof row.existing_factor_id === "string"
        ? row.existing_factor_id
        : null,
    existingKind: row.existing_kind as MfaOperationKind,
    existingInFlightExpiresAt: toNullableDate(
      row.existing_in_flight_expires_at,
    ),
    existingAwaitingExpiresAt: toNullableDate(
      row.existing_awaiting_expires_at,
    ),
    existingReconcileAttempts: Number(row.existing_reconcile_attempts ?? 0),
  };
}

/**
 * Reclama atómicamente una transición (`verify`, `discard` o `reconcile`) sobre
 * una operación existente, validando estrictamente `user_id`, `session_id` (HIGH-02),
 * `operation_id`, `factor_id` y el tope acotado de reconciliaciones (HIGH-01).
 */
export async function claimMfaOperationStep(
  db: RuntimeDb,
  input: {
    userId: string;
    sessionId: string;
    operationId: string;
    action: MfaOperationClaimAction;
    expectedFactorId?: string | null;
    inFlightSeconds?: number;
  },
): Promise<ClaimMfaStepResult> {
  assertValidUuid(input.userId, "userId");
  assertValidUuid(input.sessionId, "sessionId");
  assertValidUuid(input.operationId, "operationId");
  if (input.expectedFactorId) {
    assertValidUuid(input.expectedFactorId, "expectedFactorId");
  }
  const inFlightSeconds = input.inFlightSeconds ?? 45;

  const rows = (await db.execute(sql`
    SELECT
      outcome,
      attempt_token,
      operation_kind,
      current_status,
      last_phase,
      factor_id,
      baseline_verified_ids,
      baseline_unverified_ids,
      expected_verified_count,
      reconcile_attempts
    FROM private.claim_mfa_operation_step(
      ${input.userId}::uuid,
      ${input.sessionId}::uuid,
      ${input.operationId}::uuid,
      ${input.action}::text,
      ${input.expectedFactorId ?? null}::uuid,
      ${inFlightSeconds}::integer
    )
  `)) as unknown as Array<Record<string, unknown>>;

  const row = rows[0];
  if (!row || typeof row.outcome !== "string") {
    throw new Error("Respuesta vacía de private.claim_mfa_operation_step.");
  }

  return {
    outcome: row.outcome as ClaimMfaStepOutcome,
    attemptToken:
      typeof row.attempt_token === "string" ? row.attempt_token : null,
    operationKind:
      typeof row.operation_kind === "string"
        ? (row.operation_kind as MfaOperationKind)
        : null,
    currentStatus:
      typeof row.current_status === "string"
        ? (row.current_status as MfaOperationStatus)
        : null,
    lastPhase:
      typeof row.last_phase === "string"
        ? (row.last_phase as MfaOperationPhase)
        : null,
    factorId: typeof row.factor_id === "string" ? row.factor_id : null,
    baselineVerifiedIds: parseUuidArray(row.baseline_verified_ids),
    baselineUnverifiedIds: parseUuidArray(row.baseline_unverified_ids),
    expectedVerifiedCount: Number(row.expected_verified_count ?? 0),
    reconcileAttempts: Number(row.reconcile_attempts ?? 0),
  };
}

/**
 * Finaliza un paso in-flight protegido por fencing token (`attempt_token`) y
 * `session_id` verificado en servidor (`HIGH-01`, `MEDIUM-01`).
 * Si `applied === false`, otro proceso ya reclamó/cerró la operación o la sesión
 * no coincide; la respuesta tardía debe descartarse sin reportar éxito.
 */
export async function finalizeMfaOperationStep(
  db: RuntimeDb,
  input: {
    userId: string;
    sessionId: string;
    operationId: string;
    attemptToken: string;
    nextStatus: Exclude<
      MfaOperationStatus,
      "starting_enroll" | "verifying" | "discarding" | "reconciling" | "resolved_admin"
    >;
    factorId?: string | null;
    errorCode?: string | null;
    awaitingSeconds?: number;
  },
): Promise<FinalizeMfaStepResult> {
  assertValidUuid(input.userId, "userId");
  assertValidUuid(input.sessionId, "sessionId");
  assertValidUuid(input.operationId, "operationId");
  assertValidUuid(input.attemptToken, "attemptToken");
  if (input.factorId) {
    assertValidUuid(input.factorId, "factorId");
  }
  const awaitingSeconds = input.awaitingSeconds ?? 900;

  const rows = (await db.execute(sql`
    SELECT applied, final_status
    FROM private.finalize_mfa_operation_step(
      ${input.userId}::uuid,
      ${input.sessionId}::uuid,
      ${input.operationId}::uuid,
      ${input.attemptToken}::uuid,
      ${input.nextStatus}::text,
      ${input.factorId ?? null}::uuid,
      ${input.errorCode ?? null}::text,
      ${awaitingSeconds}::integer
    )
  `)) as unknown as Array<Record<string, unknown>>;

  const row = rows[0];
  return {
    applied: Boolean(row?.applied),
    finalStatus:
      typeof row?.final_status === "string"
        ? (row.final_status as MfaOperationStatus)
        : null,
  };
}
