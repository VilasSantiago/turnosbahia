/**
 * Capa 5 — Integración de recuperación ante fallos y reconciliación real contra PostgreSQL 17
 * (`private.mfa_operations`, ADR-017, HIGH-01, HIGH-02, HIGH-03, MEDIUM-01).
 *
 * Inyecta fallos controlados sobre la frontera HTTP del proveedor manteniendo PostgreSQL 17 real
 * para validar:
 * 1. Timeout remoto -> `uncertain_remote`, lectura sin cambios NO libera la operación,
 *    y tras 3 reconciliaciones inconcluyentes escala a bloqueo persistente `blocked_inconsistent`.
 * 2. Fencing token (`attempt_token`): respuesta tardía/zombie devuelve `applied: false` y
 *    no sobreescribe una operación ya reclamada o resuelta.
 * 3. Caída de proceso con `in_flight_expires_at` expirado -> reconciliación de solo lectura
 *    detecta el factor realmente creado o verificado.
 * 4. Post-check fallido (factor desaparecido o claims sin AAL2) -> `blocked_inconsistent` persistente.
 * 5. Procedimiento administrativo CLI fuera de banda `resolveBlockedMfaOperation` ->
 *    `resolved_admin` + auditoría inmutable `cli.mfa_operation.resolved` + desbloqueo limpio.
 */
import { randomUUID } from "node:crypto";
import type { Factor } from "@supabase/supabase-js";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import * as schema from "@/db/schema";
import {
  quarantineMfaOperation,
  resolveBlockedMfaOperation,
} from "@/db/resolve-mfa-operation";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import {
  listRecentAuditLogs,
  recordAuditLog,
} from "@/modules/identity/audit.repo";
import {
  MfaProviderTimeoutError,
  reconcileCoordinatedMfaOperation,
  startCoordinatedTotpEnrollment,
  verifyCoordinatedTotpEnrollment,
  type MfaCoordinatorDeps,
  type MfaCoordinatorSupabaseClient,
} from "@/modules/identity/mfa-coordinator";
import {
  beginMfaEnrollOperation,
  claimMfaOperationStep,
  finalizeMfaOperationStep,
  getActiveMfaOperation,
} from "@/modules/identity/mfa-operations.repo";
import {
  createConfirmedPlatformAdmin,
  requireSupabaseAdminDbUrl,
} from "./mfa-test-helpers";

