import "server-only";
import type { User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntimeDb } from "@/db";
import type { PlatformRole } from "@/db/schema/profiles";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import { verifyRecoveryAuthorization } from "@/modules/identity/recovery-authorizations.repo";
import {
  hashRecoveryProofToken,
  isValidUuid,
  RECOVERY_PROOF_COOKIE_NAME,
  verifyRecoveryProofToken,
} from "@/modules/identity/recovery-proof";
import {
  extractSafeFullNameFromMetadata,
  sanitizeRedirectPath,
} from "@/modules/identity/schemas";
import { createSupabaseServerClient } from "@/modules/identity/supabase-server";

export interface AuthenticatedActor {
  userId: string;
  email: string;
  fullName: string;
  phone: string | null;
  platformRole: PlatformRole;
  emailConfirmedAt: string | null;
}

export interface VerifiedRecoveryContext {
  valid: boolean;
  user: User | null;
  sessionId: string | null;
  tokenHash: string | null;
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
 * Resuelve el actor autenticado combinando identidad verificada de Supabase Auth
 * con `public.profiles` en PostgreSQL bajo RLS (nunca confía en metadata para roles — MEDIUM-03).
 */
export async function getAuthenticatedActor(): Promise<AuthenticatedActor | null> {
  const user = await getServerSessionUser();
  if (!user || !user.email) {
    return null;
  }

  const fallbackName = extractSafeFullNameFromMetadata(user.user_metadata);
  const profile = await ensureProfileForUser(getRuntimeDb(), {
    userId: user.id,
    fullName: fallbackName,
  });

  return {
    userId: user.id,
    email: user.email,
    fullName: profile.fullName,
    phone: profile.phone,
    platformRole: profile.platformRole,
    emailConfirmedAt: user.email_confirmed_at ?? null,
  };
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

/**
 * Verifica en servidor tanto la identidad viva (`getUser()`) como el `session_id`
 * criptográficamente verificado (`getClaims()`) y la firma HMAC de `tb_recovery_proof`,
 * devolviendo `(user, sessionId, tokenHash)` sin consumir la autorización en BD (HIGH-01).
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
 * pendiente y vigente en `private.recovery_authorizations` (HIGH-01).
 */
export async function hasVerifiedRecoverySession(): Promise<{
  valid: boolean;
  user: User | null;
}> {
  const ctx = await getVerifiedRecoveryContext();
  if (!ctx.valid || !ctx.user || !ctx.sessionId || !ctx.tokenHash) {
    return { valid: false, user: null };
  }

  try {
    const serverValid = await verifyRecoveryAuthorization(getRuntimeDb(), {
      tokenHash: ctx.tokenHash,
      userId: ctx.user.id,
      sessionId: ctx.sessionId,
    });
    return { valid: serverValid, user: serverValid ? ctx.user : null };
  } catch (err) {
    logger.warn("auth.recovery_auth_verify_failed", toSafeErrorMetadata(err));
    return { valid: false, user: null };
  }
}
