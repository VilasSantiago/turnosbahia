import type { Factor } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeDb } from "@/db";
import {
  buildTrackedPendingOperationSummary,
  classifyProviderError,
  haveSameFactorIdSet,
  MfaProviderTimeoutError,
  reconcileCoordinatedMfaOperation,
  startCoordinatedTotpEnrollment,
  verifyCoordinatedTotpEnrollment,
  type MfaCoordinatorActor,
  type MfaCoordinatorDeps,
  type MfaCoordinatorSupabaseClient,
} from "@/modules/identity/mfa-coordinator";
import type { ActiveMfaOperation } from "@/modules/identity/mfa-operations.repo";

const mockGetActiveMfaOperation = vi.fn();
const mockBeginMfaEnrollOperation = vi.fn();
const mockClaimMfaOperationStep = vi.fn();
const mockFinalizeMfaOperationStep = vi.fn();

vi.mock("@/modules/identity/mfa-operations.repo", () => ({
  getActiveMfaOperation: (...args: unknown[]) =>
    mockGetActiveMfaOperation(...args),
  beginMfaEnrollOperation: (...args: unknown[]) =>
    mockBeginMfaEnrollOperation(...args),
  claimMfaOperationStep: (...args: unknown[]) =>
    mockClaimMfaOperationStep(...args),
  finalizeMfaOperationStep: (...args: unknown[]) =>
    mockFinalizeMfaOperationStep(...args),
}));

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OP_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TOKEN_1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const FACTOR_1 = "f1111111-1111-4111-8111-111111111111";
const FACTOR_2 = "f2222222-2222-4222-8222-222222222222";
const FACTOR_3 = "f3333333-3333-4333-8333-333333333333";
const FACTOR_ORPHAN = "f9999999-9999-4999-8999-999999999999";

const ACTOR_A_AAL1: MfaCoordinatorActor = {
  userId: USER_ID,
  sessionId: SESSION_A,
  email: "admin@bahia.test",
  aal: "aal1",
};

const ACTOR_A_AAL2: MfaCoordinatorActor = {
  userId: USER_ID,
  sessionId: SESSION_A,
  email: "admin@bahia.test",
  aal: "aal2",
};

const ACTOR_B_AAL1: MfaCoordinatorActor = {
  userId: USER_ID,
  sessionId: SESSION_B,
  email: "admin@bahia.test",
  aal: "aal1",
};

function makeFactor(id: string, status: "verified" | "unverified"): Factor {
  return {
    id,
    factor_type: "totp",
    status,
    friendly_name: "Disp",
    created_at: "2026-01-01T10:00:00Z",
    updated_at: "2026-01-01T10:00:00Z",
  };
}

function makeOp(overrides?: Partial<ActiveMfaOperation>): ActiveMfaOperation {
  return {
    operationId: OP_ID,
    userId: USER_ID,
    sessionId: SESSION_A,
    operationKind: "initial_enroll",
    status: "awaiting_verification",
    expectedVerifiedCount: 0,
    factorId: FACTOR_1,
    baselineVerifiedIds: [],
    baselineUnverifiedIds: [],
    lastPhase: "awaiting_verification",
    reconcileAttempts: 0,
    inFlightExpiresAt: null,
    awaitingExpiresAt: new Date(Date.now() + 600_000),
    lastErrorCode: null,
    createdAt: new Date("2026-01-01T10:00:00Z"),
    updatedAt: new Date("2026-01-01T10:00:00Z"),
    ...overrides,
  };
}

