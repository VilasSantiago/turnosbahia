import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/modules/identity/session";

const {
  getAuthenticatedActorMock,
  recordAuditLogMock,
  listDeadLetterMock,
  getQueueHealthMock,
} = vi.hoisted(() => ({
  getAuthenticatedActorMock: vi.fn(),
  recordAuditLogMock: vi.fn(),
  listDeadLetterMock: vi.fn(),
  getQueueHealthMock: vi.fn(),
}));

vi.mock("@/db", () => ({
  getRuntimeDb: vi.fn(() => ({})),
}));

vi.mock("@/modules/identity/session", () => ({
  getAuthenticatedActor: getAuthenticatedActorMock,
  toAuthorizationActor: (actor: AuthenticatedActor) => ({
    account: {
      userId: actor.userId,
      platformRole: actor.platformRole,
      aal: actor.aal,
      mfaState: actor.mfaState,
      hasVerifiedTotpFactor: actor.hasVerifiedTotpFactor,
      mfaVerifiedAtUnixSec: actor.mfaVerifiedAtUnixSec,
    },
    membership: null,
    clientIdentity: null,
  }),
}));

vi.mock("@/modules/identity/audit.repo", () => ({
  recordAuditLog: recordAuditLogMock,
}));

vi.mock("@/modules/notifications/outbox.repo", () => ({
  listSanitizedDeadLetterNotifications: listDeadLetterMock,
  getNotificationQueueHealthForAdmin: getQueueHealthMock,
}));

import { GET } from "@/app/api/admin/notifications/dead-letter/route";

function makeAdminActor(
  overrides?: Partial<AuthenticatedActor>,
): AuthenticatedActor {
  return {
    userId: "11111111-1111-4111-8111-111111111111",
    email: "admin@turnosbahia.test",
    fullName: "Admin",
    phone: null,
    platformRole: "platform_admin",
    emailConfirmedAt: "2026-12-17T00:00:00Z",
    aal: "aal2",
    sessionId: "22222222-2222-4222-8222-222222222222",
    mfaState: "confirmed_enrolled",
    hasVerifiedTotpFactor: true,
    verifiedTotpFactors: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        friendlyName: "Primary",
        createdAt: "2026-12-17T00:00:00Z",
        status: "verified",
      },
    ],
    unverifiedTotpFactors: [],
    mfaVerifiedAtUnixSec: Math.floor(Date.now() / 1000),
    activeMfaOperation: null,
    ...overrides,
  };
}

describe("Fase 2.4 — GET /api/admin/notifications/dead-letter (RBAC AAL2 + respuesta saneada)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recordAuditLogMock.mockResolvedValue(1n);
  });

  it("responde 401 sin sesión, 403 para usuario/AAL1, 503 en MFA unknown y 409 en MFA inconsistent", async () => {
    const req = () =>
      new NextRequest("http://127.0.0.1:3000/api/admin/notifications/dead-letter");

    getAuthenticatedActorMock.mockResolvedValueOnce(null);
    const r401 = await GET(req());
    expect(r401.status).toBe(401);
    expect(r401.headers.get("cache-control")).toContain("no-store");

    getAuthenticatedActorMock.mockResolvedValueOnce(
      makeAdminActor({ aal: "aal1" }),
    );
    const r403 = await GET(req());
    expect(r403.status).toBe(403);
    expect(recordAuditLogMock).toHaveBeenCalledTimes(1);

    getAuthenticatedActorMock.mockResolvedValueOnce(
      makeAdminActor({
        aal: "aal1",
        mfaState: "unknown",
        hasVerifiedTotpFactor: false,
      }),
    );
    const r503 = await GET(req());
    expect(r503.status).toBe(503);

    getAuthenticatedActorMock.mockResolvedValueOnce(
      makeAdminActor({
        aal: "aal1",
        mfaState: "inconsistent",
        hasVerifiedTotpFactor: false,
      }),
    );
    const r409 = await GET(req());
    expect(r409.status).toBe(409);
  });

  it("valida limit y devuelve dead_letter saneado + alertas para platform_admin AAL2", async () => {
    getAuthenticatedActorMock.mockResolvedValue(makeAdminActor());

    const badQuery = await GET(
      new NextRequest(
        "http://127.0.0.1:3000/api/admin/notifications/dead-letter?limit=999",
      ),
    );
    expect(badQuery.status).toBe(400);

    const now = new Date("2026-12-17T15:00:00Z");
    listDeadLetterMock.mockResolvedValueOnce([
      {
        id: 77n,
        idempotencyKey: "admin:est:10:pending",
        establishmentId: 10n,
        bookingId: null,
        type: "admin_establishment_pending",
        channel: "email",
        priority: 25,
        recipientMasked: "a***n@turnosbahia.ar",
        status: "dead_letter",
        attempts: 5,
        maxAttempts: 5,
        lastErrorCode: "PROVIDER_SERVER_ERROR",
        lastError: "Error interno temporal en Resend (HTTP 5xx).",
        requiresManualReview: true,
        scheduledFor: now,
        expiresAt: null,
        firstAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    getQueueHealthMock.mockResolvedValueOnce({
      pendingDueCount: 1,
      processingCount: 0,
      abandonedProcessingCount: 0,
      deadLetterCount: 1,
      manualReviewCount: 1,
      oldestPendingAgeSeconds: 360,
      sentLast24hCount: 82,
      sentCurrentMonthCount: 100,
      quotaRateLimitedLastHourCount: 0,
    });

    const okRes = await GET(
      new NextRequest(
        "http://127.0.0.1:3000/api/admin/notifications/dead-letter?limit=20",
      ),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toContain("no-store");

    const body = (await okRes.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.alerts).toMatchObject({
      queueAgeWarning: true,
      dailyQuotaWarning: true,
      manualReviewPending: true,
    });
    const raw = JSON.stringify(body);
    expect(raw).toContain("a***n@turnosbahia.ar");
    expect(raw).not.toContain("encryptedEnvelope");
    expect(raw).not.toContain("ciphertext");
  });
});
