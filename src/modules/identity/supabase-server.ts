import "server-only";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";

function isHttpsAppUrl(appUrl: string): boolean {
  return appUrl.startsWith("https://");
}

/**
 * Endurece las opciones de cookies emitidas por `@supabase/ssr` para operar
 * 100% server-side: fuerza `httpOnly: true`, `sameSite: "lax"`, `path: "/"`
 * y `secure` según protocolo HTTPS (Seguridad §2.1).
 */
export function buildHardenedCookieOptions(
  options: CookieOptions | undefined,
  isHttps: boolean,
): CookieOptions {
  return {
    ...options,
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: options?.path ?? "/",
  };
}

/**
 * Cliente Supabase Auth exclusivamente server-side para RSC y Server Actions.
 * Utiliza únicamente la clave publicable (`SUPABASE_PUBLIC_KEY`); nunca `SUPABASE_SERVICE_ROLE_KEY`.
 */
export async function createSupabaseServerClient() {
  const env = getRuntimeEnv();
  const cookieStore = await cookies();
  const isHttps = isHttpsAppUrl(env.APP_URL);

  return createServerClient(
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
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(
                name,
                value,
                buildHardenedCookieOptions(options, isHttps),
              );
            }
          } catch {
            // En Server Components de solo lectura, Next.js impide escribir cookies;
            // la renovación y propagación de headers ocurre en `src/proxy.ts`.
          }
        },
      },
    },
  );
}

/**
 * Cliente Supabase Auth para Route Handlers (`/api/auth/callback`, `/api/auth/logout`).
 * Aplica cookies endurecidas (`HttpOnly`) y propaga los encabezados de no-caché
 * de `@supabase/ssr` sobre la `NextResponse` (HIGH-03).
 */
export function createSupabaseRouteClient(
  request: NextRequest,
  response: NextResponse,
) {
  const env = getRuntimeEnv();
  const isHttps = isHttpsAppUrl(env.APP_URL);

  return createServerClient(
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
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(
              name,
              value,
              buildHardenedCookieOptions(options, isHttps),
            );
          }
          applyAuthNoCacheHeaders(response.headers, headers);
        },
      },
    },
  );
}

/**
 * Cliente Supabase Auth para `src/proxy.ts` (Next.js 16).
 * Renueva sesión en servidor, propaga cookies actualizadas al request/response
 * y propaga los encabezados anti-caché de `@supabase/ssr` (HIGH-03).
 */
export function createSupabaseProxyClient(request: NextRequest) {
  const env = getRuntimeEnv();
  const isHttps = isHttpsAppUrl(env.APP_URL);
  let response = NextResponse.next({ request });
  let wroteAuthCookies = false;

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
          wroteAuthCookies = true;
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(
              name,
              value,
              buildHardenedCookieOptions(options, isHttps),
            );
          }
          applyAuthNoCacheHeaders(response.headers, headers);
        },
      },
    },
  );

  return {
    supabase,
    getResponse: () => response,
    didWriteAuthCookies: () => wroteAuthCookies,
  };
}

/**
 * Verifica credenciales actuales contra Supabase Auth en un cliente efímero sin
 * persistir sesión ni alterar cookies del request actual. Se usa exclusivamente
 * para reautenticación en cambio voluntario de contraseña (HIGH-02).
 */
export async function verifyCurrentPasswordCredential(
  email: string,
  currentPassword: string,
): Promise<boolean> {
  const env = getRuntimeEnv();
  const ephemeralClient = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_PUBLIC_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );

  const { data, error } = await ephemeralClient.auth.signInWithPassword({
    email,
    password: currentPassword,
  });

  if (error || !data.user || !data.session) {
    return false;
  }

  // Revocar inmediatamente la sesión efímera de verificación y auditar fallos (HIGH-02)
  try {
    const { error: signOutError } = await ephemeralClient.auth.signOut({
      scope: "local",
    });
    if (signOutError) {
      logger.warn(
        "auth.reauth_ephemeral_signout_failed",
        toSafeErrorMetadata(signOutError),
      );
    }
  } catch (err) {
    logger.warn(
      "auth.reauth_ephemeral_signout_error",
      toSafeErrorMetadata(err),
    );
  }

  return true;
}

export type DiscardUnverifiedFactorResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | "INVALID_PASSWORD"
        | "EPHEMERAL_SESSION_INVALID"
        | "FACTOR_ALREADY_VERIFIED"
        | "UNENROLL_FAILED";
      readonly providerCode?: string;
    };

