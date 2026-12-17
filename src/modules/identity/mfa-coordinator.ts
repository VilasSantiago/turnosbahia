import "server-only";
import type { Factor } from "@supabase/supabase-js";
import type { RuntimeDb } from "@/db";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import {
  inspectTotpFactors,
  MAX_VERIFIED_ADMIN_TOTP_FACTORS,
  toSafeSvgDataUri,
  type SafeTotpFactorSummary,
} from "@/modules/identity/mfa";
import {
  beginMfaEnrollOperation,
  claimMfaOperationStep,
  finalizeMfaOperationStep,
  getActiveMfaOperation,
  type ActiveMfaOperation,
  type MfaOperationKind,
  type MfaOperationStatus,
} from "@/modules/identity/mfa-operations.repo";
import type { DiscardUnverifiedFactorResult } from "@/modules/identity/supabase-server";

/** Presupuesto máximo de espera cliente para mutaciones HTTP a GoTrue (10 s). */
export const MFA_PROVIDER_HTTP_TIMEOUT_MS = 10_000;

/** Plazo de exclusión en BD para fases in-flight (> 4x el timeout cliente). */
export const MFA_IN_FLIGHT_DEADLINE_SECONDS = 45;

/** Ventana humana para escanear y confirmar un QR antes de requerir reconciliación/descarte. */
export const MFA_AWAITING_VERIFICATION_SECONDS = 900;

export interface MfaCoordinatorSupabaseClient {
  auth: {
    getClaims: () => Promise<{
      data: {
        claims?: {
          sub?: string;
          session_id?: string;
          aal?: string;
        };
      } | null;
      error: unknown;
    }>;
    mfa: {
      listFactors: () => Promise<{
        data: { all?: Factor[]; totp?: Factor[] } | null;
        error: unknown;
      }>;
      enroll: (params: {
        factorType: "totp";
        issuer: string;
        friendlyName: string;
      }) => Promise<{
        data: {
          id: string;
          type: string;
          totp: {
            qr_code: string;
            secret: string;
            uri: string;
          };
        } | null;
        error: unknown;
      }>;
      challengeAndVerify: (params: {
        factorId: string;
        code: string;
      }) => Promise<{
        data: unknown;
        error: unknown;
      }>;
    };
  };
}

