/**
 * Procedimiento administrativo CLI aislado en dos fases para operaciones MFA
 * abandonadas, sesiones perdidas, `uncertain_remote` o bloqueos `blocked_inconsistent`
 * (Fase 2.2 — ADR-017, HIGH-02, MEDIUM-01).
 *
 * Procedimiento obligatorio en 2 fases (jamás libera operaciones activas/in-flight):
 * 1. `--action quarantine`: ejecuta `private.quarantine_mfa_operation(...)` bajo
 *    `DATABASE_MIGRATION_URL` sobre operaciones en `awaiting_verification` (QR abandonado
 *    o sesión perdida), `uncertain_remote`, o pasos in-flight con `in_flight_expires_at`
 *    ya vencido. Pasa la operación a `blocked_inconsistent` PRESERVANDO la exclusión en el
 *    índice único parcial, rotando `attempt_token` y auditando `cli.mfa_operation.quarantined`.
 *    Rechaza cualquier operación in-flight todavía activa (`in_flight_active`).
 * 2. Regularización en Supabase Auth: con la cuenta bloqueada y excluida de nuevas
 *    operaciones MFA, el operador inspecciona/limpia factores en Supabase Auth y revoca
 *    sesiones globales si corresponde (`docs/SECURITY.md`).
 * 3. `--action resolve`: ejecuta `private.resolve_blocked_mfa_operation(...)` EXCLUSIVAMENTE
 *    sobre operaciones en `blocked_inconsistent`, cerrándola como `resolved_admin` y
 *    auditando `cli.mfa_operation.resolved`.
 *
 * Reglas de seguridad:
 * - Prohibido importar desde el runtime web (`eslint.config.mjs`).
 * - Ambas funciones SQL están revocadas explícitamente para `turnosbahia_app`.
 */
import postgres from "postgres";
import { parseMigrationEnv } from "../lib/env.migration";
import { logger, toSafeErrorMetadata } from "../lib/logger";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type QuarantineMfaOutcome =
  | "quarantined"
  | "already_blocked"
  | "in_flight_active"
  | "not_found"
  | "already_terminal";

export interface QuarantineMfaOperationResult {
  userId: string;
  operationId: string;
  outcome: QuarantineMfaOutcome;
  previousStatus: string | null;
  auditLogId: bigint | null;
}

export interface ResolveBlockedMfaOperationResult {
  userId: string;
  operationId: string;
  resolved: boolean;
  previousStatus: string | null;
  auditLogId: bigint | null;
}

function validateAdminCliInputs(params: {
  userId: string;
  operationId: string;
  reason: string;
}): string {
  if (!UUID_REGEX.test(params.userId)) {
    throw new Error("El identificador de usuario debe ser un UUID válido.");
  }
  if (!UUID_REGEX.test(params.operationId)) {
    throw new Error("El identificador de operación debe ser un UUID válido.");
  }
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5 || cleanReason.length > 80) {
    throw new Error("El motivo debe tener entre 5 y 80 caracteres.");
  }
  return cleanReason;
}

/**
 * Paso 1 (HIGH-02): coloca en cuarentena administrativa (`blocked_inconsistent`,
 * preservando exclusión y rotando `attempt_token`) una operación abandonada,
 * de sesión perdida, incierta o con deadline in-flight vencido.
 */
export async function quarantineMfaOperation(params: {
  userId: string;
  operationId: string;
  reason: string;
  migrationDbUrl: string;
}): Promise<QuarantineMfaOperationResult> {
  const cleanReason = validateAdminCliInputs(params);

  const migratorSql = postgres(params.migrationDbUrl, {
    prepare: false,
    max: 1,
  });

  try {
    const [row] = await migratorSql<
      {
        outcome: QuarantineMfaOutcome;
        previous_status: string | null;
        audit_log_id: string | number | bigint | null;
      }[]
    >`
      SELECT outcome, previous_status, audit_log_id
      FROM private.quarantine_mfa_operation(
        ${params.userId}::uuid,
        ${params.operationId}::uuid,
        ${cleanReason}::text
      )
    `;

    return {
      userId: params.userId,
      operationId: params.operationId,
      outcome: row?.outcome ?? "not_found",
      previousStatus: row?.previous_status ?? null,
      auditLogId:
        row?.audit_log_id !== null && row?.audit_log_id !== undefined
          ? BigInt(row.audit_log_id)
          : null,
    };
  } finally {
    await migratorSql.end({ timeout: 5 });
  }
}

/**
 * Paso 2 (HIGH-02): libera definitivamente una operación que YA se encuentra en
 * estado seguro `blocked_inconsistent`, únicamente después de verificar y regularizar
 * el estado real de factores y sesiones en Supabase Auth.
 */
