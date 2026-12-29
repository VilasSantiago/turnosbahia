import "server-only";
import { cache } from "react";
import type { User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntimeDb } from "@/db";
import type { PlatformRole } from "@/db/schema/profiles";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import {
  extractLatestMfaTimestampUnixSec,
  inspectTotpFactors,
  MAX_VERIFIED_ADMIN_TOTP_FACTORS,
  type SafeTotpFactorSummary,
} from "@/modules/identity/mfa";
import {
  getActiveMfaOperation,
  type ActiveMfaOperation,
} from "@/modules/identity/mfa-operations.repo";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import {
  assertAuthorized,
  type AccountMfaState,
  type AuthenticatorAssuranceLevel,
  type AuthorizationActor,
} from "@/modules/identity/rbac";
import { verifyRecoveryAuthorization } from "@/modules/identity/recovery-authorizations.repo";
import {
  hashRecoveryProofToken,
  isValidUuid,
  RECOVERY_PROOF_COOKIE_NAME,
  verifyRecoveryProofToken,
} from "@/modules/identity/recovery-proof";
import {
  ALLOWED_ADMIN_REDIRECT_PREFIXES,
  extractSafeFullNameFromMetadata,
  sanitizeRedirectPath,
} from "@/modules/identity/schemas";
import { createSupabaseServerClient } from "@/modules/identity/supabase-server";

export interface AuthenticatedActor {
  userId: string;
  /** Identificador de sesión derivado exclusivamente de `getClaims()` verificado en servidor (HIGH-02). */
  sessionId: string | null;
  email: string;
  fullName: string;
  phone: string | null;
  platformRole: PlatformRole;
  emailConfirmedAt: string | null;
  aal: AuthenticatorAssuranceLevel;
  mfaState: AccountMfaState;
  hasVerifiedTotpFactor: boolean;
  mfaVerifiedAtUnixSec: number | null;
  verifiedTotpFactors: SafeTotpFactorSummary[];
  unverifiedTotpFactors: SafeTotpFactorSummary[];
  activeMfaOperation: ActiveMfaOperation | null;
}

export interface VerifiedRecoveryContext {
  valid: boolean;
  user: User | null;
  sessionId: string | null;
  tokenHash: string | null;
}

export interface VerifiedRecoverySessionState {
  valid: boolean;
  user: User | null;
  mfaChallengeRequired: boolean;
  mfaStateUnknown: boolean;
  verifiedTotpFactors: SafeTotpFactorSummary[];
}

/**
 * Construye el actor normalizado para el motor centralizado RBAC (`evaluateAuthorization`),
 * manteniendo estrictamente separadas la identidad de cuenta, membresía e identidad de portal (HIGH-02).
 */
export function toAuthorizationActor(
  actor: AuthenticatedActor | null,
): AuthorizationActor {
  if (!actor) {
    return { account: null, membership: null, clientIdentity: null };
  }
  return {
    account: {
      userId: actor.userId,
      platformRole: actor.platformRole,
      aal: actor.aal,
      mfaState: actor.mfaState,
      hasVerifiedTotpFactor: actor.hasVerifiedTotpFactor,
      mfaVerifiedAtUnixSec: actor.mfaVerifiedAtUnixSec,
    },
    membership: null,
    clientIdentity: null,
  };
}

/**
 * Verifica la sesión activa contra Supabase Auth en servidor (`getUser()`, nunca `getSession()`).
 */
export async function getServerSessionUser(): Promise<User | null> {
  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      return null;
    }
    return data.user;
  } catch (err) {
    logger.warn("auth.get_user_failed", toSafeErrorMetadata(err));
    return null;
  }
}

/**
 * Resuelve el actor autenticado combinando:
 * 1. Identidad viva verificada en GoTrue (`getUser()`).
 * 2. Perfil y `platform_role` en PostgreSQL bajo RLS (`public.profiles`, nunca metadata).
 * 3. Para `platform_admin`, verificación explícita en servidor de `getClaims()` +
 *    factores TOTP vivos (`listFactors()` -> `data.all`), distinguiendo
 *    `confirmed_none`, `confirmed_enrolled` y `unknown` ante cualquier error del proveedor
 *    (MEDIUM-01, MEDIUM-02, MEDIUM-03).
 */