function makeDeps(overrides?: {
  getClaims?: MfaCoordinatorSupabaseClient["auth"]["getClaims"];
  listFactors?: MfaCoordinatorSupabaseClient["auth"]["mfa"]["listFactors"];
  enroll?: MfaCoordinatorSupabaseClient["auth"]["mfa"]["enroll"];
  challengeAndVerify?: MfaCoordinatorSupabaseClient["auth"]["mfa"]["challengeAndVerify"];
  verifyCurrentPassword?: MfaCoordinatorDeps["verifyCurrentPassword"];
  discardViaAal1?: MfaCoordinatorDeps["discardViaAal1"];
  providerTimeoutMs?: number;
}) {
  const recordAudit = vi.fn().mockResolvedValue(undefined);
  const getClaims =
    overrides?.getClaims ??
    vi.fn().mockResolvedValue({
      data: { claims: { sub: USER_ID, session_id: SESSION_A, aal: "aal2" } },
      error: null,
    });
  const listFactors =
    overrides?.listFactors ??
    vi.fn().mockResolvedValue({
      data: { all: [], totp: [] },
      error: null,
    });
  const enroll =
    overrides?.enroll ??
    vi.fn().mockResolvedValue({
      data: {
        id: FACTOR_1,
        type: "totp",
        totp: {
          qr_code:
            'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"></svg>',
          secret: "JBSWY3DPEHPK3PXP",
          uri: "otpauth://totp/Turnos%20Bahia?secret=JBSWY3DPEHPK3PXP",
        },
      },
      error: null,
    });
  const challengeAndVerify =
    overrides?.challengeAndVerify ??
    vi.fn().mockResolvedValue({ data: { ok: true }, error: null });
  const verifyCurrentPassword =
    overrides?.verifyCurrentPassword ?? vi.fn().mockResolvedValue(true);
  const discardViaAal1 =
    overrides?.discardViaAal1 ?? vi.fn().mockResolvedValue({ ok: true });

  const deps: MfaCoordinatorDeps = {
    db: {} as RuntimeDb,
    supabase: {
      auth: {
        getClaims,
        mfa: { listFactors, enroll, challengeAndVerify },
      },
    },
    recordAudit,
    verifyCurrentPassword,
    discardViaAal1,
    providerTimeoutMs: overrides?.providerTimeoutMs ?? 50,
  };

  return {
    deps,
    recordAudit,
    getClaims,
    listFactors,
    enroll,
    challengeAndVerify,
    verifyCurrentPassword,
    discardViaAal1,
  };
}

