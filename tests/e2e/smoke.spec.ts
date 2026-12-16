import { expect, test } from "@playwright/test";

test.describe("Smoke E2E sobre servidor standalone conectado a PostgreSQL real", () => {
  test("renderiza / sin errores de consola ni CSP y carga assets estáticos", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedAssets: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("response", (res) => {
      if (res.url().includes("/_next/static/") && res.status() >= 400) {
        failedAssets.push(`${res.status()} ${res.url()}`);
      }
    });

    const response = await page.goto("/", { waitUntil: "networkidle" });
    expect(response).not.toBeNull();
    expect(response?.status()).toBe(200);

    const headers = response!.headers();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["x-powered-by"]).toBeUndefined();

    const csp = headers["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("'unsafe-eval'");

    await expect(page.locator("html")).toHaveAttribute("lang", "es-AR");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Turnos Bahía",
    );

    expect(failedAssets).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("GET /api/health con PostgreSQL disponible exige HTTP 200 y status ok (MEDIUM-02)", async ({
    request,
  }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-store");

    const text = await response.text();
    const body = JSON.parse(text) as {
      status: string;
      checks: { database: string };
      timestamp: string;
    };

    expect(body.status).toBe("ok");
    expect(body.checks.database).toBe("ok");
    expect(typeof body.timestamp).toBe("string");
    expect(text).not.toContain("postgresql://");
    expect(text).not.toContain("stack");
  });
});