export async function getAuthenticatedActor(): Promise<AuthenticatedActor | null> {
  try {
    const supabase = await createSupabaseServerClient();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user || !userData.user.email) {
      return null;
    }
    const user = userData.user;
    const email = userData.user.email;

    const fallbackName = extractSafeFullNameFromMetadata(user.user_metadata);
    const profile = await ensureProfileForUser(getRuntimeDb(), {
      userId: user.id,
      fullName: fallbackName,
    });

    let effectiveAal: AuthenticatorAssuranceLevel = "aal1";
    let sessionId: string | null = null;
    let mfaState: AccountMfaState = "not_applicable";
    let hasVerifiedTotpFactor = false;
    let mfaVerifiedAtUnixSec: number | null = null;
    let verifiedTotpFactors: SafeTotpFactorSummary[] = [];
    let unverifiedTotpFactors: SafeTotpFactorSummary[] = [];
    let activeMfaOperation: ActiveMfaOperation | null = null;

    if (profile.platformRole === "platform_admin") {
      const [claimsRes, factorsInspection, activeOpOutcome] = await Promise.all([
        supabase.auth.getClaims(),
        inspectTotpFactors(supabase),
        getActiveMfaOperation(getRuntimeDb(), user.id)
          .then((op) => ({ ok: true as const, op }))
          .catch((opErr: unknown) => {
            logger.warn(
              "mfa.active_operation_lookup_failed",
              toSafeErrorMetadata(opErr),
            );
            return { ok: false as const, op: null };
          }),
      ]);

      const claims = claimsRes.data?.claims;
      const claimsValid =
        !claimsRes.error &&
        claims !== undefined &&
        claims.sub === user.id &&
        isValidUuid(claims.session_id);

      if (claimsValid) {
        sessionId = claims.session_id as string;
      }

      if (!claimsValid || !factorsInspection.ok || !activeOpOutcome.ok) {
        logger.warn("mfa.state_verification_unavailable", {
          claimsValid,
          factorsOk: factorsInspection.ok,
          activeOpOk: activeOpOutcome.ok,
        });
        mfaState = "unknown";
      } else {
        activeMfaOperation = activeOpOutcome.op;
        verifiedTotpFactors = factorsInspection.verified;
        unverifiedTotpFactors = factorsInspection.unverified;
        hasVerifiedTotpFactor = verifiedTotpFactors.length > 0;
        mfaVerifiedAtUnixSec = extractLatestMfaTimestampUnixSec(claims.amr);

        // MEDIUM-01 / HIGH-03: bloqueo persistente ante `blocked_inconsistent` en BD
        // o si el proveedor reporta más de 2 factores TOTP verificados.
        if (
          activeMfaOperation?.status === "blocked_inconsistent" ||
          verifiedTotpFactors.length > MAX_VERIFIED_ADMIN_TOTP_FACTORS
        ) {
          logger.warn("mfa.state_inconsistent", {
            blockedInDb: activeMfaOperation?.status === "blocked_inconsistent",
            verifiedCount: verifiedTotpFactors.length,
          });
          mfaState = "inconsistent";
        } else {
          mfaState = hasVerifiedTotpFactor
            ? "confirmed_enrolled"
            : "confirmed_none";

          // Solo se reconoce AAL2 cuando claims firmados y 1..2 factores TOTP verificados vivos coinciden
          if (hasVerifiedTotpFactor && claims.aal === "aal2") {
            effectiveAal = "aal2";
          }
        }
      }
    }

    return {
      userId: user.id,
      sessionId,
      email,
      fullName: profile.fullName,
      phone: profile.phone,
      platformRole: profile.platformRole,
      emailConfirmedAt: user.email_confirmed_at ?? null,
      aal: effectiveAal,
      mfaState,
      hasVerifiedTotpFactor,
      mfaVerifiedAtUnixSec,
      verifiedTotpFactors,
      unverifiedTotpFactors,
      activeMfaOperation,
    };
  } catch (err) {
    logger.warn("auth.get_authenticated_actor_failed", toSafeErrorMetadata(err));
    return null;
  }
}

/**
 * Protege Server Components y rutas privadas exigiendo sesión verificada en servidor.
 */
export async function requireAuthenticatedActor(
  nextPath = "/cuenta",
): Promise<AuthenticatedActor> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    const env = getRuntimeEnv();
    const safeNext = sanitizeRedirectPath(nextPath, "/cuenta", {
      appUrl: env.APP_URL,
    });
    redirect(`/login?next=${encodeURIComponent(safeNext)}`);
  }
  return actor;
}

// Layout y página comparten solo la lectura de identidad durante el mismo render.
// Cada ruta valida su destino. Las acciones y los handlers vuelven a verificar la sesión.
const actorForRender = cache(getAuthenticatedActor);

export function requireAdminPageActor(nextPath = "/admin") {
  return checkAdmin(nextPath, actorForRender);
}

export function requireAdminActor(nextPath = "/admin") {
  return checkAdmin(nextPath, getAuthenticatedActor);
}

/**
 * Protege páginas administrativas exigiendo `platform_admin` + `mfaState === "confirmed_enrolled"`
 * + `AAL2` (HIGH-02, MEDIUM-01, MEDIUM-03).
 * Ante estado MFA `unknown` redirige de forma segura y sin bucles a `/cuenta?error=mfa_unavailable`
 * (nunca a `/mfa/enrolar`).
 */
