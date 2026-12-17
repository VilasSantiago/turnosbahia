/**
 * Capa 2 — Integración de concurrencia del coordinador MFA real de Turnos Bahía
 * (ADR-017, HIGH-01, HIGH-02, HIGH-03, MEDIUM-01, MEDIUM-03).
 *
 * Ejecuta concurrencia real contra PostgreSQL 17 (`private.mfa_operations`) +
 * GoTrue local usando `startCoordinatedTotpEnrollment` y `verifyCoordinatedTotpEnrollment`
 * (NO llamadas crudas al proveedor; aquellas viven separadas en Capa 4).
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import * as schema from "@/db/schema";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { recordAuditLog } from "@/modules/identity/audit.repo";
import { inspectTotpFactors } from "@/modules/identity/mfa";
import {
  startCoordinatedTotpEnrollment,
  verifyCoordinatedTotpEnrollment,
  type MfaCoordinatorDeps,
} from "@/modules/identity/mfa-coordinator";
import { getActiveMfaOperation } from "@/modules/identity/mfa-operations.repo";
import {
  discardUnverifiedTotpFactorViaAal1,
  verifyCurrentPasswordCredential,
} from "@/modules/identity/supabase-server";
import {
  createConfirmedPlatformAdmin,
  createEphemeralSupabaseClient,
  requireSupabaseAdminDbUrl,
  waitForFreshTotpCode,
} from "./mfa-test-helpers";

describe("Capa 2 — Concurrencia del coordinador MFA de Turnos Bahía (PostgreSQL 17 + GoTrue local)", () => {
  let runtimeSql: ReturnType<typeof postgres> | undefined;
  let runtimeDb: RuntimeDb;
  let runtimeEnv: ReturnType<typeof parseRuntimeEnv>;
  let migrationUrl: string;
  let adminDbUrl: string;

  beforeAll(() => {
    runtimeEnv = parseRuntimeEnv(process.env);
    migrationUrl = parseMigrationEnv(process.env).DATABASE_MIGRATION_URL;
    adminDbUrl = requireSupabaseAdminDbUrl();

    // Pool con múltiples conexiones físicas para concurrencia real en PostgreSQL
    runtimeSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 8,
    });
    runtimeDb = drizzle(runtimeSql, { schema });
  });

  afterAll(async () => {
    await runtimeSql?.end({ timeout: 5 });
  });

  function buildDeps(
    supabase: ReturnType<typeof createEphemeralSupabaseClient>,
  ): MfaCoordinatorDeps {
    return {
      db: runtimeDb,
      supabase,
      recordAudit: async (input) => {
        await recordAuditLog(runtimeDb, input);
      },
      verifyCurrentPassword: verifyCurrentPasswordCredential,
      discardViaAal1: discardUnverifiedTotpFactorViaAal1,
    };
  }

  async function signInAndGetSession(
    email: string,
    password: string,
  ): Promise<{
    client: ReturnType<typeof createEphemeralSupabaseClient>;
    sessionId: string;
    aal: "aal1" | "aal2";
  }> {
    const client = createEphemeralSupabaseClient(runtimeEnv);
    const login = await client.auth.signInWithPassword({ email, password });
    expect(login.error).toBeNull();
    const claims = await client.auth.getClaims();
    expect(claims.error).toBeNull();
    const sessionId = claims.data?.claims.session_id;
    expect(typeof sessionId).toBe("string");
    return {
      client,
      sessionId: sessionId as string,
      aal: claims.data?.claims.aal === "aal2" ? "aal2" : "aal1",
    };
  }

  it(
    "5 rondas × 4 startCoordinatedTotpEnrollment('initial') simultáneos: exactamente 1 crea factor (0 excedentes), 3 reciben conflicto y el estado en BD + GoTrue coincide 1 a 1",
    async () => {
      for (let round = 1; round <= 5; round += 1) {
        const admin = await createConfirmedPlatformAdmin({
          runtimeEnv,
          runtimeDb,
          migrationUrl,
          adminDbUrl,
          prefix: `app-conc-init-r${round}`,
          fullName: `Admin Coord Init R${round}`,
        });

        const { client, sessionId, aal } = await signInAndGetSession(
          admin.email,
          admin.password,
        );
        const deps = buildDeps(client);

        const results = await Promise.all([
          startCoordinatedTotpEnrollment(deps, {
            mode: "initial",
            actor: { userId: admin.id, sessionId, email: admin.email, aal },
            currentPassword: admin.password,
            friendlyName: `R${round} Dispositivo 1`,
          }),
          startCoordinatedTotpEnrollment(deps, {
            mode: "initial",
            actor: { userId: admin.id, sessionId, email: admin.email, aal },
            currentPassword: admin.password,
            friendlyName: `R${round} Dispositivo 2`,
          }),
          startCoordinatedTotpEnrollment(deps, {
            mode: "initial",
            actor: { userId: admin.id, sessionId, email: admin.email, aal },
            currentPassword: admin.password,
            friendlyName: `R${round} Dispositivo 3`,
          }),
          startCoordinatedTotpEnrollment(deps, {
            mode: "initial",
            actor: { userId: admin.id, sessionId, email: admin.email, aal },
            currentPassword: admin.password,
            friendlyName: `R${round} Dispositivo 4`,
          }),
        ]);

        const winners = results.filter((r) => r.status === "enrolled");
        const losers = results.filter((r) => r.status === "error");

        expect(winners, `Ronda ${round}: debe haber exactamente 1 ganador`).toHaveLength(1);
        expect(losers, `Ronda ${round}: debe haber exactamente 3 rechazados`).toHaveLength(3);
        for (const loser of losers) {
          if (loser.status === "error") {
            expect([
              "CONFLICT_OPERATION_IN_PROGRESS",
              "PENDING_CONFIRMATION_REQUIRED",
            ]).toContain(loser.code);
          }
        }

        const winner = winners[0]!;
        if (winner.status !== "enrolled") {
          throw new Error("Ganador inválido");
        }

        const live = await inspectTotpFactors(client);
        expect(live.ok).toBe(true);
        if (live.ok) {
          expect(live.verified).toHaveLength(0);
          expect(live.unverified.map((f) => f.id)).toEqual([
            winner.enrollment.factorId,
          ]);
        }

        const activeOp = await getActiveMfaOperation(runtimeDb, admin.id);
        expect(activeOp?.operationId).toBe(winner.enrollment.operationId);
        expect(activeOp?.factorId).toBe(winner.enrollment.factorId);
        expect(activeOp?.status).toBe("awaiting_verification");
      }
    },
    180_000,
  );

  it(
    "5 rondas × 4 startCoordinatedTotpEnrollment('backup') simultáneos: exactamente 1 crea el 2do factor, nunca se superan 2 factores totales en GoTrue",
    async () => {
      for (let round = 1; round <= 5; round += 1) {
        const admin = await createConfirmedPlatformAdmin({
          runtimeEnv,
          runtimeDb,
          migrationUrl,
          adminDbUrl,
          prefix: `app-conc-bkp-r${round}`,
          fullName: `Admin Coord Backup R${round}`,
        });

        const { client, sessionId } = await signInAndGetSession(
          admin.email,
          admin.password,
        );
        const deps = buildDeps(client);

        // Activar factor #1 por el coordinador
        const start1 = await startCoordinatedTotpEnrollment(deps, {
          mode: "initial",
          actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
          currentPassword: admin.password,
          friendlyName: `Principal R${round}`,
        });
        expect(start1.status).toBe("enrolled");
        if (start1.status !== "enrolled") throw new Error("Falló enroll inicial");

        const code1 = await waitForFreshTotpCode(start1.enrollment.secret);
        const verify1 = await verifyCoordinatedTotpEnrollment(deps, {
          mode: "initial",
          actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
          operationId: start1.enrollment.operationId,
          factorId: start1.enrollment.factorId,
          code: code1,
        });
        expect(verify1.status).toBe("success");

        // Lanzar 4 enroll de respaldo simultáneos
        const results = await Promise.all([
          startCoordinatedTotpEnrollment(deps, {
            mode: "backup",
            actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal2" },
            currentPassword: admin.password,
            friendlyName: `Backup R${round} A`,
          }),
          startCoordinatedTotpEnrollment(deps, {
            mode: "backup",
            actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal2" },
            currentPassword: admin.password,
            friendlyName: `Backup R${round} B`,
          }),
          startCoordinatedTotpEnrollment(deps, {
            mode: "backup",
            actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal2" },
            currentPassword: admin.password,
            friendlyName: `Backup R${round} C`,
          }),
          startCoordinatedTotpEnrollment(deps, {
            mode: "backup",
            actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal2" },
            currentPassword: admin.password,
            friendlyName: `Backup R${round} D`,
          }),
        ]);

        const winners = results.filter((r) => r.status === "enrolled");
        expect(winners, `Ronda ${round}: exactamente 1 respaldo ganador`).toHaveLength(1);
        const winner = winners[0]!;
        if (winner.status !== "enrolled") throw new Error("Ganador backup inválido");

        const live = await inspectTotpFactors(client);
        expect(live.ok).toBe(true);
        if (live.ok) {
          expect(live.verified.map((f) => f.id)).toEqual([
            start1.enrollment.factorId,
          ]);
          expect(live.unverified.map((f) => f.id)).toEqual([
            winner.enrollment.factorId,
          ]);
        }
      }
    },
    180_000,
  );

  it(
    "6 rondas de carrera real verify vs discard sobre el mismo factor pendiente en la misma sesión: exclusión mutua 100%, jamás triunfan ambos ni desaparece un factor verificado",
    async () => {
      for (let round = 1; round <= 6; round += 1) {
        const admin = await createConfirmedPlatformAdmin({
          runtimeEnv,
          runtimeDb,
          migrationUrl,
          adminDbUrl,
          prefix: `app-conc-vd-r${round}`,
          fullName: `Admin Verify vs Discard R${round}`,
        });

        const { client, sessionId } = await signInAndGetSession(
          admin.email,
          admin.password,
        );
        const deps = buildDeps(client);

        const started = await startCoordinatedTotpEnrollment(deps, {
          mode: "initial",
          actor: { userId: admin.id, sessionId, email: admin.email, aal: "aal1" },
          currentPassword: admin.password,
          friendlyName: `Carrera VD R${round}`,
        });
        expect(started.status).toBe("enrolled");
        if (started.status !== "enrolled") throw new Error("Falló inicio VD");

        const code = await waitForFreshTotpCode(started.enrollment.secret);

        // Alternar orden de lanzamiento en Promise.all entre rondas pares e impares
        const [verifyRes, discardAndReenrollRes] =
          round % 2 === 1
            ? await Promise.all([
                verifyCoordinatedTotpEnrollment(deps, {
                  mode: "initial",
                  actor: {
                    userId: admin.id,
                    sessionId,
                    email: admin.email,
                    aal: "aal1",
                  },
                  operationId: started.enrollment.operationId,
                  factorId: started.enrollment.factorId,
                  code,
                }),
                startCoordinatedTotpEnrollment(deps, {
                  mode: "initial",
                  actor: {
                    userId: admin.id,
                    sessionId,
                    email: admin.email,
                    aal: "aal1",
                  },
                  currentPassword: admin.password,
                  friendlyName: `Reemplazo VD R${round}`,
                  discardPendingFactorId: started.enrollment.factorId,
                  discardPendingOperationId: started.enrollment.operationId,
                }),
              ])
            : await (async () => {
                const [d, v] = await Promise.all([
                  startCoordinatedTotpEnrollment(deps, {
                    mode: "initial",
                    actor: {
                      userId: admin.id,
                      sessionId,
                      email: admin.email,
                      aal: "aal1",
                    },
                    currentPassword: admin.password,
                    friendlyName: `Reemplazo VD R${round}`,
                    discardPendingFactorId: started.enrollment.factorId,
                    discardPendingOperationId: started.enrollment.operationId,
                  }),
                  verifyCoordinatedTotpEnrollment(deps, {
                    mode: "initial",
                    actor: {
                      userId: admin.id,
                      sessionId,
                      email: admin.email,
                      aal: "aal1",
                    },
                    operationId: started.enrollment.operationId,
                    factorId: started.enrollment.factorId,
                    code,
                  }),
                ]);
                return [v, d] as const;
              })();

        const verifyWon = verifyRes.status === "success";
        const discardWon = discardAndReenrollRes.status === "enrolled";

        // Garantía estricta de exclusión mutua (HIGH-01)
        expect(verifyWon && discardWon, `Ronda ${round}: jamás pueden ganar ambos`).toBe(
          false,
        );
        expect(verifyWon || discardWon, `Ronda ${round}: uno debe ganar`).toBe(true);

        const live = await inspectTotpFactors(client);
        expect(live.ok).toBe(true);
        if (live.ok) {
          if (verifyWon) {
            expect(live.verified.map((f) => f.id)).toEqual([
              started.enrollment.factorId,
            ]);
            expect(live.unverified).toHaveLength(0);
          } else if (discardAndReenrollRes.status === "enrolled") {
            expect(live.verified).toHaveLength(0);
            expect(live.unverified.map((f) => f.id)).toEqual([
              discardAndReenrollRes.enrollment.factorId,
            ]);
            expect(discardAndReenrollRes.enrollment.factorId).not.toBe(
              started.enrollment.factorId,
            );
          }
        }
      }
    },
    180_000,
  );

  it(
    "HIGH-02 y HIGH-03: vinculación estricta a session_id (otra sesión recibe SESSION_MISMATCH) y rechazo fail-closed de factores huérfanos creados externamente",
    async () => {
      // 1. HIGH-02: Sesión A inicia enrolamiento; Sesión B intenta verificar y descartar -> SESSION_MISMATCH
      const adminA = await createConfirmedPlatformAdmin({
        runtimeEnv,
        runtimeDb,
        migrationUrl,
        adminDbUrl,
        prefix: "app-conc-sess",
        fullName: "Admin Aislamiento Sesión",
      });

      const sessA = await signInAndGetSession(adminA.email, adminA.password);
      const sessB = await signInAndGetSession(adminA.email, adminA.password);
      expect(sessA.sessionId).not.toBe(sessB.sessionId);

      const started = await startCoordinatedTotpEnrollment(
        buildDeps(sessA.client),
        {
          mode: "initial",
          actor: {
            userId: adminA.id,
            sessionId: sessA.sessionId,
            email: adminA.email,
            aal: "aal1",
          },
          currentPassword: adminA.password,
          friendlyName: "Solo Sesión A",
        },
      );
      expect(started.status).toBe("enrolled");
      if (started.status !== "enrolled") throw new Error("Falló enroll Sesión A");

      const codeA = await waitForFreshTotpCode(started.enrollment.secret);

      const crossVerify = await verifyCoordinatedTotpEnrollment(
        buildDeps(sessB.client),
        {
          mode: "initial",
          actor: {
            userId: adminA.id,
            sessionId: sessB.sessionId,
            email: adminA.email,
            aal: "aal1",
          },
          operationId: started.enrollment.operationId,
          factorId: started.enrollment.factorId,
          code: codeA,
        },
      );
      expect(crossVerify.status).toBe("error");
      if (crossVerify.status === "error") {
        expect(crossVerify.code).toBe("SESSION_MISMATCH");
      }

      const crossDiscard = await startCoordinatedTotpEnrollment(
        buildDeps(sessB.client),
        {
          mode: "initial",
          actor: {
            userId: adminA.id,
            sessionId: sessB.sessionId,
            email: adminA.email,
            aal: "aal1",
          },
          currentPassword: adminA.password,
          friendlyName: "Intento Sesión B",
          discardPendingFactorId: started.enrollment.factorId,
          discardPendingOperationId: started.enrollment.operationId,
        },
      );
      expect(crossDiscard.status).toBe("error");
      if (crossDiscard.status === "error") {
        expect(crossDiscard.code).toBe("SESSION_MISMATCH");
      }

      // Sesión A todavía puede confirmar normalmente su propia operación
      const ownVerify = await verifyCoordinatedTotpEnrollment(
        buildDeps(sessA.client),
        {
          mode: "initial",
          actor: {
            userId: adminA.id,
            sessionId: sessA.sessionId,
            email: adminA.email,
            aal: "aal1",
          },
          operationId: started.enrollment.operationId,
          factorId: started.enrollment.factorId,
          code: codeA,
        },
      );
      expect(ownVerify.status).toBe("success");

      // 2. HIGH-03: Factor `unverified` creado externamente fuera de Turnos Bahía
      const adminOrphan = await createConfirmedPlatformAdmin({
        runtimeEnv,
        runtimeDb,
        migrationUrl,
        adminDbUrl,
        prefix: "app-conc-orphan",
        fullName: "Admin Huérfano Externo",
      });
      const sessOrphan = await signInAndGetSession(
        adminOrphan.email,
        adminOrphan.password,
      );

      // Crear factor directamente contra GoTrue sin pasar por el coordinador
      const directEnroll = await sessOrphan.client.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Externo",
        friendlyName: "Huérfano Externo",
      });
      expect(directEnroll.error).toBeNull();
      const orphanId = directEnroll.data!.id;

      const startWithOrphan = await startCoordinatedTotpEnrollment(
        buildDeps(sessOrphan.client),
        {
          mode: "initial",
          actor: {
            userId: adminOrphan.id,
            sessionId: sessOrphan.sessionId,
            email: adminOrphan.email,
            aal: "aal1",
          },
          currentPassword: adminOrphan.password,
          friendlyName: "Nuevo Enrolamiento",
          // Incluso intentando pasar su factorId, jamás se adopta ni elimina
          discardPendingFactorId: orphanId,
        },
      );
      expect(startWithOrphan.status).toBe("error");
      if (startWithOrphan.status === "error") {
        expect(startWithOrphan.code).toBe("EXTERNAL_ORPHAN_FACTOR");
      }

      // Confirmar que el factor huérfano externo NO fue eliminado automáticamente
      const afterCheck = await inspectTotpFactors(sessOrphan.client);
      expect(afterCheck.ok).toBe(true);
      if (afterCheck.ok) {
        expect(afterCheck.unverified.map((f) => f.id)).toContain(orphanId);
      }
    },
    120_000,
  );
});
