import { describe, expect, it } from "vitest";
import {
  AUTH_NO_STORE_HEADERS,
  applyAuthNoCacheHeaders,
} from "@/modules/identity/cache-headers";
import {
  createRecoveryIntentToken,
  createRecoveryProofToken,
  hashRecoveryProofToken,
  verifyRecoveryIntentToken,
  verifyRecoveryProofToken,
} from "@/modules/identity/recovery-proof";
import {
  buildAuthorizedRedirectUrl,
  changePasswordSchema,
  extractSafeFullNameFromMetadata,
  registerSchema,
  sanitizeRedirectPath,
  startMfaEnrollmentSchema,
  updateProfileSchema,
  validateCsrfOrigin,
} from "@/modules/identity/schemas";
import { buildHardenedCookieOptions } from "@/modules/identity/supabase-server";

describe("Fase 2.1 — Esquemas de identidad, redirecciones seguras, CSRF y cookies (HIGH-02, HIGH-03, MEDIUM-03)", () => {
  it("sanitizeRedirectPath acepta solo destinos permitidos normalizados, bloquea traversal/Open Redirect y no sufre regex stateful (HIGH-03)", () => {
    expect(sanitizeRedirectPath("/cuenta")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/cuenta?tab=seguridad")).toBe(
      "/cuenta?tab=seguridad",
    );
    expect(sanitizeRedirectPath("/cuenta/perfil")).toBe("/cuenta/perfil");
    expect(
      sanitizeRedirectPath("/recuperar/nueva-clave", "/cuenta", {
        allowedPrefixes: ["/cuenta", "/recuperar/nueva-clave"],
      }),
    ).toBe("/recuperar/nueva-clave");

    // Open Redirect clásico y bypasses de normalización
    expect(sanitizeRedirectPath("https://evil.example/phish")).toBe("/cuenta");
    expect(sanitizeRedirectPath("//evil.example/phish")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/\\evil.example")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/.//evil.example")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/cuenta/../../evil.example")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/cuenta/../api/auth/logout")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/cuenta/%2e%2e/api/auth/logout")).toBe(
      "/cuenta",
    );
    expect(sanitizeRedirectPath("/%5cevil.example")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/%2f%2fevil.example")).toBe("/cuenta");
    expect(sanitizeRedirectPath("javascript:alert(1)")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/api/auth/logout")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/login")).toBe("/cuenta");
    expect(sanitizeRedirectPath("/ruta-no-autorizada")).toBe("/cuenta");

    // Regresión de regex global stateful: múltiples llamadas consecutivas con control chars
    for (let i = 0; i < 6; i += 1) {
      expect(
        sanitizeRedirectPath("/cuenta\r\nSet-Cookie: x=1"),
        `iteración ${i} con CRLF debe rechazarse siempre`,
      ).toBe("/cuenta");
      expect(
        sanitizeRedirectPath("/cuenta\u0000"),
        `iteración ${i} con NUL debe rechazarse siempre`,
      ).toBe("/cuenta");
    }

    expect(sanitizeRedirectPath(undefined, "/cuenta")).toBe("/cuenta");

    // buildAuthorizedRedirectUrl valida origen autorizado y normalización final
    const validRedirect = buildAuthorizedRedirectUrl(
      "/cuenta?tab=seguridad",
      "https://turnosbahia.com.ar",
    );
    expect(validRedirect.origin).toBe("https://turnosbahia.com.ar");
    expect(validRedirect.pathname).toBe("/cuenta");
    expect(validRedirect.search).toBe("?tab=seguridad");

    const blockedRedirect = buildAuthorizedRedirectUrl(
      "/.//evil.example/steal",
      "https://turnosbahia.com.ar",
    );
    expect(blockedRedirect.origin).toBe("https://turnosbahia.com.ar");
    expect(blockedRedirect.pathname).toBe("/cuenta");
  });

  it("extractSafeFullNameFromMetadata valida y sanitiza full_name sin confiar nunca en roles de metadata (MEDIUM-03)", () => {
    expect(
      extractSafeFullNameFromMetadata({
        full_name: "  María   López  ",
        platform_role: "platform_admin",
      }),
    ).toBe("María López");

    expect(extractSafeFullNameFromMetadata({ full_name: "A" })).toBe("Usuario");
    expect(extractSafeFullNameFromMetadata(null)).toBe("Usuario");
    expect(
      extractSafeFullNameFromMetadata({ full_name: "Ana\r\nInyectada" }),
    ).toBe("Ana Inyectada");
  });

  it("updateProfileSchema ignora campos no permitidos como platformRole", () => {
    const parsed = updateProfileSchema.parse({
      fullName: "Carlos Pérez",
      phone: "+54 291 500-1234",
      platformRole: "platform_admin",
    });

    expect(parsed).toEqual({
      fullName: "Carlos Pérez",
      phone: "+54 291 500-1234",
    });
    expect("platformRole" in parsed).toBe(false);
  });

  it("registerSchema y changePasswordSchema exigen contraseñas fuertes y cambio voluntario exige currentPassword diferente", () => {
    expect(
      registerSchema.safeParse({
        fullName: "Sofía Gómez",
        email: "SOFIA@Example.COM ",
        password: "ClaveSegura123",
        confirmPassword: "ClaveSegura123",
      }).success,
    ).toBe(true);

    expect(
      registerSchema.safeParse({
        fullName: "Sofía Gómez",
        email: "sofia@example.com",
        password: "corta",
        confirmPassword: "corta",
      }).success,
    ).toBe(false);

    // Cambio voluntario con misma clave actual debe rechazarse
    expect(
      changePasswordSchema.safeParse({
        currentPassword: "ClaveActual123",
        newPassword: "ClaveActual123",
        confirmPassword: "ClaveActual123",
      }).success,
    ).toBe(false);

    // Cambio voluntario sin contraseña actual debe rechazarse (HIGH-02)
    expect(
      changePasswordSchema.safeParse({
        currentPassword: "",
        newPassword: "NuevaClaveSegura456",
        confirmPassword: "NuevaClaveSegura456",
      }).success,
    ).toBe(false);
  });

  it("createRecoveryProofToken y verifyRecoveryProofToken validan firma, expiración, pertenencia al usuario y session_id (HIGH-01)", () => {
    const secret = "test-recovery-hmac-secret-minimum-32-bytes!!";
    const userId = "11111111-2222-4333-8444-555555555555";
    const sessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const otherSessionId = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const now = 1_770_000_000_000;

    const token = createRecoveryProofToken({
      userId,
      sessionId,
      secret,
      nowMs: now,
      ttlSeconds: 600,
    });

    const tokenHash = hashRecoveryProofToken(token, secret);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).not.toContain(token);

    // Válido dentro de ventana para el mismo usuario y la misma sesión
    expect(
      verifyRecoveryProofToken(token, {
        expectedUserId: userId,
        expectedSessionId: sessionId,
        secret,
        nowMs: now + 30_000,
      }),
    ).toBe(true);

    // Rechaza otra sesión del mismo usuario (HIGH-01)
    expect(
      verifyRecoveryProofToken(token, {
        expectedUserId: userId,
        expectedSessionId: otherSessionId,
        secret,
        nowMs: now + 30_000,
      }),
    ).toBe(false);

    // Rechaza otro usuario
    expect(
      verifyRecoveryProofToken(token, {
        expectedUserId: "99999999-2222-4333-8444-555555555555",
        expectedSessionId: sessionId,
        secret,
        nowMs: now + 30_000,
      }),
    ).toBe(false);

    // Rechaza token vencido
    expect(
      verifyRecoveryProofToken(token, {
        expectedUserId: userId,
        expectedSessionId: sessionId,
        secret,
        nowMs: now + 601_000,
      }),
    ).toBe(false);

    // Rechaza token manipulado
    const tampered = `${token.slice(0, -2)}00`;
    expect(
      verifyRecoveryProofToken(tampered, {
        expectedUserId: userId,
        expectedSessionId: sessionId,
        secret,
        nowMs: now + 30_000,
      }),
    ).toBe(false);

    // Intención de recuperación ligada al email normalizado (impide manipulación ?flow=recovery)
    const intent = createRecoveryIntentToken({
      emailNormalized: "Cliente@Bahia.Test",
      secret,
      nowMs: now,
      ttlSeconds: 1800,
    });
    expect(
      verifyRecoveryIntentToken(intent, {
        expectedEmailNormalized: "cliente@bahia.test",
        secret,
        nowMs: now + 60_000,
      }),
    ).toBe(true);
    expect(
      verifyRecoveryIntentToken(intent, {
        expectedEmailNormalized: "otro@bahia.test",
        secret,
        nowMs: now + 60_000,
      }),
    ).toBe(false);
    expect(
      verifyRecoveryIntentToken(intent, {
        expectedEmailNormalized: "cliente@bahia.test",
        secret,
        nowMs: now + 1801_000,
      }),
    ).toBe(false);
  });

  it("validateCsrfOrigin valida Origin/Referer estrictamente contra APP_URL", () => {
    expect(
      validateCsrfOrigin(
        new Headers({ origin: "http://127.0.0.1:3100" }),
        "http://127.0.0.1:3100",
      ),
    ).toBe(true);
    expect(
      validateCsrfOrigin(
        new Headers({ origin: "https://attacker.example" }),
        "http://127.0.0.1:3100",
      ),
    ).toBe(false);
    expect(
      validateCsrfOrigin(new Headers(), "http://127.0.0.1:3100"),
    ).toBe(false);
  });

  it("applyAuthNoCacheHeaders propaga encabezados de @supabase/ssr e impide caché compartida (HIGH-03)", () => {
    const responseHeaders = new Headers();
    applyAuthNoCacheHeaders(responseHeaders, {
      "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
      Expires: "0",
      Pragma: "no-cache",
      "X-Supabase-Auth-Check": "1",
    });

    expect(responseHeaders.get("cache-control")).toBe(
      AUTH_NO_STORE_HEADERS["Cache-Control"],
    );
    expect(responseHeaders.get("cdn-cache-control")).toBe("no-store");
    expect(responseHeaders.get("pragma")).toBe("no-cache");
    expect(responseHeaders.get("expires")).toBe("0");
    expect(responseHeaders.get("vary")).toContain("Cookie");
    expect(responseHeaders.get("x-supabase-auth-check")).toBe("1");
  });

  it("buildHardenedCookieOptions fuerza httpOnly=true, sameSite=lax y secure acorde a HTTPS", () => {
    const prodCookie = buildHardenedCookieOptions(
      { httpOnly: false, maxAge: 3600 },
      true,
    );
    expect(prodCookie.httpOnly).toBe(true);
    expect(prodCookie.sameSite).toBe("lax");
    expect(prodCookie.secure).toBe(true);
    expect(prodCookie.path).toBe("/");

    const localCookie = buildHardenedCookieOptions({ httpOnly: false }, false);
    expect(localCookie.httpOnly).toBe(true);
    expect(localCookie.secure).toBe(false);
  });

  it("HIGH-03: startMfaEnrollmentSchema exige conjuntamente discardPendingOperationId y discardPendingFactorId", () => {
    const opId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const factorId = "f1111111-1111-4111-8111-111111111111";

    // Ninguno presente -> válido
    expect(
      startMfaEnrollmentSchema.safeParse({
        currentPassword: "AdminPassword123!",
      }).success,
    ).toBe(true);

    // Ambos presentes -> válido
    expect(
      startMfaEnrollmentSchema.safeParse({
        currentPassword: "AdminPassword123!",
        discardPendingOperationId: opId,
        discardPendingFactorId: factorId,
      }).success,
    ).toBe(true);

    // Solo factorId sin operationId -> rechazado
    expect(
      startMfaEnrollmentSchema.safeParse({
        currentPassword: "AdminPassword123!",
        discardPendingFactorId: factorId,
      }).success,
    ).toBe(false);

    // Solo operationId sin factorId -> rechazado
    expect(
      startMfaEnrollmentSchema.safeParse({
        currentPassword: "AdminPassword123!",
        discardPendingOperationId: opId,
      }).success,
    ).toBe(false);
  });
});
