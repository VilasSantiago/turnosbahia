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
