import { expect, test } from "@playwright/test";

test.describe("Fase 2.4 — Protección de endpoints internos de cron y dead_letter sobre servidor standalone", () => {
  test("GET /api/internal/cron/notifications responde 405 y POST exige CRON_SECRET + fail-closed 503 si el transporte está deshabilitado", async ({
    request,
  }) => {
    const getRes = await request.get("/api/internal/cron/notifications");
    expect(getRes.status()).toBe(405);
    expect(getRes.headers()["allow"]).toBe("POST");
    expect(getRes.headers()["cache-control"]).toContain("no-store");

    const noAuthRes = await request.post("/api/internal/cron/notifications");
    expect(noAuthRes.status()).toBe(401);
    expect(noAuthRes.headers()["cache-control"]).toContain("no-store");

    const badAuthRes = await request.post("/api/internal/cron/notifications", {
      headers: {
        Authorization: "Bearer incorrect-cron-secret-value-1234567890",
      },
    });
    expect(badAuthRes.status()).toBe(401);
    expect(badAuthRes.headers()["cache-control"]).toContain("no-store");

    const configuredCronSecret = process.env.CRON_SECRET;
    if (configuredCronSecret) {
      const validAuthDisabledRes = await request.post(
        "/api/internal/cron/notifications",
        {
          headers: {
            Authorization: `Bearer ${configuredCronSecret}`,
          },
        },
      );
      expect(validAuthDisabledRes.status()).toBe(503);
      expect(validAuthDisabledRes.headers()["cache-control"]).toContain(
        "no-store",
      );
      expect(await validAuthDisabledRes.json()).toMatchObject({
        ok: false,
        code: "EMAIL_TRANSPORT_DISABLED",
      });
    }
  });

  test("GET /api/admin/notifications/dead-letter bloquea acceso anónimo con 401 y no-store", async ({
    request,
  }) => {
    const res = await request.get("/api/admin/notifications/dead-letter");
    expect(res.status()).toBe(401);
    expect(res.headers()["cache-control"]).toContain("no-store");
    expect(await res.json()).toMatchObject({ code: "UNAUTHENTICATED" });
  });
});
