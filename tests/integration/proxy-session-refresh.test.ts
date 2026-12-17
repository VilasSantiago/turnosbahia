import { randomUUID } from "node:crypto";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it } from "vitest";
import { parseRuntimeEnv } from "@/lib/env";
import { proxy } from "@/proxy";
import { waitForAuthEmailLink } from "../e2e/mailpit-helper";

interface StoredCookie {
  name: string;
  value: string;
  options?: CookieOptions;
}

interface SupabaseSessionPayload {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
  expires_in?: number;
  token_type?: string;
  user?: Record<string, unknown>;
}

const BASE64_PREFIX = "base64-";

function buildCookieHeader(cookies: StoredCookie[]): string {
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

function decodeSupabaseSessionCookies(cookies: StoredCookie[]): {
  baseName: string;
  payload: SupabaseSessionPayload;
} {
  const authCookies = cookies
    .filter((c) => c.name.includes("-auth-token") && !c.name.includes("code-verifier"))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (authCookies.length === 0) {
    throw new Error("No se encontraron cookies de sesión sb-*-auth-token");
  }

  const baseName = authCookies[0]!.name.replace(/\.\d+$/, "");
  const combined = authCookies.map((c) => c.value).join("");
  const rawJson = combined.startsWith(BASE64_PREFIX)
    ? Buffer.from(combined.slice(BASE64_PREFIX.length), "base64url").toString("utf8")
    : combined;

  return {
    baseName,
    payload: JSON.parse(rawJson) as SupabaseSessionPayload,
  };
}

function encodeSupabaseSessionCookie(
  baseName: string,
  payload: SupabaseSessionPayload,
): StoredCookie[] {
  const encoded = `${BASE64_PREFIX}${Buffer.from(
    JSON.stringify(payload),
    "utf8",
  ).toString("base64url")}`;
  return [{ name: baseName, value: encoded }];
}

function parseSetCookieHeaders(setCookies: string[]): StoredCookie[] {
  return setCookies
    .map((raw) => {
      const firstPart = raw.split(";")[0] ?? "";
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx === -1) return null;
      return {
        name: firstPart.slice(0, eqIdx).trim(),
        value: firstPart.slice(eqIdx + 1).trim(),
      };
    })
    .filter((c): c is StoredCookie => c !== null && c.value.length > 0);
}

