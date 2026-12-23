import { NextResponse, type NextRequest } from "next/server";
import { getRuntimeEnv } from "@/lib/env";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";
import {
  buildAuthorizedRedirectUrl,
  sanitizeRedirectPath,
} from "@/modules/identity/schemas";
import { createSupabaseProxyClient } from "@/modules/identity/supabase-server";

const PRIVATE_ROUTE_PREFIXES = ["/cuenta", "/admin", "/mfa"] as const;
const PRIVATE_API_ROUTE_PREFIXES = ["/api/admin"] as const;
const AUTH_ROUTE_PREFIXES = [
  "/login",
  "/registro",
  "/recuperar",
  "/api/auth",
] as const;

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function hasSupabaseAuthCookie(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some((cookie) => cookie.name.startsWith("sb-"));
}

/**
 * Proxy de Next.js 16: renueva la sesión Supabase Auth server-side,
 * propaga los encabezados de caché de `@supabase/ssr` e impide caché compartida
 * en respuestas autenticadas o de autenticación (HIGH-03).
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname==="/mi-turno" || pathname==="/api/portal") {
    const response=NextResponse.next();
    applyAuthNoCacheHeaders(response.headers);
    return response;
  }
  const isPrivateRoute = matchesPrefix(pathname, PRIVATE_ROUTE_PREFIXES);
  const isPrivateApiRoute = matchesPrefix(pathname, PRIVATE_API_ROUTE_PREFIXES);
  const isAuthRoute = matchesPrefix(pathname, AUTH_ROUTE_PREFIXES);
  const hasAuthCookie = hasSupabaseAuthCookie(request);

  if (!isPrivateRoute && !isPrivateApiRoute && !isAuthRoute && !hasAuthCookie) {
    return NextResponse.next();
  }

  // Los Route Handlers de /api/auth/* y /api/internal/cron/* gestionan directamente auth y no-cache
  if (
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/api/internal/cron")
  ) {
    const res = NextResponse.next();
    applyAuthNoCacheHeaders(res.headers);
    return res;
  }

  const { supabase, getResponse, didWriteAuthCookies } =
    createSupabaseProxyClient(request);

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (isPrivateRoute && !user) {
    const env = getRuntimeEnv();
    const safeNext = sanitizeRedirectPath(
      `${pathname}${request.nextUrl.search}`,
      "/cuenta",
      { appUrl: env.APP_URL },
    );
    const loginUrl = buildAuthorizedRedirectUrl(
      `/login?next=${encodeURIComponent(safeNext)}`,
      env.APP_URL,
      { allowedPrefixes: ["/login"], fallback: "/login" },
    );

    const redirectResponse = NextResponse.redirect(loginUrl);
    for (const cookie of getResponse().cookies.getAll()) {
      redirectResponse.cookies.set(cookie);
    }
    applyAuthNoCacheHeaders(redirectResponse.headers);
    return redirectResponse;
  }

  const response = getResponse();
  if (
    isPrivateRoute ||
    isPrivateApiRoute ||
    isAuthRoute ||
    hasAuthCookie ||
    Boolean(user) ||
    didWriteAuthCookies()
  ) {
    applyAuthNoCacheHeaders(response.headers);
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/health|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