describe("ADR-017 — Coordinador MFA (HIGH-01..03, MEDIUM-01..02)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveMfaOperation.mockResolvedValue(null);
    mockBeginMfaEnrollOperation.mockResolvedValue({
      outcome: "acquired",
      operationId: OP_ID,
      attemptToken: TOKEN_1,
    });
    mockFinalizeMfaOperationStep.mockResolvedValue({
      applied: true,
      finalStatus: "awaiting_verification",
    });
  });

  it("haveSameFactorIdSet y classifyProviderError detectan sustituciones exactas y diferencian 4xx de errores inciertos", () => {
    expect(haveSameFactorIdSet([FACTOR_1, FACTOR_2], [FACTOR_2, FACTOR_1])).toBe(
      true,
    );
    // Sustitución 1 a 1 de ID con misma cardinalidad -> false (HIGH-03)
    expect(haveSameFactorIdSet([FACTOR_1], [FACTOR_2])).toBe(false);
    expect(haveSameFactorIdSet([FACTOR_1, FACTOR_1], [FACTOR_1, FACTOR_2])).toBe(
      false,
    );

    expect(classifyProviderError(new MfaProviderTimeoutError(10_000))).toBe(
      "uncertain_remote",
    );
    expect(classifyProviderError({ status: 500, code: "unexpected" })).toBe(
      "uncertain_remote",
    );
    expect(classifyProviderError({ status: 408 })).toBe("uncertain_remote");
    expect(classifyProviderError({ status: 429 })).toBe("uncertain_remote");
    expect(classifyProviderError({ name: "AuthRetryableFetchError", status: 0 })).toBe(
      "uncertain_remote",
    );
    expect(classifyProviderError({ status: 422, code: "mfa_invalid_code" })).toBe(
      "definitive_client",
    );
  });

  it("flujo feliz start -> verify completa y audita sin filtrar secretos", async () => {
    const { deps, recordAudit } = makeDeps();
    const startRes = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      currentPassword: "AdminPassword123!",
      friendlyName: "Celular Principal",
    });

    expect(startRes.status).toBe("enrolled");
    if (startRes.status === "enrolled") {
      expect(startRes.enrollment.operationId).toBe(OP_ID);
      expect(startRes.enrollment.factorId).toBe(FACTOR_1);
      expect(startRes.enrollment.qrCode).toMatch(/^data:image\/svg\+xml;base64,/);
    }

    // Verify happy path
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "verifying",
      lastPhase: "verifying",
      factorId: FACTOR_1,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "completed",
    });

    const listFactorsVerify = vi
      .fn()
      .mockResolvedValueOnce({
        data: { all: [makeFactor(FACTOR_1, "unverified")], totp: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          all: [makeFactor(FACTOR_1, "verified")],
          totp: [makeFactor(FACTOR_1, "verified")],
        },
        error: null,
      });

    const { deps: verifyDeps, recordAudit: verifyAudit } = makeDeps({
      listFactors: listFactorsVerify,
    });
    const verifyRes = await verifyCoordinatedTotpEnrollment(verifyDeps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      operationId: OP_ID,
      factorId: FACTOR_1,
      code: "123456",
    });

    expect(verifyRes).toEqual({
      status: "success",
      message: "Segundo factor activado correctamente.",
      operationId: OP_ID,
      factorId: FACTOR_1,
    });
    const allAudits = JSON.stringify([
      ...recordAudit.mock.calls,
      ...verifyAudit.mock.calls,
    ]);
    expect(allAudits).not.toContain("JBSWY3DPEHPK3PXP");
    expect(allAudits).not.toContain("otpauth://");
  });

  it("HIGH-01: timeout en enroll() pasa a uncertain_remote, NO libera al leer sin cambios y escala a blocked_inconsistent en el 3er intento", async () => {
    const hangingEnroll = vi.fn(
      () => new Promise<never>(() => undefined),
    );
    const { deps, recordAudit } = makeDeps({
      enroll: hangingEnroll,
      providerTimeoutMs: 25,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "uncertain_remote",
    });

    const res = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      currentPassword: "AdminPassword123!",
      friendlyName: "Timeout Test",
    });

    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.code).toBe("REMOTE_UNCERTAIN");
    }
    expect(mockFinalizeMfaOperationStep).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        nextStatus: "uncertain_remote",
        errorCode: "ENROLL_REMOTE_TIMEOUT",
      }),
    );
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "mfa.op.uncertain_remote" }),
    );

    // Reconciliación #1 sin cambios -> sigue uncertain_remote (NO failed ni liberado)
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "reconciling",
      lastPhase: "starting_enroll",
      factorId: null,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 1,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "uncertain_remote",
    });
    const rec1 = await reconcileCoordinatedMfaOperation(deps, {
      actor: ACTOR_A_AAL1,
      operationId: OP_ID,
    });
    expect(rec1.code).toBe("RECONCILE_INCONCLUSIVE");
    expect(rec1.finalStatus).toBe("uncertain_remote");
    // Jamás reejecuta enroll() ni challengeAndVerify() durante reconciliación
    expect(hangingEnroll).toHaveBeenCalledTimes(1);

    // Reconciliación #3 sin cambios -> BD escala a blocked_inconsistent
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "reconciling",
      lastPhase: "starting_enroll",
      factorId: null,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 3,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });
    const rec3 = await reconcileCoordinatedMfaOperation(deps, {
      actor: ACTOR_A_AAL1,
      operationId: OP_ID,
    });
    expect(rec3.code).toBe("MFA_STATE_INCONSISTENT");
    expect(rec3.finalStatus).toBe("blocked_inconsistent");
  });

  it("HIGH-01: respuesta tardía rechazada por fencing token (`applied: false`) jamás reporta éxito y audita stale_attempt_fenced", async () => {
    const { deps, recordAudit } = makeDeps();
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: false,
      finalStatus: null,
    });

    const lateEnroll = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      currentPassword: "AdminPassword123!",
      friendlyName: "Late Enroll",
    });
    expect(lateEnroll.status).toBe("error");
    if (lateEnroll.status === "error") {
      expect(lateEnroll.code).toBe("STALE_ATTEMPT_FENCED");
    }
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "mfa.op.stale_attempt_fenced" }),
    );
  });

  it("HIGH-01: post-check de verify detecta desaparición del factor o falta de AAL2 en claims y bloquea en blocked_inconsistent", async () => {
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "verifying",
      lastPhase: "verifying",
      factorId: FACTOR_1,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });

    const listFactorsDisappeared = vi
      .fn()
      .mockResolvedValueOnce({
        data: { all: [makeFactor(FACTOR_1, "unverified")], totp: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [], totp: [] },
        error: null,
      });

    const { deps, recordAudit } = makeDeps({
      listFactors: listFactorsDisappeared,
    });

    const res = await verifyCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      operationId: OP_ID,
      factorId: FACTOR_1,
      code: "123456",
    });
    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.code).toBe("POSTCHECK_FAILED");
    }
    expect(mockFinalizeMfaOperationStep).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        nextStatus: "blocked_inconsistent",
        errorCode: "POSTCHECK_FACTOR_STATE_MISMATCH",
      }),
    );
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "mfa.verify.postcheck_failed" }),
    );
  });

  it("HIGH-02: vinculación estricta a session_id bloquea start/discard, verify y reconcile desde otra sesión", async () => {
    const { deps, recordAudit, enroll, challengeAndVerify, discardViaAal1 } =
      makeDeps();
    mockGetActiveMfaOperation.mockResolvedValueOnce(
      makeOp({ sessionId: SESSION_A, status: "awaiting_verification" }),
    );

    const startOtherSession = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_B_AAL1,
      currentPassword: "AdminPassword123!",
      friendlyName: "Otra Sesión",
      discardPendingFactorId: FACTOR_1,
      discardPendingOperationId: OP_ID,
    });
    expect(startOtherSession.status).toBe("error");
    if (startOtherSession.status === "error") {
      expect(startOtherSession.code).toBe("SESSION_MISMATCH");
    }
    expect(discardViaAal1).not.toHaveBeenCalled();
    expect(enroll).not.toHaveBeenCalled();

    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "session_mismatch",
      attemptToken: null,
      operationKind: "initial_enroll",
      currentStatus: "awaiting_verification",
      lastPhase: "awaiting_verification",
      factorId: FACTOR_1,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 0,
    });
    const verifyOtherSession = await verifyCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_B_AAL1,
      operationId: OP_ID,
      factorId: FACTOR_1,
      code: "123456",
    });
    expect(verifyOtherSession.status).toBe("error");
    if (verifyOtherSession.status === "error") {
      expect(verifyOtherSession.code).toBe("SESSION_MISMATCH");
    }
    expect(challengeAndVerify).not.toHaveBeenCalled();

    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "session_mismatch",
      attemptToken: null,
      operationKind: "initial_enroll",
      currentStatus: "uncertain_remote",
      lastPhase: "starting_enroll",
      factorId: null,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 0,
    });
    const reconcileOtherSession = await reconcileCoordinatedMfaOperation(deps, {
      actor: ACTOR_B_AAL1,
      operationId: OP_ID,
    });
    expect(reconcileOtherSession.code).toBe("SESSION_MISMATCH");
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "mfa.op.session_mismatch" }),
    );

    const summaryOther = buildTrackedPendingOperationSummary(
      makeOp({ sessionId: SESSION_A }),
      SESSION_B,
      [],
    );
    expect(summaryOther.isSameSession).toBe(false);
    expect(summaryOther.canExplicitDiscard).toBe(false);
    expect(summaryOther.canReconcile).toBe(false);
  });

  it("HIGH-03: detecta sustitución externa de IDs baseline y jamás adopta ni descarta factores huérfanos externos", async () => {
    // 1. Factor huérfano externo sin fila en private.mfa_operations -> EXTERNAL_ORPHAN_FACTOR
    const { deps: orphanDeps, enroll, discardViaAal1, recordAudit } = makeDeps({
      listFactors: vi.fn().mockResolvedValue({
        data: { all: [makeFactor(FACTOR_ORPHAN, "unverified")], totp: [] },
        error: null,
      }),
    });

    const orphanRes = await startCoordinatedTotpEnrollment(orphanDeps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      currentPassword: "AdminPassword123!",
      friendlyName: "Nuevo",
      discardPendingFactorId: FACTOR_ORPHAN,
    });
    expect(orphanRes.status).toBe("error");
    if (orphanRes.status === "error") {
      expect(orphanRes.code).toBe("EXTERNAL_ORPHAN_FACTOR");
    }
    expect(enroll).not.toHaveBeenCalled();
    expect(discardViaAal1).not.toHaveBeenCalled();
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "mfa.state.external_orphan_detected" }),
    );

    // 2. Sustitución 1 a 1 del factor verificado baseline (FACTOR_1 -> FACTOR_3) entre preCheck y verify ->
    //    detectado por comparación exacta de IDs y bloqueado en blocked_inconsistent
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "backup_enroll",
      currentStatus: "verifying",
      lastPhase: "verifying",
      factorId: FACTOR_2,
      baselineVerifiedIds: [FACTOR_1],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });
    const { deps: swapDeps, challengeAndVerify } = makeDeps({
      listFactors: vi.fn().mockResolvedValue({
        data: {
          all: [
            makeFactor(FACTOR_3, "verified"), // Sustituido externamente (misma cardinalidad = 1, distinto ID)
            makeFactor(FACTOR_2, "unverified"),
          ],
          totp: [makeFactor(FACTOR_3, "verified")],
        },
        error: null,
      }),
    });

    const swapRes = await verifyCoordinatedTotpEnrollment(swapDeps, {
      mode: "backup",
      actor: ACTOR_A_AAL2,
      operationId: OP_ID,
      factorId: FACTOR_2,
      code: "123456",
    });
    expect(swapRes.status).toBe("error");
    if (swapRes.status === "error") {
      expect(swapRes.code).toBe("MFA_STATE_INCONSISTENT");
    }
    expect(challengeAndVerify).not.toHaveBeenCalled();
  });

  it("MEDIUM-01: blocked_inconsistent impide nuevas operaciones fail-closed y audita denegación", async () => {
    const { deps, enroll, recordAudit } = makeDeps();
    mockGetActiveMfaOperation.mockResolvedValueOnce(
      makeOp({
        status: "blocked_inconsistent",
        lastErrorCode: "RECONCILE_LIMIT_EXCEEDED",
      }),
    );

    const res = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      currentPassword: "AdminPassword123!",
      friendlyName: "Nuevo tras bloqueo",
    });

    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.code).toBe("MFA_STATE_INCONSISTENT");
    }
    expect(enroll).not.toHaveBeenCalled();
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "mfa.op.blocked_inconsistent_denied",
      }),
    );
  });

  it("reconciliación concluyente tras verify incierto (factor quedó verified) y tras discard incierto (factor desapareció) cierra limpiamente", async () => {
    // 1. Verify incierto -> reconciliación observa factor verified y 0 unverified -> completed
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "reconciling",
      lastPhase: "verifying",
      factorId: FACTOR_1,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 1,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "completed",
    });
    const { deps: depsVerified } = makeDeps({
      listFactors: vi.fn().mockResolvedValue({
        data: {
          all: [makeFactor(FACTOR_1, "verified")],
          totp: [makeFactor(FACTOR_1, "verified")],
        },
        error: null,
      }),
    });
    const recVerified = await reconcileCoordinatedMfaOperation(depsVerified, {
      actor: ACTOR_A_AAL1,
      operationId: OP_ID,
    });
    expect(recVerified.status).toBe("success");
    expect(recVerified.code).toBe("RECONCILED_COMPLETED");
    expect(recVerified.finalStatus).toBe("completed");

    // 2. Discard incierto -> reconciliación observa factor eliminado y baseline intacta -> discarded
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "backup_enroll",
      currentStatus: "reconciling",
      lastPhase: "discarding",
      factorId: FACTOR_2,
      baselineVerifiedIds: [FACTOR_1],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 1,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "discarded",
    });
    const { deps: depsDiscarded } = makeDeps({
      listFactors: vi.fn().mockResolvedValue({
        data: {
          all: [makeFactor(FACTOR_1, "verified")],
          totp: [makeFactor(FACTOR_1, "verified")],
        },
        error: null,
      }),
    });
    const recDiscarded = await reconcileCoordinatedMfaOperation(depsDiscarded, {
      actor: ACTOR_A_AAL2,
      operationId: OP_ID,
    });
    expect(recDiscarded.status).toBe("success");
    expect(recDiscarded.code).toBe("RECONCILED_DISCARDED");
    expect(recDiscarded.finalStatus).toBe("discarded");
  });

  it("HIGH-01: reconciliación de starting_enroll JAMÁS adopta ni habilita descarte de un factor unverified de procedencia no probada", async () => {
    const enrollMock = vi.fn();
    const discardMock = vi.fn();
    const { deps, recordAudit } = makeDeps({
      listFactors: vi.fn().mockResolvedValue({
        data: { all: [makeFactor(FACTOR_ORPHAN, "unverified")], totp: [] },
        error: null,
      }),
      enroll: enrollMock,
      discardViaAal1: discardMock,
    });

    // Intento 1 tras timeout de starting_enroll (factorId=null): aparece 1 unverified -> NO adoptar ni pasar a awaiting_verification
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "reconciling",
      lastPhase: "starting_enroll",
      factorId: null,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 1,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "uncertain_remote",
    });

    const rec1 = await reconcileCoordinatedMfaOperation(deps, {
      actor: ACTOR_A_AAL1,
      operationId: OP_ID,
    });

    expect(rec1.status).toBe("error");
    expect(rec1.code).toBe("RECONCILE_INCONCLUSIVE");
    expect(rec1.finalStatus).toBe("uncertain_remote");
    expect(mockFinalizeMfaOperationStep).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: SESSION_A,
        nextStatus: "uncertain_remote",
        errorCode: "UNCERTAIN_ENROLL_UNPROVEN_FACTOR",
      }),
    );
    // Jamás vincula factorId de procedencia no probada ni llama mutaciones remotas
    const finalizeArgs = mockFinalizeMfaOperationStep.mock.calls[0]?.[1] as {
      factorId?: string | null;
    };
    expect(finalizeArgs.factorId ?? null).toBeNull();
    expect(enrollMock).not.toHaveBeenCalled();
    expect(discardMock).not.toHaveBeenCalled();

    // Intento 3 -> escala a blocked_inconsistent
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "reconciling",
      lastPhase: "starting_enroll",
      factorId: null,
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 0,
      reconcileAttempts: 3,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });

    const rec3 = await reconcileCoordinatedMfaOperation(deps, {
      actor: ACTOR_A_AAL1,
      operationId: OP_ID,
    });
    expect(rec3.status).toBe("error");
    expect(rec3.code).toBe("MFA_STATE_INCONSISTENT");
    expect(rec3.finalStatus).toBe("blocked_inconsistent");
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "mfa.op.reconcile_escalated_blocked" }),
    );
  });

  it("HIGH-03: descarte exige discardPendingOperationId + discardPendingFactorId juntos y verifica 5 invariantes post-claim antes de unenroll", async () => {
    // 1. Solo discardPendingFactorId sin discardPendingOperationId -> rechazado antes del claim/unenroll
    const { deps: depsMissingOp, discardViaAal1: discard1 } = makeDeps();
    mockGetActiveMfaOperation.mockResolvedValueOnce(
      makeOp({
        operationKind: "backup_enroll",
        expectedVerifiedCount: 1,
        baselineVerifiedIds: [FACTOR_1],
        factorId: FACTOR_2,
      }),
    );
    const resMissingOp = await startCoordinatedTotpEnrollment(depsMissingOp, {
      mode: "backup",
      actor: ACTOR_A_AAL2,
      currentPassword: "AdminPassword123!",
      friendlyName: "Nuevo Respaldo",
      discardPendingFactorId: FACTOR_2,
    });
    expect(resMissingOp.status).toBe("error");
    if (resMissingOp.status === "error") {
      expect(resMissingOp.code).toBe("PENDING_CONFIRMATION_REQUIRED");
    }
    expect(mockClaimMfaOperationStep).not.toHaveBeenCalled();
    expect(discard1).not.toHaveBeenCalled();

    // 2. Post-claim pre-unenroll: claims.session_id no coincide -> impide unenroll y devuelve SESSION_MISMATCH
    mockGetActiveMfaOperation.mockResolvedValueOnce(
      makeOp({
        operationKind: "backup_enroll",
        expectedVerifiedCount: 1,
        baselineVerifiedIds: [FACTOR_1],
        factorId: FACTOR_2,
      }),
    );
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "backup_enroll",
      currentStatus: "discarding",
      lastPhase: "discarding",
      factorId: FACTOR_2,
      baselineVerifiedIds: [FACTOR_1],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "awaiting_verification",
    });
    const { deps: depsSessionMismatch, discardViaAal1: discard2 } = makeDeps({
      getClaims: vi.fn().mockResolvedValue({
        data: { claims: { sub: USER_ID, session_id: SESSION_B, aal: "aal2" } },
        error: null,
      }),
      listFactors: vi.fn().mockResolvedValue({
        data: {
          all: [makeFactor(FACTOR_1, "verified"), makeFactor(FACTOR_2, "unverified")],
          totp: [makeFactor(FACTOR_1, "verified")],
        },
        error: null,
      }),
    });
    const resSessionMismatch = await startCoordinatedTotpEnrollment(
      depsSessionMismatch,
      {
        mode: "backup",
        actor: ACTOR_A_AAL2,
        currentPassword: "AdminPassword123!",
        friendlyName: "Nuevo Respaldo",
        discardPendingFactorId: FACTOR_2,
        discardPendingOperationId: OP_ID,
      },
    );
    expect(resSessionMismatch.status).toBe("error");
    if (resSessionMismatch.status === "error") {
      expect(resSessionMismatch.code).toBe("SESSION_MISMATCH");
    }
    expect(discard2).not.toHaveBeenCalled();

    // 3. Post-claim pre-unenroll: tipo de operación distinto (claim devuelve initial_enroll cuando se pide backup) -> bloquea e impide unenroll
    mockGetActiveMfaOperation.mockResolvedValueOnce(
      makeOp({
        operationKind: "backup_enroll",
        expectedVerifiedCount: 1,
        baselineVerifiedIds: [FACTOR_1],
        factorId: FACTOR_2,
      }),
    );
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "initial_enroll",
      currentStatus: "discarding",
      lastPhase: "discarding",
      factorId: FACTOR_2,
      baselineVerifiedIds: [FACTOR_1],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });
    const { deps: depsKindMismatch, discardViaAal1: discard3 } = makeDeps({
      listFactors: vi.fn().mockResolvedValue({
        data: {
          all: [makeFactor(FACTOR_1, "verified"), makeFactor(FACTOR_2, "unverified")],
          totp: [makeFactor(FACTOR_1, "verified")],
        },
        error: null,
      }),
    });
    const resKindMismatch = await startCoordinatedTotpEnrollment(
      depsKindMismatch,
      {
        mode: "backup",
        actor: ACTOR_A_AAL2,
        currentPassword: "AdminPassword123!",
        friendlyName: "Nuevo Respaldo",
        discardPendingFactorId: FACTOR_2,
        discardPendingOperationId: OP_ID,
      },
    );
    expect(resKindMismatch.status).toBe("error");
    if (resKindMismatch.status === "error") {
      expect(resKindMismatch.code).toBe("MFA_STATE_INCONSISTENT");
    }
    expect(discard3).not.toHaveBeenCalled();

    // 4. Post-claim pre-unenroll: baseline de factores verificados cambió (FACTOR_1 -> FACTOR_3) -> bloquea e impide unenroll
    mockGetActiveMfaOperation.mockResolvedValueOnce(
      makeOp({
        operationKind: "backup_enroll",
        expectedVerifiedCount: 1,
        baselineVerifiedIds: [FACTOR_1],
        factorId: FACTOR_2,
      }),
    );
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "backup_enroll",
      currentStatus: "discarding",
      lastPhase: "discarding",
      factorId: FACTOR_2,
      baselineVerifiedIds: [FACTOR_1],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });
    const { deps: depsBaselineSwap, discardViaAal1: discard4 } = makeDeps({
      listFactors: vi
        .fn()
        .mockResolvedValueOnce({
          data: {
            all: [makeFactor(FACTOR_1, "verified"), makeFactor(FACTOR_2, "unverified")],
            totp: [makeFactor(FACTOR_1, "verified")],
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            all: [makeFactor(FACTOR_3, "verified"), makeFactor(FACTOR_2, "unverified")],
            totp: [makeFactor(FACTOR_3, "verified")],
          },
          error: null,
        }),
    });
    const resBaselineSwap = await startCoordinatedTotpEnrollment(
      depsBaselineSwap,
      {
        mode: "backup",
        actor: ACTOR_A_AAL2,
        currentPassword: "AdminPassword123!",
        friendlyName: "Nuevo Respaldo",
        discardPendingFactorId: FACTOR_2,
        discardPendingOperationId: OP_ID,
      },
    );
    expect(resBaselineSwap.status).toBe("error");
    if (resBaselineSwap.status === "error") {
      expect(resBaselineSwap.code).toBe("MFA_STATE_INCONSISTENT");
    }
    expect(discard4).not.toHaveBeenCalled();

    // 5. Post-claim pre-unenroll: aparece un factor huérfano externo extra junto al pendiente esperado -> bloquea e impide unenroll
    mockGetActiveMfaOperation.mockResolvedValueOnce(
      makeOp({
        operationKind: "backup_enroll",
        expectedVerifiedCount: 1,
        baselineVerifiedIds: [FACTOR_1],
        factorId: FACTOR_2,
      }),
    );
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: TOKEN_1,
      operationKind: "backup_enroll",
      currentStatus: "discarding",
      lastPhase: "discarding",
      factorId: FACTOR_2,
      baselineVerifiedIds: [FACTOR_1],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });
    const { deps: depsExtraUnverified, discardViaAal1: discard5 } = makeDeps({
      listFactors: vi
        .fn()
        .mockResolvedValueOnce({
          data: {
            all: [makeFactor(FACTOR_1, "verified"), makeFactor(FACTOR_2, "unverified")],
            totp: [makeFactor(FACTOR_1, "verified")],
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            all: [
              makeFactor(FACTOR_1, "verified"),
              makeFactor(FACTOR_2, "unverified"),
              makeFactor(FACTOR_ORPHAN, "unverified"),
            ],
            totp: [makeFactor(FACTOR_1, "verified")],
          },
          error: null,
        }),
    });
    const resExtraUnverified = await startCoordinatedTotpEnrollment(
      depsExtraUnverified,
      {
        mode: "backup",
        actor: ACTOR_A_AAL2,
        currentPassword: "AdminPassword123!",
        friendlyName: "Nuevo Respaldo",
        discardPendingFactorId: FACTOR_2,
        discardPendingOperationId: OP_ID,
      },
    );
    expect(resExtraUnverified.status).toBe("error");
    if (resExtraUnverified.status === "error") {
      expect(resExtraUnverified.code).toBe("MFA_STATE_INCONSISTENT");
    }
    expect(discard5).not.toHaveBeenCalled();
  });

  it("MEDIUM-01: toda finalización envía sessionId verificado en servidor al repositorio SQL", async () => {
    const { deps } = makeDeps();
    await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: ACTOR_A_AAL1,
      currentPassword: "AdminPassword123!",
      friendlyName: "Celular Principal",
    });
    expect(mockFinalizeMfaOperationStep).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: USER_ID,
        sessionId: SESSION_A,
        operationId: OP_ID,
        attemptToken: TOKEN_1,
      }),
    );
  });
});
