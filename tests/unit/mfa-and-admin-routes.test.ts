import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateTotpCode } from "../helpers/totp";
import { TEST_UNIT_ENV } from "../setup/unit-env";

const mockGetUser = vi.fn();
const mockGetClaims = vi.fn();
const mockListFactors = vi.fn();
const mockEnroll = vi.fn();
const mockChallengeAndVerify = vi.fn();
const mockUnenroll = vi.fn();
const mockConsumeRateLimit = vi.fn();
const mockVerifyCurrentPasswordCredential = vi.fn();
const mockDiscardUnverifiedTotpFactorViaAal1 = vi.fn();
const mockEnsureProfileForUser = vi.fn();
const mockRecordAuditLog = vi.fn();
const mockListRecentAuditLogs = vi.fn();
const mockVerifyRecoveryAuthorization = vi.fn();
const mockCookieGet = vi.fn();
const mockGetActiveMfaOperation = vi.fn();
const mockBeginMfaEnrollOperation = vi.fn();
const mockClaimMfaOperationStep = vi.fn();
const mockFinalizeMfaOperationStep = vi.fn();
const mockRedirect = vi.fn((url: string) => {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  (err as Error & { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: vi.fn(),
    get: (...args: unknown[]) => mockCookieGet(...args),
    getAll: () => [],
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
  verifyRecoveryAuthorization: (...args: unknown[]) =>
    mockVerifyRecoveryAuthorization(...args),
  consumeRecoveryAuthorization: vi.fn(),
  issueRecoveryAuthorization: vi.fn(),
}));

vi.mock("@/modules/identity/audit.repo", () => ({
  recordAuditLog: (...args: unknown[]) => mockRecordAuditLog(...args),
  listRecentAuditLogs: (...args: unknown[]) => mockListRecentAuditLogs(...args),
}));

vi.mock("@/modules/identity/mfa-operations.repo", () => ({
  getActiveMfaOperation: (...args: unknown[]) =>
    mockGetActiveMfaOperation(...args),
  beginMfaEnrollOperation: (...args: unknown[]) =>
    mockBeginMfaEnrollOperation(...args),
  claimMfaOperationStep: (...args: unknown[]) =>
    mockClaimMfaOperationStep(...args),
  finalizeMfaOperationStep: (...args: unknown[]) =>
    mockFinalizeMfaOperationStep(...args),
}));

vi.mock("@/modules/identity/supabase-server", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/modules/identity/supabase-server")
  >();
  return {
    ...actual,
    createSupabaseServerClient: async () => ({
      auth: {
        getUser: (...args: unknown[]) => mockGetUser(...args),
        getClaims: (...args: unknown[]) => mockGetClaims(...args),
        mfa: {
          listFactors: (...args: unknown[]) => mockListFactors(...args),
          enroll: (...args: unknown[]) => mockEnroll(...args),
          challengeAndVerify: (...args: unknown[]) =>
            mockChallengeAndVerify(...args),
          unenroll: (...args: unknown[]) => mockUnenroll(...args),
        },
      },
    }),
    createSupabaseProxyClient: () => {
      const response = NextResponse.next();
      return {
        supabase: {
          auth: {
            getUser: (...args: unknown[]) => mockGetUser(...args),
          },
        },
        getResponse: () => response,
        didWriteAuthCookies: () => false,
      };
    },
    verifyCurrentPasswordCredential: (...args: unknown[]) =>
      mockVerifyCurrentPasswordCredential(...args),
    discardUnverifiedTotpFactorViaAal1: (...args: unknown[]) =>
      mockDiscardUnverifiedTotpFactorViaAal1(...args),
  };
});

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_SESSION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OPERATION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ATTEMPT_TOKEN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const FACTOR_1_ID = "f1111111-1111-4111-8111-111111111111";
const FACTOR_2_ID = "f2222222-2222-4222-8222-222222222222";
const FACTOR_3_ID = "f3333333-3333-4333-8333-333333333333";
const UNVERIFIED_FACTOR_ID = "f9999999-9999-4999-8999-999999999999";

function makeFormData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) {
    fd.set(k, v);
  }
  return fd;
}

function makeActivePendingOp(overrides?: Partial<{
  operationId: string;
  sessionId: string;
  operationKind: "initial_enroll" | "backup_enroll";
  status:
    | "starting_enroll"
    | "awaiting_verification"
    | "verifying"
    | "discarding"
    | "uncertain_remote"
    | "reconciling"
    | "blocked_inconsistent";
  factorId: string | null;
  baselineVerifiedIds: string[];
  expectedVerifiedCount: number;
  lastPhase: "starting_enroll" | "awaiting_verification" | "verifying" | "discarding";
  reconcileAttempts: number;
  lastErrorCode: string | null;
}>) {
  return {
    operationId: overrides?.operationId ?? OPERATION_ID,
    userId: ADMIN_ID,
    sessionId: overrides?.sessionId ?? SESSION_ID,
    operationKind: overrides?.operationKind ?? "backup_enroll",
    status: overrides?.status ?? "awaiting_verification",
    expectedVerifiedCount: overrides?.expectedVerifiedCount ?? 1,
    factorId: overrides?.factorId !== undefined ? overrides.factorId : UNVERIFIED_FACTOR_ID,
    baselineVerifiedIds: overrides?.baselineVerifiedIds ?? [FACTOR_1_ID],
    baselineUnverifiedIds: [],
    lastPhase: overrides?.lastPhase ?? "awaiting_verification",
    reconcileAttempts: overrides?.reconcileAttempts ?? 0,
    inFlightExpiresAt: null,
    awaitingExpiresAt: new Date(Date.now() + 600_000),
    lastErrorCode: overrides?.lastErrorCode ?? null,
    createdAt: new Date("2026-01-01T10:05:00Z"),
    updatedAt: new Date("2026-01-01T10:05:00Z"),
  };
}