export async function resolveBlockedMfaOperation(params: {
  userId: string;
  operationId: string;
  reason: string;
  migrationDbUrl: string;
}): Promise<ResolveBlockedMfaOperationResult> {
  const cleanReason = validateAdminCliInputs(params);

  const migratorSql = postgres(params.migrationDbUrl, {
    prepare: false,
    max: 1,
  });

  try {
    const [row] = await migratorSql<
      {
        resolved: boolean;
        previous_status: string | null;
        audit_log_id: string | number | bigint | null;
      }[]
    >`
      SELECT resolved, previous_status, audit_log_id
      FROM private.resolve_blocked_mfa_operation(
        ${params.userId}::uuid,
        ${params.operationId}::uuid,
        ${cleanReason}::text
      )
    `;

    return {
      userId: params.userId,
      operationId: params.operationId,
      resolved: Boolean(row?.resolved),
      previousStatus: row?.previous_status ?? null,
      auditLogId:
        row?.audit_log_id !== null && row?.audit_log_id !== undefined
          ? BigInt(row.audit_log_id)
          : null,
    };
  } finally {
    await migratorSql.end({ timeout: 5 });
  }
}

export function parseAdminMfaCliArgs(argv: readonly string[]): {
  action: "quarantine" | "resolve";
  userId: string;
  operationId: string;
  reason: string;
} {
  let action = "";
  let userId = "";
  let operationId = "";
  let reason = "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--action") {
      action = argv[i + 1] ?? "";
      i += 1;
    } else if (arg?.startsWith("--action=")) {
      action = arg.slice("--action=".length);
    } else if (arg === "--user-id") {
      userId = argv[i + 1] ?? "";
      i += 1;
    } else if (arg?.startsWith("--user-id=")) {
      userId = arg.slice("--user-id=".length);
    } else if (arg === "--operation-id") {
      operationId = argv[i + 1] ?? "";
      i += 1;
    } else if (arg?.startsWith("--operation-id=")) {
      operationId = arg.slice("--operation-id=".length);
    } else if (arg === "--reason") {
      reason = argv[i + 1] ?? "";
      i += 1;
    } else if (arg?.startsWith("--reason=")) {
      reason = arg.slice("--reason=".length);
    }
  }

  if (
    (action !== "quarantine" && action !== "resolve") ||
    !userId ||
    !operationId ||
    !reason
  ) {
    throw new Error(
      "Uso: tsx src/db/resolve-mfa-operation.ts --action <quarantine|resolve> --user-id <uuid> --operation-id <uuid> --reason '<motivo>'",
    );
  }

  return { action, userId, operationId, reason };
}

async function runCli(): Promise<void> {
  const args = parseAdminMfaCliArgs(process.argv.slice(2));
  const migrationEnv = parseMigrationEnv(process.env);

  if (args.action === "quarantine") {
    const res = await quarantineMfaOperation({
      userId: args.userId,
      operationId: args.operationId,
      reason: args.reason,
      migrationDbUrl: migrationEnv.DATABASE_MIGRATION_URL,
    });

    if (res.outcome !== "quarantined") {
      console.error(
        `Cuarentena no aplicada: outcome=${res.outcome} previous_status=${res.previousStatus ?? "none"} operation_id=${res.operationId}`,
      );
      process.exitCode = 1;
      return;
    }

    console.log(
      `Operación MFA puesta en cuarentena (blocked_inconsistent): operation_id=${res.operationId} previous_status=${res.previousStatus} audit_log_id=${res.auditLogId?.toString() ?? "n/a"}`,
    );
    return;
  }

  const res = await resolveBlockedMfaOperation({
    userId: args.userId,
    operationId: args.operationId,
    reason: args.reason,
    migrationDbUrl: migrationEnv.DATABASE_MIGRATION_URL,
  });

  if (!res.resolved) {
    const hint =
      res.previousStatus && res.previousStatus !== "blocked_inconsistent"
        ? ` Estado actual='${res.previousStatus}'. Ejecutá primero --action quarantine (una vez vencida cualquier ventana in-flight) y regularizá Supabase Auth antes de resolver.`
        : "";
    console.error(
      `No se pudo resolver definitivamente operation_id=${res.operationId}.${hint}`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    `Operación MFA resuelta administrativamente: operation_id=${res.operationId} previous_status=${res.previousStatus} audit_log_id=${res.auditLogId?.toString() ?? "n/a"}`,
  );
}

const isDirectEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith("resolve-mfa-operation.ts");

if (isDirectEntry) {
  runCli().catch((err: unknown) => {
    logger.error("cli.resolve_mfa_operation_failed", toSafeErrorMetadata(err));
    console.error(
      err instanceof Error
        ? err.message
        : "Error inesperado al procesar la operación MFA administrativa.",
    );
    process.exitCode = 1;
  });
}