async function checkAdmin(
  nextPath: string,
  readActor: typeof getAuthenticatedActor,
): Promise<AuthenticatedActor> {
  const env = getRuntimeEnv();
  const safeNext = sanitizeRedirectPath(nextPath, "/admin", {
    appUrl: env.APP_URL,
    allowedPrefixes: ALLOWED_ADMIN_REDIRECT_PREFIXES,
  });

  const actor = await readActor();
  if (!actor) {
    redirect(`/login?next=${encodeURIComponent(safeNext)}`);
  }

  if (actor.platformRole !== "platform_admin") {
    redirect("/cuenta");
  }

  if (actor.mfaState === "inconsistent") {
    redirect("/cuenta?error=mfa_inconsistent");
  }

  if (actor.mfaState === "unknown" || actor.mfaState === "not_applicable") {
    redirect("/cuenta?error=mfa_unavailable");
  }

  if (actor.mfaState === "confirmed_none") {
    redirect(`/mfa/enrolar?next=${encodeURIComponent(safeNext)}`);
  }

  if (actor.aal !== "aal2") {
    redirect(`/mfa/verificar?next=${encodeURIComponent(safeNext)}`);
  }

  assertAuthorized(toAuthorizationActor(actor), "admin.panel.access", {});
  return actor;
}

/**
 * Verifica en servidor tanto la identidad viva (`getUser()`) como el `session_id`
 * criptográficamente verificado (`getClaims()`) y la firma HMAC de `tb_recovery_proof`,
 * devolviendo `(user, sessionId, tokenHash)` sin consumir la autorización en BD (ADR-015).
 */
export async function getVerifiedRecoveryContext(): Promise<VerifiedRecoveryContext> {
  try {
    const supabase = await createSupabaseServerClient();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) {
      return { valid: false, user: null, sessionId: null, tokenHash: null };
    }

    const { data: claimsData, error: claimsError } =
      await supabase.auth.getClaims();
    const sessionId = claimsData?.claims?.session_id;
    const claimsSub = claimsData?.claims?.sub;
    if (
      claimsError ||
      !isValidUuid(sessionId) ||
      claimsSub !== userData.user.id
    ) {
      return { valid: false, user: null, sessionId: null, tokenHash: null };
    }

    const cookieStore = await cookies();
    const proofToken = cookieStore.get(RECOVERY_PROOF_COOKIE_NAME)?.value;
    const env = getRuntimeEnv();

    const proofValid = verifyRecoveryProofToken(proofToken, {
      expectedUserId: userData.user.id,
      expectedSessionId: sessionId,
      secret: env.PORTAL_SESSION_SECRET,
    });

    if (!proofValid || !proofToken) {
      return { valid: false, user: null, sessionId: null, tokenHash: null };
    }

    const tokenHash = hashRecoveryProofToken(
      proofToken,
      env.PORTAL_SESSION_SECRET,
    );
    return {
      valid: true,
      user: userData.user,
      sessionId,
      tokenHash,
    };
  } catch (err) {
    logger.warn("auth.recovery_context_check_failed", toSafeErrorMetadata(err));
    return { valid: false, user: null, sessionId: null, tokenHash: null };
  }
}

/**
 * Verifica en servidor (solo lectura) que la solicitud posee una sesión de
 * recuperación verificada (`userId`, `sessionId`), cookie HMAC válida y registro
 * pendiente y vigente en `private.recovery_authorizations` (ADR-015), además de
 * detectar si la cuenta posee MFA activo y requiere completar el desafío TOTP
 * (`AAL2`) antes de definir la nueva contraseña (MEDIUM-02).
 */
export async function hasVerifiedRecoverySession(): Promise<VerifiedRecoverySessionState> {
  const ctx = await getVerifiedRecoveryContext();
  if (!ctx.valid || !ctx.user || !ctx.sessionId || !ctx.tokenHash) {
    return {
      valid: false,
      user: null,
      mfaChallengeRequired: false,
      mfaStateUnknown: false,
      verifiedTotpFactors: [],
    };
  }

  try {
    const serverValid = await verifyRecoveryAuthorization(getRuntimeDb(), {
      tokenHash: ctx.tokenHash,
      userId: ctx.user.id,
      sessionId: ctx.sessionId,
    });
    if (!serverValid) {
      return {
        valid: false,
        user: null,
        mfaChallengeRequired: false,
        mfaStateUnknown: false,
        verifiedTotpFactors: [],
      };
    }

    const supabase = await createSupabaseServerClient();
    const [claimsRes, factorsInspection] = await Promise.all([
      supabase.auth.getClaims(),
      inspectTotpFactors(supabase),
    ]);

    if (claimsRes.error || !claimsRes.data?.claims || !factorsInspection.ok) {
      return {
        valid: true,
        user: ctx.user,
        mfaChallengeRequired: false,
        mfaStateUnknown: true,
        verifiedTotpFactors: [],
      };
    }

    const requiresMfa =
      factorsInspection.verified.length > 0 &&
      claimsRes.data.claims.aal !== "aal2";

    return {
      valid: true,
      user: ctx.user,
      mfaChallengeRequired: requiresMfa,
      mfaStateUnknown: false,
      verifiedTotpFactors: factorsInspection.verified,
    };
  } catch (err) {
    logger.warn("auth.recovery_auth_verify_failed", toSafeErrorMetadata(err));
    return {
      valid: false,
      user: null,
      mfaChallengeRequired: false,
      mfaStateUnknown: false,
      verifiedTotpFactors: [],
    };
  }
}
