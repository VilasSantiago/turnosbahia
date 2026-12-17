import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import { waitForAuthEmailLink } from "./mailpit-helper";

test.describe("Fase 2.1 — Registro, confirmación, perfil y cookies HttpOnly (desktop + mobile)", () => {
  test("protege /cuenta sin sesión, impide Open Redirect y valida CSRF en logout", async ({
    page,
    request,
    baseURL,
  }) => {
    // Verificar respuesta 307 directa del proxy (HIGH-03: no-store + CDN-Cache-Control + Vary: Cookie)
    const rawRedirect = await request.get("/cuenta", { maxRedirects: 0 });
    expect(rawRedirect.status()).toBe(307);
    expect(rawRedirect.headers()["location"] ?? "").toContain(
      "/login?next=%2Fcuenta",
    );
    expect(rawRedirect.headers()["cache-control"] ?? "").toContain("private");
    expect(rawRedirect.headers()["cache-control"] ?? "").toContain("no-store");
    expect(rawRedirect.headers()["cdn-cache-control"] ?? "").toBe("no-store");
    expect(rawRedirect.headers()["pragma"] ?? "").toBe("no-cache");
    expect(rawRedirect.headers()["expires"] ?? "").toBe("0");
    expect((rawRedirect.headers()["vary"] ?? "").toLowerCase()).toContain(
      "cookie",
    );

    const unauthRes = await page.goto("/cuenta", { waitUntil: "networkidle" });
    expect(unauthRes).not.toBeNull();
    expect(page.url()).toContain("/login");
    expect(page.url()).toContain("next=%2Fcuenta");

    const headers = unauthRes!.headers();
    expect(headers["cache-control"] ?? "").toContain("private");
    expect(headers["cache-control"] ?? "").toContain("no-store");
    expect(headers["cdn-cache-control"] ?? "").toBe("no-store");
    expect(headers["pragma"] ?? "").toBe("no-cache");
    expect(headers["expires"] ?? "").toBe("0");

    // Anti-Open Redirect: ?next externo debe quedar sanitizado a /cuenta
    await page.goto("/login?next=https://evil.example/phish", {
      waitUntil: "networkidle",
    });
    await expect(page.locator('input[name="next"]')).toHaveValue("/cuenta");

    // GET /api/auth/logout debe rechazarse (405)
    const getLogout = await request.get("/api/auth/logout");
    expect(getLogout.status()).toBe(405);

    // POST /api/auth/logout con Origin externo debe rechazarse por CSRF (403)
    const csrfLogout = await request.post("/api/auth/logout", {
      headers: { origin: "https://attacker.example" },
    });
    expect(csrfLogout.status()).toBe(403);

    // POST /api/auth/logout con Origin válido responde 200 + headers no-store + Vary: Cookie
    const validLogout = await request.post("/api/auth/logout", {
      headers: { origin: baseURL! },
    });
    expect(validLogout.status()).toBe(200);
    expect(validLogout.headers()["cache-control"] ?? "").toContain("no-store");
    expect(validLogout.headers()["cdn-cache-control"] ?? "").toBe("no-store");
    expect((validLogout.headers()["vary"] ?? "").toLowerCase()).toContain(
      "cookie",
    );
  });

  test("flujo completo: registro -> bloqueo pre-confirmación -> confirmación Mailpit -> cookies HttpOnly -> edición de perfil -> cierre de sesión", async ({
    page,
    context,
  }) => {
    const uid = crypto.randomBytes(6).toString("hex");
    const email = `e2e-user-${uid}@turnosbahia.test`;
    const password = `ClaveSegura9!${uid}`;
    const initialName = "Lucía Fernández";
    const updatedName = "Lucía F. Bahía";
    const updatedPhone = "+54 291 455-7788";

    // 1. Registro en /registro (verificando también ausencia de overflow horizontal en móvil/desktop)
    await page.goto("/registro", { waitUntil: "networkidle" });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);

    const beforeSignUpMs = Date.now();
    await page.getByLabel("Nombre y apellido").fill(initialName);
    await page.getByLabel("Correo electrónico").fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(password);
    await page.getByLabel("Confirmar contraseña", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Crear cuenta" }).click();

    await expect(page.getByRole("status")).toContainText(
      "enlace de confirmación",
    );

    // 2. Confirmación obligatoria (MEDIUM-02): no puede iniciar sesión antes de confirmar el correo
    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("Correo electrónico", { exact: true }).fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Iniciar sesión" }).click();
    await expect(page.locator("main").getByRole("alert")).toContainText(
      "Correo o contraseña incorrectos",
    );

    // 3. Abrir enlace de confirmación capturado en Mailpit local
    const confirmLink = await waitForAuthEmailLink({
      recipientEmail: email,
      afterTimestampMs: beforeSignUpMs,
    });
    const confirmResponse = await page.goto(confirmLink, {
      waitUntil: "networkidle",
    });
    expect(confirmResponse).not.toBeNull();
    expect(page.url()).toContain("/cuenta");

    // Verificar headers no-cache en respuesta autenticada (HIGH-03)
    const acctHeaders = confirmResponse!.headers();
    expect(acctHeaders["cache-control"] ?? "").toContain("private");
    expect(acctHeaders["cache-control"] ?? "").toContain("no-store");
    expect(acctHeaders["cdn-cache-control"] ?? "").toBe("no-store");
    expect(acctHeaders["pragma"] ?? "").toBe("no-cache");
    expect(acctHeaders["expires"] ?? "").toBe("0");

    // Verificar persistencia de full_name tras confirmación (MEDIUM-03)
    await expect(page.getByLabel("Nombre y apellido")).toHaveValue(initialName);
    await expect(page.getByText(email)).toBeVisible();

    // 4. Verificar cookies HttpOnly + cero tokens en document.cookie / localStorage / sessionStorage
    const browserCookies = await context.cookies();
    const authCookies = browserCookies.filter((c) => c.name.startsWith("sb-"));
    expect(authCookies.length).toBeGreaterThan(0);
    for (const c of authCookies) {
      expect(c.httpOnly).toBe(true);
      expect(c.sameSite).toBe("Lax");
    }

    const clientStorageAudit = await page.evaluate(() => ({
      docCookie: document.cookie,
      localLen: window.localStorage.length,
      sessionLen: window.sessionStorage.length,
    }));
    expect(clientStorageAudit.docCookie).not.toContain("sb-");
    expect(clientStorageAudit.localLen).toBe(0);
    expect(clientStorageAudit.sessionLen).toBe(0);

    // 5. HIGH-02: con sesión común NO se puede usar la pantalla de recuperación de contraseña olvidada
    await page.goto("/recuperar/nueva-clave", { waitUntil: "networkidle" });
    await expect(page.locator("main").getByRole("alert")).toContainText(
      "No encontramos una verificación de recuperación vigente",
    );

    // 6. Edición de datos personales en /cuenta
    await page.goto("/cuenta", { waitUntil: "networkidle" });
    await page.getByLabel("Nombre y apellido").fill(updatedName);
    await page.getByLabel("Teléfono (opcional)").fill(updatedPhone);
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Datos de tu perfil actualizados.",
    );

    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByLabel("Nombre y apellido")).toHaveValue(updatedName);
    await expect(page.getByLabel("Teléfono (opcional)")).toHaveValue(
      updatedPhone,
    );

    // 7. HIGH-02: cambio voluntario rechaza contraseña actual incorrecta
    await page.getByLabel("Contraseña actual", { exact: true }).fill("ClaveIncorrecta999");
    await page.getByLabel("Nueva contraseña", { exact: true }).fill(`NuevaClave9!${uid}`);
    await page.getByLabel("Confirmar nueva contraseña", { exact: true }).fill(`NuevaClave9!${uid}`);
    await page.getByRole("button", { name: "Cambiar contraseña" }).click();
    await expect(
      page.getByText("La contraseña actual no es correcta.").first(),
    ).toBeVisible();

    // 8. Cierre de sesión y bloqueo posterior de /cuenta
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await page.waitForURL("**/login?status=logged_out");
    await expect(page.getByRole("status")).toContainText(
      "Cerraste tu sesión correctamente.",
    );

    await page.goto("/cuenta", { waitUntil: "networkidle" });
    expect(page.url()).toContain("/login");
  });
});
