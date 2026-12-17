/**
 * Capa 4 — Caracterización de limitaciones conocidas del proveedor GoTrue (`gotrue:v2.199.0`).
 *
 * IMPORTANTE (MEDIUM-03):
 * - Estas pruebas llaman DIRECTAMENTE a la API de Supabase Auth (sin pasar por la capa de
 *   coordinación de Turnos Bahía) y conservan íntegras TODAS sus aserciones originales sin
 *   debilitar ni ocultar resultados fallidos.
 * - En `gotrue:v2.199.0`, estas dos pruebas caracterizan dos TOCTOU conocidos del proveedor
 *   (`POST /verify` vs `DELETE /factors/{id}` en `AAL1`, y 4 `enroll()` simultáneos excediendo
 *   `max_enrolled_factors = 2`). Si un futuro upgrade oficial de Supabase Auth corrige dichos
 *   TOCTOU, estas sondas pasarán a verde automáticamente.
 * - Las garantías reales de concurrencia de Turnos Bahía se verifican por separado en
 *   `tests/integration/mfa-app-concurrency.test.ts` (`npm run test:integration:app`).
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import * as schema from "@/db/schema";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { inspectTotpFactors } from "@/modules/identity/mfa";
import { discardUnverifiedTotpFactorViaAal1 } from "@/modules/identity/supabase-server";
import {
  createConfirmedPlatformAdmin,
  createEphemeralSupabaseClient,
  requireSupabaseAdminDbUrl,
  waitForFreshTotpCode,
} from "./mfa-test-helpers";

describe("Capa 4 — Caracterización directa de limitaciones conocidas de GoTrue (HIGH-01 y HIGH-02 sobre proveedor)", () => {
  let runtimeSql: ReturnType<typeof postgres> | undefined;
  let runtimeDb: RuntimeDb;
  let runtimeEnv: ReturnType<typeof parseRuntimeEnv>;
  let migrationUrl: string;
  let adminDbUrl: string;

  beforeAll(() => {
    runtimeEnv = parseRuntimeEnv(process.env);
    const migrationEnv = parseMigrationEnv(process.env);
    migrationUrl = migrationEnv.DATABASE_MIGRATION_URL;
    adminDbUrl = requireSupabaseAdminDbUrl();

    runtimeSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 1,
    });
    runtimeDb = drizzle(runtimeSql, { schema });
  });

  afterAll(async () => {
    await runtimeSql?.end({ timeout: 5 });
  });

  it(
    "HIGH-01 (proveedor directo) — concurrencia real entre confirmación (verify) y descarte AAL1 (unenroll) del mismo factor pendiente con sesiones independientes",
    async () => {
      const makeClient = () => createEphemeralSupabaseClient(runtimeEnv);

      interface DiscardRaceRoundReport {
        round: number;
        scenario:
          | "tight-initial-verify-first"
          | "tight-initial-discard-first"
          | "tight-backup-verify-first"
          | "tight-backup-discard-first"
          | "helper-initial-concurrent"
          | "helper-backup-concurrent";
        factorId: string;
        verifyOk: boolean;
        verifyErrorCode: string | null;
        verifyErrorStatus: number | null;
        discardOk: boolean;
        discardOutcome: string;
        discardErrorCode: string | null;
        finalStatus: "verified" | "unverified" | "absent";
        finalVerifiedCount: number;
      }

      const reports: DiscardRaceRoundReport[] = [];

      const tightScenarios: Array<{
        scenario:
          | "tight-initial-verify-first"
          | "tight-initial-discard-first"
          | "tight-backup-verify-first"
          | "tight-backup-discard-first";
        withPrimaryFactor: boolean;
        discardFirstInPromiseAll: boolean;
      }> = [
        {
          scenario: "tight-initial-verify-first",
          withPrimaryFactor: false,
          discardFirstInPromiseAll: false,
        },
        {
          scenario: "tight-initial-discard-first",
          withPrimaryFactor: false,
          discardFirstInPromiseAll: true,
        },
        {
          scenario: "tight-initial-discard-first",
          withPrimaryFactor: false,
          discardFirstInPromiseAll: true,
        },
        {
          scenario: "tight-backup-verify-first",
          withPrimaryFactor: true,
          discardFirstInPromiseAll: false,
        },
        {
          scenario: "tight-backup-discard-first",
          withPrimaryFactor: true,
          discardFirstInPromiseAll: true,
        },
        {
          scenario: "tight-backup-discard-first",
          withPrimaryFactor: true,
          discardFirstInPromiseAll: true,
        },
      ];

      // A. 6 rondas de carrera HTTP ajustada (POST /verify vs DELETE /factors/{id} en el mismo tick)
      for (let i = 0; i < tightScenarios.length; i += 1) {
        const cfg = tightScenarios[i]!;
        const admin = await createConfirmedPlatformAdmin({
          runtimeEnv,
          runtimeDb,
          migrationUrl,
          adminDbUrl,
          prefix: `prov-h1-r${i + 1}`,
          fullName: `Admin Carrera H1 ${i + 1}`,
        });

        const cVerify = makeClient();
        const loginVerify = await cVerify.auth.signInWithPassword({
          email: admin.email,
          password: admin.password,
        });
        expect(loginVerify.error).toBeNull();
        expect(loginVerify.data.user?.id).toBe(admin.id);

        if (cfg.withPrimaryFactor) {
          const e1 = await cVerify.auth.mfa.enroll({
            factorType: "totp",
            issuer: "Turnos Bahia",
            friendlyName: `H1 Primary R${i + 1}`,
          });
          expect(e1.error).toBeNull();
          const c1 = await waitForFreshTotpCode(e1.data!.totp.secret);
          const v1 = await cVerify.auth.mfa.challengeAndVerify({
            factorId: e1.data!.id,
            code: c1,
          });
          expect(v1.error).toBeNull();
        }

        const pendingEnroll = await cVerify.auth.mfa.enroll({
          factorType: "totp",
          issuer: "Turnos Bahia",
          friendlyName: `H1 Pending R${i + 1}`,
        });
        expect(pendingEnroll.error).toBeNull();
        const factorId = pendingEnroll.data!.id;
        const secret = pendingEnroll.data!.totp.secret;

        const challenge = await cVerify.auth.mfa.challenge({ factorId });
        expect(challenge.error).toBeNull();
        const challengeId = challenge.data!.id;
        const code = await waitForFreshTotpCode(secret);

        const cDiscardAal1 = makeClient();
        const loginDiscard = await cDiscardAal1.auth.signInWithPassword({
          email: admin.email,
          password: admin.password,
        });
        expect(loginDiscard.error).toBeNull();
        expect(loginDiscard.data.user?.id).toBe(admin.id);
        const discardClaims = await cDiscardAal1.auth.getClaims();
        expect(discardClaims.error).toBeNull();
        expect(discardClaims.data?.claims.sub).toBe(admin.id);
        expect(discardClaims.data?.claims.aal).toBe("aal1");

        let verifyRes: Awaited<ReturnType<typeof cVerify.auth.mfa.verify>>;
        let unenrollRes: Awaited<
          ReturnType<typeof cDiscardAal1.auth.mfa.unenroll>
        >;
        try {
          if (cfg.discardFirstInPromiseAll) {
            [unenrollRes, verifyRes] = await Promise.all([
              cDiscardAal1.auth.mfa.unenroll({ factorId }),
              cVerify.auth.mfa.verify({ factorId, challengeId, code }),
            ]);
          } else {
            [verifyRes, unenrollRes] = await Promise.all([
              cVerify.auth.mfa.verify({ factorId, challengeId, code }),
              cDiscardAal1.auth.mfa.unenroll({ factorId }),
            ]);
          }
        } finally {
          await cDiscardAal1.auth.signOut({ scope: "local" });
        }

        const finalInspection = await inspectTotpFactors(cVerify);
        expect(finalInspection.ok).toBe(true);
        const finalStatus: "verified" | "unverified" | "absent" =
          finalInspection.ok &&
          finalInspection.verified.some((f) => f.id === factorId)
            ? "verified"
            : finalInspection.ok &&
                finalInspection.unverified.some((f) => f.id === factorId)
              ? "unverified"
              : "absent";

        reports.push({
          round: i + 1,
          scenario: cfg.scenario,
          factorId,
          verifyOk: !verifyRes.error,
          verifyErrorCode: verifyRes.error?.code ?? null,
          verifyErrorStatus: verifyRes.error?.status ?? null,
          discardOk: !unenrollRes.error,
          discardOutcome: unenrollRes.error ? "error" : "ok",
          discardErrorCode: unenrollRes.error?.code ?? null,
          finalStatus,
          finalVerifiedCount: finalInspection.ok
            ? finalInspection.verified.length
            : -1,
        });
      }

      // B. 2 rondas concurrentes usando el helper `discardUnverifiedTotpFactorViaAal1`
      const helperScenarios: Array<{
        scenario: "helper-initial-concurrent" | "helper-backup-concurrent";
        withPrimaryFactor: boolean;
      }> = [
        { scenario: "helper-initial-concurrent", withPrimaryFactor: false },
        { scenario: "helper-backup-concurrent", withPrimaryFactor: true },
      ];

      for (let j = 0; j < helperScenarios.length; j += 1) {
        const cfg = helperScenarios[j]!;
        const roundNum = tightScenarios.length + j + 1;
        const admin = await createConfirmedPlatformAdmin({
          runtimeEnv,
          runtimeDb,
          migrationUrl,
          adminDbUrl,
          prefix: `prov-h1-helper-${j + 1}`,
          fullName: `Admin Helper H1 ${j + 1}`,
        });

        const cVerify = makeClient();
        const loginVerify = await cVerify.auth.signInWithPassword({
          email: admin.email,
          password: admin.password,
        });
        expect(loginVerify.error).toBeNull();

        if (cfg.withPrimaryFactor) {
          const e1 = await cVerify.auth.mfa.enroll({
            factorType: "totp",
            issuer: "Turnos Bahia",
            friendlyName: `H1 Helper Primary ${j + 1}`,
          });
          expect(e1.error).toBeNull();
          const c1 = await waitForFreshTotpCode(e1.data!.totp.secret);
          const v1 = await cVerify.auth.mfa.challengeAndVerify({
            factorId: e1.data!.id,
            code: c1,
          });
          expect(v1.error).toBeNull();
        }

        const pendingEnroll = await cVerify.auth.mfa.enroll({
          factorType: "totp",
          issuer: "Turnos Bahia",
          friendlyName: `H1 Helper Pending ${j + 1}`,
        });
        expect(pendingEnroll.error).toBeNull();
        const factorId = pendingEnroll.data!.id;
        const code = await waitForFreshTotpCode(pendingEnroll.data!.totp.secret);

        const [verifyRes, discardRes] = await Promise.all([
          cVerify.auth.mfa.challengeAndVerify({ factorId, code }),
          discardUnverifiedTotpFactorViaAal1({
            expectedUserId: admin.id,
            email: admin.email,
            currentPassword: admin.password,
            factorId,
          }),
        ]);

        const finalInspection = await inspectTotpFactors(cVerify);
        expect(finalInspection.ok).toBe(true);
        const finalStatus: "verified" | "unverified" | "absent" =
          finalInspection.ok &&
          finalInspection.verified.some((f) => f.id === factorId)
            ? "verified"
            : finalInspection.ok &&
                finalInspection.unverified.some((f) => f.id === factorId)
              ? "unverified"
              : "absent";

        reports.push({
          round: roundNum,
          scenario: cfg.scenario,
          factorId,
          verifyOk: !verifyRes.error,
          verifyErrorCode: verifyRes.error?.code ?? null,
          verifyErrorStatus: verifyRes.error?.status ?? null,
          discardOk: discardRes.ok,
          discardOutcome: discardRes.ok ? "ok" : discardRes.reason,
          discardErrorCode: discardRes.ok
            ? null
            : discardRes.reason === "FACTOR_ALREADY_VERIFIED"
              ? "insufficient_aal"
              : (discardRes.providerCode ?? null),
          finalStatus,
          finalVerifiedCount: finalInspection.ok
            ? finalInspection.verified.length
            : -1,
        });
      }

      console.info("[HIGH-01 RACE SUMMARY]", JSON.stringify(reports));

      for (const r of reports) {
        const ctx = `Ronda ${r.round} (${r.scenario}): ${JSON.stringify(r)}`;
        expect(r.verifyOk && r.discardOk, `AMBAS tuvieron éxito — ${ctx}`).toBe(
          false,
        );
        expect(
          r.verifyOk || r.discardOk,
          `NINGUNA tuvo éxito — ${ctx}`,
        ).toBe(true);

        if (r.verifyOk) {
          expect(r.finalStatus, ctx).toBe("verified");
          expect(r.discardErrorCode, ctx).toBe("insufficient_aal");
        } else if (r.discardOk) {
          expect(r.finalStatus, ctx).toBe("absent");
          expect(r.verifyErrorStatus, ctx).toBeGreaterThanOrEqual(400);
          expect(r.verifyErrorStatus, ctx).toBeLessThan(500);
          expect(r.verifyErrorStatus, ctx).not.toBe(429);
        }
      }
    },
    180_000,
  );

  it(
    "HIGH-02 (proveedor directo) — límite max_enrolled_factors=2: escenario secuencial de referencia y 5 rondas concurrentes de 4 enroll() simultáneos sin falsos positivos",
    async () => {
      const makeClient = () => createEphemeralSupabaseClient(runtimeEnv);

      // 1. Escenario secuencial de referencia
      const seqUser = await createConfirmedPlatformAdmin({
        runtimeEnv,
        runtimeDb,
        migrationUrl,
        adminDbUrl,
        prefix: "prov-h2-seq-ref",
        fullName: "Admin Secuencial Ref",
      });

      const cSeq = makeClient();
      const seqLogin = await cSeq.auth.signInWithPassword({
        email: seqUser.email,
        password: seqUser.password,
      });
      expect(seqLogin.error).toBeNull();
      expect(seqLogin.data.user?.id).toBe(seqUser.id);
      expect(seqLogin.data.session).not.toBeNull();

      const seqInitial = await inspectTotpFactors(cSeq);
      expect(seqInitial.ok).toBe(true);
      if (seqInitial.ok) {
        expect(seqInitial.verified).toHaveLength(0);
        expect(seqInitial.unverified).toHaveLength(0);
      }

      const seq1 = await cSeq.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Seq Ref 1",
      });
      const seq2 = await cSeq.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Seq Ref 2",
      });
      const seq3 = await cSeq.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Seq Ref 3",
      });

      expect(seq1.error).toBeNull();
      expect(seq1.data?.id).toBeTruthy();
      expect(seq2.error).toBeNull();
      expect(seq2.data?.id).toBeTruthy();
      expect(seq2.data?.id).not.toBe(seq1.data?.id);
      expect(seq3.error).not.toBeNull();
      expect(seq3.error?.status).toBe(422);
      expect(seq3.error?.code).toBe("too_many_enrolled_mfa_factors");

      const seqFinal = await inspectTotpFactors(cSeq);
      expect(seqFinal.ok).toBe(true);
      const seqPersistedIds = seqFinal.ok
        ? [...seqFinal.verified, ...seqFinal.unverified].map((f) => f.id).sort()
        : [];
      expect(seqPersistedIds).toEqual([seq1.data!.id, seq2.data!.id].sort());

      console.info(
        "[HIGH-02 SEQ REF]",
        JSON.stringify({
          createdIds: [seq1.data!.id, seq2.data!.id],
          persistedIds: seqPersistedIds,
          thirdRejection: {
            status: seq3.error?.status ?? null,
            code: seq3.error?.code ?? null,
          },
        }),
      );

      // 2. Escenario concurrente repetido 5 rondas con 4 enroll() simultáneos
      const CONCURRENT_ROUNDS = 5;
      interface EnrollRaceRoundReport {
        round: number;
        signInOk: boolean;
        initialStateKnownAndEmpty: boolean;
        succeededCount: number;
        failedCount: number;
        createdIds: string[];
        persistedIds: string[];
        rejections: Array<{
          status: number | null;
          code: string | null;
          name: string | null;
        }>;
      }

      const roundReports: EnrollRaceRoundReport[] = [];

      for (let round = 1; round <= CONCURRENT_ROUNDS; round += 1) {
        const raceUser = await createConfirmedPlatformAdmin({
          runtimeEnv,
          runtimeDb,
          migrationUrl,
          adminDbUrl,
          prefix: `prov-h2-race-r${round}`,
          fullName: `Admin Race R${round}`,
        });

        const cRace = makeClient();
        const raceLogin = await cRace.auth.signInWithPassword({
          email: raceUser.email,
          password: raceUser.password,
        });
        const signInOk =
          !raceLogin.error &&
          raceLogin.data.user?.id === raceUser.id &&
          Boolean(raceLogin.data.session);

        const initialCheck = await inspectTotpFactors(cRace);
        const initialStateKnownAndEmpty =
          initialCheck.ok &&
          initialCheck.verified.length === 0 &&
          initialCheck.unverified.length === 0;

        const parallelEnrolls = await Promise.all([
          cRace.auth.mfa.enroll({
            factorType: "totp",
            issuer: "Turnos Bahia",
            friendlyName: `R${round} Paralelo 1`,
          }),
          cRace.auth.mfa.enroll({
            factorType: "totp",
            issuer: "Turnos Bahia",
            friendlyName: `R${round} Paralelo 2`,
          }),
          cRace.auth.mfa.enroll({
            factorType: "totp",
            issuer: "Turnos Bahia",
            friendlyName: `R${round} Paralelo 3`,
          }),
          cRace.auth.mfa.enroll({
            factorType: "totp",
            issuer: "Turnos Bahia",
            friendlyName: `R${round} Paralelo 4`,
          }),
        ]);

        const succeeded = parallelEnrolls.filter((r) => !r.error && r.data?.id);
        const failed = parallelEnrolls.filter((r) => Boolean(r.error));
        const createdIds = succeeded.map((r) => r.data!.id).sort();
        const rejections = failed.map((r) => ({
          status: r.error?.status ?? null,
          code: r.error?.code ?? null,
          name: r.error?.name ?? null,
        }));

        const finalCheck = await inspectTotpFactors(cRace);
        const persistedIds = finalCheck.ok
          ? [...finalCheck.verified, ...finalCheck.unverified]
              .map((f) => f.id)
              .sort()
          : [];

        roundReports.push({
          round,
          signInOk,
          initialStateKnownAndEmpty,
          succeededCount: succeeded.length,
          failedCount: failed.length,
          createdIds,
          persistedIds,
          rejections,
        });
      }

      console.info("[HIGH-02 RACE SUMMARY]", JSON.stringify(roundReports));

      for (const r of roundReports) {
        const ctx = `Ronda ${r.round}: ${JSON.stringify(r)}`;
        expect(r.signInOk, `Login fallido — ${ctx}`).toBe(true);
        expect(
          r.initialStateKnownAndEmpty,
          `Estado inicial no confirmado vacío — ${ctx}`,
        ).toBe(true);
        expect(r.succeededCount + r.failedCount, ctx).toBe(4);
        expect(
          r.succeededCount,
          `Ningún enroll tuvo éxito (posible falso positivo) — ${ctx}`,
        ).toBeGreaterThanOrEqual(1);
        expect(new Set(r.createdIds).size, ctx).toBe(r.createdIds.length);
        expect(r.persistedIds, `Desajuste creados vs persistidos — ${ctx}`).toEqual(
          r.createdIds,
        );

        for (const rej of r.rejections) {
          expect(rej.name, `Error de red invalidó experimento — ${ctx}`).not.toBe(
            "AuthRetryableFetchError",
          );
          expect(rej.status, `Error inesperado en rechazo — ${ctx}`).toBe(422);
          expect(
            rej.code,
            `Código de rechazo distinto al límite de factores — ${ctx}`,
          ).toBe("too_many_enrolled_mfa_factors");
        }

        expect(
          r.persistedIds.length,
          `GoTrue excedió max_enrolled_factors=2 bajo 4 enroll() concurrentes — ${ctx}`,
        ).toBeLessThanOrEqual(2);
      }
    },
    180_000,
  );
});
