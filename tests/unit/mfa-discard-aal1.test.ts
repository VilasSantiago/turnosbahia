import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_UNIT_ENV } from "../setup/unit-env";

const mockSignInWithPassword = vi.fn();
const mockGetClaims = vi.fn();
const mockUnenroll = vi.fn();
const mockSignOut = vi.fn();

vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    getRuntimeEnv: () => actual.parseRuntimeEnv({ ...TEST_UNIT_ENV }),
  };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: (...args: unknown[]) => mockSignInWithPassword(...args),
      getClaims: (...args: unknown[]) => mockGetClaims(...args),
      signOut: (...args: unknown[]) => mockSignOut(...args),
      mfa: {
        unenroll: (...args: unknown[]) => mockUnenroll(...args),
      },
    },
  }),
}));

const EXPECTED_USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";
const FACTOR_ID = "f9999999-9999-4999-8999-999999999999";

describe("MEDIUM-02 — discardUnverifiedTotpFactorViaAal1 (clasificación estricta de errores y validación de sesión efímera AAL1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSignInWithPassword.mockResolvedValue({
      data: {
        user: { id: EXPECTED_USER_ID, email: "admin@bahia.test" },
        session: { access_token: "ephemeral-jwt", refresh_token: "ephemeral-rt" },
      },
      error: null,
    });
    mockGetClaims.mockResolvedValue({
      data: {
        claims: {
          sub: EXPECTED_USER_ID,
          aal: "aal1",
        },
      },
      error: null,
    });
    mockUnenroll.mockResolvedValue({ data: { id: FACTOR_ID }, error: null });
    mockSignOut.mockResolvedValue({ error: null });
  });

  it("descarta un factor unverified tras validar user.id y claims AAL1, revocando la sesión efímera en finally", async () => {
    const { discardUnverifiedTotpFactorViaAal1 } = await import(
      "@/modules/identity/supabase-server"
    );

    const res = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });

    expect(res).toEqual({ ok: true });
    expect(mockGetClaims).toHaveBeenCalledTimes(1);
    expect(mockUnenroll).toHaveBeenCalledWith({ factorId: FACTOR_ID });
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("clasifica FACTOR_ALREADY_VERIFIED únicamente ante code === 'insufficient_aal' y NO ante otros HTTP 422", async () => {
    const { discardUnverifiedTotpFactorViaAal1 } = await import(
      "@/modules/identity/supabase-server"
    );

    // 1. Código específico `insufficient_aal` -> FACTOR_ALREADY_VERIFIED
    mockUnenroll.mockResolvedValueOnce({
      data: null,
      error: {
        status: 422,
        code: "insufficient_aal",
        message: "AAL2 required to unenroll verified factor",
      },
    });
    const verifiedRes = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });
    expect(verifiedRes).toEqual({ ok: false, reason: "FACTOR_ALREADY_VERIFIED" });
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });

    // 2. Otro HTTP 422 (`mfa_factor_not_found`) -> UNENROLL_FAILED (jamás FACTOR_ALREADY_VERIFIED)
    mockSignOut.mockClear();
    mockUnenroll.mockResolvedValueOnce({
      data: null,
      error: {
        status: 422,
        code: "mfa_factor_not_found",
        message: "Factor not found",
      },
    });
    const notFound422 = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });
    expect(notFound422).toEqual({
      ok: false,
      reason: "UNENROLL_FAILED",
      providerCode: "mfa_factor_not_found",
    });
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });

    // 3. HTTP 422 genérico sin `code` -> UNENROLL_FAILED (jamás FACTOR_ALREADY_VERIFIED)
    mockSignOut.mockClear();
    mockUnenroll.mockResolvedValueOnce({
      data: null,
      error: {
        status: 422,
        message: "Unprocessable Entity",
      },
    });
    const generic422 = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });
    expect(generic422).toEqual({
      ok: false,
      reason: "UNENROLL_FAILED",
      providerCode: undefined,
    });
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("bloquea unenroll y revoca en finally si la sesión efímera pertenece a otro usuario o no es estrictamente AAL1", async () => {
    const { discardUnverifiedTotpFactorViaAal1 } = await import(
      "@/modules/identity/supabase-server"
    );

    // 1. Discrepancia de data.user.id
    mockSignInWithPassword.mockResolvedValueOnce({
      data: {
        user: { id: OTHER_USER_ID, email: "admin@bahia.test" },
        session: { access_token: "ephemeral-jwt", refresh_token: "ephemeral-rt" },
      },
      error: null,
    });
    const userMismatch = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });
    expect(userMismatch).toEqual({
      ok: false,
      reason: "EPHEMERAL_SESSION_INVALID",
    });
    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });

    // 2. Claims devuelven aal2 (jamás debe ejecutar unenroll con sesión elevada)
    mockSignOut.mockClear();
    mockGetClaims.mockResolvedValueOnce({
      data: {
        claims: {
          sub: EXPECTED_USER_ID,
          aal: "aal2",
        },
      },
      error: null,
    });
    const nonAal1 = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });
    expect(nonAal1).toEqual({
      ok: false,
      reason: "EPHEMERAL_SESSION_INVALID",
    });
    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });

    // 3. Claims con sub distinto o error de verificación
    mockSignOut.mockClear();
    mockGetClaims.mockResolvedValueOnce({
      data: {
        claims: {
          sub: OTHER_USER_ID,
          aal: "aal1",
        },
      },
      error: null,
    });
    const subMismatch = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });
    expect(subMismatch).toEqual({
      ok: false,
      reason: "EPHEMERAL_SESSION_INVALID",
    });
    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });

    // 4. Error inesperado en unenroll -> revoca igualmente en finally
    mockSignOut.mockClear();
    mockUnenroll.mockRejectedValueOnce(new Error("network reset"));
    const networkFailure = await discardUnverifiedTotpFactorViaAal1({
      expectedUserId: EXPECTED_USER_ID,
      email: "admin@bahia.test",
      currentPassword: "AdminPassword123!",
      factorId: FACTOR_ID,
    });
    expect(networkFailure).toEqual({
      ok: false,
      reason: "UNENROLL_FAILED",
    });
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
  });
});
