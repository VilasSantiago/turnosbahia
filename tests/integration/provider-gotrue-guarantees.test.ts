import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import * as schema from "@/db/schema";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import {
  extractLatestMfaTimestampUnixSec,
  inspectTotpFactors,
  isMfaVerificationRecent,
  toSafeSvgDataUri,
} from "@/modules/identity/mfa";
import { discardUnverifiedTotpFactorViaAal1 } from "@/modules/identity/supabase-server";
import { waitForAuthEmailLink } from "../e2e/mailpit-helper";
import {
  createConfirmedPlatformAdmin,
  createEphemeralSupabaseClient,
  requireSupabaseAdminDbUrl,
  waitForFreshTotpCode,
} from "./mfa-test-helpers";

describe("Capa 3 — Garantías documentadas del proveedor Supabase Auth (gotrue:v2.199.0)", () => {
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
    "HIGH-02 / HIGH-03 / MEDIUM-03: ciclo real TOTP contra Supabase Auth local (enrolamiento, AAL2, 2do respaldo, refresh, cambio de clave preserva MFA y revocación)",
    async () => {
      const admin = await createConfirmedPlatformAdmin({
        runtimeEnv,
        runtimeDb,
        migrationUrl,
        adminDbUrl,
        prefix: "prov-mfa-real",
        fullName: "Admin MFA Proveedor",
      });

      const makeClient = () => createEphemeralSupabaseClient(runtimeEnv);
      const client = makeClient();
      const signInRes = await client.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      expect(signInRes.error).toBeNull();

      const initialClaims = await client.auth.getClaims();
      expect(initialClaims.error).toBeNull();
      expect(initialClaims.data?.claims.aal).toBe("aal1");

      // 1. Enrolar factor TOTP principal
      const enroll1 = await client.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Principal Integración",
      });
      expect(enroll1.error).toBeNull();
      expect(enroll1.data?.type).toBe("totp");
      const factor1Id = enroll1.data!.id;
      const secret1 = enroll1.data!.totp.secret;
      const safeQr1 = toSafeSvgDataUri(enroll1.data!.totp.qr_code);
      expect(safeQr1).toMatch(/^data:image\/svg\+xml;base64,/);

      const code1 = await waitForFreshTotpCode(secret1);
      const verify1 = await client.auth.mfa.challengeAndVerify({
        factorId: factor1Id,
        code: code1,
      });
      expect(verify1.error).toBeNull();

      const [claimsAfter1, aalAfter1, factorsAfter1] = await Promise.all([
        client.auth.getClaims(),
        client.auth.mfa.getAuthenticatorAssuranceLevel(),
        client.auth.mfa.listFactors(),
      ]);
      expect(claimsAfter1.data?.claims.aal).toBe("aal2");
      expect(aalAfter1.data?.currentLevel).toBe("aal2");
      expect(factorsAfter1.data?.totp).toHaveLength(1);
      const amrTs = extractLatestMfaTimestampUnixSec(
        claimsAfter1.data?.claims.amr,
      );
      expect(isMfaVerificationRecent(amrTs)).toBe(true);

      // 2. Enrolar 2do factor TOTP de respaldo desde AAL2
      const enroll2 = await client.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Respaldo Integración",
      });
      expect(enroll2.error).toBeNull();
      const factor2Id = enroll2.data!.id;
      const secret2 = enroll2.data!.totp.secret;

      const code2 = await waitForFreshTotpCode(secret2);
      const verify2 = await client.auth.mfa.challengeAndVerify({
        factorId: factor2Id,
        code: code2,
      });
      expect(verify2.error).toBeNull();

      const factorsAfter2 = await client.auth.mfa.listFactors();
      expect(factorsAfter2.data?.totp).toHaveLength(2);

      // 3. Renovación de sesión preserva AAL2
      const refreshed = await client.auth.refreshSession();
      expect(refreshed.error).toBeNull();
      const claimsAfterRefresh = await client.auth.getClaims();
      expect(claimsAfterRefresh.data?.claims.aal).toBe("aal2");

      // 4. Cambio de contraseña NO desactiva MFA
      const newPassword = `NuevaClave9!${randomUUID().slice(0, 8)}`;
      const pwdUpdate = await client.auth.updateUser({ password: newPassword });
      expect(pwdUpdate.error).toBeNull();

      const freshClient = makeClient();
      const relogin = await freshClient.auth.signInWithPassword({
        email: admin.email,
        password: newPassword,
      });
      expect(relogin.error).toBeNull();

      const [reloginClaims, reloginAal, reloginFactors] = await Promise.all([
        freshClient.auth.getClaims(),
        freshClient.auth.mfa.getAuthenticatorAssuranceLevel(),
        freshClient.auth.mfa.listFactors(),
      ]);
      expect(reloginClaims.data?.claims.aal).toBe("aal1");
      expect(reloginAal.data?.currentLevel).toBe("aal1");
      expect(reloginAal.data?.nextLevel).toBe("aal2");
      expect(reloginFactors.data?.totp).toHaveLength(2);

      // Verificar acceso AAL2 usando el factor de respaldo #2 en la sesión nueva
      const freshCode2 = await waitForFreshTotpCode(secret2, code2);
      const verifyBackupLogin = await freshClient.auth.mfa.challengeAndVerify({
        factorId: factor2Id,
        code: freshCode2,
      });
      expect(verifyBackupLogin.error).toBeNull();
      const backupClaims = await freshClient.auth.getClaims();
      expect(backupClaims.data?.claims.aal).toBe("aal2");

      // 5. Revocación de factores y signOut global invalidan sesión residual
      const u1 = await freshClient.auth.mfa.unenroll({ factorId: factor1Id });
      expect(u1.error).toBeNull();
      const u2 = await freshClient.auth.mfa.unenroll({ factorId: factor2Id });
      expect(u2.error).toBeNull();

      const factorsAfterRevoke = await freshClient.auth.mfa.listFactors();
      expect(factorsAfterRevoke.data?.totp).toHaveLength(0);

      const globalOut = await freshClient.auth.signOut({ scope: "global" });
      expect(globalOut.error).toBeNull();

      const residualUserCheck = await client.auth.getUser();
      expect(residualUserCheck.data.user).toBeNull();
      expect(residualUserCheck.error).not.toBeNull();
    },
    90_000,
  );

  it(
    "HIGH-01 / MEDIUM-02 / MEDIUM-03: abandono de QR con descarte explícito AAL1, regresión secuencial (insufficient_aal vs mfa_factor_not_found) y límites secuenciales de proveedor",
    async () => {
      const admin = await createConfirmedPlatformAdmin({
        runtimeEnv,
        runtimeDb,
        migrationUrl,
        adminDbUrl,
        prefix: "prov-mfa-seq",
        fullName: "Admin Secuencial Proveedor",
      });

      const makeClient = () => createEphemeralSupabaseClient(runtimeEnv);

      // 1. GoTrue rechaza contraseñas débiles (<10 chars o solo letras sin dígito)
      const weakClient = makeClient();
      const weakShort = await weakClient.auth.signUp({
        email: `weak-short-${randomUUID()}@turnosbahia.test`,
        password: "Abc12345",
      });
      expect(weakShort.error).not.toBeNull();
      const weakLettersOnly = await weakClient.auth.signUp({
        email: `weak-letters-${randomUUID()}@turnosbahia.test`,
        password: "SoloLetrasSinDigitos",
      });
      expect(weakLettersOnly.error).not.toBeNull();

      // 2. Abandono de QR + descarte explícito vía sesión efímera AAL1
      const cA = makeClient();
      await cA.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      const abandonedEnroll = await cA.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "QR Abandonado",
      });
      expect(abandonedEnroll.error).toBeNull();
      const abandonedId = abandonedEnroll.data!.id;

      const beforeDiscard = await inspectTotpFactors(cA);
      expect(beforeDiscard.ok).toBe(true);
      if (beforeDiscard.ok) {
        expect(beforeDiscard.verified).toHaveLength(0);
        expect(beforeDiscard.unverified).toHaveLength(1);
      }

      const discardOk = await discardUnverifiedTotpFactorViaAal1({
        expectedUserId: admin.id,
        email: admin.email,
        currentPassword: admin.password,
        factorId: abandonedId,
      });
      expect(discardOk).toEqual({ ok: true });

      const afterDiscard = await inspectTotpFactors(cA);
      expect(afterDiscard.ok).toBe(true);
      if (afterDiscard.ok) {
        expect(afterDiscard.unverified).toHaveLength(0);
      }

      // 3. Enrolar y verificar Factor #1 (F1) -> AAL2
      const e1 = await cA.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "F1 Secuencial",
      });
      expect(e1.error).toBeNull();
      const f1Id = e1.data!.id;
      const code1 = await waitForFreshTotpCode(e1.data!.totp.secret);
      const v1 = await cA.auth.mfa.challengeAndVerify({
        factorId: f1Id,
        code: code1,
      });
      expect(v1.error).toBeNull();

      // Intentar enroll desde AAL1 cuando ya existe factor verificado es rechazado por GoTrue
      const cAal1 = makeClient();
      await cAal1.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      const enrollFromAal1 = await cAal1.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Intento AAL1",
      });
      expect(enrollFromAal1.error).not.toBeNull();

      // 4. Regresión secuencial: F2 verificado -> discardViaAal1 falla con FACTOR_ALREADY_VERIFIED (`insufficient_aal`)
      const e2 = await cA.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "F2 Regresión Secuencial",
      });
      expect(e2.error).toBeNull();
      const f2Id = e2.data!.id;
      const code2 = await waitForFreshTotpCode(e2.data!.totp.secret);
      const v2 = await cA.auth.mfa.challengeAndVerify({
        factorId: f2Id,
        code: code2,
      });
      expect(v2.error).toBeNull();

      const discardVerifiedAttempt = await discardUnverifiedTotpFactorViaAal1({
        expectedUserId: admin.id,
        email: admin.email,
        currentPassword: admin.password,
        factorId: f2Id,
      });
      expect(discardVerifiedAttempt).toEqual({
        ok: false,
        reason: "FACTOR_ALREADY_VERIFIED",
      });

      // MEDIUM-02: HTTP 422 `mfa_factor_not_found` NO se clasifica como FACTOR_ALREADY_VERIFIED
      const discardMissingAttempt = await discardUnverifiedTotpFactorViaAal1({
        expectedUserId: admin.id,
        email: admin.email,
        currentPassword: admin.password,
        factorId: randomUUID(),
      });
      expect(discardMissingAttempt.ok).toBe(false);
      if (!discardMissingAttempt.ok) {
        expect(discardMissingAttempt.reason).toBe("UNENROLL_FAILED");
        expect(discardMissingAttempt.providerCode).toBe("mfa_factor_not_found");
      }

      // Ambos factores verificados permanecen intactos
      const intact = await inspectTotpFactors(cA);
      expect(intact.ok).toBe(true);
      if (intact.ok) {
        expect(intact.verified).toHaveLength(2);
      }

      // 5. Con max_enrolled_factors = 2, GoTrue rechaza secuencialmente un 3er factor
      const enrollThird = await cA.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Tercer Factor Bloqueado",
      });
      expect(enrollThird.error).not.toBeNull();
      expect(enrollThird.error?.code).toBe("too_many_enrolled_mfa_factors");
    },
    120_000,
  );

  it(
    "MEDIUM-02: revocación parcial y total sin logout global, revocación global, JWT residuales y recuperación real por correo con MFA activo preservando session_id",
    async () => {
      const admin = await createConfirmedPlatformAdmin({
        runtimeEnv,
        runtimeDb,
        migrationUrl,
        adminDbUrl,
        prefix: "prov-mfa-rev",
        fullName: "Admin Revocación Proveedor",
      });

      const makeClient = () => createEphemeralSupabaseClient(runtimeEnv);

      // Sesión A enrola y verifica F1 y F2
      const cA = makeClient();
      await cA.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      const e1 = await cA.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Rev F1",
      });
      const f1Id = e1.data!.id;
      const f1Secret = e1.data!.totp.secret;
      const code1A = await waitForFreshTotpCode(f1Secret);
      await cA.auth.mfa.challengeAndVerify({ factorId: f1Id, code: code1A });

      const e2 = await cA.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Rev F2",
      });
      const f2Id = e2.data!.id;
      const f2Secret = e2.data!.totp.secret;
      const code2A = await waitForFreshTotpCode(f2Secret);
      await cA.auth.mfa.challengeAndVerify({ factorId: f2Id, code: code2A });

      // Sesión B simultánea asciende a AAL2 con F1
      const cB = makeClient();
      await cB.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      const code1B = await waitForFreshTotpCode(f1Secret, code1A);
      await cB.auth.mfa.challengeAndVerify({ factorId: f1Id, code: code1B });

      // 1. REVOCACIÓN PARCIAL (F1 eliminado por A, F2 sigue verificado, SIN signOut global)
      const unenrollF1 = await cA.auth.mfa.unenroll({ factorId: f1Id });
      expect(unenrollF1.error).toBeNull();

      const bUserPartial = await cB.auth.getUser();
      const bClaimsPartial = await cB.auth.getClaims();
      const bFactorsPartial = await inspectTotpFactors(cB);
      expect(bUserPartial.data.user).not.toBeNull();
      expect(bClaimsPartial.data?.claims.aal).toBe("aal2");
      expect(bFactorsPartial.ok && bFactorsPartial.verified.length).toBe(1);

      const bRefreshed = await cB.auth.refreshSession();
      expect(bRefreshed.error).toBeNull();
      const bClaimsPostRefresh = await cB.auth.getClaims();
      expect(bClaimsPostRefresh.data?.claims.aal).toBe("aal1");

      // 2. REVOCACIÓN TOTAL SIN signOut global
      const cC = makeClient();
      await cC.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      const code2C = await waitForFreshTotpCode(f2Secret, code2A);
      await cC.auth.mfa.challengeAndVerify({ factorId: f2Id, code: code2C });

      const unenrollF2 = await cA.auth.mfa.unenroll({ factorId: f2Id });
      expect(unenrollF2.error).toBeNull();

      const cClaimsTotal = await cC.auth.getClaims();
      const cFactorsTotal = await inspectTotpFactors(cC);
      expect(cClaimsTotal.data?.claims.aal).toBe("aal2");
      expect(cFactorsTotal.ok && cFactorsTotal.verified.length).toBe(0);

      // 3. REVOCACIÓN GLOBAL
      const globalOut = await cA.auth.signOut({ scope: "global" });
      expect(globalOut.error).toBeNull();
      const cAfterGlobal = await cC.auth.getUser();
      expect(cAfterGlobal.data.user).toBeNull();
      expect(cAfterGlobal.error).not.toBeNull();

      // 4. RECUPERACIÓN REAL DE CONTRASEÑA POR CORREO CON MFA ACTIVO + PERSISTENCIA DE session_id
      const cSetup = makeClient();
      await cSetup.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      const e3 = await cSetup.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Turnos Bahia",
        friendlyName: "Recovery Factor",
      });
      const f3Id = e3.data!.id;
      const f3Secret = e3.data!.totp.secret;
      const code3 = await waitForFreshTotpCode(f3Secret);
      await cSetup.auth.mfa.challengeAndVerify({ factorId: f3Id, code: code3 });

      const cVoluntaryAal1 = makeClient();
      await cVoluntaryAal1.auth.signInWithPassword({
        email: admin.email,
        password: admin.password,
      });
      const newPassword = `ClaveRecup9!${randomUUID().slice(0, 8)}`;
      const voluntaryBlocked = await cVoluntaryAal1.auth.updateUser({
        password: newPassword,
      });
      expect(voluntaryBlocked.error).not.toBeNull();
      expect(voluntaryBlocked.error?.code).toBe("insufficient_aal");

      const cRecovery = makeClient();
      const beforeRecMs = Date.now();
      const resetReq = await cRecovery.auth.resetPasswordForEmail(admin.email, {
        redirectTo: "http://127.0.0.1:3100/api/auth/callback?flow=recovery",
      });
      expect(resetReq.error).toBeNull();

      const recLink = await waitForAuthEmailLink({
        recipientEmail: admin.email,
        afterTimestampMs: beforeRecMs,
      });
      const recToken = new URL(recLink).searchParams.get("token");
      expect(recToken).toBeTruthy();

      const otpRes = await cRecovery.auth.verifyOtp({
        token_hash: recToken!,
        type: "recovery",
      });
      expect(otpRes.error).toBeNull();

      const claimsBeforeMfa = (await cRecovery.auth.getClaims()).data?.claims;
      expect(claimsBeforeMfa?.aal).toBe("aal1");
      const sessionIdBefore = claimsBeforeMfa?.session_id;
      expect(sessionIdBefore).toBeTruthy();

      const recUpdateAtAal1 = await cRecovery.auth.updateUser({
        password: newPassword,
      });
      expect(recUpdateAtAal1.error).not.toBeNull();
      expect(recUpdateAtAal1.error?.code).toBe("insufficient_aal");

      const code3Rec = await waitForFreshTotpCode(f3Secret, code3);
      const recMfaVerify = await cRecovery.auth.mfa.challengeAndVerify({
        factorId: f3Id,
        code: code3Rec,
      });
      expect(recMfaVerify.error).toBeNull();

      const claimsAfterMfa = (await cRecovery.auth.getClaims()).data?.claims;
      expect(claimsAfterMfa?.aal).toBe("aal2");
      expect(claimsAfterMfa?.session_id).toBe(sessionIdBefore);

      const recUpdateAtAal2 = await cRecovery.auth.updateUser({
        password: newPassword,
      });
      expect(recUpdateAtAal2.error).toBeNull();

      const survivingFactors = await inspectTotpFactors(cRecovery);
      expect(survivingFactors.ok && survivingFactors.verified.length).toBe(1);

      const cAfterRec = makeClient();
      const postRecLogin = await cAfterRec.auth.signInWithPassword({
        email: admin.email,
        password: newPassword,
      });
      expect(postRecLogin.error).toBeNull();
      expect((await cAfterRec.auth.getClaims()).data?.claims.aal).toBe("aal1");
    },
    120_000,
  );
});