function setupAdminSession(options: {
  role?: "platform_admin" | "user";
  aal?: "aal1" | "aal2";
  verifiedFactorCount?: number;
  unverifiedFactorIds?: string[];
  mfaVerifiedAtUnixSec?: number | null;
  listFactorsError?: Error | null;
  claimsError?: Error | null;
  activeOperation?: ReturnType<typeof makeActivePendingOp> | null;
}) {
  const role = options.role ?? "platform_admin";
  const aal = options.aal ?? "aal1";
  const userId = role === "platform_admin" ? ADMIN_ID : USER_ID;
  const mfaTs =
    options.mfaVerifiedAtUnixSec !== undefined
      ? options.mfaVerifiedAtUnixSec
      : Math.floor(Date.now() / 1000);

  const factorIds = [FACTOR_1_ID, FACTOR_2_ID, FACTOR_3_ID];
  const verifiedFactors = Array.from(
    { length: options.verifiedFactorCount ?? 0 },
    (_, i) => ({
      id: factorIds[i] ?? `f0000000-0000-4000-8000-00000000000${i + 1}`,
      factor_type: "totp" as const,
      status: "verified" as const,
      friendly_name: i === 0 ? "Principal" : `Respaldo ${i}`,
      created_at: "2026-01-01T10:00:00Z",
      updated_at: "2026-01-01T10:00:00Z",
    }),
  );

  const unverifiedFactors = (options.unverifiedFactorIds ?? []).map((id) => ({
    id,
    factor_type: "totp" as const,
    status: "unverified" as const,
    friendly_name: "QR Pendiente",
    created_at: "2026-01-01T10:05:00Z",
    updated_at: "2026-01-01T10:05:00Z",
  }));

  mockGetActiveMfaOperation.mockResolvedValue(options.activeOperation ?? null);

  mockGetUser.mockResolvedValue({
    data: {
      user: {
        id: userId,
        email: role === "platform_admin" ? "admin@bahia.test" : "user@bahia.test",
        email_confirmed_at: "2026-01-01T00:00:00Z",
        user_metadata: { full_name: "Test User" },
      },
    },
    error: null,
  });

  mockEnsureProfileForUser.mockResolvedValue({
    id: userId,
    fullName: "Test User",
    phone: null,
    platformRole: role,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  });

  if (options.claimsError) {
    mockGetClaims.mockResolvedValue({
      data: null,
      error: options.claimsError,
    });
  } else {
    mockGetClaims.mockResolvedValue({
      data: {
        claims: {
          sub: userId,
          session_id: SESSION_ID,
          aal,
          amr: mfaTs ? [{ method: "totp", timestamp: mfaTs }] : [],
        },
      },
      error: null,
    });
  }

  if (options.listFactorsError) {
    mockListFactors.mockResolvedValue({
      data: null,
      error: options.listFactorsError,
    });
  } else {
    mockListFactors.mockResolvedValue({
      data: {
        all: [...verifiedFactors, ...unverifiedFactors],
        totp: verifiedFactors,
        phone: [],
      },
      error: null,
    });
  }
}