function makeFactor(
  id: string,
  status: "verified" | "unverified",
  friendlyName = "Factor Prueba",
): Factor {
  return {
    id,
    factor_type: "totp",
    status,
    friendly_name: friendlyName,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

describe("Capa 5 — Recuperación ante fallos, fencing tokens y resolución administrativa CLI sobre PostgreSQL 17 real", () => {
  let runtimeSql: ReturnType<typeof postgres> | undefined;
  let migratorSql: ReturnType<typeof postgres> | undefined;
  let runtimeDb: RuntimeDb;
  let runtimeEnv: ReturnType<typeof parseRuntimeEnv>;
  let migrationUrl: string;
  let adminDbUrl: string;

  beforeAll(() => {
    runtimeEnv = parseRuntimeEnv(process.env);
    migrationUrl = parseMigrationEnv(process.env).DATABASE_MIGRATION_URL;
    adminDbUrl = requireSupabaseAdminDbUrl();

    runtimeSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 4,
    });
    migratorSql = postgres(migrationUrl, {
      prepare: false,
      max: 1,
    });
    runtimeDb = drizzle(runtimeSql, { schema });
  });

  afterAll(async () => {
    await runtimeSql?.end({ timeout: 5 });
    await migratorSql?.end({ timeout: 5 });
  });

  it("HIGH-01 + MEDIUM-01: timeout remoto -> uncertain_remote -> 3 reconciliaciones inconcluyentes -> blocked_inconsistent persistente -> resolución CLI auditada", async () => {
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "fault-timeout",
      fullName: "Admin Fault Timeout",
    });
    const sessionId = randomUUID();

    // Proveedor simulado: enroll() cuelga hasta exceder timeout (50 ms); listFactors() siempre devuelve vacío
    const hangingSupabase: MfaCoordinatorSupabaseClient = {
      auth: {
        getClaims: async () => ({
          data: { claims: { sub: admin.id, session_id: sessionId, aal: "aal1" } },
          error: null,
        }),
        mfa: {
          listFactors: async () => ({
            data: { all: [], totp: [] },
            error: null,
          }),
          enroll: async () =>
            await new Promise(() => {
              // Simula respuesta remota colgada más allá del timeout cliente
            }),
          challengeAndVerify: async () => ({ data: null, error: null }),
        },
      },
    };

    const deps: MfaCoordinatorDeps = {
      db: runtimeDb,
      supabase: hangingSupabase,
      recordAudit: async (input) => {
        await recordAuditLog(runtimeDb, input);
      },
      verifyCurrentPassword: async () => true,
      discardViaAal1: async () => ({ ok: true }),
      providerTimeoutMs: 50,
    };

    // 1. Timeout en enroll() -> uncertain_remote (NO failed ni liberado)
    const startRes = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      currentPassword: admin.password,
      friendlyName: "Celular Timeout",
    });
    expect(startRes.status).toBe("error");
    if (startRes.status === "error") {
      expect(startRes.code).toBe("REMOTE_UNCERTAIN");
    }

    const opAfterTimeout = await getActiveMfaOperation(runtimeDb, admin.id);
    expect(opAfterTimeout?.status).toBe("uncertain_remote");
    expect(opAfterTimeout?.reconcileAttempts).toBe(0);
    const opId = opAfterTimeout!.operationId;

    // 2. Nuevo intento de enroll mientras está uncertain_remote -> bloqueado
    const retryWhileUncertain = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      currentPassword: admin.password,
      friendlyName: "Reintento Prematuro",
    });
    expect(retryWhileUncertain.status).toBe("error");
    if (retryWhileUncertain.status === "error") {
      expect(retryWhileUncertain.code).toBe("REMOTE_UNCERTAIN");
    }

    // 3. Reconciliación 1 y 2 con lectura sin cambios -> NO liberan la operación (HIGH-01)
    const rec1 = await reconcileCoordinatedMfaOperation(deps, {
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      operationId: opId,
    });
    expect(rec1.code).toBe("RECONCILE_INCONCLUSIVE");
    expect(rec1.finalStatus).toBe("uncertain_remote");

    const rec2 = await reconcileCoordinatedMfaOperation(deps, {
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      operationId: opId,
    });
    expect(rec2.code).toBe("RECONCILE_INCONCLUSIVE");
    expect(rec2.finalStatus).toBe("uncertain_remote");

    // 4. Reconciliación 3 sin cambios -> escala automáticamente a blocked_inconsistent persistente
    const rec3 = await reconcileCoordinatedMfaOperation(deps, {
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      operationId: opId,
    });
    expect(rec3.code).toBe("MFA_STATE_INCONSISTENT");
    expect(rec3.finalStatus).toBe("blocked_inconsistent");

    const opBlocked = await getActiveMfaOperation(runtimeDb, admin.id);
    expect(opBlocked?.status).toBe("blocked_inconsistent");
    expect(opBlocked?.reconcileAttempts).toBe(3);

    // 5. MEDIUM-01: blocked_inconsistent impide nuevas operaciones incluso llamando directo a begin_mfa_enroll_operation
    const beginWhileBlocked = await beginMfaEnrollOperation(runtimeDb, {
      userId: admin.id,
      sessionId,
      kind: "initial_enroll",
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
    });
    expect(beginWhileBlocked.outcome).toBe("blocked_inconsistent");

    // 6. Resolución administrativa CLI fuera de banda (solo migrador) -> resolved_admin + audit_logs
    const resolved = await resolveBlockedMfaOperation({
      userId: admin.id,
      operationId: opId,
      reason: "verificado-en-supabase-sin-factor-creado",
      migrationDbUrl: migrationUrl,
    });
    expect(resolved.resolved).toBe(true);
    expect(resolved.previousStatus).toBe("blocked_inconsistent");
    expect(resolved.auditLogId).not.toBeNull();

    const opAfterResolve = await getActiveMfaOperation(runtimeDb, admin.id);
    expect(opAfterResolve).toBeNull();

    // Verificar registro inmutable en public.audit_logs
    const auditLogs = await listRecentAuditLogs(runtimeDb, {
      actorUserId: admin.id,
      actorAal: "aal2",
      limit: 30,
    });
    const cliEntry = auditLogs.find((row) => row.id === resolved.auditLogId);
    expect(cliEntry?.action).toBe("cli.mfa_operation.resolved");
    expect(cliEntry?.actorRole).toBe("cli_bootstrap");
    expect(cliEntry?.targetId).toBe(opId);
  });

  it("HIGH-01: fencing token (attempt_token) invalida respuesta tardía tras caída en starting_enroll y JAMÁS adopta un factor pendiente de procedencia no probada", async () => {
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "fault-fence",
      fullName: "Admin Fault Fence",
    });
    const sessionId = randomUUID();
    const unprovenFactorId = randomUUID();

    // 1. Proceso A adquiere starting_enroll (factor_id = NULL) y "muere" antes de finalizar
    const begun = await beginMfaEnrollOperation(runtimeDb, {
      userId: admin.id,
      sessionId,
      kind: "initial_enroll",
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      inFlightSeconds: 15,
    });
    expect(begun.outcome).toBe("acquired");
    if (begun.outcome !== "acquired") throw new Error("Falló begin");

    // Simular vencimiento de in_flight_expires_at (caída de proceso > deadline) vía migrador
    await migratorSql!`
      UPDATE private.mfa_operations
      SET in_flight_expires_at = now() - interval '5 seconds'
      WHERE operation_id = ${begun.operationId}::uuid
    `;

    // 2. Proceso B ejecuta reconciliación de solo lectura y observa 1 factor unverified
    //    cuya procedencia NO puede demostrarse (factor_id era NULL antes del timeout):
    //    NO adopta el factor ni habilita descarte autónomo; mantiene `uncertain_remote`.
    const reconcileSupabase: MfaCoordinatorSupabaseClient = {
      auth: {
        getClaims: async () => ({
          data: { claims: { sub: admin.id, session_id: sessionId, aal: "aal1" } },
          error: null,
        }),
        mfa: {
          listFactors: async () => ({
            data: {
              all: [makeFactor(unprovenFactorId, "unverified", "Factor Sin Probar")],
              totp: [],
            },
            error: null,
          }),
          enroll: async () => {
            throw new Error("NO debe llamar enroll durante reconciliación");
          },
          challengeAndVerify: async () => {
            throw new Error("NO debe llamar verify durante reconciliación");
          },
        },
      },
    };

    const reconcileDeps: MfaCoordinatorDeps = {
      db: runtimeDb,
      supabase: reconcileSupabase,
      recordAudit: async (input) => {
        await recordAuditLog(runtimeDb, input);
      },
      verifyCurrentPassword: async () => true,
      discardViaAal1: async () => ({ ok: true }),
    };

    const rec1 = await reconcileCoordinatedMfaOperation(reconcileDeps, {
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      operationId: begun.operationId,
    });
    expect(rec1.status).toBe("error");
    expect(rec1.code).toBe("RECONCILE_INCONCLUSIVE");
    expect(rec1.finalStatus).toBe("uncertain_remote");

    // 3. Proceso A "despierta" tarde con su viejo attempt_token e intenta finalizar -> FENCED (`applied: false`)
    const zombieFinalize = await finalizeMfaOperationStep(runtimeDb, {
      userId: admin.id,
      sessionId,
      operationId: begun.operationId,
      attemptToken: begun.attemptToken,
      nextStatus: "failed",
      errorCode: "ZOMBIE_LATE_WRITE",
    });
    expect(zombieFinalize.applied).toBe(false);
    expect(zombieFinalize.finalStatus).toBeNull();

    // 4. Confirmar que el factor NO fue adoptado (`factorId === null`) y que el 3er intento escala a blocked_inconsistent
    const afterRec1 = await getActiveMfaOperation(runtimeDb, admin.id);
    expect(afterRec1?.status).toBe("uncertain_remote");
    expect(afterRec1?.factorId).toBeNull();
    expect(afterRec1?.lastErrorCode).toBe("UNCERTAIN_ENROLL_UNPROVEN_FACTOR");

    const rec2 = await reconcileCoordinatedMfaOperation(reconcileDeps, {
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      operationId: begun.operationId,
    });
    expect(rec2.code).toBe("RECONCILE_INCONCLUSIVE");
    expect(rec2.finalStatus).toBe("uncertain_remote");

    const rec3 = await reconcileCoordinatedMfaOperation(reconcileDeps, {
      actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
      operationId: begun.operationId,
    });
    expect(rec3.code).toBe("MFA_STATE_INCONSISTENT");
    expect(rec3.finalStatus).toBe("blocked_inconsistent");

    const blockedOp = await getActiveMfaOperation(runtimeDb, admin.id);
    expect(blockedOp?.status).toBe("blocked_inconsistent");
    expect(blockedOp?.factorId).toBeNull();
  });

  it("HIGH-01 + HIGH-03: post-check detecta desaparición inesperada del factor tras challengeAndVerify y bloquea en blocked_inconsistent", async () => {
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "fault-postcheck",
      fullName: "Admin Fault Postcheck",
    });
    const sessionId = randomUUID();
    const factorId = randomUUID();

    // Crear operación en awaiting_verification sobre factorId
    const begun = await beginMfaEnrollOperation(runtimeDb, {
      userId: admin.id,
      sessionId,
      kind: "initial_enroll",
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
    });
    if (begun.outcome !== "acquired") throw new Error("Falló begin");

    const toAwaiting = await finalizeMfaOperationStep(runtimeDb, {
      userId: admin.id,
      sessionId,
      operationId: begun.operationId,
      attemptToken: begun.attemptToken,
      nextStatus: "awaiting_verification",
      factorId,
      awaitingSeconds: 600,
    });
    expect(toAwaiting.applied).toBe(true);

    // Simular: pre-check ve el factor unverified, challengeAndVerify dice OK,
    // pero en el post-check el factor desapareció (ej. eliminado externamente en carrera)
    let listCall = 0;
    const disappearingSupabase: MfaCoordinatorSupabaseClient = {
      auth: {
        getClaims: async () => ({
          data: { claims: { sub: admin.id, session_id: sessionId, aal: "aal2" } },
          error: null,
        }),
        mfa: {
          listFactors: async () => {
            listCall += 1;
            if (listCall === 1) {
              return {
                data: {
                  all: [makeFactor(factorId, "unverified")],
                  totp: [],
                },
                error: null,
              };
            }
            // Post-check: el factor desapareció de GoTrue
            return { data: { all: [], totp: [] }, error: null };
          },
          enroll: async () => {
            throw new MfaProviderTimeoutError(10);
          },
          challengeAndVerify: async () => ({ data: { ok: true }, error: null }),
        },
      },
    };

    const verifyRes = await verifyCoordinatedTotpEnrollment(
      {
        db: runtimeDb,
        supabase: disappearingSupabase,
        recordAudit: async (input) => {
          await recordAuditLog(runtimeDb, input);
        },
        verifyCurrentPassword: async () => true,
        discardViaAal1: async () => ({ ok: true }),
      },
      {
        mode: "initial",
        actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
        operationId: begun.operationId,
        factorId,
        code: "123456",
      },
    );

    expect(verifyRes.status).toBe("error");
    if (verifyRes.status === "error") {
      expect(verifyRes.code).toBe("POSTCHECK_FAILED");
    }

    const blockedOp = await getActiveMfaOperation(runtimeDb, admin.id);
    expect(blockedOp?.status).toBe("blocked_inconsistent");
    expect(blockedOp?.lastErrorCode).toBe("POSTCHECK_FACTOR_STATE_MISMATCH");
  });

  it("HIGH-02 y MEDIUM-01: impide resolver operaciones activas/in-flight, exige cuarentena previa preservando exclusión, valida session_id en finalize e impide sustituir factor_id", async () => {
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "fault-h2-m1",
      fullName: "Admin H2 M1",
    });
    const sessionA = randomUUID();
    const sessionB = randomUUID();
    const factor1 = randomUUID();
    const factor2 = randomUUID();

    // 1. Operación in-flight activa (`starting_enroll` con in_flight_expires_at > now()):
    //    ni resolve NI quarantine pueden liberarla o interferir mientras corre.
    const begun = await beginMfaEnrollOperation(runtimeDb, {
      userId: admin.id,
      sessionId: sessionA,
      kind: "initial_enroll",
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
      inFlightSeconds: 60,
    });
    expect(begun.outcome).toBe("acquired");
    if (begun.outcome !== "acquired") throw new Error("Falló begin");

    const resolveActiveInFlight = await resolveBlockedMfaOperation({
      userId: admin.id,
      operationId: begun.operationId,
      reason: "intento-sobre-in-flight-activo",
      migrationDbUrl: migrationUrl,
    });
    expect(resolveActiveInFlight.resolved).toBe(false);
    expect(resolveActiveInFlight.previousStatus).toBe("starting_enroll");

    const quarantineActiveInFlight = await quarantineMfaOperation({
      userId: admin.id,
      operationId: begun.operationId,
      reason: "intento-cuarentena-in-flight-activo",
      migrationDbUrl: migrationUrl,
    });
    expect(quarantineActiveInFlight.outcome).toBe("in_flight_active");
    expect(quarantineActiveInFlight.previousStatus).toBe("starting_enroll");

    // 2. MEDIUM-01: finalize con session_id de otra sesión (aun con attemptToken correcto) -> applied: false
    const wrongSessionFinalize = await finalizeMfaOperationStep(runtimeDb, {
      userId: admin.id,
      sessionId: sessionB,
      operationId: begun.operationId,
      attemptToken: begun.attemptToken,
      nextStatus: "awaiting_verification",
      factorId: factor1,
    });
    expect(wrongSessionFinalize.applied).toBe(false);

    // Finalizar legítimamente `starting_enroll -> awaiting_verification` vinculando factor1
    const linked = await finalizeMfaOperationStep(runtimeDb, {
      userId: admin.id,
      sessionId: sessionA,
      operationId: begun.operationId,
      attemptToken: begun.attemptToken,
      nextStatus: "awaiting_verification",
      factorId: factor1,
      awaitingSeconds: 600,
    });
    expect(linked.applied).toBe(true);

    // 3. MEDIUM-01: intentar sustituir factor1 ya vinculado por factor2 durante verify -> SQLSTATE 22023
    const verifyClaim = await claimMfaOperationStep(runtimeDb, {
      userId: admin.id,
      sessionId: sessionA,
      operationId: begun.operationId,
      action: "verify",
      expectedFactorId: factor1,
    });
    expect(verifyClaim.outcome).toBe("acquired");
    if (verifyClaim.outcome !== "acquired" || !verifyClaim.attemptToken) {
      throw new Error("Falló verifyClaim");
    }

    await expect(
      finalizeMfaOperationStep(runtimeDb, {
        userId: admin.id,
        sessionId: sessionA,
        operationId: begun.operationId,
        attemptToken: verifyClaim.attemptToken,
        nextStatus: "completed",
        factorId: factor2,
      }),
    ).rejects.toMatchObject({ cause: { code: "22023" } });

    // También el trigger de tabla bloquea UPDATE directo de factor_id incluso por migrador (22023)
    await expect(
      migratorSql!`
        UPDATE private.mfa_operations
        SET factor_id = ${factor2}::uuid
        WHERE operation_id = ${begun.operationId}::uuid
      `,
    ).rejects.toMatchObject({ code: "22023" });

    // Volver a `awaiting_verification` (simulando sesión perdida / QR abandonado)
    const backToAwaiting = await finalizeMfaOperationStep(runtimeDb, {
      userId: admin.id,
      sessionId: sessionA,
      operationId: begun.operationId,
      attemptToken: verifyClaim.attemptToken,
      nextStatus: "awaiting_verification",
      factorId: factor1,
      errorCode: "INVALID_TOTP_CODE",
    });
    expect(backToAwaiting.applied).toBe(true);

    // 4. HIGH-02: sesión perdida (`awaiting_verification`): resolve directo RECHAZADO;
    //    quarantine -> blocked_inconsistent (preserva exclusión + audita) -> resolve -> resolved_admin!
    const resolveAwaitingDirect = await resolveBlockedMfaOperation({
      userId: admin.id,
      operationId: begun.operationId,
      reason: "intento-directo-sin-cuarentena",
      migrationDbUrl: migrationUrl,
    });
    expect(resolveAwaitingDirect.resolved).toBe(false);
    expect(resolveAwaitingDirect.previousStatus).toBe("awaiting_verification");

    const quarantined = await quarantineMfaOperation({
      userId: admin.id,
      operationId: begun.operationId,
      reason: "sesion-perdida-cuarentena-controlada",
      migrationDbUrl: migrationUrl,
    });
    expect(quarantined.outcome).toBe("quarantined");
    expect(quarantined.previousStatus).toBe("awaiting_verification");
    expect(quarantined.auditLogId).not.toBeNull();

    // Confirmar que la exclusión sigue vigente mientras está en cuarentena (`blocked_inconsistent`)
    const blockedDuringQuarantine = await beginMfaEnrollOperation(runtimeDb, {
      userId: admin.id,
      sessionId: sessionB,
      kind: "initial_enroll",
      baselineVerifiedIds: [],
      baselineUnverifiedIds: [],
    });
    expect(blockedDuringQuarantine.outcome).toBe("blocked_inconsistent");

    // Ahora sí: tras regularización en Supabase Auth, resolve cierra definitivamente
    const resolved = await resolveBlockedMfaOperation({
      userId: admin.id,
      operationId: begun.operationId,
      reason: "regularizado-en-supabase-auth",
      migrationDbUrl: migrationUrl,
    });
    expect(resolved.resolved).toBe(true);
    expect(resolved.previousStatus).toBe("blocked_inconsistent");
    expect(resolved.auditLogId).not.toBeNull();

    const auditLogs = await listRecentAuditLogs(runtimeDb, {
      actorUserId: admin.id,
      actorAal: "aal2",
      limit: 30,
    });
    expect(
      auditLogs.some(
        (r) =>
          r.id === quarantined.auditLogId &&
          r.action === "cli.mfa_operation.quarantined",
      ),
    ).toBe(true);
    expect(
      auditLogs.some(
        (r) =>
          r.id === resolved.auditLogId &&
          r.action === "cli.mfa_operation.resolved",
      ),
    ).toBe(true);
  });
});
