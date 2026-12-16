import {
  createServerClient,
  type CookieOptions,
} from "@supabase/ssr";
import {
  isAuthPKCECodeVerifierMissingError,
  type EmailOtpType,
} from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { consumeRateLimit, extractClientIp } from "@/lib/rate-limit";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import { issueRecoveryAuthorization } from "@/modules/identity/recovery-authorizations.repo";
import {
  createRecoveryProofToken,
  hashRecoveryProofToken,
  isValidUuid,
  RECOVERY_INTENT_COOKIE_NAME,
  RECOVERY_PROOF_COOKIE_NAME,
  RECOVERY_PROOF_TTL_SECONDS,
  verifyRecoveryIntentToken,
} from "@/modules/identity/recovery-proof";
import {
  ALLOWED_AUTH_FLOW_REDIRECT_PREFIXES,
  buildAuthorizedRedirectUrl,
  extractSafeFullNameFromMetadata,
  sanitizeRedirectPath,
} from "@/modules/identity/schemas";
import {
  buildHardenedCookieOptions,
  revokeEphemeralSession,
} from "@/modules/identity/supabase-server";

export const dynamic = "force-dynamic";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "signup",
  "email",
  "recovery",
]);

function isPkceVerifierError(err: unknown): boolean {
  if (isAuthPKCECodeVerifierMissingError(err)) {
    return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes("code verifier") || msg.includes("pkce");
  }
  return false;
}

