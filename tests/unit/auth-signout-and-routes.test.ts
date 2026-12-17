import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_UNIT_ENV } from "../setup/unit-env";

const mockSignOut = vi.fn();
const mockUpdateUser = vi.fn();
const mockExchangeCodeForSession = vi.fn();
const mockVerifyOtp = vi.fn();
const mockGetUser = vi.fn();
const mockGetClaims = vi.fn();
const mockListFactors = vi.fn();
const mockConsumeRateLimit = vi.fn();
const mockEnsureProfileForUser = vi.fn();
const mockIssueRecoveryAuthorization = vi.fn();
const mockConsumeRecoveryAuthorization = vi.fn();
const mockVerifyCurrentPasswordCredential = vi.fn();
const mockRevokeEphemeralSession = vi.fn();
const mockGetVerifiedRecoveryContext = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  (err as Error & { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});
const mockCookieSet = vi.fn();
const mockCookieGet = vi.fn();
const mockCookieGetAll = vi.fn(
  (): { name: string; value: string }[] => [],
);

vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: mockCookieSet,
    get: mockCookieGet,
    getAll: () => mockCookieGetAll(),
  }),
  headers: async () => new Headers(),
}));

vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    getRuntimeEnv: () => actual.parseRuntimeEnv({ ...TEST_UNIT_ENV }),
  };
});

vi.mock("@/db", () => ({
  getRuntimeDb: () => ({}),
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    consumeRateLimit: (...args: unknown[]) => mockConsumeRateLimit(...args),
  };
});

vi.mock("@/modules/identity/profiles.repo", () => ({
  ensureProfileForUser: (...args: unknown[]) => mockEnsureProfileForUser(...args),
  updateOwnProfile: vi.fn(),
}));

vi.mock("@/modules/identity/recovery-authorizations.repo", () => ({
  issueRecoveryAuthorization: (...args: unknown[]) =>
    mockIssueRecoveryAuthorization(...args),
  consumeRecoveryAuthorization: (...args: unknown[]) =>
    mockConsumeRecoveryAuthorization(...args),
  verifyRecoveryAuthorization: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: { cookies: { setAll?: (c: unknown[], h?: Record<string, string>) => void } },
  ) => ({
    auth: {
      exchangeCodeForSession: async (code: string) => {
        opts.cookies.setAll?.(
          [{ name: "sb-test-auth-token", value: "leaked-session-value", options: {} }],
          { "Cache-Control": "private, no-store" },
        );
        return mockExchangeCodeForSession(code);
      },
      verifyOtp: (...args: unknown[]) => mockVerifyOtp(...args),
      signOut: (...args: unknown[]) => mockSignOut(...args),
      getUser: (...args: unknown[]) => mockGetUser(...args),
      getClaims: (...args: unknown[]) => mockGetClaims(...args),
    },
  }),
}));

vi.mock("@/modules/identity/supabase-server", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/modules/identity/supabase-server")
  >();
  return {
    ...actual,
    createSupabaseServerClient: async () => ({
      auth: {
        signOut: (...args: unknown[]) => mockSignOut(...args),
        updateUser: (...args: unknown[]) => mockUpdateUser(...args),
        getUser: (...args: unknown[]) => mockGetUser(...args),
        getClaims: (...args: unknown[]) => mockGetClaims(...args),
        mfa: {
          listFactors: (...args: unknown[]) => mockListFactors(...args),
        },
      },
    }),
    createSupabaseRouteClient: () => ({
      auth: {
        signOut: (...args: unknown[]) => mockSignOut(...args),
      },
    }),
    verifyCurrentPasswordCredential: (...args: unknown[]) =>
      mockVerifyCurrentPasswordCredential(...args),
    revokeEphemeralSession: (...args: unknown[]) =>
      mockRevokeEphemeralSession(...args),
  };
});