describe("Fase 2.2 — TOTP RFC 6238, coordinación ADR-017, estado unknown/inconsistent, recovery MFA y Route Handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
    });
    mockRecordAuditLog.mockResolvedValue(1n);
    mockListRecentAuditLogs.mockResolvedValue([]);
    mockVerifyRecoveryAuthorization.mockResolvedValue(true);
    mockGetActiveMfaOperation.mockResolvedValue(null);
    mockBeginMfaEnrollOperation.mockResolvedValue({
      outcome: "acquired",
      operationId: OPERATION_ID,
      attemptToken: ATTEMPT_TOKEN,
    });
    mockFinalizeMfaOperationStep.mockResolvedValue({
      applied: true,
      finalStatus: "awaiting_verification",
    });
  });

  it("generateTotpCode coincide con vectores estándar RFC 6238 (SHA-1, 6 dígitos)", () => {
    const rfcSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    expect(generateTotpCode(rfcSecret, { timestampMs: 59_000 })).toBe("287082");
    expect(generateTotpCode(rfcSecret, { timestampMs: 1_111_111_109_000 })).toBe(
      "081804",
    );
  });

  it("toSafeSvgDataUri codifica SVG válido (incluido prólogo SVGo) a base64 y rechaza XSS", async () => {
    const mfaMod = await import("@/modules/identity/mfa");
    const { toSafeSvgDataUri, isMfaVerificationRecent } = mfaMod;

    // HIGH-01: verificar que cleanupUnverifiedTotpFactors fue eliminada del módulo
    expect("cleanupUnverifiedTotpFactors" in mfaMod).toBe(false);

    const validUri = toSafeSvgDataUri(
      'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#000"/></svg>',
    );
    expect(validUri).toMatch(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/);

    const svgoUri = toSafeSvgDataUri(
      'data:image/svg+xml;utf-8,<?xml version="1.0"?>\n<!-- Generated by SVGo -->\n<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#000"/></svg>\n',
    );
    expect(svgoUri).toMatch(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/);

    expect(
      toSafeSvgDataUri(
        'data:image/svg+xml;utf-8,<svg><script>alert(1)</script></svg>',
      ),
    ).toBeNull();
    expect(
      toSafeSvgDataUri(
        'data:image/svg+xml;utf-8,<svg onload="alert(1)"></svg>',
      ),
    ).toBeNull();
    expect(toSafeSvgDataUri("https://evil.example/qr.svg")).toBeNull();

    const nowMs = 1_770_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    expect(isMfaVerificationRecent(nowSec - 60, nowMs)).toBe(true);
    expect(isMfaVerificationRecent(nowSec - 901, nowMs)).toBe(false);
    expect(isMfaVerificationRecent(null, nowMs)).toBe(false);
  });

  it("MEDIUM-01 / ADR-017: getAuthenticatedActor diferencia confirmed_none, unknown e inconsistent (blocked_inconsistent y >2 verificados) y extrae sessionId verificado", async () => {
    const { getAuthenticatedActor } = await import("@/modules/identity/session");

    // 1. Error en listFactors() -> mfaState='unknown', nunca confirmed_none ni aal2
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      listFactorsError: new Error("GoTrue unavailable"),
    });
    const unknownActor = await getAuthenticatedActor();
    expect(unknownActor).not.toBeNull();
    expect(unknownActor?.mfaState).toBe("unknown");
    expect(unknownActor?.aal).toBe("aal1");
    expect(unknownActor?.hasVerifiedTotpFactor).toBe(false);
    expect(unknownActor?.sessionId).toBe(SESSION_ID);

    // 2. Error en getClaims() -> mfaState='unknown' y sessionId=null
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 1,
      claimsError: new Error("JWKS failed"),
    });
    const unknownClaims = await getAuthenticatedActor();
    expect(unknownClaims?.mfaState).toBe("unknown");
    expect(unknownClaims?.aal).toBe("aal1");
    expect(unknownClaims?.sessionId).toBeNull();

    // 3. JWT residual AAL2 con 0 factores verificados -> confirmed_none + aal1
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 0,
    });
    const downgraded = await getAuthenticatedActor();
    expect(downgraded?.mfaState).toBe("confirmed_none");
    expect(downgraded?.aal).toBe("aal1");
    expect(downgraded?.hasVerifiedTotpFactor).toBe(false);

    // 4. Operación bloqueada (`blocked_inconsistent`) en private.mfa_operations -> mfaState='inconsistent' + aal1
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 1,
      activeOperation: makeActivePendingOp({
        status: "blocked_inconsistent",
        lastErrorCode: "POSTCHECK_FACTOR_STATE_MISMATCH",
      }),
    });
    const blockedActor = await getAuthenticatedActor();
    expect(blockedActor?.mfaState).toBe("inconsistent");
    expect(blockedActor?.aal).toBe("aal1");

    // 5. > 2 factores verificados en GoTrue -> mfaState='inconsistent' + aal1
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 3,
    });
    const tooManyVerified = await getAuthenticatedActor();
    expect(tooManyVerified?.mfaState).toBe("inconsistent");
    expect(tooManyVerified?.aal).toBe("aal1");

    // 6. getUser() falla (sesión revocada) -> null
    mockGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: new Error("session_not_found"),
    });
    expect(await getAuthenticatedActor()).toBeNull();
  });

  it("MEDIUM-01 / ADR-017: GET /api/admin/session devuelve HTTP 503 unknown, 409 inconsistent, 401 anónimo, 403 roles/AAL1 y 200 AAL2 (todo no-store)", async () => {
    const { GET } = await import("@/app/api/admin/session/route");

    // 1. Estado MFA unknown -> 503 MFA_STATE_UNKNOWN + no-store
    setupAdminSession({
      role: "platform_admin",
      aal: "aal1",
      listFactorsError: new Error("GoTrue timeout"),
    });
    const res503 = await GET();
    expect(res503.status).toBe(503);
    expect(res503.headers.get("cache-control")).toContain("no-store");
    expect((await res503.json()).code).toBe("MFA_STATE_UNKNOWN");

    // 2. Estado MFA inconsistent -> 409 MFA_STATE_INCONSISTENT + no-store
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 1,
      activeOperation: makeActivePendingOp({ status: "blocked_inconsistent" }),
    });
    const res409 = await GET();
    expect(res409.status).toBe(409);
    expect(res409.headers.get("cache-control")).toContain("no-store");
    expect((await res409.json()).code).toBe("MFA_STATE_INCONSISTENT");

    // 3. Sin sesión -> 401
    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const res401 = await GET();
    expect(res401.status).toBe(401);
    expect(res401.headers.get("cache-control")).toContain("no-store");

    // 4. Usuario común -> 403 FORBIDDEN_ROLE
    setupAdminSession({ role: "user", aal: "aal1", verifiedFactorCount: 0 });
    const resUser = await GET();
    expect(resUser.status).toBe(403);
    expect((await resUser.json()).code).toBe("FORBIDDEN_ROLE");

    // 5. Admin AAL1 enrolado -> 403 MFA_AAL2_REQUIRED
    setupAdminSession({
      role: "platform_admin",
      aal: "aal1",
      verifiedFactorCount: 1,
    });
    const resAal1 = await GET();
    expect(resAal1.status).toBe(403);
    expect((await resAal1.json()).code).toBe("MFA_AAL2_REQUIRED");

    // 6. Admin AAL2 confirmado -> 200
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 2,
    });
    mockListRecentAuditLogs.mockResolvedValueOnce([
      { id: 1n, action: "mfa.challenge.verified" },
    ]);
    const resAal2 = await GET();
    expect(resAal2.status).toBe(200);
    expect(resAal2.headers.get("cache-control")).toContain("no-store");
    expect(await resAal2.json()).toEqual({
      ok: true,
      actor: {
        userId: ADMIN_ID,
        platformRole: "platform_admin",
        aal: "aal2",
        verifiedTotpFactorCount: 2,
      },
      recentAuditCount: 1,
    });
  });

  it("HIGH-01 y MEDIUM-01: bloquea mutaciones MFA ante unknown, exige descarte explícito coordinado vía AAL1 y devuelve operationId", async () => {
    const actions = await import("@/modules/identity/actions");

    // 1. Estado unknown -> bloquea startInitial sin llamar a enroll ni unenroll ni discard
    setupAdminSession({
      role: "platform_admin",
      aal: "aal1",
      listFactorsError: new Error("upstream down"),
    });
    const unknownRes = await actions.startInitialTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(unknownRes.status).toBe("error");
    expect(mockEnroll).not.toHaveBeenCalled();
    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockDiscardUnverifiedTotpFactorViaAal1).not.toHaveBeenCalled();

    // 2. Existe operación pendiente `awaiting_verification` en misma sesión y NO se pidió descarte explícito ->
    //    NO borra el factor pendiente ni llama enroll(), devuelve pendingOperation
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mockRecordAuditLog.mockResolvedValue(2n);
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 1,
      unverifiedFactorIds: [UNVERIFIED_FACTOR_ID],
      activeOperation: makeActivePendingOp(),
    });

    const pendingBlocked = await actions.startBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(pendingBlocked.status).toBe("error");
    expect(pendingBlocked.pendingOperation?.operationId).toBe(OPERATION_ID);
    expect(pendingBlocked.pendingOperation?.factorId).toBe(UNVERIFIED_FACTOR_ID);
    expect(pendingBlocked.pendingOperation?.canExplicitDiscard).toBe(true);
    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockDiscardUnverifiedTotpFactorViaAal1).not.toHaveBeenCalled();
    expect(mockEnroll).not.toHaveBeenCalled();

    // 3. Descarte explícito de factor que pasó a verified concurrentemente ->
    //    claim('discard') adquiere -> discardViaAal1 devuelve FACTOR_ALREADY_VERIFIED -> postcheck confirma verified -> completed
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: ATTEMPT_TOKEN,
      operationKind: "backup_enroll",
      currentStatus: "discarding",
      lastPhase: "discarding",
      factorId: UNVERIFIED_FACTOR_ID,
      baselineVerifiedIds: [FACTOR_1_ID],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockDiscardUnverifiedTotpFactorViaAal1.mockResolvedValueOnce({
      ok: false,
      reason: "FACTOR_ALREADY_VERIFIED",
    });
    const verifiedOne = [
      {
        id: FACTOR_1_ID,
        factor_type: "totp" as const,
        status: "verified" as const,
        friendly_name: "Principal",
        created_at: "2026-01-01T10:00:00Z",
        updated_at: "2026-01-01T10:00:00Z",
      },
    ];
    const verifiedTwo = [
      ...verifiedOne,
      {
        id: UNVERIFIED_FACTOR_ID,
        factor_type: "totp" as const,
        status: "verified" as const,
        friendly_name: "QR Pendiente",
        created_at: "2026-01-01T10:05:00Z",
        updated_at: "2026-01-01T10:05:00Z",
      },
    ];
    const unverifiedOne = [
      {
        id: UNVERIFIED_FACTOR_ID,
        factor_type: "totp" as const,
        status: "unverified" as const,
        friendly_name: "QR Pendiente",
        created_at: "2026-01-01T10:05:00Z",
        updated_at: "2026-01-01T10:05:00Z",
      },
    ];
    // 1: getAuthenticatedActor, 2: preForActive, 3: post-claim pre-unenroll (HIGH-03), 4: postVerifiedCheck tras FACTOR_ALREADY_VERIFIED
    mockListFactors
      .mockResolvedValueOnce({
        data: { all: [...verifiedOne, ...unverifiedOne], totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [...verifiedOne, ...unverifiedOne], totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [...verifiedOne, ...unverifiedOne], totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: verifiedTwo, totp: verifiedTwo, phone: [] },
        error: null,
      });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "completed",
    });

    const concurrentVerified = await actions.startBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({
        currentPassword: "AdminPassword123!",
        discardPendingFactorId: UNVERIFIED_FACTOR_ID,
        discardPendingOperationId: OPERATION_ID,
      }),
    );
    expect(concurrentVerified.status).toBe("error");
    expect(concurrentVerified.message).toContain("ya fue confirmado");
    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockEnroll).not.toHaveBeenCalled();
    expect(mockRecordAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "mfa.discard_pending.blocked_verified" }),
    );

    // 4. Descarte explícito exitoso vía AAL1 (QR realmente abandonado) -> post-check -> nuevo enroll coordinado
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mockRecordAuditLog.mockResolvedValue(3n);
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 1,
      unverifiedFactorIds: [UNVERIFIED_FACTOR_ID],
      activeOperation: makeActivePendingOp(),
    });
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: ATTEMPT_TOKEN,
      operationKind: "backup_enroll",
      currentStatus: "discarding",
      lastPhase: "discarding",
      factorId: UNVERIFIED_FACTOR_ID,
      baselineVerifiedIds: [FACTOR_1_ID],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockBeginMfaEnrollOperation.mockResolvedValueOnce({
      outcome: "acquired",
      operationId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      attemptToken: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    });
    mockFinalizeMfaOperationStep
      .mockResolvedValueOnce({ applied: true, finalStatus: "discarded" })
      .mockResolvedValueOnce({ applied: true, finalStatus: "awaiting_verification" });

    // 1: getAuthenticatedActor, 2: preForActive, 3: post-claim pre-unenroll (HIGH-03), 4: postDiscardCheck, 5: preCheck, 6: postLockPreCheck
    mockListFactors
      .mockResolvedValueOnce({
        data: { all: [...verifiedOne, ...unverifiedOne], totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [...verifiedOne, ...unverifiedOne], totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [...verifiedOne, ...unverifiedOne], totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: verifiedOne, totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: verifiedOne, totp: verifiedOne, phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: verifiedOne, totp: verifiedOne, phone: [] },
        error: null,
      });
    mockDiscardUnverifiedTotpFactorViaAal1.mockResolvedValueOnce({ ok: true });
    mockEnroll.mockResolvedValueOnce({
      data: {
        id: FACTOR_3_ID,
        type: "totp",
        totp: {
          qr_code:
            'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"></svg>',
          secret: "JBSWY3DPEHPK3PXP",
          uri: "otpauth://totp/Turnos%20Bahia?secret=JBSWY3DPEHPK3PXP",
        },
      },
      error: null,
    });

    const replaced = await actions.startBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({
        currentPassword: "AdminPassword123!",
        friendlyName: "Respaldo Nuevo",
        discardPendingFactorId: UNVERIFIED_FACTOR_ID,
        discardPendingOperationId: OPERATION_ID,
      }),
    );
    expect(replaced.status).toBe("enrolled");
    expect(replaced.enrollment?.operationId).toBe(
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    );
    expect(replaced.enrollment?.qrCode).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockDiscardUnverifiedTotpFactorViaAal1).toHaveBeenCalledWith({
      expectedUserId: ADMIN_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: UNVERIFIED_FACTOR_ID,
    });

    // Ningún secreto ni QR en auditoría
    const auditSerialized = JSON.stringify(mockRecordAuditLog.mock.calls);
    expect(auditSerialized).not.toContain("JBSWY3DPEHPK3PXP");
    expect(auditSerialized).not.toContain("otpauth://");
    expect(auditSerialized).not.toContain("data:image/svg+xml");
  });

  it("HIGH-02 y HIGH-03: bloquea reinicio desde AAL1, frescura > 15m, límite 2 factores y ausencia de unenroll autónomo", async () => {
    const actions = await import("@/modules/identity/actions");

    const exportedNames = Object.keys(actions).map((k) => k.toLowerCase());
    expect(
      exportedNames.some(
        (name) =>
          name.includes("unenroll") ||
          name.includes("deletefactor") ||
          name.includes("removefactor"),
      ),
    ).toBe(false);

    // 1. Admin ya enrolado en AAL1 no puede iniciar enrolamiento inicial
    setupAdminSession({
      role: "platform_admin",
      aal: "aal1",
      verifiedFactorCount: 1,
    });
    const resetAttempt = await actions.startInitialTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(resetAttempt.status).toBe("error");
    expect(mockEnroll).not.toHaveBeenCalled();

    // 2. Respaldo con verificación MFA > 15 min -> bloqueado
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 1,
      mfaVerifiedAtUnixSec: Math.floor(Date.now() / 1000) - 1200,
    });
    const staleRes = await actions.startBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(staleRes.status).toBe("error");
    expect(staleRes.message).toContain("15 minutos");

    // 3. Respaldo con 2 factores verificados -> bloqueado
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 2,
      mfaVerifiedAtUnixSec: Math.floor(Date.now() / 1000) - 30,
    });
    const maxRes = await actions.startBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(maxRes.status).toBe("error");
    expect(maxRes.message).toContain("2 autenticadores");
  });

  it("MEDIUM-02 / ADR-015: verifyRecoveryTotpChallengeAction exige persistencia exacta de session_id y nunca reemite autorizaciones si cambia", async () => {
    const { createRecoveryProofToken } = await import(
      "@/modules/identity/recovery-proof"
    );
    const { verifyRecoveryTotpChallengeAction } = await import(
      "@/modules/identity/actions"
    );

    const proof = createRecoveryProofToken({
      userId: ADMIN_ID,
      sessionId: SESSION_ID,
      secret: TEST_UNIT_ENV.PORTAL_SESSION_SECRET,
      ttlSeconds: 600,
    });
    mockCookieGet.mockReturnValue({ value: proof });

    setupAdminSession({
      role: "platform_admin",
      aal: "aal1",
      verifiedFactorCount: 1,
    });

    // Caso A: session_id cambia tras challengeAndVerify -> fail-closed sin reemitir autorización
    mockChallengeAndVerify.mockResolvedValueOnce({ data: {}, error: null });
    mockGetClaims
      .mockResolvedValueOnce({
        data: { claims: { sub: ADMIN_ID, session_id: SESSION_ID, aal: "aal1" } },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          claims: {
            sub: ADMIN_ID,
            session_id: OTHER_SESSION_ID,
            aal: "aal2",
          },
        },
        error: null,
      });

    const changedSidRes = await verifyRecoveryTotpChallengeAction(
      { status: "idle" },
      makeFormData({ factorId: FACTOR_1_ID, code: "123456" }),
    );
    expect(changedSidRes.status).toBe("error");
    expect(changedSidRes.message).toContain("cambió durante la verificación");

    // Caso B: session_id se preserva intacto y asciende a AAL2 -> éxito (sin consumir recovery_authorizations)
    mockChallengeAndVerify.mockResolvedValueOnce({ data: {}, error: null });
    mockGetClaims
      .mockResolvedValueOnce({
        data: { claims: { sub: ADMIN_ID, session_id: SESSION_ID, aal: "aal1" } },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          claims: {
            sub: ADMIN_ID,
            session_id: SESSION_ID,
            aal: "aal2",
          },
        },
        error: null,
      });

    const okRes = await verifyRecoveryTotpChallengeAction(
      { status: "idle" },
      makeFormData({ factorId: FACTOR_1_ID, code: "123456" }),
    );
    expect(okRes.status).toBe("success");
    expect(mockRecordAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorUserId: ADMIN_ID,
        actorAal: "aal2",
        action: "auth.recovery_mfa.verified",
      }),
    );
  });

  it("MEDIUM-01: allowlists y src/proxy.ts protegen /admin, /mfa/* y /api/admin sin bucles ni Open Redirect", async () => {
    const {
      ALLOWED_ADMIN_REDIRECT_PREFIXES,
      sanitizeRedirectPath,
    } = await import("@/modules/identity/schemas");
    const { proxy } = await import("@/proxy");

    expect(sanitizeRedirectPath("/admin", "/cuenta")).toBe("/admin");
    expect(
      sanitizeRedirectPath("/cuenta", "/admin", {
        allowedPrefixes: ALLOWED_ADMIN_REDIRECT_PREFIXES,
      }),
    ).toBe("/admin");
    expect(sanitizeRedirectPath("/mfa/enrolar", "/cuenta")).toBe("/cuenta");

    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const adminRes = await proxy(new NextRequest("http://127.0.0.1:3100/admin"));
    expect(adminRes.status).toBe(307);
    expect(adminRes.headers.get("location")).toBe(
      `${TEST_UNIT_ENV.APP_URL}/login?next=%2Fadmin`,
    );
    expect(adminRes.headers.get("cache-control")).toContain("no-store");

    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const apiRes = await proxy(
      new NextRequest("http://127.0.0.1:3100/api/admin/session"),
    );
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("cache-control")).toContain("no-store");
  });

  it("MEDIUM-03: inspectTotpFactors rechaza respuestas incompletas o estructuralmente inválidas como desconocidas (nunca confirmed_none)", async () => {
    const { inspectTotpFactors } = await import("@/modules/identity/mfa");
    const { getAuthenticatedActor } = await import("@/modules/identity/session");
    const { startInitialTotpEnrollmentAction } = await import(
      "@/modules/identity/actions"
    );

    const validVerified = {
      id: FACTOR_1_ID,
      factor_type: "totp",
      status: "verified",
      friendly_name: "Principal",
      created_at: "2026-01-01T10:00:00Z",
    };
    const validUnverified = {
      id: UNVERIFIED_FACTOR_ID,
      factor_type: "totp",
      status: "unverified",
      friendly_name: "Pendiente",
      created_at: "2026-01-01T10:05:00Z",
    };

    const malformedPayloads: unknown[] = [
      null,
      undefined,
      "invalid-string",
      [],
      {},
      { all: [] },
      { totp: [] },
      { all: null, totp: [] },
      { all: [], totp: null },
      { all: [null], totp: [] },
      {
        all: [{ ...validVerified, id: "" }],
        totp: [],
      },
      {
        all: [{ ...validVerified, created_at: "" }],
        totp: [{ ...validVerified, created_at: "" }],
      },
      {
        all: [{ ...validVerified, status: "pending_unknown" }],
        totp: [],
      },
      {
        all: [],
        totp: [validVerified],
      },
      {
        all: [validVerified],
        totp: [],
      },
      {
        all: [validUnverified],
        totp: [validUnverified],
      },
      {
        all: [validVerified, validVerified],
        totp: [validVerified],
      },
    ];

    for (const payload of malformedPayloads) {
      const fakeSupabase = {
        auth: {
          mfa: {
            listFactors: vi.fn().mockResolvedValue({
              data: payload,
              error: null,
            }),
          },
        },
      };
      const result = await inspectTotpFactors(
        fakeSupabase as unknown as Parameters<typeof inspectTotpFactors>[0],
      );
      expect(result, `Payload malformado aceptado: ${JSON.stringify(payload)}`).toEqual({
        ok: false,
      });
    }

    setupAdminSession({ role: "platform_admin", aal: "aal2", verifiedFactorCount: 0 });
    mockListFactors.mockResolvedValue({
      data: {} as unknown as { all: never[]; totp: never[] },
      error: null,
    });
    const actorFromEmptyObj = await getAuthenticatedActor();
    expect(actorFromEmptyObj?.mfaState).toBe("unknown");
    expect(actorFromEmptyObj?.aal).toBe("aal1");

    const blockedRes = await startInitialTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(blockedRes.status).toBe("error");
    expect(mockEnroll).not.toHaveBeenCalled();
  });

  it("MEDIUM-01 + HIGH-03 + ADR-017: exige cardinalidad exacta y bloquea ante modificaciones externas durante start/verify + expone reconcileMfaOperationAction", async () => {
    const actions = await import("@/modules/identity/actions");

    const f1Verified = {
      id: FACTOR_1_ID,
      factor_type: "totp" as const,
      status: "verified" as const,
      friendly_name: "Principal",
      created_at: "2026-01-01T10:00:00Z",
      updated_at: "2026-01-01T10:00:00Z",
    };
    const f2Verified = {
      id: FACTOR_2_ID,
      factor_type: "totp" as const,
      status: "verified" as const,
      friendly_name: "Respaldo",
      created_at: "2026-01-01T10:02:00Z",
      updated_at: "2026-01-01T10:02:00Z",
    };
    const fPending = {
      id: UNVERIFIED_FACTOR_ID,
      factor_type: "totp" as const,
      status: "unverified" as const,
      friendly_name: "Pendiente",
      created_at: "2026-01-01T10:05:00Z",
      updated_at: "2026-01-01T10:05:00Z",
    };

    // 1. startBackup: preCheck cae a 0 -> bloqueado antes de reauth/enroll
    setupAdminSession({ role: "platform_admin", aal: "aal2", verifiedFactorCount: 1 });
    mockListFactors
      .mockResolvedValueOnce({
        data: { all: [f1Verified], totp: [f1Verified], phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [], totp: [], phone: [] },
        error: null,
      });

    const backupPreDropZero = await actions.startBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(backupPreDropZero.status).toBe("error");
    expect(backupPreDropZero.message).toContain("autenticador principal activo");
    expect(mockVerifyCurrentPasswordCredential).not.toHaveBeenCalled();
    expect(mockEnroll).not.toHaveBeenCalled();

    // 2. startBackup: preCheck=1, reauth OK, lock adquirido, pero en postLockPreCheck bajó a 0 ->
    //    bloqueado en `blocked_inconsistent` antes de llamar a enroll()
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mockRecordAuditLog.mockResolvedValue(10n);
    mockBeginMfaEnrollOperation.mockResolvedValueOnce({
      outcome: "acquired",
      operationId: OPERATION_ID,
      attemptToken: ATTEMPT_TOKEN,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });
    setupAdminSession({ role: "platform_admin", aal: "aal2", verifiedFactorCount: 1 });
    mockVerifyCurrentPasswordCredential.mockResolvedValueOnce(true);
    mockListFactors
      .mockResolvedValueOnce({
        data: { all: [f1Verified], totp: [f1Verified], phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [f1Verified], totp: [f1Verified], phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { all: [], totp: [], phone: [] },
        error: null,
      });

    const backupPostDropZero = await actions.startBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ currentPassword: "AdminPassword123!" }),
    );
    expect(backupPostDropZero.status).toBe("error");
    expect(backupPostDropZero.message).toContain("cambió externamente");
    expect(mockEnroll).not.toHaveBeenCalled();

    // 3. verifyBackup: falta operationId -> rechazado por Zod sin tocar BD ni GoTrue
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    setupAdminSession({ role: "platform_admin", aal: "aal2", verifiedFactorCount: 1 });
    const missingOpId = await actions.verifyBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({ factorId: UNVERIFIED_FACTOR_ID, code: "123456" }),
    );
    expect(missingOpId.status).toBe("error");
    expect(mockClaimMfaOperationStep).not.toHaveBeenCalled();
    expect(mockChallengeAndVerify).not.toHaveBeenCalled();

    // 4. verifyBackup: en pre-check vivo subió a 2 verificados -> bloquea en blocked_inconsistent sin llamar challengeAndVerify
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mockRecordAuditLog.mockResolvedValue(13n);
    setupAdminSession({ role: "platform_admin", aal: "aal2", verifiedFactorCount: 1 });
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: ATTEMPT_TOKEN,
      operationKind: "backup_enroll",
      currentStatus: "verifying",
      lastPhase: "verifying",
      factorId: UNVERIFIED_FACTOR_ID,
      baselineVerifiedIds: [FACTOR_1_ID],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 0,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "blocked_inconsistent",
    });
    mockListFactors
      .mockResolvedValueOnce({
        data: { all: [f1Verified, fPending], totp: [f1Verified], phone: [] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          all: [f1Verified, f2Verified, fPending],
          totp: [f1Verified, f2Verified],
          phone: [],
        },
        error: null,
      });

    const verifyBackupRiseTwo = await actions.verifyBackupTotpEnrollmentAction(
      { status: "idle" },
      makeFormData({
        operationId: OPERATION_ID,
        factorId: UNVERIFIED_FACTOR_ID,
        code: "123456",
      }),
    );
    expect(verifyBackupRiseTwo.status).toBe("error");
    expect(verifyBackupRiseTwo.message).toContain("cambio inesperado");
    expect(mockChallengeAndVerify).not.toHaveBeenCalled();

    // 5. reconcileMfaOperationAction funciona para platform_admin y rechaza usuarios comunes
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    setupAdminSession({ role: "user", aal: "aal1", verifiedFactorCount: 0 });
    const userReconcile = await actions.reconcileMfaOperationAction(
      { status: "idle" },
      makeFormData({ operationId: OPERATION_ID }),
    );
    expect(userReconcile.status).toBe("error");
    expect(mockClaimMfaOperationStep).not.toHaveBeenCalled();

    // 6. MEDIUM-02: reconcileMfaOperationAction permite reconciliar en AAL2 aunque GoTrue ya informe 2 factores verificados
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mockRecordAuditLog.mockResolvedValue(16n);
    setupAdminSession({
      role: "platform_admin",
      aal: "aal2",
      verifiedFactorCount: 2,
      activeOperation: makeActivePendingOp({
        status: "uncertain_remote",
        lastPhase: "verifying",
        factorId: FACTOR_2_ID,
        baselineVerifiedIds: [FACTOR_1_ID],
      }),
    });
    mockClaimMfaOperationStep.mockResolvedValueOnce({
      outcome: "acquired",
      attemptToken: ATTEMPT_TOKEN,
      operationKind: "backup_enroll",
      currentStatus: "reconciling",
      lastPhase: "verifying",
      factorId: FACTOR_2_ID,
      baselineVerifiedIds: [FACTOR_1_ID],
      baselineUnverifiedIds: [],
      expectedVerifiedCount: 1,
      reconcileAttempts: 1,
    });
    mockFinalizeMfaOperationStep.mockResolvedValueOnce({
      applied: true,
      finalStatus: "completed",
    });

    const twoVerifiedReconcile = await actions.reconcileMfaOperationAction(
      { status: "idle" },
      makeFormData({ operationId: OPERATION_ID }),
    );
    expect(twoVerifiedReconcile.status).toBe("success");
    expect(twoVerifiedReconcile.message).toContain("quedó activado");

    // 7. MEDIUM-03: reconcileMfaOperationAction bloquea a un platform_admin enrolado todavía en AAL1
    vi.clearAllMocks();
    mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    setupAdminSession({
      role: "platform_admin",
      aal: "aal1",
      verifiedFactorCount: 1,
      activeOperation: makeActivePendingOp({
        status: "uncertain_remote",
        lastPhase: "verifying",
        factorId: FACTOR_2_ID,
      }),
    });
    const aal1Reconcile = await actions.reconcileMfaOperationAction(
      { status: "idle" },
      makeFormData({ operationId: OPERATION_ID }),
    );
    expect(aal1Reconcile.status).toBe("error");
    expect(mockClaimMfaOperationStep).not.toHaveBeenCalled();
  });
});