export async function GET(request: NextRequest) {
  const env = getRuntimeEnv();
  const isHttps = env.APP_URL.startsWith("https://");
  const { searchParams } = request.nextUrl;

  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const rawType = searchParams.get("type");
  const flow = searchParams.get("flow");
  const isRecoveryFlow = flow === "recovery" || rawType === "recovery";
  const safeNext = sanitizeRedirectPath(
    searchParams.get("next"),
    isRecoveryFlow ? "/recuperar/nueva-clave" : "/cuenta",
    {
      appUrl: env.APP_URL,
      allowedPrefixes: isRecoveryFlow
        ? ["/recuperar/nueva-clave"]
        : ["/cuenta"],
    },
  );

  // MEDIUM-02: rate limiting en /api/auth/callback antes de invocar a GoTrue
  const rl = await consumeRateLimit(getRuntimeDb(), {
    scope: "auth:callback:ip",
    identifier: extractClientIp(request.headers),
    maxAttempts: 30,
    windowSeconds: 900,
  });
  if (!rl.allowed) {
    const limited = NextResponse.json(
      {
        error: `Demasiados intentos recientes de validación de enlace. Intentá nuevamente en ${rl.retryAfterSeconds} segundos.`,
      },
      { status: 429 },
    );
    limited.headers.set("Retry-After", String(rl.retryAfterSeconds));
    applyAuthNoCacheHeaders(limited.headers);
    return limited;
  }

  const pendingCookies: {
    name: string;
    value: string;
    options: CookieOptions;
  }[] = [];
  let ssrCacheHeaders: Record<string, string> | undefined;

  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_PUBLIC_KEY,
    {
      cookieOptions: {
        httpOnly: true,
        sameSite: "lax",
        secure: isHttps,
        path: "/",
      },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          for (const item of cookiesToSet) {
            pendingCookies.push(item);
          }
          if (headers && Object.keys(headers).length > 0) {
            ssrCacheHeaders = { ...(ssrCacheHeaders ?? {}), ...headers };
          }
        },
      },
    },
  );

  const buildRedirect = (targetPath: string): NextResponse => {
    const authorizedUrl = buildAuthorizedRedirectUrl(targetPath, env.APP_URL, {
      allowedPrefixes: ALLOWED_AUTH_FLOW_REDIRECT_PREFIXES,
      fallback: "/login",
    });
    const response = NextResponse.redirect(authorizedUrl);
    for (const { name, value, options } of pendingCookies) {
      response.cookies.set(
        name,
        value,
        buildHardenedCookieOptions(options, isHttps),
      );
    }
    applyAuthNoCacheHeaders(response.headers, ssrCacheHeaders);
    return response;
  };

  const preexistingAuthCookieNames = new Set<string>(
    request.cookies
      .getAll()
      .map((cookie) => cookie.name)
      .filter((name) => name.startsWith("sb-")),
  );

  let newSessionTokens: { accessToken: string; refreshToken: string } | null =
    null;

  /**
   * MEDIUM-06: cuando falla la validación inicial del enlace (sin haberse
   * establecido sesión nueva), descarta cualquier cookie pendiente y preserva
   * intacta la sesión legítima preexistente del navegador y en GoTrue.
   */
  const discardPendingAndRedirect = (targetPath: string): NextResponse => {
    pendingCookies.length = 0;
    return buildRedirect(targetPath);
  };

  /**
   * MEDIUM-05 / MEDIUM-06: descarta únicamente la sesión nueva generada durante
   * este callback (si llegó a establecerse), revocándola mediante cliente efímero
   * sin tocar jamás una sesión legítima preexistente en `request.cookies` ni en GoTrue.
   */
  const abortNewSessionAndRedirect = async (
    targetPath: string,
    reasonLog: string,
  ): Promise<NextResponse> => {
    const newOnlyAuthCookieNames = new Set<string>(
      pendingCookies
        .map((c) => c.name)
        .filter(
          (name) =>
            name.startsWith("sb-") && !preexistingAuthCookieNames.has(name),
        ),
    );
    pendingCookies.length = 0;

    if (newSessionTokens) {
      const revoked = await revokeEphemeralSession(newSessionTokens);
      if (!revoked) {
        logger.warn(reasonLog, {});
      }
      newSessionTokens = null;
    }

    pendingCookies.length = 0;
    const response = buildRedirect(targetPath);
    for (const cookieName of newOnlyAuthCookieNames) {
      response.cookies.set(
        cookieName,
        "",
        buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
      );
    }
    if (isRecoveryFlow) {
      response.cookies.set(
        RECOVERY_PROOF_COOKIE_NAME,
        "",
        buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
      );
      response.cookies.set(
        RECOVERY_INTENT_COOKIE_NAME,
        "",
        buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
      );
    }
    return response;
  };

  const errorDestination = isRecoveryFlow ? "/recuperar" : "/login";

  const authError = searchParams.get("error");
  const authErrorCode = searchParams.get("error_code");
  if (authError || authErrorCode) {
    logger.warn("auth.callback_provider_error", {
      error: authError ?? "unknown",
      errorCode: authErrorCode ?? "unknown",
      isRecoveryFlow,
    });
    return buildRedirect(`${errorDestination}?error=invalid_or_expired_link`);
  }

  try {
    let verifiedUserId: string | null = null;
    let verifiedEmail: string | null = null;
    let verifiedRecoverySentAt: string | null = null;
    let verifiedMetadata: unknown = null;
    let verifiedAccessToken: string | null = null;
    let verifiedByOtpRecovery = false;

    if (tokenHash && rawType && ALLOWED_OTP_TYPES.has(rawType as EmailOtpType)) {
      const { data, error } = await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        type: rawType as EmailOtpType,
      });
      if (error || !data.user) {
        logger.warn("auth.callback_verify_otp_failed", toSafeErrorMetadata(error));
        return discardPendingAndRedirect(
          `${errorDestination}?error=invalid_or_expired_link`,
        );
      }
      verifiedUserId = data.user.id;
      verifiedEmail = data.user.email ?? null;
      verifiedRecoverySentAt = data.user.recovery_sent_at ?? null;
      verifiedMetadata = data.user.user_metadata;
      verifiedAccessToken = data.session?.access_token ?? null;
      if (data.session?.access_token && data.session?.refresh_token) {
        newSessionTokens = {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
        };
      }
      verifiedByOtpRecovery = rawType === "recovery";
    } else if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error || !data.user) {
        const pkceMissing = isPkceVerifierError(error);
        logger.warn("auth.callback_exchange_failed", {
          ...toSafeErrorMetadata(error),
          pkceMissing,
        });
        return discardPendingAndRedirect(
          `${errorDestination}?error=${pkceMissing ? "pkce_cross_device" : "invalid_or_expired_link"}`,
        );
      }
      verifiedUserId = data.user.id;
      verifiedEmail = data.user.email ?? null;
      verifiedRecoverySentAt = data.user.recovery_sent_at ?? null;
      verifiedMetadata = data.user.user_metadata;
      verifiedAccessToken = data.session?.access_token ?? null;
      if (data.session?.access_token && data.session?.refresh_token) {
        newSessionTokens = {
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
        };
      }
    } else {
      return discardPendingAndRedirect(
        `${errorDestination}?error=invalid_or_expired_link`,
      );
    }

    // Creación idempotente de perfil con full_name re-validado (MEDIUM-03: nunca sobrescribe roles)
    await ensureProfileForUser(getRuntimeDb(), {
      userId: verifiedUserId,
      fullName: extractSafeFullNameFromMetadata(verifiedMetadata),
    });

    if (isRecoveryFlow) {
      // HIGH-01 / HIGH-02: para PKCE (`?code=`) exigimos intención firmada `tb_recovery_intent`
      // para el mismo email Y `recovery_sent_at` reciente en GoTrue.
      const hasRecentRecoverySent =
        verifiedRecoverySentAt !== null &&
        Date.now() - Date.parse(verifiedRecoverySentAt) <= 60 * 60 * 1000;
      const intentToken = request.cookies.get(
        RECOVERY_INTENT_COOKIE_NAME,
      )?.value;
      const hasValidIntent =
        verifiedEmail !== null &&
        verifyRecoveryIntentToken(intentToken, {
          expectedEmailNormalized: verifiedEmail,
          secret: env.PORTAL_SESSION_SECRET,
        });

      if (!verifiedByOtpRecovery && (!hasRecentRecoverySent || !hasValidIntent)) {
        logger.warn("auth.callback_recovery_proof_rejected", {
          hasRecentRecoverySent,
          hasValidIntent,
        });
        return abortNewSessionAndRedirect(
          "/recuperar?error=invalid_or_expired_link",
          "auth.callback_rejected_recovery_signout_failed",
        );
      }

      // HIGH-01: vincular la autorización al `session_id` verificado del JWT de recuperación
      if (!verifiedAccessToken) {
        logger.warn("auth.callback_recovery_missing_session_token", {});
        return abortNewSessionAndRedirect(
          "/recuperar?error=invalid_or_expired_link",
          "auth.callback_missing_token_signout_failed",
        );
      }

      const { data: claimsData, error: claimsError } =
        await supabase.auth.getClaims(verifiedAccessToken);
      const verifiedSessionId = claimsData?.claims?.session_id;
      const claimsSub = claimsData?.claims?.sub;
      if (
        claimsError ||
        !isValidUuid(verifiedSessionId) ||
        claimsSub !== verifiedUserId
      ) {
        logger.warn(
          "auth.callback_recovery_invalid_session_claims",
          toSafeErrorMetadata(claimsError),
        );
        return abortNewSessionAndRedirect(
          "/recuperar?error=invalid_or_expired_link",
          "auth.callback_invalid_claims_signout_failed",
        );
      }

      const proofToken = createRecoveryProofToken({
        userId: verifiedUserId,
        sessionId: verifiedSessionId,
        secret: env.PORTAL_SESSION_SECRET,
        ttlSeconds: RECOVERY_PROOF_TTL_SECONDS,
      });
      const proofTokenHash = hashRecoveryProofToken(
        proofToken,
        env.PORTAL_SESSION_SECRET,
      );

      // Registrar autorización de consumo único en PostgreSQL (`private.recovery_authorizations`)
      await issueRecoveryAuthorization(getRuntimeDb(), {
        tokenHash: proofTokenHash,
        userId: verifiedUserId,
        sessionId: verifiedSessionId,
        ttlSeconds: RECOVERY_PROOF_TTL_SECONDS,
      });

      const response = buildRedirect("/recuperar/nueva-clave");
      response.cookies.set(
        RECOVERY_PROOF_COOKIE_NAME,
        proofToken,
        buildHardenedCookieOptions(
          { maxAge: RECOVERY_PROOF_TTL_SECONDS },
          isHttps,
        ),
      );
      response.cookies.set(
        RECOVERY_INTENT_COOKIE_NAME,
        "",
        buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
      );
      return response;
    }

    return buildRedirect(safeNext);
  } catch (err) {
    logger.error("auth.callback_unexpected_error", toSafeErrorMetadata(err));
    // MEDIUM-05 / MEDIUM-06: descartar sesión nueva incompleta preservando sesión preexistente
    return abortNewSessionAndRedirect(
      `${errorDestination}?error=invalid_or_expired_link`,
      "auth.callback_exception_cleanup_signout_failed",
    );
  }
}