export interface MfaCoordinatorAuditInput {
  actorUserId: string;
  actorAal: "aal1" | "aal2";
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface MfaCoordinatorDeps {
  db: RuntimeDb;
  supabase: MfaCoordinatorSupabaseClient;
  recordAudit: (input: MfaCoordinatorAuditInput) => Promise<void>;
  verifyCurrentPassword: (email: string, password: string) => Promise<boolean>;
  discardViaAal1: (params: {
    expectedUserId: string;
    email: string;
    currentPassword: string;
    factorId: string;
  }) => Promise<DiscardUnverifiedFactorResult>;
  providerTimeoutMs?: number;
  inFlightSeconds?: number;
  awaitingSeconds?: number;
}

export interface MfaCoordinatorActor {
  readonly userId: string;
  readonly sessionId: string;
  readonly email: string;
  readonly aal: "aal1" | "aal2";
}

export interface TrackedPendingOperationSummary {
  readonly operationId: string;
  readonly factorId: string | null;
  readonly status: MfaOperationStatus;
  readonly friendlyName?: string;
  readonly createdAt?: string;
  readonly isSameSession: boolean;
  readonly canExplicitDiscard: boolean;
  readonly canReconcile: boolean;
  readonly reconcileAttempts: number;
}

export type CoordinatedStartEnrollmentResult =
  | {
      readonly status: "enrolled";
      readonly message: string;
      readonly enrollment: {
        readonly operationId: string;
        readonly factorId: string;
        readonly qrCode: string;
        readonly secret: string;
        readonly friendlyName: string;
      };
    }
  | {
      readonly status: "error";
      readonly code:
        | "INVALID_PASSWORD"
        | "MFA_STATE_UNKNOWN"
        | "MFA_STATE_INCONSISTENT"
        | "EXTERNAL_ORPHAN_FACTOR"
        | "CARDINALITY_MISMATCH"
        | "SESSION_MISMATCH"
        | "CONFLICT_OPERATION_IN_PROGRESS"
        | "PENDING_CONFIRMATION_REQUIRED"
        | "FACTOR_ALREADY_VERIFIED"
        | "REMOTE_UNCERTAIN"
        | "STALE_ATTEMPT_FENCED"
        | "ENROLL_FAILED";
      readonly message: string;
      readonly fieldErrors?: Record<string, string>;
      readonly pendingOperation?: TrackedPendingOperationSummary;
    };

export type CoordinatedVerifyEnrollmentResult =
  | {
      readonly status: "success";
      readonly message: string;
      readonly operationId: string;
      readonly factorId: string;
    }
  | {
      readonly status: "error";
      readonly code:
        | "MFA_STATE_UNKNOWN"
        | "MFA_STATE_INCONSISTENT"
        | "SESSION_MISMATCH"
        | "CONFLICT_OPERATION_IN_PROGRESS"
        | "OPERATION_NOT_FOUND"
        | "FACTOR_MISMATCH"
        | "QR_EXPIRED"
        | "INVALID_CODE"
        | "REMOTE_UNCERTAIN"
        | "POSTCHECK_FAILED"
        | "STALE_ATTEMPT_FENCED";
      readonly message: string;
      readonly fieldErrors?: Record<string, string>;
    };

export type CoordinatedReconcileResult = {
  readonly status: "success" | "error";
  readonly code:
    | "RECONCILED_COMPLETED"
    | "RECONCILED_DISCARDED"
    | "RECONCILED_AWAITING_DISCARD"
    | "RECONCILE_INCONCLUSIVE"
    | "MFA_STATE_INCONSISTENT"
    | "MFA_STATE_UNKNOWN"
    | "SESSION_MISMATCH"
    | "CONFLICT_OPERATION_IN_PROGRESS"
    | "NO_ACTIVE_OPERATION"
    | "STALE_ATTEMPT_FENCED";
  readonly message: string;
  readonly finalStatus?: MfaOperationStatus | null;
};

export class MfaProviderTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Tiempo de espera excedido (${timeoutMs} ms) al comunicarse con el proveedor MFA.`);
    this.name = "MfaProviderTimeoutError";
  }
}

/**
 * Comparación exacta de conjuntos de identificadores de factores (HIGH-03).
 * No se limita a comparar longitudes: detecta sustituciones, agregados o eliminaciones.
 */
export function haveSameFactorIdSet(
  actualIds: readonly string[],
  expectedIds: readonly string[],
): boolean {
  if (actualIds.length !== expectedIds.length) {
    return false;
  }
  const actualSet = new Set(actualIds);
  if (actualSet.size !== actualIds.length) {
    return false;
  }
  for (const id of expectedIds) {
    if (!actualSet.has(id)) {
      return false;
    }
  }
  return true;
}

/**
 * Clasifica un error devuelto por GoTrue diferenciando rechazos definitivos 4xx
 * (que no mutaron estado remoto) de errores de red, timeout o 5xx de resultado
 * incierto (HIGH-01: jamás asumir que un timeout canceló el procesamiento remoto).
 */
export function classifyProviderError(
  error: unknown,
): "definitive_client" | "uncertain_remote" {
  if (!error) {
    return "uncertain_remote";
  }
  if (error instanceof MfaProviderTimeoutError) {
    return "uncertain_remote";
  }
  if (error instanceof Error) {
    const lowerName = error.name.toLowerCase();
    if (
      lowerName.includes("abort") ||
      lowerName.includes("timeout") ||
      lowerName.includes("retryable")
    ) {
      return "uncertain_remote";
    }
  }

  const record = error as { status?: unknown; code?: unknown; name?: unknown };
  const name = typeof record.name === "string" ? record.name.toLowerCase() : "";
  if (
    name.includes("retryable") ||
    name.includes("timeout") ||
    name.includes("abort")
  ) {
    return "uncertain_remote";
  }

  const status = typeof record.status === "number" ? record.status : null;
  if (status === null || status >= 500 || status === 408 || status === 429) {
    return "uncertain_remote";
  }
  if (status >= 400 && status < 500) {
    return "definitive_client";
  }
  return "uncertain_remote";
}

async function withProviderTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new MfaProviderTimeoutError(timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function validateVerifiedCardinalityMessage(
  mode: "initial" | "backup",
  verifiedCount: number,
): string | null {
  if (mode === "initial") {
    if (verifiedCount !== 0) {
      return "Tu cuenta ya tiene un autenticador TOTP activo. Verificá tu código para ingresar al panel.";
    }
    return null;
  }
  if (verifiedCount === 0) {
    return "Tu cuenta no tiene un autenticador principal activo. Completá primero el enrolamiento inicial.";
  }
  if (verifiedCount >= MAX_VERIFIED_ADMIN_TOTP_FACTORS || verifiedCount !== 1) {
    return "Ya alcanzaste el máximo de 2 autenticadores TOTP activos (principal y respaldo). Para rotar o revocar un factor, seguí el procedimiento administrativo documentado.";
  }
  return null;
}

export function buildTrackedPendingOperationSummary(
  op: ActiveMfaOperation,
  currentSessionId: string | null,
  unverifiedFactors: readonly SafeTotpFactorSummary[],
  nowMs = Date.now(),
): TrackedPendingOperationSummary {
  const isSameSession =
    currentSessionId !== null && op.sessionId === currentSessionId;
  const matchingFactor = op.factorId
    ? unverifiedFactors.find((f) => f.id === op.factorId)
    : undefined;
  const isInFlightExpired =
    op.inFlightExpiresAt !== null && op.inFlightExpiresAt.getTime() <= nowMs;
  const isAwaitingExpired =
    op.awaitingExpiresAt !== null && op.awaitingExpiresAt.getTime() <= nowMs;

  const canExplicitDiscard =
    isSameSession &&
    op.status === "awaiting_verification" &&
    op.factorId !== null;

  const canReconcile =
    isSameSession &&
    (op.status === "uncertain_remote" ||
      ((op.status === "starting_enroll" ||
        op.status === "verifying" ||
        op.status === "discarding" ||
        op.status === "reconciling") &&
        isInFlightExpired) ||
      (op.status === "awaiting_verification" && isAwaitingExpired));

  return {
    operationId: op.operationId,
    factorId: op.factorId,
    status: op.status,
    friendlyName: matchingFactor?.friendlyName,
    createdAt: matchingFactor?.createdAt ?? op.createdAt.toISOString(),
    isSameSession,
    canExplicitDiscard,
    canReconcile,
    reconcileAttempts: op.reconcileAttempts,
  };
}

/**
 * Inicia un enrolamiento TOTP coordinado (`initial` o `backup`) mediante
 * `private.mfa_operations` (ADR-017, HIGH-01..03, MEDIUM-01..02).
 *
 * Garantías:
 * - Cero llamadas HTTP dentro de transacciones SQL.
 * - Exclusión atómica por `user_id` (impide múltiples `enroll` paralelos y `verify` vs `discard`).
 * - Vinculación estricta a `session_id` verificado en servidor (`HIGH-02`).
 * - Cero adopción automática de factores huérfanos creados externamente (`HIGH-03`).
 * - Bloqueo persistente ante `blocked_inconsistent` o resultados remotos inciertos (`HIGH-01`, `MEDIUM-01`).
 */
export async function startCoordinatedTotpEnrollment(
  deps: MfaCoordinatorDeps,
  params: {
    mode: "initial" | "backup";
    actor: MfaCoordinatorActor;
    currentPassword: string;
    friendlyName: string;
    discardPendingFactorId?: string;
    discardPendingOperationId?: string;
  },
): Promise<CoordinatedStartEnrollmentResult> {
  const kind: MfaOperationKind =
    params.mode === "initial" ? "initial_enroll" : "backup_enroll";
  const auditPrefix =
    params.mode === "initial" ? "mfa.enroll_initial" : "mfa.enroll_backup";
  const auditAal = params.mode === "initial" ? params.actor.aal : "aal2";
  const timeoutMs = deps.providerTimeoutMs ?? MFA_PROVIDER_HTTP_TIMEOUT_MS;
  const inFlightSeconds = deps.inFlightSeconds ?? MFA_IN_FLIGHT_DEADLINE_SECONDS;
  const awaitingSeconds =
    deps.awaitingSeconds ?? MFA_AWAITING_VERIFICATION_SECONDS;

  // 1. Inspeccionar si ya existe una operación activa o bloqueo persistente en PostgreSQL
  const activeOp = await getActiveMfaOperation(deps.db, params.actor.userId);
  let passwordAlreadyVerified = false;

  if (activeOp) {
    if (activeOp.status === "blocked_inconsistent") {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.blocked_inconsistent_denied",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { errorCode: activeOp.lastErrorCode ?? "INCONSISTENT_STATE" },
      });
      return {
        status: "error",
        code: "MFA_STATE_INCONSISTENT",
        message:
          "Existe una inconsistencia MFA bloqueada pendiente de resolución administrativa fuera de banda. No se permiten nuevas operaciones hasta regularizarla.",
      };
    }

    // HIGH-02: ninguna otra sesión puede continuar ni descartar la operación de otra sesión
    if (activeOp.sessionId !== params.actor.sessionId) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.session_mismatch",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { status: activeOp.status },
      });
      return {
        status: "error",
        code: "SESSION_MISMATCH",
        message:
          "Hay una configuración MFA abierta en otra sesión. Completala desde esa sesión o aplicá el procedimiento administrativo de recuperación documentado.",
      };
    }

    const preForActive = await inspectTotpFactors(deps.supabase);
    if (!preForActive.ok) {
      return {
        status: "error",
        code: "MFA_STATE_UNKNOWN",
        message:
          "No pudimos verificar el estado actual de tus autenticadores en este momento. Intentá nuevamente.",
      };
    }

    const pendingSummary = buildTrackedPendingOperationSummary(
      activeOp,
      params.actor.sessionId,
      preForActive.unverified,
    );

    if (activeOp.status === "uncertain_remote") {
      return {
        status: "error",
        code: "REMOTE_UNCERTAIN",
        message:
          "La operación MFA anterior terminó con resultado incierto en el proveedor. Ejecutá primero la reconciliación de estado antes de iniciar un nuevo enrolamiento.",
        pendingOperation: pendingSummary,
      };
    }

    if (activeOp.status !== "awaiting_verification") {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.conflict",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { existingStatus: activeOp.status },
      });
      return {
        status: "error",
        code: "CONFLICT_OPERATION_IN_PROGRESS",
        message: pendingSummary.canReconcile
          ? "La operación MFA anterior superó su tiempo de espera sin confirmación. Ejecutá la reconciliación de estado para verificarla."
          : "Ya existe una operación MFA en curso para tu cuenta. Esperá a que finalice antes de intentar nuevamente.",
        pendingOperation: pendingSummary,
      };
    }

    // HIGH-03: exigir conjuntamente discardPendingOperationId y discardPendingFactorId exactos
    // además de coincidencia del tipo de operación (`initial_enroll` vs `backup_enroll`).
    if (
      !params.discardPendingFactorId ||
      !params.discardPendingOperationId ||
      !activeOp.factorId ||
      activeOp.operationKind !== kind ||
      params.discardPendingFactorId !== activeOp.factorId ||
      params.discardPendingOperationId !== activeOp.operationId
    ) {
      return {
        status: "error",
        code: "PENDING_CONFIRMATION_REQUIRED",
        message:
          "Ya existe un código QR pendiente de confirmación. Completalo o marcá la opción para descartarlo explícitamente enviando la operación y el factor exactos antes de generar uno nuevo.",
        pendingOperation: pendingSummary,
      };
    }

    // C2: reclamar atómicamente `awaiting_verification -> discarding` en PostgreSQL
    // (excluye de raíz cualquier `verify` concurrente antes de llamar a GoTrue — HIGH-01).
    const discardClaim = await claimMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: activeOp.operationId,
      action: "discard",
      expectedFactorId: activeOp.factorId,
      inFlightSeconds,
    });

    if (discardClaim.outcome !== "acquired" || !discardClaim.attemptToken) {
      if (discardClaim.outcome === "blocked_inconsistent") {
        return {
          status: "error",
          code: "MFA_STATE_INCONSISTENT",
          message:
            "La operación MFA quedó bloqueada por inconsistencia y requiere resolución administrativa.",
        };
      }
      if (discardClaim.outcome === "session_mismatch") {
        return {
          status: "error",
          code: "SESSION_MISMATCH",
          message:
            "La operación MFA pertenece a otra sesión y no puede descartarse desde esta sesión.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.conflict",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { outcome: discardClaim.outcome, action: "discard" },
      });
      return {
        status: "error",
        code: "CONFLICT_OPERATION_IN_PROGRESS",
        message:
          "El código QR pendiente está siendo procesado o cambió de estado. Actualizá la página para continuar.",
      };
    }

    // HIGH-03: verificación obligatoria POST-CLAIM y PRE-UNENROLL de las 5 invariantes:
    // (1) tipo de operación, (2) identificadores exactos, (3) usuario y sesión vivos,
    // (4) baseline de factores verificados y (5) único factor pendiente esperado.
    const expectedVerifiedForMode = params.mode === "initial" ? 0 : 1;
    if (
      discardClaim.operationKind !== kind ||
      discardClaim.factorId !== params.discardPendingFactorId ||
      discardClaim.expectedVerifiedCount !== expectedVerifiedForMode
    ) {
      await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: activeOp.operationId,
        attemptToken: discardClaim.attemptToken,
        nextStatus: "blocked_inconsistent",
        factorId: activeOp.factorId,
        errorCode: "DISCARD_PRECHECK_OPERATION_MISMATCH",
      });
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.state.inconsistent_detected",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { reason: "DISCARD_PRECHECK_OPERATION_MISMATCH" },
      });
      return {
        status: "error",
        code: "MFA_STATE_INCONSISTENT",
        message:
          "Los datos de la operación pendiente no coinciden con la operación registrada. Por seguridad, se impidió la eliminación y la cuenta quedó bloqueada hasta revisión administrativa.",
      };
    }

    const [preDiscardClaims, preDiscardFactors] = await Promise.all([
      deps.supabase.auth.getClaims(),
      inspectTotpFactors(deps.supabase),
    ]);

    if (
      preDiscardClaims.error ||
      !preDiscardClaims.data?.claims ||
      !preDiscardFactors.ok
    ) {
      await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: activeOp.operationId,
        attemptToken: discardClaim.attemptToken,
        nextStatus: "awaiting_verification",
        factorId: activeOp.factorId,
        errorCode: "DISCARD_PRECHECK_PROVIDER_UNAVAILABLE",
      });
      return {
        status: "error",
        code: "MFA_STATE_UNKNOWN",
        message:
          "No pudimos verificar tu sesión ni tus factores antes del descarte. Intentá nuevamente.",
      };
    }

    if (
      preDiscardClaims.data.claims.sub !== params.actor.userId ||
      preDiscardClaims.data.claims.session_id !== params.actor.sessionId
    ) {
      await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: activeOp.operationId,
        attemptToken: discardClaim.attemptToken,
        nextStatus: "awaiting_verification",
        factorId: activeOp.factorId,
        errorCode: "DISCARD_PRECHECK_SESSION_MISMATCH",
      });
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.session_mismatch",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { action: "discard_precheck" },
      });
      return {
        status: "error",
        code: "SESSION_MISMATCH",
        message:
          "La sesión activa no coincide con la sesión propietaria de la operación pendiente. Por seguridad se impidió el descarte.",
      };
    }

    const preDiscardVerifiedIds = preDiscardFactors.verified.map((f) => f.id);
    const preDiscardUnverifiedIds = preDiscardFactors.unverified.map((f) => f.id);
    if (
      !haveSameFactorIdSet(
        preDiscardVerifiedIds,
        discardClaim.baselineVerifiedIds,
      ) ||
      preDiscardFactors.verified.length !== discardClaim.expectedVerifiedCount ||
      !haveSameFactorIdSet(preDiscardUnverifiedIds, [activeOp.factorId])
    ) {
      await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: activeOp.operationId,
        attemptToken: discardClaim.attemptToken,
        nextStatus: "blocked_inconsistent",
        factorId: activeOp.factorId,
        errorCode: "DISCARD_PRECHECK_STATE_MISMATCH",
      });
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.state.inconsistent_detected",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { reason: "DISCARD_PRECHECK_STATE_MISMATCH" },
      });
      return {
        status: "error",
        code: "MFA_STATE_INCONSISTENT",
        message:
          "Detectamos una discrepancia en los factores MFA antes de ejecutar el descarte. Por seguridad, se impidió la eliminación y se requiere revisión administrativa.",
      };
    }

    // Llamada HTTP externa de descarte AAL1 (FUERA de cualquier transacción SQL)
    let discardRes: DiscardUnverifiedFactorResult;
    try {
      discardRes = await withProviderTimeout(
        deps.discardViaAal1({
          expectedUserId: params.actor.userId,
          email: params.actor.email,
          currentPassword: params.currentPassword,
          factorId: activeOp.factorId,
        }),
        timeoutMs,
      );
    } catch (err) {
      logger.warn("mfa.discard_remote_uncertain", toSafeErrorMetadata(err));
      const finUncertain = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: activeOp.operationId,
        attemptToken: discardClaim.attemptToken,
        nextStatus: "uncertain_remote",
        factorId: activeOp.factorId,
        errorCode: "DISCARD_REMOTE_TIMEOUT",
      });
      if (!finUncertain.applied) {
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.stale_attempt_fenced",
          targetType: "mfa_operation",
          targetId: activeOp.operationId,
        });
      } else {
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.uncertain_remote",
          targetType: "mfa_operation",
          targetId: activeOp.operationId,
          metadata: { phase: "discarding" },
        });
      }
      return {
        status: "error",
        code: "REMOTE_UNCERTAIN",
        message:
          "No pudimos confirmar si el código QR pendiente se descartó debido a un tiempo de espera con el proveedor. Reconciliá el estado antes de reintentar.",
      };
    }

    if (!discardRes.ok) {
      if (discardRes.reason === "INVALID_PASSWORD") {
        await finalizeMfaOperationStep(deps.db, {
          userId: params.actor.userId,
          sessionId: params.actor.sessionId,
          operationId: activeOp.operationId,
          attemptToken: discardClaim.attemptToken,
          nextStatus: "awaiting_verification",
          factorId: activeOp.factorId,
          errorCode: "INVALID_PASSWORD",
        });
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: `${auditPrefix}.reauth_failed`,
          targetType: "mfa_factor",
          targetId: params.actor.userId,
        });
        return {
          status: "error",
          code: "INVALID_PASSWORD",
          message: "La contraseña actual no es correcta.",
          fieldErrors: {
            currentPassword: "La contraseña actual no es correcta.",
          },
          pendingOperation: pendingSummary,
        };
      }

      if (discardRes.reason === "FACTOR_ALREADY_VERIFIED") {
        const postVerifiedCheck = await inspectTotpFactors(deps.supabase);
        const expectedVerifiedWithFactor = [
          ...discardClaim.baselineVerifiedIds,
          activeOp.factorId,
        ];
        if (
          postVerifiedCheck.ok &&
          haveSameFactorIdSet(
            postVerifiedCheck.verified.map((f) => f.id),
            expectedVerifiedWithFactor,
          ) &&
          postVerifiedCheck.unverified.length === 0 &&
          postVerifiedCheck.verified.length <= MAX_VERIFIED_ADMIN_TOTP_FACTORS
        ) {
          const finAlreadyVerified = await finalizeMfaOperationStep(deps.db, {
            userId: params.actor.userId,
            sessionId: params.actor.sessionId,
            operationId: activeOp.operationId,
            attemptToken: discardClaim.attemptToken,
            nextStatus: "completed",
            factorId: activeOp.factorId,
          });
          if (!finAlreadyVerified.applied) {
            await deps.recordAudit({
              actorUserId: params.actor.userId,
              actorAal: auditAal,
              action: "mfa.op.stale_attempt_fenced",
              targetType: "mfa_operation",
              targetId: activeOp.operationId,
            });
            return {
              status: "error",
              code: "STALE_ATTEMPT_FENCED",
              message:
                "La operación cambió de estado durante el procesamiento. Actualizá la página.",
            };
          }
          await deps.recordAudit({
            actorUserId: params.actor.userId,
            actorAal: auditAal,
            action: "mfa.discard_pending.blocked_verified",
            targetType: "mfa_factor",
            targetId: activeOp.factorId,
          });
          return {
            status: "error",
            code: "FACTOR_ALREADY_VERIFIED",
            message:
              "Ese autenticador ya fue confirmado. Actualizá la página para continuar.",
          };
        }

        await finalizeMfaOperationStep(deps.db, {
          userId: params.actor.userId,
          sessionId: params.actor.sessionId,
          operationId: activeOp.operationId,
          attemptToken: discardClaim.attemptToken,
          nextStatus: "blocked_inconsistent",
          factorId: activeOp.factorId,
          errorCode: "POSTCHECK_INSUFFICIENT_AAL_MISMATCH",
        });
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.state.inconsistent_detected",
          targetType: "mfa_operation",
          targetId: activeOp.operationId,
          metadata: { reason: "POSTCHECK_INSUFFICIENT_AAL_MISMATCH" },
        });
        return {
          status: "error",
          code: "MFA_STATE_INCONSISTENT",
          message:
            "Detectamos una inconsistencia al validar el estado del factor MFA. El acceso queda bloqueado hasta resolución administrativa.",
        };
      }

      // Error remoto incierto o fallo no concluyente en descarte -> exclusión persistente `uncertain_remote`
      const isDefinitiveNonMutating =
        discardRes.reason === "EPHEMERAL_SESSION_INVALID";
      await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: activeOp.operationId,
        attemptToken: discardClaim.attemptToken,
        nextStatus: isDefinitiveNonMutating
          ? "awaiting_verification"
          : "uncertain_remote",
        factorId: activeOp.factorId,
        errorCode: isDefinitiveNonMutating
          ? "EPHEMERAL_SESSION_INVALID"
          : "DISCARD_REMOTE_UNCERTAIN",
      });
      return {
        status: "error",
        code: isDefinitiveNonMutating ? "ENROLL_FAILED" : "REMOTE_UNCERTAIN",
        message: isDefinitiveNonMutating
          ? "No pudimos validar la sesión efímera de descarte. Intentá nuevamente."
          : "No pudimos confirmar el resultado del descarte en el proveedor. Ejecutá la reconciliación antes de reintentar.",
      };
    }

    // Descarte reportó éxito: post-check obligatorio contra GoTrue comparando IDs exactos (HIGH-03)
    const postDiscardCheck = await inspectTotpFactors(deps.supabase);
    const postDiscardVerifiedIds = postDiscardCheck.ok
      ? postDiscardCheck.verified.map((f) => f.id)
      : [];
    const postDiscardAllIds = postDiscardCheck.ok
      ? [
          ...postDiscardCheck.verified.map((f) => f.id),
          ...postDiscardCheck.unverified.map((f) => f.id),
        ]
      : [];

    if (
      !postDiscardCheck.ok ||
      !haveSameFactorIdSet(
        postDiscardVerifiedIds,
        discardClaim.baselineVerifiedIds,
      ) ||
      postDiscardCheck.unverified.length !== 0 ||
      postDiscardAllIds.includes(activeOp.factorId)
    ) {
      await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: activeOp.operationId,
        attemptToken: discardClaim.attemptToken,
        nextStatus: "blocked_inconsistent",
        factorId: activeOp.factorId,
        errorCode: "POSTCHECK_FAILED_AFTER_DISCARD",
      });
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.state.inconsistent_detected",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
        metadata: { reason: "POSTCHECK_FAILED_AFTER_DISCARD" },
      });
      return {
        status: "error",
        code: "MFA_STATE_INCONSISTENT",
        message:
          "El estado de tus autenticadores tras el descarte no coincide con lo esperado. La cuenta quedó bloqueada hasta verificación administrativa.",
      };
    }

    const finDiscarded = await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: activeOp.operationId,
      attemptToken: discardClaim.attemptToken,
      nextStatus: "discarded",
      factorId: activeOp.factorId,
    });

    if (!finDiscarded.applied) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.stale_attempt_fenced",
        targetType: "mfa_operation",
        targetId: activeOp.operationId,
      });
      return {
        status: "error",
        code: "STALE_ATTEMPT_FENCED",
        message:
          "La operación cambió de estado durante el procesamiento. Actualizá la página.",
      };
    }

    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.pending_factor.discarded",
      targetType: "mfa_factor",
      targetId: activeOp.factorId,
    });
    passwordAlreadyVerified = true;
  }

  // 2. Revalidación viva previa + detección de factores huérfanos externos (HIGH-03 / MEDIUM-01)
  const preCheck = await inspectTotpFactors(deps.supabase);
  if (!preCheck.ok) {
    return {
      status: "error",
      code: "MFA_STATE_UNKNOWN",
      message:
        "No pudimos verificar el estado actual de tus autenticadores en este momento. Intentá nuevamente.",
    };
  }

  if (preCheck.verified.length > MAX_VERIFIED_ADMIN_TOTP_FACTORS) {
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.state.inconsistent_detected",
      targetType: "mfa_factor",
      targetId: params.actor.userId,
      metadata: { verifiedCount: preCheck.verified.length },
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "Detectamos más autenticadores verificados de los permitidos en tu cuenta. El acceso administrativo requiere revisión fuera de banda.",
    };
  }

  const cardinalityErr = validateVerifiedCardinalityMessage(
    params.mode,
    preCheck.verified.length,
  );
  if (cardinalityErr) {
    return {
      status: "error",
      code: "CARDINALITY_MISMATCH",
      message: cardinalityErr,
    };
  }

  // HIGH-03: jamás adoptar ni descartar automáticamente factores unverified creados fuera de Turnos Bahía
  if (preCheck.unverified.length > 0) {
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.state.external_orphan_detected",
      targetType: "mfa_factor",
      targetId: params.actor.userId,
      metadata: { orphanCount: preCheck.unverified.length },
    });
    return {
      status: "error",
      code: "EXTERNAL_ORPHAN_FACTOR",
      message:
        "Detectamos un factor MFA pendiente creado fuera de Turnos Bahía que no coincide con ninguna operación registrada. Por seguridad, no se adopta ni elimina automáticamente; regularizalo por procedimiento administrativo.",
    };
  }

  // 3. Reautenticación con contraseña actual antes de adquirir operación en PostgreSQL
  if (!passwordAlreadyVerified) {
    const validPassword = await deps.verifyCurrentPassword(
      params.actor.email,
      params.currentPassword,
    );
    if (!validPassword) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: `${auditPrefix}.reauth_failed`,
        targetType: "mfa_factor",
        targetId: params.actor.userId,
      });
      return {
        status: "error",
        code: "INVALID_PASSWORD",
        message: "La contraseña actual no es correcta.",
        fieldErrors: {
          currentPassword: "La contraseña actual no es correcta.",
        },
      };
    }
  }

  // 4. Adquisición atómica en PostgreSQL (TX corta ~2 ms; excluye múltiples enroll() paralelos — HIGH-02)
  const baselineVerifiedIds = preCheck.verified.map((f) => f.id);
  const beginRes = await beginMfaEnrollOperation(deps.db, {
    userId: params.actor.userId,
    sessionId: params.actor.sessionId,
    kind,
    baselineVerifiedIds,
    baselineUnverifiedIds: [],
    inFlightSeconds,
  });

  if (beginRes.outcome !== "acquired") {
    if (beginRes.outcome === "blocked_inconsistent") {
      return {
        status: "error",
        code: "MFA_STATE_INCONSISTENT",
        message:
          "Existe una inconsistencia MFA bloqueada pendiente de resolución administrativa.",
      };
    }
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.op.conflict",
      targetType: "mfa_operation",
      targetId: beginRes.operationId,
      metadata: { existingStatus: beginRes.existingStatus },
    });
    return {
      status: "error",
      code: "CONFLICT_OPERATION_IN_PROGRESS",
      message:
        "Ya hay una operación de configuración MFA en curso para esta cuenta. Esperá a que finalice o actualizá la página.",
    };
  }

  // 5. Revalidación viva con exclusión ya adquirida (antes del HTTP `mfa.enroll()`)
  const postLockPreCheck = await inspectTotpFactors(deps.supabase);
  if (!postLockPreCheck.ok) {
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: beginRes.operationId,
      attemptToken: beginRes.attemptToken,
      nextStatus: "failed",
      errorCode: "PRELOCK_PROVIDER_UNAVAILABLE",
    });
    return {
      status: "error",
      code: "MFA_STATE_UNKNOWN",
      message:
        "No pudimos revalidar tus autenticadores antes de generar el código QR. Intentá nuevamente.",
    };
  }
  if (
    !haveSameFactorIdSet(
      postLockPreCheck.verified.map((f) => f.id),
      baselineVerifiedIds,
    ) ||
    postLockPreCheck.unverified.length > 0
  ) {
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: beginRes.operationId,
      attemptToken: beginRes.attemptToken,
      nextStatus: "blocked_inconsistent",
      errorCode: "EXTERNAL_STATE_CHANGED_BEFORE_ENROLL",
    });
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.state.inconsistent_detected",
      targetType: "mfa_operation",
      targetId: beginRes.operationId,
      metadata: { reason: "EXTERNAL_STATE_CHANGED_BEFORE_ENROLL" },
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "El estado de tus factores MFA cambió externamente antes de generar el código QR. La cuenta quedó bloqueada hasta revisión administrativa.",
    };
  }

  // 6. Llamada HTTP externa a GoTrue `mfa.enroll()` (FUERA de toda transacción SQL)
  let enrollRes: Awaited<ReturnType<MfaCoordinatorSupabaseClient["auth"]["mfa"]["enroll"]>>;
  try {
    enrollRes = await withProviderTimeout(
      deps.supabase.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: params.friendlyName,
      }),
      timeoutMs,
    );
  } catch (err) {
    logger.warn(`${auditPrefix}_remote_uncertain`, toSafeErrorMetadata(err));
    const finUncertain = await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: beginRes.operationId,
      attemptToken: beginRes.attemptToken,
      nextStatus: "uncertain_remote",
      errorCode: "ENROLL_REMOTE_TIMEOUT",
    });
    if (!finUncertain.applied) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.stale_attempt_fenced",
        targetType: "mfa_operation",
        targetId: beginRes.operationId,
      });
    } else {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.uncertain_remote",
        targetType: "mfa_operation",
        targetId: beginRes.operationId,
        metadata: { phase: "starting_enroll" },
      });
    }
    return {
      status: "error",
      code: "REMOTE_UNCERTAIN",
      message:
        "La solicitud para generar el código QR venció sin confirmación del proveedor. Por seguridad, no reintentamos automáticamente; ejecutá la reconciliación de estado.",
    };
  }

  if (enrollRes.error || !enrollRes.data || enrollRes.data.type !== "totp") {
    logger.warn(`${auditPrefix}_failed`, toSafeErrorMetadata(enrollRes.error));
    const classification = classifyProviderError(enrollRes.error);
    const nextStatus =
      classification === "definitive_client" ? "failed" : "uncertain_remote";
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: beginRes.operationId,
      attemptToken: beginRes.attemptToken,
      nextStatus,
      errorCode:
        classification === "definitive_client"
          ? "PROVIDER_REJECTED_ENROLL"
          : "ENROLL_REMOTE_UNCERTAIN",
    });
    if (nextStatus === "uncertain_remote") {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.uncertain_remote",
        targetType: "mfa_operation",
        targetId: beginRes.operationId,
        metadata: { phase: "starting_enroll" },
      });
      return {
        status: "error",
        code: "REMOTE_UNCERTAIN",
        message:
          "No pudimos confirmar si el proveedor creó el autenticador debido a un error transitorio. Ejecutá la reconciliación de estado antes de reintentar.",
      };
    }
    return {
      status: "error",
      code: "ENROLL_FAILED",
      message:
        params.mode === "initial"
          ? "No pudimos iniciar el enrolamiento de dos pasos en este momento. Verificá tu estado e intentá nuevamente."
          : "No pudimos iniciar el registro del autenticador de respaldo en este momento.",
    };
  }

  const safeQrUri = toSafeSvgDataUri(enrollRes.data.totp.qr_code);
  if (!safeQrUri || !enrollRes.data.totp.secret) {
    logger.error(`${auditPrefix}_invalid_qr_payload`, {
      factorId: enrollRes.data.id,
    });
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: beginRes.operationId,
      attemptToken: beginRes.attemptToken,
      nextStatus: "blocked_inconsistent",
      factorId: enrollRes.data.id,
      errorCode: "INVALID_QR_PAYLOAD_AFTER_CREATE",
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "El proveedor devolvió un código QR inválido tras crear el factor. La operación quedó bloqueada hasta revisión administrativa.",
    };
  }

  // 7. Finalizar `starting_enroll -> awaiting_verification` validando fencing token (`attempt_token`)
  const finAwaiting = await finalizeMfaOperationStep(deps.db, {
    userId: params.actor.userId,
    sessionId: params.actor.sessionId,
    operationId: beginRes.operationId,
    attemptToken: beginRes.attemptToken,
    nextStatus: "awaiting_verification",
    factorId: enrollRes.data.id,
    awaitingSeconds,
  });

  if (!finAwaiting.applied) {
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.op.stale_attempt_fenced",
      targetType: "mfa_operation",
      targetId: beginRes.operationId,
    });
    return {
      status: "error",
      code: "STALE_ATTEMPT_FENCED",
      message:
        "Esta solicitud demoró demasiado y la operación ya fue reclamada por otro proceso. Actualizá la página para reconciliar el estado.",
    };
  }

  await deps.recordAudit({
    actorUserId: params.actor.userId,
    actorAal: auditAal,
    action: `${auditPrefix}.started`,
    targetType: "mfa_factor",
    targetId: enrollRes.data.id,
    metadata: {
      operationId: beginRes.operationId,
      friendlyName: params.friendlyName,
    },
  });

  return {
    status: "enrolled",
    message:
      params.mode === "initial"
        ? "Escaneá el código QR con tu aplicación autenticadora e ingresá el código de 6 dígitos para activar el acceso administrativo."
        : "Escaneá este código QR en tu segundo dispositivo independiente e ingresá el código de 6 dígitos para confirmar el respaldo.",
    enrollment: {
      operationId: beginRes.operationId,
      factorId: enrollRes.data.id,
      qrCode: safeQrUri,
      secret: enrollRes.data.totp.secret,
      friendlyName: params.friendlyName,
    },
  };
}

/**
 * Confirma un enrolamiento TOTP (`initial` o `backup`) validando `user_id`,
 * `session_id`, `operation_id`, `factor_id`, estado previo, post-check vivo de
 * IDs/estados en GoTrue y fencing token `attempt_token` (HIGH-01..03, MEDIUM-01).
 */
export async function verifyCoordinatedTotpEnrollment(
  deps: MfaCoordinatorDeps,
  params: {
    mode: "initial" | "backup";
    actor: MfaCoordinatorActor;
    operationId: string;
    factorId: string;
    code: string;
  },
): Promise<CoordinatedVerifyEnrollmentResult> {
  const expectedKind: MfaOperationKind =
    params.mode === "initial" ? "initial_enroll" : "backup_enroll";
  const auditPrefix =
    params.mode === "initial" ? "mfa.enroll_initial" : "mfa.enroll_backup";
  const auditAal = params.mode === "initial" ? params.actor.aal : "aal2";
  const timeoutMs = deps.providerTimeoutMs ?? MFA_PROVIDER_HTTP_TIMEOUT_MS;
  const inFlightSeconds = deps.inFlightSeconds ?? MFA_IN_FLIGHT_DEADLINE_SECONDS;

  // 1. Reclamo atómico `awaiting_verification -> verifying` en PostgreSQL (TX corta ~2 ms)
  const claim = await claimMfaOperationStep(deps.db, {
    userId: params.actor.userId,
    sessionId: params.actor.sessionId,
    operationId: params.operationId,
    action: "verify",
    expectedFactorId: params.factorId,
    inFlightSeconds,
  });

  if (claim.outcome !== "acquired" || !claim.attemptToken) {
    switch (claim.outcome) {
      case "blocked_inconsistent":
        return {
          status: "error",
          code: "MFA_STATE_INCONSISTENT",
          message:
            "Existe una inconsistencia MFA bloqueada pendiente de resolución administrativa.",
        };
      case "session_mismatch":
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.session_mismatch",
          targetType: "mfa_operation",
          targetId: params.operationId,
          metadata: { action: "verify" },
        });
        return {
          status: "error",
          code: "SESSION_MISMATCH",
          message:
            "Este código QR fue generado en otra sesión y no puede confirmarse desde la sesión actual.",
        };
      case "expired":
        return {
          status: "error",
          code: "QR_EXPIRED",
          message:
            "El código QR venció. Descartalo explícitamente desde la pantalla de configuración para generar uno nuevo.",
        };
      case "factor_mismatch":
        return {
          status: "error",
          code: "FACTOR_MISMATCH",
          message:
            "El factor enviado no coincide con la operación MFA activa.",
        };
      case "not_found":
      case "already_terminal":
        return {
          status: "error",
          code: "OPERATION_NOT_FOUND",
          message:
            "El código QR ya no está vigente o fue procesado. Actualizá la página.",
        };
      default:
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.conflict",
          targetType: "mfa_operation",
          targetId: params.operationId,
          metadata: { outcome: claim.outcome, action: "verify" },
        });
        return {
          status: "error",
          code: "CONFLICT_OPERATION_IN_PROGRESS",
          message:
            "Esta operación MFA ya se encuentra en procesamiento. Esperá un instante antes de reintentar.",
        };
    }
  }

  if (claim.operationKind !== expectedKind) {
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "blocked_inconsistent",
      factorId: params.factorId,
      errorCode: "OPERATION_KIND_MISMATCH",
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "El tipo de operación MFA no coincide con la operación registrada.",
    };
  }

  // 2. Pre-check vivo comparando IDs exactos y estado del factor esperado (HIGH-03 / MEDIUM-01)
  const preCheck = await inspectTotpFactors(deps.supabase);
  if (!preCheck.ok) {
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "awaiting_verification",
      factorId: params.factorId,
      errorCode: "PRECHECK_PROVIDER_UNAVAILABLE",
    });
    return {
      status: "error",
      code: "MFA_STATE_UNKNOWN",
      message:
        "No pudimos verificar tus autenticadores en este momento. Intentá nuevamente.",
    };
  }

  const preVerifiedIds = preCheck.verified.map((f) => f.id);
  const preUnverifiedIds = preCheck.unverified.map((f) => f.id);
  if (
    !haveSameFactorIdSet(preVerifiedIds, claim.baselineVerifiedIds) ||
    preCheck.verified.length !== claim.expectedVerifiedCount ||
    !haveSameFactorIdSet(preUnverifiedIds, [params.factorId])
  ) {
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "blocked_inconsistent",
      factorId: params.factorId,
      errorCode: "PRECHECK_EXTERNAL_MODIFICATION",
    });
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.state.inconsistent_detected",
      targetType: "mfa_operation",
      targetId: params.operationId,
      metadata: { reason: "PRECHECK_EXTERNAL_MODIFICATION" },
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "Detectamos un cambio inesperado en los factores MFA de tu cuenta antes de confirmar el código. La operación quedó bloqueada hasta verificación administrativa.",
    };
  }

  // 3. Llamada HTTP externa `challengeAndVerify` (FUERA de toda transacción SQL)
  let verifyRes: Awaited<
    ReturnType<MfaCoordinatorSupabaseClient["auth"]["mfa"]["challengeAndVerify"]>
  >;
  try {
    verifyRes = await withProviderTimeout(
      deps.supabase.auth.mfa.challengeAndVerify({
        factorId: params.factorId,
        code: params.code,
      }),
      timeoutMs,
    );
  } catch (err) {
    logger.warn(`${auditPrefix}_verify_remote_uncertain`, toSafeErrorMetadata(err));
    const finUncertain = await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "uncertain_remote",
      factorId: params.factorId,
      errorCode: "VERIFY_REMOTE_TIMEOUT",
    });
    if (!finUncertain.applied) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.stale_attempt_fenced",
        targetType: "mfa_operation",
        targetId: params.operationId,
      });
    } else {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.uncertain_remote",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: { phase: "verifying" },
      });
    }
    return {
      status: "error",
      code: "REMOTE_UNCERTAIN",
      message:
        "No pudimos confirmar si tu código fue validado por el proveedor debido a un tiempo de espera. Ejecutá la reconciliación de estado antes de continuar.",
    };
  }

  if (verifyRes.error) {
    const classification = classifyProviderError(verifyRes.error);
    if (classification === "definitive_client") {
      await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "awaiting_verification",
        factorId: params.factorId,
        errorCode: "INVALID_TOTP_CODE",
      });
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: `${auditPrefix}.verify_failed`,
        targetType: "mfa_factor",
        targetId: params.factorId,
      });
      return {
        status: "error",
        code: "INVALID_CODE",
        message:
          params.mode === "initial"
            ? "El código de 6 dígitos es incorrecto o venció. Probá con el código vigente."
            : "El código de respaldo es incorrecto o venció.",
        fieldErrors: {
          code: "Código incorrecto o vencido.",
        },
      };
    }

    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "uncertain_remote",
      factorId: params.factorId,
      errorCode: "VERIFY_REMOTE_UNCERTAIN",
    });
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.op.uncertain_remote",
      targetType: "mfa_operation",
      targetId: params.operationId,
      metadata: { phase: "verifying" },
    });
    return {
      status: "error",
      code: "REMOTE_UNCERTAIN",
      message:
        "No pudimos confirmar el resultado de la verificación en el proveedor. Ejecutá la reconciliación de estado antes de continuar.",
    };
  }

  // 4. POST-CHECK OBLIGATORIO ANTES DE INFORMAR ÉXITO (HIGH-01 + HIGH-02 + HIGH-03)
  const [claimsRes, postCheck] = await Promise.all([
    deps.supabase.auth.getClaims(),
    inspectTotpFactors(deps.supabase),
  ]);

  const claimsValid =
    !claimsRes.error &&
    claimsRes.data?.claims?.sub === params.actor.userId &&
    claimsRes.data?.claims?.session_id === params.actor.sessionId &&
    claimsRes.data?.claims?.aal === "aal2";

  const expectedFinalVerifiedIds = [
    ...claim.baselineVerifiedIds,
    params.factorId,
  ];
  const postVerifiedIds = postCheck.ok
    ? postCheck.verified.map((f) => f.id)
    : [];
  const stillUnverified = postCheck.ok
    ? postCheck.unverified.some((f) => f.id === params.factorId)
    : true;

  const postFactorsValid =
    postCheck.ok &&
    haveSameFactorIdSet(postVerifiedIds, expectedFinalVerifiedIds) &&
    postCheck.verified.length === claim.expectedVerifiedCount + 1 &&
    postCheck.verified.length <= MAX_VERIFIED_ADMIN_TOTP_FACTORS &&
    postCheck.unverified.length === 0 &&
    !stillUnverified;

  if (!claimsValid || !postFactorsValid) {
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "blocked_inconsistent",
      factorId: params.factorId,
      errorCode: !postFactorsValid
        ? "POSTCHECK_FACTOR_STATE_MISMATCH"
        : "POSTCHECK_CLAIMS_AAL2_MISMATCH",
    });
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.verify.postcheck_failed",
      targetType: "mfa_operation",
      targetId: params.operationId,
      metadata: {
        claimsValid,
        postFactorsValid,
        factorId: params.factorId,
      },
    });
    return {
      status: "error",
      code: "POSTCHECK_FAILED",
      message:
        "No pudimos confirmar el estado final consistente de tu segundo factor tras la verificación. Por seguridad, la cuenta quedó bloqueada hasta revisión administrativa.",
    };
  }

  // 5. Finalizar `verifying -> completed` con fencing token
  const finCompleted = await finalizeMfaOperationStep(deps.db, {
    userId: params.actor.userId,
    sessionId: params.actor.sessionId,
    operationId: params.operationId,
    attemptToken: claim.attemptToken,
    nextStatus: "completed",
    factorId: params.factorId,
  });

  if (!finCompleted.applied) {
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: "aal2",
      action: "mfa.op.stale_attempt_fenced",
      targetType: "mfa_operation",
      targetId: params.operationId,
    });
    return {
      status: "error",
      code: "STALE_ATTEMPT_FENCED",
      message:
        "La operación cambió de estado durante la confirmación. Actualizá la página para comprobar tus autenticadores.",
    };
  }

  await deps.recordAudit({
    actorUserId: params.actor.userId,
    actorAal: "aal2",
    action: `${auditPrefix}.verified`,
    targetType: "mfa_factor",
    targetId: params.factorId,
    metadata: { operationId: params.operationId },
  });

  return {
    status: "success",
    message:
      params.mode === "initial"
        ? "Segundo factor activado correctamente."
        : "Autenticador TOTP de respaldo activado correctamente.",
    operationId: params.operationId,
    factorId: params.factorId,
  };
}

/**
 * Reconciliación acotada y de SOLO LECTURA contra GoTrue (HIGH-01 / HIGH-03 / MEDIUM-01).
 *
 * Reglas vinculantes:
 * - JAMÁS reejecuta automáticamente `enroll`, `verify` ni `unenroll`.
 * - JAMÁS libera una operación `uncertain_remote` basándose en una lectura sin cambios
 *   (mantiene exclusión persistente hasta evidencia concluyente o escalado a `blocked_inconsistent`
 *   tras agotar los 3 intentos acotados).
 * - Valida estrictamente `user_id` y `session_id` (HIGH-02).
 */
export async function reconcileCoordinatedMfaOperation(
  deps: MfaCoordinatorDeps,
  params: {
    actor: MfaCoordinatorActor;
    operationId: string;
  },
): Promise<CoordinatedReconcileResult> {
  const inFlightSeconds = deps.inFlightSeconds ?? 30;
  const auditAal = params.actor.aal;

  const claim = await claimMfaOperationStep(deps.db, {
    userId: params.actor.userId,
    sessionId: params.actor.sessionId,
    operationId: params.operationId,
    action: "reconcile",
    inFlightSeconds,
  });

  if (claim.outcome !== "acquired" || !claim.attemptToken) {
    switch (claim.outcome) {
      case "blocked_inconsistent":
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.reconcile_escalated_blocked",
          targetType: "mfa_operation",
          targetId: params.operationId,
        });
        return {
          status: "error",
          code: "MFA_STATE_INCONSISTENT",
          message:
            "Se agotó el límite de reconciliaciones sin evidencia concluyente o existe una inconsistencia persistente. Se requiere resolución administrativa fuera de banda.",
          finalStatus: "blocked_inconsistent",
        };
      case "session_mismatch":
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.session_mismatch",
          targetType: "mfa_operation",
          targetId: params.operationId,
          metadata: { action: "reconcile" },
        });
        return {
          status: "error",
          code: "SESSION_MISMATCH",
          message:
            "La operación pertenece a otra sesión y no puede reconciliarse desde esta sesión.",
        };
      case "conflict_in_flight":
        return {
          status: "error",
          code: "CONFLICT_OPERATION_IN_PROGRESS",
          message:
            "La operación todavía se encuentra dentro de su ventana activa. Esperá unos segundos antes de reconciliar.",
        };
      default:
        return {
          status: "error",
          code: "NO_ACTIVE_OPERATION",
          message: "No hay una operación MFA activa pendiente de reconciliación.",
        };
    }
  }

  // Consulta de SOLO LECTURA contra GoTrue
  const live = await inspectTotpFactors(deps.supabase);
  if (!live.ok) {
    const finUnknown = await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "uncertain_remote",
      errorCode: "RECONCILE_PROVIDER_UNAVAILABLE",
    });
    if (!finUnknown.applied) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.stale_attempt_fenced",
        targetType: "mfa_operation",
        targetId: params.operationId,
      });
      return {
        status: "error",
        code: "STALE_ATTEMPT_FENCED",
        message: "La reconciliación fue reemplazada por otro proceso.",
      };
    }
    return {
      status: "error",
      code:
        finUnknown.finalStatus === "blocked_inconsistent"
          ? "MFA_STATE_INCONSISTENT"
          : "MFA_STATE_UNKNOWN",
      message:
        finUnknown.finalStatus === "blocked_inconsistent"
          ? "No pudimos confirmar el estado real tras el límite de intentos. La operación quedó bloqueada para resolución administrativa."
          : "El proveedor no respondió con un estado verificable. La operación continúa protegida; intentá reconciliar nuevamente en unos segundos.",
      finalStatus: finUnknown.finalStatus,
    };
  }

  const liveVerifiedIds = live.verified.map((f) => f.id);
  const liveUnverifiedIds = live.unverified.map((f) => f.id);

  // Invariante global: > 2 verificados => bloqueo persistente inmediato
  if (live.verified.length > MAX_VERIFIED_ADMIN_TOTP_FACTORS) {
    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "blocked_inconsistent",
      errorCode: "PROVIDER_EXCEEDED_MAX_VERIFIED",
    });
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.state.inconsistent_detected",
      targetType: "mfa_operation",
      targetId: params.operationId,
      metadata: { verifiedCount: live.verified.length },
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "Detectamos más autenticadores verificados de los permitidos. Se requiere intervención administrativa fuera de banda.",
      finalStatus: "blocked_inconsistent",
    };
  }

  const verifiedMatchesBaseline = haveSameFactorIdSet(
    liveVerifiedIds,
    claim.baselineVerifiedIds,
  );

  // Evaluar evidencia concluyente según la última fase activa (`last_phase`)
  if (claim.lastPhase === "starting_enroll") {
    const addedUnverified = liveUnverifiedIds.filter(
      (id) => !claim.baselineUnverifiedIds.includes(id),
    );

    // HIGH-01: la aparición de 1 factor unverified nuevo tras un timeout/caída de
    // `starting_enroll` (cuando `factor_id` nunca fue devuelto por GoTrue) NO demuestra
    // inequívocamente su procedencia. Jamás se adopta ni se habilita su descarte autónomo:
    // se mantiene `uncertain_remote` y escala a `blocked_inconsistent` al agotar intentos.
    if (
      verifiedMatchesBaseline &&
      addedUnverified.length === 1 &&
      liveUnverifiedIds.length === 1
    ) {
      const fin = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "uncertain_remote",
        errorCode: "UNCERTAIN_ENROLL_UNPROVEN_FACTOR",
      });
      if (!fin.applied) {
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.stale_attempt_fenced",
          targetType: "mfa_operation",
          targetId: params.operationId,
        });
        return {
          status: "error",
          code: "STALE_ATTEMPT_FENCED",
          message: "La reconciliación fue reemplazada por otro proceso.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action:
          fin.finalStatus === "blocked_inconsistent"
            ? "mfa.op.reconcile_escalated_blocked"
            : "mfa.op.reconcile_inconclusive",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: {
          phase: "starting_enroll",
          reason: "unproven_pending_factor",
          attempt: claim.reconcileAttempts,
        },
      });
      return {
        status: "error",
        code:
          fin.finalStatus === "blocked_inconsistent"
            ? "MFA_STATE_INCONSISTENT"
            : "RECONCILE_INCONCLUSIVE",
        message:
          fin.finalStatus === "blocked_inconsistent"
            ? "Detectamos un factor pendiente cuya procedencia no pudo confirmarse tras 3 reconciliaciones. La operación quedó bloqueada hasta resolución administrativa fuera de banda."
            : "Observamos un factor pendiente en el proveedor, pero su procedencia no puede probarse tras el tiempo de espera. Por seguridad no se adopta ni habilita descarte automático; regularizalo mediante el procedimiento administrativo o aguardá el escalado.",
        finalStatus: fin.finalStatus,
      };
    }

    if (
      verifiedMatchesBaseline &&
      addedUnverified.length === 0 &&
      liveUnverifiedIds.length === 0
    ) {
      // HIGH-01: lectura sin cambios NO es evidencia concluyente -> mantener exclusión (escala a blocked en intento 3)
      const fin = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "uncertain_remote",
        errorCode: "UNCERTAIN_ENROLL_NO_CHANGE",
      });
      if (!fin.applied) {
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.stale_attempt_fenced",
          targetType: "mfa_operation",
          targetId: params.operationId,
        });
        return {
          status: "error",
          code: "STALE_ATTEMPT_FENCED",
          message: "La reconciliación fue reemplazada por otro proceso.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action:
          fin.finalStatus === "blocked_inconsistent"
            ? "mfa.op.reconcile_escalated_blocked"
            : "mfa.op.reconcile_inconclusive",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: {
          phase: "starting_enroll",
          attempt: claim.reconcileAttempts,
        },
      });
      return {
        status: "error",
        code:
          fin.finalStatus === "blocked_inconsistent"
            ? "MFA_STATE_INCONSISTENT"
            : "RECONCILE_INCONCLUSIVE",
        message:
          fin.finalStatus === "blocked_inconsistent"
            ? "Sin evidencia concluyente tras 3 reconciliaciones. La operación quedó bloqueada hasta resolución administrativa fuera de banda."
            : "Todavía no observamos un resultado concluyente del enrolamiento anterior. Por seguridad, la operación permanece bloqueada; reintentá reconciliar luego de unos segundos.",
        finalStatus: fin.finalStatus,
      };
    }

    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "blocked_inconsistent",
      errorCode: "RECONCILE_ENROLL_UNEXPECTED_DELTA",
    });
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.state.inconsistent_detected",
      targetType: "mfa_operation",
      targetId: params.operationId,
      metadata: { reason: "RECONCILE_ENROLL_UNEXPECTED_DELTA" },
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "El estado actual en el proveedor difiere de lo esperado. La operación quedó bloqueada para revisión administrativa.",
      finalStatus: "blocked_inconsistent",
    };
  }

  if (claim.lastPhase === "verifying") {
    const targetId = claim.factorId;
    const expectedFinalVerified = targetId
      ? [...claim.baselineVerifiedIds, targetId]
      : [];

    if (
      targetId &&
      haveSameFactorIdSet(liveVerifiedIds, expectedFinalVerified) &&
      liveUnverifiedIds.length === 0
    ) {
      const fin = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "completed",
        factorId: targetId,
      });
      if (!fin.applied) {
        return {
          status: "error",
          code: "STALE_ATTEMPT_FENCED",
          message: "La reconciliación fue reemplazada por otro proceso.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.reconciled",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: { resolution: "confirmed_verified", factorId: targetId },
      });
      return {
        status: "success",
        code: "RECONCILED_COMPLETED",
        message:
          "Confirmamos que tu autenticador quedó activado en el proveedor. Actualizá la página para continuar.",
        finalStatus: fin.finalStatus,
      };
    }

    if (
      targetId &&
      verifiedMatchesBaseline &&
      haveSameFactorIdSet(liveUnverifiedIds, [targetId])
    ) {
      // HIGH-01: sigue unverified tras verify incierto -> NO liberar ni permitir discard
      const fin = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "uncertain_remote",
        factorId: targetId,
        errorCode: "UNCERTAIN_VERIFY_NO_CHANGE",
      });
      if (!fin.applied) {
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.stale_attempt_fenced",
          targetType: "mfa_operation",
          targetId: params.operationId,
        });
        return {
          status: "error",
          code: "STALE_ATTEMPT_FENCED",
          message: "La reconciliación fue reemplazada por otro proceso.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action:
          fin.finalStatus === "blocked_inconsistent"
            ? "mfa.op.reconcile_escalated_blocked"
            : "mfa.op.reconcile_inconclusive",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: { phase: "verifying", attempt: claim.reconcileAttempts },
      });
      return {
        status: "error",
        code:
          fin.finalStatus === "blocked_inconsistent"
            ? "MFA_STATE_INCONSISTENT"
            : "RECONCILE_INCONCLUSIVE",
        message:
          fin.finalStatus === "blocked_inconsistent"
            ? "Sin confirmación concluyente de la verificación tras 3 intentos. Se requiere resolución administrativa fuera de banda."
            : "El factor todavía no aparece confirmado tras el tiempo de espera. Por seguridad no se descarta ni libera automáticamente; reintentá reconciliar en unos segundos.",
        finalStatus: fin.finalStatus,
      };
    }

    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "blocked_inconsistent",
      factorId: targetId,
      errorCode: "RECONCILE_VERIFY_ANOMALY",
    });
    await deps.recordAudit({
      actorUserId: params.actor.userId,
      actorAal: auditAal,
      action: "mfa.state.inconsistent_detected",
      targetType: "mfa_operation",
      targetId: params.operationId,
      metadata: { reason: "RECONCILE_VERIFY_ANOMALY" },
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "El factor esperado desapareció o los factores verificados cambiaron de forma anómala. Se requiere revisión administrativa.",
      finalStatus: "blocked_inconsistent",
    };
  }

  if (claim.lastPhase === "discarding") {
    const targetId = claim.factorId;
    const expectedFinalVerified = targetId
      ? [...claim.baselineVerifiedIds, targetId]
      : [];

    if (
      targetId &&
      verifiedMatchesBaseline &&
      haveSameFactorIdSet(liveUnverifiedIds, claim.baselineUnverifiedIds) &&
      !liveVerifiedIds.includes(targetId)
    ) {
      const fin = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "discarded",
        factorId: targetId,
      });
      if (!fin.applied) {
        return {
          status: "error",
          code: "STALE_ATTEMPT_FENCED",
          message: "La reconciliación fue reemplazada por otro proceso.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.reconciled",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: { resolution: "confirmed_discarded", factorId: targetId },
      });
      return {
        status: "success",
        code: "RECONCILED_DISCARDED",
        message:
          "Confirmamos que el enrolamiento pendiente fue descartado. Ya podés generar un nuevo código QR.",
        finalStatus: fin.finalStatus,
      };
    }

    if (
      targetId &&
      haveSameFactorIdSet(liveVerifiedIds, expectedFinalVerified) &&
      liveUnverifiedIds.length === 0
    ) {
      const fin = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "completed",
        factorId: targetId,
      });
      if (!fin.applied) {
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.stale_attempt_fenced",
          targetType: "mfa_operation",
          targetId: params.operationId,
        });
        return {
          status: "error",
          code: "STALE_ATTEMPT_FENCED",
          message: "La reconciliación fue reemplazada por otro proceso.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.reconciled",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: {
          resolution: "confirmed_verified_during_discard",
          factorId: targetId,
        },
      });
      return {
        status: "success",
        code: "RECONCILED_COMPLETED",
        message:
          "Confirmamos que el autenticador fue activado en el proveedor. Actualizá la página para continuar.",
        finalStatus: fin.finalStatus,
      };
    }

    if (
      targetId &&
      verifiedMatchesBaseline &&
      haveSameFactorIdSet(liveUnverifiedIds, [targetId])
    ) {
      const fin = await finalizeMfaOperationStep(deps.db, {
        userId: params.actor.userId,
        sessionId: params.actor.sessionId,
        operationId: params.operationId,
        attemptToken: claim.attemptToken,
        nextStatus: "uncertain_remote",
        factorId: targetId,
        errorCode: "UNCERTAIN_DISCARD_NO_CHANGE",
      });
      if (!fin.applied) {
        await deps.recordAudit({
          actorUserId: params.actor.userId,
          actorAal: auditAal,
          action: "mfa.op.stale_attempt_fenced",
          targetType: "mfa_operation",
          targetId: params.operationId,
        });
        return {
          status: "error",
          code: "STALE_ATTEMPT_FENCED",
          message: "La reconciliación fue reemplazada por otro proceso.",
        };
      }
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action:
          fin.finalStatus === "blocked_inconsistent"
            ? "mfa.op.reconcile_escalated_blocked"
            : "mfa.op.reconcile_inconclusive",
        targetType: "mfa_operation",
        targetId: params.operationId,
        metadata: { phase: "discarding", attempt: claim.reconcileAttempts },
      });
      return {
        status: "error",
        code:
          fin.finalStatus === "blocked_inconsistent"
            ? "MFA_STATE_INCONSISTENT"
            : "RECONCILE_INCONCLUSIVE",
        message:
          fin.finalStatus === "blocked_inconsistent"
            ? "El descarte incierto no pudo confirmarse tras 3 reconciliaciones. Se requiere resolución administrativa fuera de banda."
            : "El factor pendiente todavía aparece activo tras el descarte incierto. Por seguridad no reintentamos automáticamente; reintentá reconciliar en unos segundos.",
        finalStatus: fin.finalStatus,
      };
    }

    await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "blocked_inconsistent",
      factorId: targetId,
      errorCode: "RECONCILE_DISCARD_ANOMALY",
    });
    return {
      status: "error",
      code: "MFA_STATE_INCONSISTENT",
      message:
        "El estado actual en el proveedor presenta una anomalía tras el descarte. Se requiere revisión administrativa.",
      finalStatus: "blocked_inconsistent",
    };
  }

  // `lastPhase === "awaiting_verification"` (QR expirado)
  const targetId = claim.factorId;
  const expectedFinalVerified = targetId
    ? [...claim.baselineVerifiedIds, targetId]
    : [];
  if (
    targetId &&
    haveSameFactorIdSet(liveVerifiedIds, expectedFinalVerified) &&
    liveUnverifiedIds.length === 0
  ) {
    const fin = await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "completed",
      factorId: targetId,
    });
    if (!fin.applied) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.stale_attempt_fenced",
        targetType: "mfa_operation",
        targetId: params.operationId,
      });
      return {
        status: "error",
        code: "STALE_ATTEMPT_FENCED",
        message: "La reconciliación fue reemplazada por otro proceso.",
      };
    }
    return {
      status: "success",
      code: "RECONCILED_COMPLETED",
      message:
        "Confirmamos que el autenticador fue activado. Actualizá la página para continuar.",
      finalStatus: fin.finalStatus,
    };
  }

  if (
    targetId &&
    verifiedMatchesBaseline &&
    haveSameFactorIdSet(liveUnverifiedIds, [targetId])
  ) {
    const fin = await finalizeMfaOperationStep(deps.db, {
      userId: params.actor.userId,
      sessionId: params.actor.sessionId,
      operationId: params.operationId,
      attemptToken: claim.attemptToken,
      nextStatus: "awaiting_verification",
      factorId: targetId,
      awaitingSeconds: 0,
    });
    if (!fin.applied) {
      await deps.recordAudit({
        actorUserId: params.actor.userId,
        actorAal: auditAal,
        action: "mfa.op.stale_attempt_fenced",
        targetType: "mfa_operation",
        targetId: params.operationId,
      });
      return {
        status: "error",
        code: "STALE_ATTEMPT_FENCED",
        message: "La reconciliación fue reemplazada por otro proceso.",
      };
    }
    return {
      status: "success",
      code: "RECONCILED_AWAITING_DISCARD",
      message:
        "El código QR vencido sigue pendiente en el proveedor. Descartalo explícitamente para generar uno nuevo.",
      finalStatus: fin.finalStatus,
    };
  }

  await finalizeMfaOperationStep(deps.db, {
    userId: params.actor.userId,
    sessionId: params.actor.sessionId,
    operationId: params.operationId,
    attemptToken: claim.attemptToken,
    nextStatus: "blocked_inconsistent",
    factorId: targetId,
    errorCode: "RECONCILE_EXPIRED_AWAITING_ANOMALY",
  });
  return {
    status: "error",
    code: "MFA_STATE_INCONSISTENT",
    message:
      "El factor pendiente expirado cambió de estado de manera inesperada. Se requiere intervención administrativa.",
    finalStatus: "blocked_inconsistent",
  };
}
