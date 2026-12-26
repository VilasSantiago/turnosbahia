import { NextResponse, type NextRequest } from "next/server";
import { pilotGate } from "@/lib/pilot";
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
async function sessionResponse(request: NextRequest) {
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

function buildContentSecurityPolicy(isProduction: boolean, isHttpsAppUrl: boolean): string {
  // Producción: estrictamente SIN 'unsafe-eval'.
  // Desarrollo: permite 'unsafe-eval' y WebSockets locales requeridos por Fast Refresh / HMR.
  // Nota CSP: 'unsafe-inline' en script-src permite los scripts bootstrap RSC de Next.js App Router
  // mientras se prepara middleware con nonces por solicitud en Fase 2; prohibido inyectar scripts
  // inline propios (dangerouslySetInnerHTML) según AGENTS.md.
  const scriptSrc = isProduction
    ? "script-src 'self' 'unsafe-inline'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";

  const connectSrc = isProduction
    ? "connect-src 'self'"
    : "connect-src 'self' ws: wss: http://127.0.0.1:* http://localhost:*";

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    scriptSrc,
    connectSrc,
  ];

  if (isProduction && isHttpsAppUrl) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

// APP_URL se resuelve al iniciar el artefacto portable, independientemente del build.
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const denied = pilotGate(path, request.headers.get("authorization"));
  if (denied) return denied;
  const bypass = path === "/api/health" || path.startsWith("/_next/") ||
    /\.(?:svg|png|jpg|jpeg|gif|webp|ico)$/i.test(path);
  const response = bypass ? NextResponse.next() : await sessionResponse(request);
  if (process.env.PILOT_PASSWORD) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    response.headers.set("Cache-Control", "private, no-store");
  }
  const production = process.env.NODE_ENV === "production";
  const https = production && new URL(getRuntimeEnv().APP_URL).protocol === "https:";
  response.headers.set("Content-Security-Policy", buildContentSecurityPolicy(production, https));
  if (https) response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  return response;
}