/**
 * Reautentica con contraseña actual en un cliente efímero **estrictamente `AAL1`**
 * y descarta únicamente el `factorId` pendiente explícitamente indicado (HIGH-01 / MEDIUM-02).
 *
 * Verifica explícitamente antes de invocar `mfa.unenroll()` que la sesión efímera
 * pertenece al `expectedUserId` y mantiene `aal === "aal1"`. En `gotrue:v2.199.0`,
 * una sesión `AAL1` puede eliminar un factor `unverified`, mientras que GoTrue rechaza
 * con código específico `insufficient_aal` la eliminación de un factor `verified`.
 * La sesión efímera `AAL1` se revoca siempre en `finally`.
 */
export async function discardUnverifiedTotpFactorViaAal1(params: {
  expectedUserId: string;
  email: string;
  currentPassword: string;
  factorId: string;
}): Promise<DiscardUnverifiedFactorResult> {
  const env = getRuntimeEnv();
  const ephemeralClient = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_PUBLIC_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );

  const { data, error } = await ephemeralClient.auth.signInWithPassword({
    email: params.email,
    password: params.currentPassword,
  });

  if (error || !data.user || !data.session) {
    return { ok: false, reason: "INVALID_PASSWORD" };
  }

  try {
    // MEDIUM-02: verificar identidad exacta y nivel AAL1 de la sesión efímera antes de unenroll
    if (data.user.id !== params.expectedUserId) {
      logger.warn("mfa.aal1_discard_user_mismatch");
      return { ok: false, reason: "EPHEMERAL_SESSION_INVALID" };
    }

    const { data: claimsData, error: claimsError } =
      await ephemeralClient.auth.getClaims();
    const claims = claimsData?.claims;
    if (
      claimsError ||
      !claims ||
      claims.sub !== params.expectedUserId ||
      claims.aal !== "aal1"
    ) {
      logger.warn("mfa.aal1_discard_ephemeral_claims_invalid", {
        hasClaimsError: Boolean(claimsError),
        subMatch: claims?.sub === params.expectedUserId,
        aalIsAal1: claims?.aal === "aal1",
      });
      return { ok: false, reason: "EPHEMERAL_SESSION_INVALID" };
    }

    const { error: unenrollError } = await ephemeralClient.auth.mfa.unenroll({
      factorId: params.factorId,
    });

    if (unenrollError) {
      const providerCode =
        typeof (unenrollError as { code?: unknown }).code === "string"
          ? (unenrollError as { code: string }).code
          : undefined;
      logger.warn(
        "mfa.aal1_discard_pending_failed",
        toSafeErrorMetadata(unenrollError),
      );
      // MEDIUM-02: usar únicamente el código específico del proveedor (`insufficient_aal`);
      // no clasificar cualquier HTTP 422 genérico como FACTOR_ALREADY_VERIFIED.
      if (providerCode === "insufficient_aal") {
        return { ok: false, reason: "FACTOR_ALREADY_VERIFIED" };
      }
      return { ok: false, reason: "UNENROLL_FAILED", providerCode };
    }

    return { ok: true };
  } catch (err) {
    logger.warn(
      "mfa.aal1_discard_pending_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return { ok: false, reason: "UNENROLL_FAILED" };
  } finally {
    try {
      const { error: signOutError } = await ephemeralClient.auth.signOut({
        scope: "local",
      });
      if (signOutError) {
        logger.warn(
          "mfa.aal1_discard_ephemeral_signout_failed",
          toSafeErrorMetadata(signOutError),
        );
      }
    } catch (signOutErr) {
      logger.warn(
        "mfa.aal1_discard_ephemeral_signout_error",
        toSafeErrorMetadata(signOutErr),
      );
    }
  }
}

/**
 * Revoca exclusivamente una sesión recién emitida (por ejemplo tras un fallo
 * posterior al exchange en `/api/auth/callback`) mediante un cliente efímero sin
 * cookies, sin leer ni afectar jamás una sesión legítima preexistente (MEDIUM-06).
 */
export async function revokeEphemeralSession(tokens: {
  accessToken: string;
  refreshToken: string;
}): Promise<boolean> {
  const env = getRuntimeEnv();
  const ephemeralClient = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_PUBLIC_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );

  try {
    const { error: setError } = await ephemeralClient.auth.setSession({
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
    });
    if (setError) {
      logger.warn(
        "auth.ephemeral_session_set_failed",
        toSafeErrorMetadata(setError),
      );
      return false;
    }

    const { error: signOutError } = await ephemeralClient.auth.signOut({
      scope: "local",
    });
    if (signOutError) {
      logger.warn(
        "auth.ephemeral_session_signout_failed",
        toSafeErrorMetadata(signOutError),
      );
      return false;
    }

    return true;
  } catch (err) {
    logger.warn(
      "auth.ephemeral_session_revoke_error",
      toSafeErrorMetadata(err),
    );
    return false;
  }
}
