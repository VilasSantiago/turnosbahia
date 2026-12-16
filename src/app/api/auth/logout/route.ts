import { NextResponse, type NextRequest } from "next/server";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { consumeRateLimit, extractClientIp } from "@/lib/rate-limit";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";
import {
  RECOVERY_INTENT_COOKIE_NAME,
  RECOVERY_PROOF_COOKIE_NAME,
} from "@/modules/identity/recovery-proof";
import { validateCsrfOrigin } from "@/modules/identity/schemas";
import {
  buildHardenedCookieOptions,
  createSupabaseRouteClient,
} from "@/modules/identity/supabase-server";

export const dynamic = "force-dynamic";

function clearLocalAuthCookies(
  request: NextRequest,
  response: NextResponse,
  isHttps: boolean,
): void {
  for (const cookie of request.cookies.getAll()) {
    if (cookie.name.startsWith("sb-")) {
      response.cookies.set(
        cookie.name,
        "",
        buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
      );
    }
  }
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

export async function POST(request: NextRequest) {
  const env = getRuntimeEnv();
  const isHttps = env.APP_URL.startsWith("https://");

  if (!validateCsrfOrigin(request.headers, env.APP_URL)) {
    const forbidden = NextResponse.json(
      { ok: false, error: "Origen de solicitud no autorizado." },
      { status: 403 },
    );
    applyAuthNoCacheHeaders(forbidden.headers);
    return forbidden;
  }

  // MEDIUM-02: el rate limiting protege la revocación remota en Supabase Auth,
  // pero NUNCA impide eliminar las cookies locales de sesión del navegador.
  let rateLimitResult: { allowed: boolean; retryAfterSeconds: number } | null =
    null;
  try {
    rateLimitResult = await consumeRateLimit(getRuntimeDb(), {
      scope: "auth:logout:ip",
      identifier: extractClientIp(request.headers),
      maxAttempts: 60,
      windowSeconds: 300,
    });
  } catch (dbErr) {
    logger.warn("auth.logout_rate_limit_db_error", toSafeErrorMetadata(dbErr));
    const dbFailureResponse = NextResponse.json(
      {
        ok: false,
        localSessionCleared: true,
        remoteRevocationCompleted: false,
        error:
          "Cerramos tu sesión en este navegador, pero no pudimos confirmar la revocación remota en este momento.",
      },
      { status: 503 },
    );
    clearLocalAuthCookies(request, dbFailureResponse, isHttps);
    applyAuthNoCacheHeaders(dbFailureResponse.headers);
    return dbFailureResponse;
  }

  if (!rateLimitResult.allowed) {
    const limited = NextResponse.json(
      {
        ok: false,
        localSessionCleared: true,
        remoteRevocationCompleted: false,
        error: `Cerramos tu sesión en este navegador, pero superaste el límite temporal de revocación remota. Intentá nuevamente en ${rateLimitResult.retryAfterSeconds} segundos.`,
      },
      { status: 429 },
    );
    limited.headers.set(
      "Retry-After",
      String(rateLimitResult.retryAfterSeconds),
    );
    clearLocalAuthCookies(request, limited, isHttps);
    applyAuthNoCacheHeaders(limited.headers);
    return limited;
  }

  const response = NextResponse.json(
    {
      ok: true,
      localSessionCleared: true,
      remoteRevocationCompleted: true,
    },
    { status: 200 },
  );
  applyAuthNoCacheHeaders(response.headers);

  let signOutFailed = false;
  try {
    const supabase = createSupabaseRouteClient(request, response);
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) {
      signOutFailed = true;
      logger.warn("auth.logout_route_signout_failed", toSafeErrorMetadata(error));
    }
  } catch (err) {
    signOutFailed = true;
    logger.warn("auth.logout_route_error", toSafeErrorMetadata(err));
  }

  if (signOutFailed) {
    const failureResponse = NextResponse.json(
      {
        ok: false,
        localSessionCleared: true,
        remoteRevocationCompleted: false,
        error:
          "Cerramos tu sesión en este navegador, pero no pudimos confirmar la revocación remota en el servidor de autenticación.",
      },
      { status: 502 },
    );
    for (const cookie of response.cookies.getAll()) {
      failureResponse.cookies.set(cookie);
    }
    clearLocalAuthCookies(request, failureResponse, isHttps);
    applyAuthNoCacheHeaders(failureResponse.headers);
    return failureResponse;
  }

  clearLocalAuthCookies(request, response, isHttps);
  return response;
}
