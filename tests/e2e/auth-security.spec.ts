import crypto from "node:crypto";
import { expect, test, type Browser } from "@playwright/test";
import { waitForAuthEmailLink } from "./mailpit-helper";

async function registerAndConfirmUser(
  browser: Browser,
  baseURL: string,
  params: { fullName: string; email: string; password: string },
) {
  const ctx = await browser.newContext({ baseURL });
  const page = await ctx.newPage();

  await page.goto("/registro", { waitUntil: "networkidle" });
  const ts = Date.now();
  await page.getByLabel("Nombre y apellido").fill(params.fullName);
  await page.getByLabel("Correo electrónico").fill(params.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(params.password);
  await page.getByLabel("Confirmar contraseña", { exact: true }).fill(params.password);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page.getByRole("status")).toContainText("enlace de confirmación");

  const confirmLink = await waitForAuthEmailLink({
    recipientEmail: params.email,
    afterTimestampMs: ts,
  });
  await page.goto(confirmLink, { waitUntil: "networkidle" });
  await expect(page).toHaveURL(/\/cuenta/);

  return { ctx, page };
}

test.describe("Fase 2.1 — Seguridad avanzada: recuperación (HIGH-02), PKCE cross-device (MEDIUM-02) y aislamiento multi-navegador (HIGH-03)", () => {
  test("recuperación de contraseña: enlace manipulado, PKCE cross-device, enlace reutilizado y revocación de sesión anterior (HIGH-02, MEDIUM-02)", async ({
    browser,
    baseURL,
  }) => {
    const uid = crypto.randomBytes(6).toString("hex");
    const email = `e2e-rec-${uid}@turnosbahia.test`;
    const oldPassword = `ClaveInicial9!${uid}`;
    const newPassword = `ClaveRecuperada9!${uid}`;

    // 1. Usuario inicia sesión en Navegador A (sesión previa activa)
    const { ctx: ctxA, page: pageA } = await registerAndConfirmUser(
      browser,
      baseURL!,
      { fullName: "Martín Recuperación", email, password: oldPassword },
    );

    const ctxB = await browser.newContext({ baseURL: baseURL! });
    const pageB = await ctxB.newPage();
    const ctxC = await browser.newContext({ baseURL: baseURL! });
    const pageC = await ctxC.newPage();

    try {
      // 2. Enlace manipulado debe rechazarse limpiamente
      await pageB.goto(
        "/api/auth/callback?flow=recovery&code=codigo-manipulado-invalido",
        { waitUntil: "networkidle" },
      );
      expect(pageB.url()).toContain("/recuperar?error=");
      await expect(pageB.locator("main").getByRole("alert")).toBeVisible();

      // 2a. MEDIUM-06: usuario previamente autenticado (ctxA) abre enlaces de callback inválidos ->
      //     se rechaza el enlace pero su sesión legítima preexistente en /cuenta permanece intacta
      await pageA.goto("/api/auth/callback?code=codigo-invalido-medium06", {
        waitUntil: "networkidle",
      });
      await pageA.goto(
        "/api/auth/callback?token_hash=invalido-medium06&type=recovery",
        { waitUntil: "networkidle" },
      );
      await pageA.goto("/cuenta", { waitUntil: "networkidle" });
      await expect(pageA).toHaveURL(/\/cuenta/);
      await expect(pageA.getByText(email)).toBeVisible();

      // 2b. Cookie de prueba de recuperación manipulada/vencida NO habilita /recuperar/nueva-clave en sesión normal (HIGH-02)
      await ctxA.addCookies([
        {
          name: "tb_recovery_proof",
          value: "00000000-0000-0000-0000-000000000000.1000000000.firmafalsa",
          url: baseURL!,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      await pageA.goto("/recuperar/nueva-clave", { waitUntil: "networkidle" });
      await expect(pageA.locator("main").getByRole("alert")).toContainText(
        "No encontramos una verificación de recuperación vigente",
      );
      await expect(
        pageA.getByRole("button", { name: "Guardar nueva contraseña" }),
      ).toHaveCount(0);

      // 2c. Enlace de confirmación de registro manipulado con flow=recovery debe rechazarse (HIGH-02)
      const tamperEmail = `e2e-tamper-${uid}@turnosbahia.test`;
      await pageB.goto("/registro", { waitUntil: "networkidle" });
      const tsTamper = Date.now();
      await pageB.getByLabel("Nombre y apellido").fill("Usuario Manipulado");
      await pageB.getByLabel("Correo electrónico").fill(tamperEmail);
      await pageB
        .getByLabel("Contraseña", { exact: true })
        .fill(oldPassword);
      await pageB.getByLabel("Confirmar contraseña", { exact: true }).fill(oldPassword);
      await pageB.getByRole("button", { name: "Crear cuenta" }).click();
      await expect(pageB.getByRole("status")).toContainText(
        "enlace de confirmación",
      );
      const signupLink = await waitForAuthEmailLink({
        recipientEmail: tamperEmail,
        afterTimestampMs: tsTamper,
      });
      // Reemplazar flow=signup por flow=recovery en redirect_to del enlace emitido por GoTrue
      const tamperedSignupLink = signupLink
        .replace("flow%3Dsignup", "flow%3Drecovery")
        .replace("flow=signup", "flow=recovery");
      await pageB.goto(tamperedSignupLink, { waitUntil: "networkidle" });
      expect(pageB.url()).toContain("/recuperar?error=invalid_or_expired_link");
      await expect(pageB.locator("main").getByRole("alert")).toBeVisible();
      await pageB.goto("/cuenta", { waitUntil: "networkidle" });
      expect(pageB.url()).toContain("/login");

      // 3. Fallo PKCE entre navegadores (MEDIUM-02): solicitar en B y abrir enlace en C (sin code_verifier)
      await pageB.goto("/recuperar", { waitUntil: "networkidle" });
      const tsCross = Date.now();
      await pageB.getByLabel("Correo electrónico").fill(email);
      await pageB
        .getByRole("button", { name: "Enviar enlace de recuperación" })
        .click();
      await expect(pageB.getByRole("status")).toContainText(
        "enlace para restablecer",
      );

      const crossDeviceLink = await waitForAuthEmailLink({
        recipientEmail: email,
        afterTimestampMs: tsCross,
      });
      await pageC.goto(crossDeviceLink, { waitUntil: "networkidle" });
      expect(pageC.url()).toContain("/recuperar?error=pkce_cross_device");
      await expect(pageC.locator("main").getByRole("alert")).toContainText(
        "otro navegador o dispositivo",
      );

      // Esperar >1s para cumplir max_frequency de GoTrue local
      await new Promise((r) => setTimeout(r, 1200));

      // 4. Flujo de recuperación válido en el mismo navegador (Contexto B)
      await pageB.goto("/recuperar", { waitUntil: "networkidle" });
      const tsValid = Date.now();
      await pageB.getByLabel("Correo electrónico").fill(email);
      await pageB
        .getByRole("button", { name: "Enviar enlace de recuperación" })
        .click();
      await expect(pageB.getByRole("status")).toContainText(
        "enlace para restablecer",
      );

      const validRecoveryLink = await waitForAuthEmailLink({
        recipientEmail: email,
        afterTimestampMs: tsValid,
      });
      await pageB.goto(validRecoveryLink, { waitUntil: "networkidle" });
      expect(pageB.url()).toContain("/recuperar/nueva-clave");

      // HIGH-01: capturar cookies de recuperación (incluyendo tb_recovery_proof) ANTES de consumir
      const recoveryCookiesBeforeConsume = await ctxB.cookies();
      const capturedRecoveryProof = recoveryCookiesBeforeConsume.find(
        (c) => c.name === "tb_recovery_proof",
      );
      expect(capturedRecoveryProof).toBeTruthy();
      expect(capturedRecoveryProof?.httpOnly).toBe(true);

      await pageB
        .getByLabel("Nueva contraseña", { exact: true })
        .fill(newPassword);
      await pageB.getByLabel("Confirmar nueva contraseña", { exact: true }).fill(newPassword);
      await pageB
        .getByRole("button", { name: "Guardar nueva contraseña" })
        .click();

      await pageB.waitForURL("**/login?status=password_recovered");
      await expect(pageB.getByRole("status")).toContainText(
        "Actualizamos tu contraseña",
      );

      // HIGH-01: reinyectar cookies capturadas antes del consumo NO rehabilita /recuperar/nueva-clave
      await ctxB.addCookies(
        recoveryCookiesBeforeConsume.map((c) => ({
          name: c.name,
          value: c.value,
          url: baseURL!,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite,
        })),
      );
      await pageB.goto("/recuperar/nueva-clave", { waitUntil: "networkidle" });
      await expect(pageB.locator("main").getByRole("alert")).toContainText(
        "No encontramos una verificación de recuperación vigente",
      );
      await expect(
        pageB.getByRole("button", { name: "Guardar nueva contraseña" }),
      ).toHaveCount(0);
      await ctxB.clearCookies();

      // 5. Reutilizar el enlace de recuperación ya consumido debe rechazarse (HIGH-02)
      await pageB.goto(validRecoveryLink, { waitUntil: "networkidle" });
      expect(pageB.url()).toContain("/recuperar?error=");
      await expect(pageB.locator("main").getByRole("alert")).toBeVisible();

      // 6. Sesión anterior en Navegador A debe quedar revocada inmediatamente (HIGH-02)
      await pageA.goto("/cuenta", { waitUntil: "networkidle" });
      expect(pageA.url()).toContain("/login");

      // 7. Contraseña vieja rechazada y nueva contraseña aceptada
      await pageB.goto("/login", { waitUntil: "networkidle" });
      await pageB.getByLabel("Correo electrónico", { exact: true }).fill(email);
      await pageB.getByLabel("Contraseña", { exact: true }).fill(oldPassword);
      await pageB.getByRole("button", { name: "Iniciar sesión" }).click();
      await expect(pageB.locator("main").getByRole("alert")).toBeVisible();

      await pageB.getByLabel("Contraseña", { exact: true }).fill(newPassword);
      await pageB.getByRole("button", { name: "Iniciar sesión" }).click();
      await pageB.waitForURL("**/cuenta");
      await expect(pageB.getByLabel("Nombre y apellido")).toHaveValue(
        "Martín Recuperación",
      );
    } finally {
      await ctxA.close();
      await ctxB.close();
      await ctxC.close();
    }
  });

  test("aislamiento entre sesiones de dos navegadores (HIGH-03) y cambio voluntario revocando sesiones previas (HIGH-02)", async ({
    browser,
    baseURL,
  }) => {
    const uid = crypto.randomBytes(6).toString("hex");
    const email1 = `e2e-iso1-${uid}@turnosbahia.test`;
    const pass1 = `ClaveUno9!${uid}`;
    const newPass1 = `ClaveUnoNueva9!${uid}`;
    const email2 = `e2e-iso2-${uid}@turnosbahia.test`;
    const pass2 = `ClaveDos9!${uid}`;

    const { ctx: ctx1, page: page1 } = await registerAndConfirmUser(
      browser,
      baseURL!,
      { fullName: "Usuario Uno", email: email1, password: pass1 },
    );
    const { ctx: ctx2, page: page2 } = await registerAndConfirmUser(
      browser,
      baseURL!,
      { fullName: "Usuario Dos", email: email2, password: pass2 },
    );
    const ctx1Other = await browser.newContext({ baseURL: baseURL! });
    const page1Other = await ctx1Other.newPage();

    try {
      // Abrir segunda sesión simultánea de Usuario Uno en otro navegador
      await page1Other.goto("/login", { waitUntil: "networkidle" });
      await page1Other.getByLabel("Correo electrónico", { exact: true }).fill(email1);
      await page1Other.getByLabel("Contraseña", { exact: true }).fill(pass1);
      await page1Other.getByRole("button", { name: "Iniciar sesión" }).click();
      await page1Other.waitForURL("**/cuenta");

      // Solicitudes simultáneas a /cuenta desde dos usuarios distintos
      const [res1, res2] = await Promise.all([
        page1.goto("/cuenta", { waitUntil: "networkidle" }),
        page2.goto("/cuenta", { waitUntil: "networkidle" }),
      ]);

      for (const res of [res1, res2]) {
        expect(res).not.toBeNull();
        expect(res!.headers()["cache-control"] ?? "").toContain("private");
        expect(res!.headers()["cache-control"] ?? "").toContain("no-store");
        expect(res!.headers()["cdn-cache-control"] ?? "").toBe("no-store");
        expect(res!.headers()["pragma"] ?? "").toBe("no-cache");
        expect(res!.headers()["expires"] ?? "").toBe("0");
      }

      await expect(page1.getByText(email1)).toBeVisible();
      await expect(page1.getByLabel("Nombre y apellido")).toHaveValue(
        "Usuario Uno",
      );
      await expect(page1.getByText(email2)).toHaveCount(0);

      await expect(page2.getByText(email2)).toBeVisible();
      await expect(page2.getByLabel("Nombre y apellido")).toHaveValue(
        "Usuario Dos",
      );
      await expect(page2.getByText(email1)).toHaveCount(0);

      // Cambio voluntario de contraseña en ctx1 -> mantiene ctx1 y revoca ctx1Other
      await page1.getByLabel("Contraseña actual", { exact: true }).fill(pass1);
      await page1
        .getByLabel("Nueva contraseña", { exact: true })
        .fill(newPass1);
      await page1.getByLabel("Confirmar nueva contraseña", { exact: true }).fill(newPass1);
      await page1.getByRole("button", { name: "Cambiar contraseña" }).click();
      await expect(page1.getByRole("status")).toContainText(
        "Contraseña actualizada",
      );

      // ctx1 sigue autenticado; ctx1Other quedó revocado; ctx2 (Usuario Dos) intacto
      await page1.reload({ waitUntil: "networkidle" });
      await expect(page1).toHaveURL(/\/cuenta/);

      await page1Other.goto("/cuenta", { waitUntil: "networkidle" });
      expect(page1Other.url()).toContain("/login");

      await page2.reload({ waitUntil: "networkidle" });
      await expect(page2).toHaveURL(/\/cuenta/);
      await expect(page2.getByText(email2)).toBeVisible();

      // MEDIUM-03: expirar access_token conservando refresh_token real y disparar 2 cargas concurrentes en /cuenta
      const existingCookies = await ctx2.cookies();
      const sbAuthCookies = existingCookies
        .filter(
          (c) =>
            c.name.includes("-auth-token") && !c.name.includes("code-verifier"),
        )
        .sort((a, b) => a.name.localeCompare(b.name));
      expect(sbAuthCookies.length).toBeGreaterThan(0);

      const baseCookieName = sbAuthCookies[0]!.name.replace(/\.\d+$/, "");
      const joinedValue = sbAuthCookies.map((c) => c.value).join("");
      const decodedJson = joinedValue.startsWith("base64-")
        ? Buffer.from(joinedValue.slice("base64-".length), "base64url").toString(
            "utf8",
          )
        : joinedValue;
      const sessionObj = JSON.parse(decodedJson) as {
        access_token: string;
        refresh_token: string;
        expires_at?: number;
      };
      const jwtParts = sessionObj.access_token.split(".");
      const jwtPayload = JSON.parse(
        Buffer.from(jwtParts[1]!, "base64url").toString("utf8"),
      ) as Record<string, unknown>;
      jwtPayload.exp = Math.floor(Date.now() / 1000) - 300;
      const expiredAccessToken = `${jwtParts[0]}.${Buffer.from(
        JSON.stringify(jwtPayload),
        "utf8",
      ).toString("base64url")}.${jwtParts[2]}`;

      const expiredCookieValue = `base64-${Buffer.from(
        JSON.stringify({
          ...sessionObj,
          access_token: expiredAccessToken,
          expires_at: Math.floor(Date.now() / 1000) - 300,
        }),
        "utf8",
      ).toString("base64url")}`;

      await ctx2.clearCookies();
      await ctx2.addCookies([
        {
          name: baseCookieName,
          value: expiredCookieValue,
          url: baseURL!,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);

      const page2SecondTab = await ctx2.newPage();
      const [refreshResA, refreshResB] = await Promise.all([
        page2.goto("/cuenta", { waitUntil: "networkidle" }),
        page2SecondTab.goto("/cuenta", { waitUntil: "networkidle" }),
      ]);
      for (const r of [refreshResA, refreshResB]) {
        expect(r).not.toBeNull();
        expect(r!.status()).toBe(200);
        expect(r!.headers()["cache-control"] ?? "").toContain("no-store");
        expect(r!.headers()["cdn-cache-control"] ?? "").toBe("no-store");
      }
      await expect(page2).toHaveURL(/\/cuenta/);
      await expect(page2SecondTab).toHaveURL(/\/cuenta/);
      await expect(page2.getByText(email2)).toBeVisible();

      // Verificar que las cookies HttpOnly del navegador quedaron efectivamente renovadas
      const refreshedCookies = (await ctx2.cookies())
        .filter(
          (c) =>
            c.name.includes("-auth-token") && !c.name.includes("code-verifier"),
        )
        .sort((a, b) => a.name.localeCompare(b.name));
      expect(refreshedCookies.length).toBeGreaterThan(0);
      for (const c of refreshedCookies) {
        expect(c.httpOnly).toBe(true);
        expect(c.sameSite).toBe("Lax");
      }
      const refreshedJoined = refreshedCookies.map((c) => c.value).join("");
      expect(refreshedJoined).not.toBe(expiredCookieValue);
    } finally {
      await ctx1.close();
      await ctx1Other.close();
      await ctx2.close();
    }
  });
});