vi.mock("@/modules/identity/session", () => ({
  getServerSessionUser: () => mockGetUser(),
  getVerifiedRecoveryContext: () => mockGetVerifiedRecoveryContext(),
}));

const USER_ID = "11111111-2222-4333-8444-555555555555";
const SESSION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const TOKEN_HASH = "a".repeat(64);

describe("HIGH-01, HIGH-02, MEDIUM-02 y MEDIUM-05 — Consumo atómico, fallos de proveedor, logout resiliente y cleanup de callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConsumeRateLimit.mockReset();
    mockSignOut.mockReset();
    mockUpdateUser.mockReset();
    mockExchangeCodeForSession.mockReset();
    mockVerifyOtp.mockReset();
    mockGetUser.mockReset();
    mockGetClaims.mockReset();
    mockListFactors.mockReset();
    mockEnsureProfileForUser.mockReset();
    mockIssueRecoveryAuthorization.mockReset();
    mockConsumeRecoveryAuthorization.mockReset();
    mockVerifyCurrentPasswordCredential.mockReset();
    mockRevokeEphemeralSession.mockReset();
    mockGetVerifiedRecoveryContext.mockReset();
    mockCookieGetAll.mockReset();

    mockCookieGetAll.mockReturnValue([]);
    mockConsumeRateLimit.mockResolvedValue({
      allowed: true,
      currentAttempts: 1,
      remaining: 29,
      retryAfterSeconds: 0,
      resetAt: new Date(Date.now() + 60_000),
    });
    mockEnsureProfileForUser.mockResolvedValue({
      id: USER_ID,
      platformRole: "user",
      fullName: "Test User",
      phone: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockIssueRecoveryAuthorization.mockResolvedValue(undefined);
    mockConsumeRecoveryAuthorization.mockResolvedValue(true);
    mockRevokeEphemeralSession.mockResolvedValue(true);
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: USER_ID, session_id: SESSION_ID, aal: "aal1" } },
      error: null,
    });
    mockListFactors.mockResolvedValue({
      data: { all: [], totp: [], phone: [] },
      error: null,
    });
  });

  it("POST /api/auth/logout limpia cookies locales SIEMPRE (rate limit 429, fallo PG 503 y fallo Supabase 502) y diferencia cierre local vs revocación remota (MEDIUM-02, HIGH-02)", async () => {
    const { POST } = await import("@/app/api/auth/logout/route");
    const cookieHeader = "sb-127-auth-token=active-session; tb_recovery_proof=proof";

    // 1. Rate limit excedido -> 429 con Retry-After, SIN llamar a signOut, PERO limpia cookies locales
    mockConsumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      currentAttempts: 61,
      remaining: 0,
      retryAfterSeconds: 42,
      resetAt: new Date(Date.now() + 42_000),
    });
    const reqLimited = new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: { origin: "http://localhost:3000", cookie: cookieHeader },
    });
    const resLimited = await POST(reqLimited);
    expect(resLimited.status).toBe(429);
    expect(resLimited.headers.get("retry-after")).toBe("42");
    expect(resLimited.headers.get("cache-control")).toContain("no-store");
    const limitedBody = (await resLimited.json()) as {
      ok: boolean;
      localSessionCleared: boolean;
      remoteRevocationCompleted: boolean;
    };
    expect(limitedBody.ok).toBe(false);
    expect(limitedBody.localSessionCleared).toBe(true);
    expect(limitedBody.remoteRevocationCompleted).toBe(false);
    const limitedSetCookies = resLimited.headers.getSetCookie().join("\n");
    expect(limitedSetCookies).toContain("sb-127-auth-token=;");
    expect(limitedSetCookies).toContain("Max-Age=0");
    expect(limitedSetCookies).toContain("tb_recovery_proof=;");
    expect(mockSignOut).not.toHaveBeenCalled();

    // 2. Fallo de PostgreSQL en rate limiting -> 503, igual borra cookies locales
    mockConsumeRateLimit.mockRejectedValueOnce(new Error("PG connection refused"));
    const reqPgFail = new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: { origin: "http://localhost:3000", cookie: cookieHeader },
    });
    const resPgFail = await POST(reqPgFail);
    expect(resPgFail.status).toBe(503);
    const pgBody = (await resPgFail.json()) as {
      ok: boolean;
      localSessionCleared: boolean;
      remoteRevocationCompleted: boolean;
    };
    expect(pgBody.ok).toBe(false);
    expect(pgBody.localSessionCleared).toBe(true);
    expect(pgBody.remoteRevocationCompleted).toBe(false);
    expect(resPgFail.headers.getSetCookie().join("\n")).toContain(
      "sb-127-auth-token=;",
    );
    expect(mockSignOut).not.toHaveBeenCalled();

    // 3. Fallo de Supabase Auth -> 502, igual borra cookies locales
    mockSignOut.mockResolvedValueOnce({
      error: new Error("GoTrue unavailable"),
    });
    const reqSupaFail = new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: { origin: "http://localhost:3000", cookie: cookieHeader },
    });
    const resSupaFail = await POST(reqSupaFail);
    expect(resSupaFail.status).toBe(502);
    const supaBody = (await resSupaFail.json()) as {
      ok: boolean;
      localSessionCleared: boolean;
      remoteRevocationCompleted: boolean;
    };
    expect(supaBody.ok).toBe(false);
    expect(supaBody.localSessionCleared).toBe(true);
    expect(supaBody.remoteRevocationCompleted).toBe(false);
    expect(resSupaFail.headers.getSetCookie().join("\n")).toContain(
      "sb-127-auth-token=;",
    );
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });

    // 4. Logout legítimo exitoso -> 200 con cierre local y revocación remota confirmados
    mockSignOut.mockResolvedValueOnce({ error: null });
    const reqOk = new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: { origin: "http://localhost:3000", cookie: cookieHeader },
    });
    const resOk = await POST(reqOk);
    expect(resOk.status).toBe(200);
    expect(await resOk.json()).toEqual({
      ok: true,
      localSessionCleared: true,
      remoteRevocationCompleted: true,
    });
  });

  it("GET /api/auth/callback aplica rate limiting y descarta cookies sb-* pendientes ante CUALQUIER fallo posterior al exchange (MEDIUM-02, MEDIUM-05)", async () => {
    const { GET } = await import("@/app/api/auth/callback/route");

    // 1. Rate limit excedido -> 429 con Retry-After
    mockConsumeRateLimit.mockResolvedValueOnce({
      allowed: false,
      currentAttempts: 31,
      remaining: 0,
      retryAfterSeconds: 18,
      resetAt: new Date(Date.now() + 18_000),
    });
    const resLimited = await GET(
      new NextRequest("http://localhost:3000/api/auth/callback?code=abc"),
    );
    expect(resLimited.status).toBe(429);
    expect(resLimited.headers.get("retry-after")).toBe("18");
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();

    // 2. MEDIUM-05: exchangeCodeForSession tiene éxito y encola sb-test-auth-token,
    //    pero ensureProfileForUser lanza una excepción -> NO debe emitir la sesión nueva
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: {
        user: {
          id: USER_ID,
          email: "cliente@bahia.test",
          recovery_sent_at: null,
          user_metadata: { full_name: "Cliente Test" },
        },
        session: { access_token: "access-token-value" },
      },
      error: null,
    });
    mockEnsureProfileForUser.mockRejectedValueOnce(
      new Error("DB write error after exchange"),
    );
    mockSignOut.mockResolvedValueOnce({ error: new Error("cleanup signout failed") });

    const resAfterExchangeFail = await GET(
      new NextRequest(
        "http://localhost:3000/api/auth/callback?flow=signup&code=valid-code",
      ),
    );
    expect(resAfterExchangeFail.status).toBe(307);
    expect(resAfterExchangeFail.headers.get("location")).toBe(
      "http://localhost:3000/login?error=invalid_or_expired_link",
    );
    const setCookies1 = resAfterExchangeFail.headers.getSetCookie();
    expect(
      setCookies1.some((c) => c.includes("leaked-session-value")),
    ).toBe(false);
    expect(
      setCookies1.some(
        (c) => c.startsWith("sb-test-auth-token=;") && c.includes("Max-Age=0"),
      ),
    ).toBe(true);

    // 3. MEDIUM-05 en recovery: exchange + ensureProfile pasan, pero issueRecoveryAuthorization falla
    const { createRecoveryIntentToken } = await import(
      "@/modules/identity/recovery-proof"
    );
    const validIntent = createRecoveryIntentToken({
      emailNormalized: "cliente@bahia.test",
      secret: TEST_UNIT_ENV.PORTAL_SESSION_SECRET,
    });
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: {
        user: {
          id: USER_ID,
          email: "cliente@bahia.test",
          recovery_sent_at: new Date().toISOString(),
          user_metadata: { full_name: "Cliente Test" },
        },
        session: { access_token: "access-token-value" },
      },
      error: null,
    });
    mockIssueRecoveryAuthorization.mockRejectedValueOnce(
      new Error("PG failure issuing recovery auth"),
    );
    mockSignOut.mockResolvedValueOnce({ error: null });

    const resRecoveryDbFail = await GET(
      new NextRequest(
        "http://localhost:3000/api/auth/callback?flow=recovery&code=valid-rec-code",
        { headers: { cookie: `tb_recovery_intent=${validIntent}` } },
      ),
    );
    expect(resRecoveryDbFail.status).toBe(307);
    expect(resRecoveryDbFail.headers.get("location")).toBe(
      "http://localhost:3000/recuperar?error=invalid_or_expired_link",
    );
    const setCookies2 = resRecoveryDbFail.headers.getSetCookie();
    expect(
      setCookies2.some((c) => c.includes("leaked-session-value")),
    ).toBe(false);
    expect(
      setCookies2.some(
        (c) => c.startsWith("sb-test-auth-token=;") && c.includes("Max-Age=0"),
      ),
    ).toBe(true);
  });

  it("MEDIUM-06: preserva la sesión legítima preexistente cuando falla la validación inicial del enlace y solo revoca la sesión nueva si falla después del exchange", async () => {
    const { GET } = await import("@/app/api/auth/callback/route");
    const preexistingCookie = "sb-test-auth-token=preexisting-valid-session";

    // 1. Fallo en validación inicial de exchangeCodeForSession con usuario previamente autenticado
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: new Error("invalid auth code"),
    });
    const resInvalidCode = await GET(
      new NextRequest(
        "http://localhost:3000/api/auth/callback?code=codigo-invalido",
        { headers: { cookie: preexistingCookie } },
      ),
    );
    expect(resInvalidCode.status).toBe(307);
    expect(resInvalidCode.headers.get("location")).toBe(
      "http://localhost:3000/login?error=invalid_or_expired_link",
    );
    expect(resInvalidCode.headers.get("cache-control")).toContain("no-store");
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockRevokeEphemeralSession).not.toHaveBeenCalled();
    const cookiesInvalidCode = resInvalidCode.headers.getSetCookie();
    expect(
      cookiesInvalidCode.some((c) => c.startsWith("sb-test-auth-token=")),
    ).toBe(false);

    // 2. Fallo en validación inicial de verifyOtp con usuario previamente autenticado
    mockVerifyOtp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: new Error("otp expired"),
    });
    const resInvalidOtp = await GET(
      new NextRequest(
        "http://localhost:3000/api/auth/callback?token_hash=bad&type=recovery",
        { headers: { cookie: preexistingCookie } },
      ),
    );
    expect(resInvalidOtp.status).toBe(307);
    expect(resInvalidOtp.headers.get("location")).toBe(
      "http://localhost:3000/recuperar?error=invalid_or_expired_link",
    );
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockRevokeEphemeralSession).not.toHaveBeenCalled();
    expect(
      resInvalidOtp.headers
        .getSetCookie()
        .some((c) => c.startsWith("sb-test-auth-token=")),
    ).toBe(false);

    // 3. Usuario previamente autenticado + exchange crea sesión nueva B + falla ensureProfileForUser:
    //    NO llama signOut sobre el cliente ligado a cookies preexistentes, SÍ revoca únicamente la sesión nueva B
    //    mediante revokeEphemeralSession, NO propaga la sesión nueva y NO borra la cookie preexistente.
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: {
        user: {
          id: USER_ID,
          email: "cliente@bahia.test",
          recovery_sent_at: null,
          user_metadata: { full_name: "Cliente Test" },
        },
        session: {
          access_token: "new-session-access-token",
          refresh_token: "new-session-refresh-token",
        },
      },
      error: null,
    });
    mockEnsureProfileForUser.mockRejectedValueOnce(
      new Error("DB error after new session"),
    );

    const resPostExchangeFail = await GET(
      new NextRequest(
        "http://localhost:3000/api/auth/callback?flow=signup&code=valid-new-code",
        { headers: { cookie: preexistingCookie } },
      ),
    );
    expect(resPostExchangeFail.status).toBe(307);
    expect(resPostExchangeFail.headers.get("location")).toBe(
      "http://localhost:3000/login?error=invalid_or_expired_link",
    );
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockRevokeEphemeralSession).toHaveBeenCalledWith({
      accessToken: "new-session-access-token",
      refreshToken: "new-session-refresh-token",
    });
    const cookiesPostFail = resPostExchangeFail.headers.getSetCookie();
    expect(
      cookiesPostFail.some((c) => c.includes("leaked-session-value")),
    ).toBe(false);
    // La cookie preexistente del usuario legítimo NO debe haber sido expirada ni sobreescrita
    expect(
      cookiesPostFail.some((c) => c.startsWith("sb-test-auth-token=")),
    ).toBe(false);
  });

  it("logoutAction siempre borra cookies locales sb-* y redirige a logout_remote_incomplete si signOut('local') falla (MEDIUM-02, HIGH-02)", async () => {
    const { logoutAction } = await import("@/modules/identity/actions");

    mockCookieGetAll.mockReturnValueOnce([
      { name: "sb-127-auth-token", value: "active-token" },
    ]);
    mockSignOut.mockResolvedValueOnce({
      error: new Error("signOut local failed"),
    });

    await expect(logoutAction()).rejects.toThrow(
      "NEXT_REDIRECT:/login?error=logout_remote_incomplete",
    );
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(mockCookieSet).toHaveBeenCalledWith(
      "sb-127-auth-token",
      "",
      expect.objectContaining({ maxAge: 0, httpOnly: true }),
    );
    expect(mockCookieSet).toHaveBeenCalledWith(
      "tb_recovery_proof",
      "",
      expect.objectContaining({ maxAge: 0, httpOnly: true }),
    );
  });

  it("completePasswordRecoveryAction consume atómicamente ANTES de updateUser (sin transacción abierta) y maneja fallo/timeout incierto sin reactivar autorización (HIGH-01)", async () => {
    const { completePasswordRecoveryAction } = await import(
      "@/modules/identity/actions"
    );

    const events: string[] = [];
    mockGetVerifiedRecoveryContext.mockResolvedValue({
      valid: true,
      user: { id: USER_ID },
      sessionId: SESSION_ID,
      tokenHash: TOKEN_HASH,
    });

    // 1. Timeout/desconexión del proveedor posterior al consumo atómico
    mockConsumeRecoveryAuthorization.mockImplementationOnce(async () => {
      events.push("sql:consume:start");
      events.push("sql:consume:done");
      return true;
    });
    mockUpdateUser.mockImplementationOnce(async () => {
      events.push("http:updateUser:start");
      throw new Error("ETIMEDOUT: Supabase Auth timeout");
    });

    const fd = new FormData();
    fd.set("password", "NuevaClaveSegura123");
    fd.set("confirmPassword", "NuevaClaveSegura123");

    const uncertainState = await completePasswordRecoveryAction(
      { status: "idle" },
      fd,
    );

    // El consumo SQL finalizó estrictamente ANTES de iniciar la llamada HTTP externa
    expect(events).toEqual([
      "sql:consume:start",
      "sql:consume:done",
      "http:updateUser:start",
    ]);
    expect(uncertainState.status).toBe("error");
    expect(uncertainState.message).toContain("No pudimos confirmar");
    expect(uncertainState.message).toContain("invalidado");
    // No afirma ni éxito ni intactitud
    expect(uncertainState.message).not.toContain("Actualizamos tu contraseña");
    expect(uncertainState.message).not.toContain("permaneció intacta");

    // 2. Reintento inmediato tras el fallo: autorización ya consumida irreversiblemente -> rechazado sin llamar a updateUser
    mockConsumeRecoveryAuthorization.mockResolvedValueOnce(false);
    const replayState = await completePasswordRecoveryAction(
      { status: "idle" },
      fd,
    );
    expect(replayState.status).toBe("error");
    expect(replayState.message).toContain("ya fue utilizada o venció");
    expect(mockUpdateUser).toHaveBeenCalledTimes(1);

    // 3. Error de respuesta del proveedor tras consumo atómico -> mismo manejo seguro sin reactivación
    mockConsumeRecoveryAuthorization.mockResolvedValueOnce(true);
    mockUpdateUser.mockResolvedValueOnce({
      error: new Error("500 upstream error"),
    });
    const providerErrState = await completePasswordRecoveryAction(
      { status: "idle" },
      fd,
    );
    expect(providerErrState.status).toBe("error");
    expect(providerErrState.message).toContain("No pudimos confirmar");
    expect(providerErrState.message).toContain("invalidado");
  });

  it("completePasswordRecoveryAction diferencia clave actualizada de revocación global incompleta (HIGH-02)", async () => {
    const { completePasswordRecoveryAction } = await import(
      "@/modules/identity/actions"
    );

    mockGetVerifiedRecoveryContext.mockResolvedValueOnce({
      valid: true,
      user: { id: USER_ID },
      sessionId: SESSION_ID,
      tokenHash: TOKEN_HASH,
    });
    mockConsumeRecoveryAuthorization.mockResolvedValueOnce(true);
    mockUpdateUser.mockResolvedValueOnce({ error: null });
    mockSignOut
      .mockResolvedValueOnce({ error: new Error("global signout failed") })
      .mockResolvedValueOnce({ error: null });

    const fd = new FormData();
    fd.set("password", "NuevaClaveSegura123");
    fd.set("confirmPassword", "NuevaClaveSegura123");

    await expect(
      completePasswordRecoveryAction({ status: "idle" }, fd),
    ).rejects.toThrow(
      "NEXT_REDIRECT:/login?status=password_recovered_signout_incomplete",
    );
    expect(mockSignOut).toHaveBeenNthCalledWith(1, { scope: "global" });
  });

  it("changePasswordAction diferencia clave actualizada de revocación 'others' fallida sin reportar éxito pleno (HIGH-02)", async () => {
    const { changePasswordAction } = await import("@/modules/identity/actions");

    mockGetUser.mockResolvedValueOnce({
      id: USER_ID,
      email: "cliente@bahia.test",
    });
    mockVerifyCurrentPasswordCredential.mockResolvedValueOnce(true);
    mockUpdateUser.mockResolvedValueOnce({ error: null });
    mockSignOut.mockResolvedValueOnce({
      error: new Error("others revocation failed"),
    });

    const fd = new FormData();
    fd.set("currentPassword", "ClaveActual123");
    fd.set("newPassword", "NuevaClaveSegura456");
    fd.set("confirmPassword", "NuevaClaveSegura456");

    const state = await changePasswordAction({ status: "idle" }, fd);
    expect(state.status).toBe("warning");
    expect(state.message).toContain("Actualizamos tu contraseña");
    expect(state.message).toContain("no pudimos cerrar");
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "others" });
  });

  it("MEDIUM-01 / MEDIUM-02: completePasswordRecoveryAction y changePasswordAction exigen AAL2 si hay MFA activo y bloquean ante estado desconocido sin quemar recovery_authorizations", async () => {
    const { changePasswordAction, completePasswordRecoveryAction } = await import(
      "@/modules/identity/actions"
    );

    const verifiedFactor = {
      id: "f1111111-1111-4111-8111-111111111111",
      factor_type: "totp",
      status: "verified",
      friendly_name: "Principal",
      created_at: "2026-01-01T00:00:00Z",
    };

    // 1. Recovery con MFA activo pero sesión AAL1 -> NO consume private.recovery_authorizations ni llama updateUser
    mockGetVerifiedRecoveryContext.mockResolvedValueOnce({
      valid: true,
      user: { id: USER_ID },
      sessionId: SESSION_ID,
      tokenHash: TOKEN_HASH,
    });
    mockListFactors.mockResolvedValueOnce({
      data: { all: [verifiedFactor], totp: [verifiedFactor], phone: [] },
      error: null,
    });
    mockGetClaims.mockResolvedValueOnce({
      data: { claims: { sub: USER_ID, session_id: SESSION_ID, aal: "aal1" } },
      error: null,
    });

    const recFd = new FormData();
    recFd.set("password", "NuevaClaveSegura123");
    recFd.set("confirmPassword", "NuevaClaveSegura123");

    const recBlocked = await completePasswordRecoveryAction(
      { status: "idle" },
      recFd,
    );
    expect(recBlocked.status).toBe("error");
    expect(recBlocked.message).toContain("verificación en dos pasos activa");
    expect(mockConsumeRecoveryAuthorization).not.toHaveBeenCalled();
    expect(mockUpdateUser).not.toHaveBeenCalled();

    // 2. Recovery ante error de listFactors() (estado MFA desconocido) -> NO consume autorización
    mockGetVerifiedRecoveryContext.mockResolvedValueOnce({
      valid: true,
      user: { id: USER_ID },
      sessionId: SESSION_ID,
      tokenHash: TOKEN_HASH,
    });
    mockListFactors.mockResolvedValueOnce({
      data: null,
      error: new Error("gotrue timeout"),
    });
    const recUnknown = await completePasswordRecoveryAction(
      { status: "idle" },
      recFd,
    );
    expect(recUnknown.status).toBe("error");
    expect(mockConsumeRecoveryAuthorization).not.toHaveBeenCalled();

    // 3. changePasswordAction con MFA activo en AAL1 -> bloquea antes de updateUser
    mockGetUser.mockResolvedValueOnce({
      id: USER_ID,
      email: "admin@bahia.test",
    });
    mockListFactors.mockResolvedValueOnce({
      data: { all: [verifiedFactor], totp: [verifiedFactor], phone: [] },
      error: null,
    });
    mockGetClaims.mockResolvedValueOnce({
      data: { claims: { sub: USER_ID, session_id: SESSION_ID, aal: "aal1" } },
      error: null,
    });

    const pwdFd = new FormData();
    pwdFd.set("currentPassword", "ClaveActual123");
    pwdFd.set("newPassword", "NuevaClaveSegura456");
    pwdFd.set("confirmPassword", "NuevaClaveSegura456");

    const pwdBlocked = await changePasswordAction({ status: "idle" }, pwdFd);
    expect(pwdBlocked.status).toBe("error");
    expect(pwdBlocked.message).toContain("AAL2");
    expect(mockUpdateUser).not.toHaveBeenCalled();
  });
});