function makeExpiredJwtFrom(validJwt: string): string {
  const parts = validJwt.split(".");
  if (parts.length !== 3) {
    throw new Error("JWT inesperado al fabricar token expirado");
  }
  const payload = JSON.parse(
    Buffer.from(parts[1]!, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  const pastUnix = Math.floor(Date.now() / 1000) - 300;
  payload.exp = pastUnix;
  const expiredPayloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${parts[0]}.${expiredPayloadB64}.${parts[2]}`;
}

function assertNoCacheHeaders(headers: Headers): void {
  const cc = headers.get("cache-control") ?? "";
  expect(cc).toContain("private");
  expect(cc).toContain("no-store");
  expect(cc).toContain("no-cache");
  expect(cc).toContain("must-revalidate");
  expect(cc).toContain("max-age=0");
  expect(headers.get("cdn-cache-control")).toBe("no-store");
  expect(headers.get("pragma")).toBe("no-cache");
  expect(headers.get("expires")).toBe("0");
  expect((headers.get("vary") ?? "").toLowerCase()).toContain("cookie");
}

describe("MEDIUM-03 — Expiración y renovación real de sesiones mediante src/proxy.ts", () => {
  let runtimeEnv: ReturnType<typeof parseRuntimeEnv>;

  beforeAll(() => {
    runtimeEnv = parseRuntimeEnv(process.env);
  });

  async function createConfirmedSessionCookies(): Promise<StoredCookie[]> {
    const cookieJar = new Map<string, StoredCookie>();
    const supabase = createServerClient(
      runtimeEnv.NEXT_PUBLIC_SUPABASE_URL,
      runtimeEnv.SUPABASE_PUBLIC_KEY,
      {
        cookies: {
          getAll() {
            return Array.from(cookieJar.values()).map(({ name, value }) => ({
              name,
              value,
            }));
          },
          setAll(cookiesToSet) {
            for (const item of cookiesToSet) {
              if (!item.value || item.options?.maxAge === 0) {
                cookieJar.delete(item.name);
              } else {
                cookieJar.set(item.name, item);
              }
            }
          },
        },
      },
    );

    const email = `int-proxy-${randomUUID()}@turnosbahia.test`;
    const password = `ClaveSegura9!${randomUUID().slice(0, 8)}`;
    const beforeMs = Date.now();
    const { error: signUpErr } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: "Prueba Proxy Refresh" },
        emailRedirectTo: `${runtimeEnv.APP_URL}/api/auth/callback?flow=signup&next=/cuenta`,
      },
    });
    expect(signUpErr).toBeNull();

    const confirmUrl = await waitForAuthEmailLink({
      recipientEmail: email,
      afterTimestampMs: beforeMs,
    });

    // Seguir el enlace de verificación de GoTrue sin redireccionar al localhost web
    const verifyRes = await fetch(confirmUrl, { redirect: "manual" });
    const location = verifyRes.headers.get("location");
    expect(location).toBeTruthy();

    const callbackUrl = new URL(location!, runtimeEnv.APP_URL);
    const code = callbackUrl.searchParams.get("code");
    expect(code).toBeTruthy();

    const { data, error: exchangeErr } =
      await supabase.auth.exchangeCodeForSession(code!);
    expect(exchangeErr).toBeNull();
    expect(data.session).toBeTruthy();

    return Array.from(cookieJar.values());
  }

  it("renueva una sesión con access_token expirado vía src/proxy.ts, emite cookies HttpOnly nuevas y headers anti-caché", async () => {
    const initialCookies = await createConfirmedSessionCookies();
    const { baseName, payload } = decodeSupabaseSessionCookies(initialCookies);

    const expiredAccessToken = makeExpiredJwtFrom(payload.access_token);
    const expiredCookies = encodeSupabaseSessionCookie(baseName, {
      ...payload,
      access_token: expiredAccessToken,
      expires_at: Math.floor(Date.now() / 1000) - 300,
    });

    const req = new NextRequest(`${runtimeEnv.APP_URL}/cuenta`, {
      headers: { cookie: buildCookieHeader(expiredCookies) },
    });

    const res = await proxy(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    assertNoCacheHeaders(res.headers);

    const rawSetCookies = res.headers.getSetCookie();
    const renewedAuthSetCookies = rawSetCookies.filter((c) =>
      c.startsWith(`${baseName}`),
    );
    expect(renewedAuthSetCookies.length).toBeGreaterThan(0);
    for (const raw of renewedAuthSetCookies) {
      expect(raw.toLowerCase()).toContain("httponly");
      expect(raw.toLowerCase()).toContain("samesite=lax");
    }

    const parsedRenewed = parseSetCookieHeaders(rawSetCookies);
    const { payload: renewedPayload } =
      decodeSupabaseSessionCookies(parsedRenewed);
    expect(renewedPayload.access_token).not.toBe(expiredAccessToken);
    expect(renewedPayload.access_token).not.toBe(payload.access_token);
    expect(renewedPayload.refresh_token).not.toBe(payload.refresh_token);
    expect((renewedPayload.expires_at ?? 0) > Math.floor(Date.now() / 1000)).toBe(
      true,
    );
  });

  it("maneja solicitudes concurrentes durante la renovación sin redirigir falsamente ni perder headers anti-caché", async () => {
    const initialCookies = await createConfirmedSessionCookies();
    const { baseName, payload } = decodeSupabaseSessionCookies(initialCookies);

    const expiredAccessToken = makeExpiredJwtFrom(payload.access_token);
    const expiredCookies = encodeSupabaseSessionCookie(baseName, {
      ...payload,
      access_token: expiredAccessToken,
      expires_at: Math.floor(Date.now() / 1000) - 300,
    });
    const cookieHeader = buildCookieHeader(expiredCookies);

    // 4 requests simultáneos con la misma sesión recién expirada
    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        proxy(
          new NextRequest(`${runtimeEnv.APP_URL}/cuenta`, {
            headers: { cookie: cookieHeader },
          }),
        ),
      ),
    );

    let refreshedCount = 0;
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      assertNoCacheHeaders(res.headers);

      const rawSetCookies = res.headers.getSetCookie();
      if (rawSetCookies.some((c) => c.startsWith(`${baseName}`))) {
        refreshedCount += 1;
        const parsed = parseSetCookieHeaders(rawSetCookies);
        const { payload: renewed } = decodeSupabaseSessionCookies(parsed);
        expect(renewed.access_token).not.toBe(expiredAccessToken);
        expect((renewed.expires_at ?? 0) > Math.floor(Date.now() / 1000)).toBe(
          true,
        );
      }
    }
    expect(refreshedCount).toBe(4);
  });

  it("redirige a /login con destino autorizado y headers anti-caché cuando el refresh_token también es inválido", async () => {
    const initialCookies = await createConfirmedSessionCookies();
    const { baseName, payload } = decodeSupabaseSessionCookies(initialCookies);

    const brokenCookies = encodeSupabaseSessionCookie(baseName, {
      ...payload,
      access_token: makeExpiredJwtFrom(payload.access_token),
      refresh_token: "revoked-or-invalid-refresh-token-value",
      expires_at: Math.floor(Date.now() / 1000) - 300,
    });

    const req = new NextRequest(
      `${runtimeEnv.APP_URL}/cuenta?tab=seguridad`,
      {
        headers: { cookie: buildCookieHeader(brokenCookies) },
      },
    );

    const res = await proxy(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      `${runtimeEnv.APP_URL}/login?next=%2Fcuenta%3Ftab%3Dseguridad`,
    );
    assertNoCacheHeaders(res.headers);
  });
});
