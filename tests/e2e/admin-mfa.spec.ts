import { exerciseCatalog } from "./catalog-flow";
import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  createAdminDbIdentityVerifier,
  promoteUserToPlatformAdmin,
} from "@/db/promote-admin";
import { generateTotpCode } from "../helpers/totp";
import { waitForAuthEmailLink } from "./mailpit-helper";

function requireE2ePromotionEnv(): {
  migrationUrl: string;
  adminDbUrl: string;
} {
  const migrationUrl = process.env.DATABASE_MIGRATION_URL;
  const adminDbUrl = process.env.SUPABASE_ADMIN_DB_URL;
  if (!migrationUrl || !adminDbUrl) {
    throw new Error(
      "Se requieren DATABASE_MIGRATION_URL y SUPABASE_ADMIN_DB_URL en el proceso de prueba Playwright (aisladas del servidor standalone) para promover al usuario sintético E2E.",
    );
  }
  return { migrationUrl, adminDbUrl };
}

async function waitForFreshTotpCode(
  secret: string,
  previouslyUsedCode?: string,
): Promise<string> {
  for (;;) {
    const now = Date.now();
    const secInWindow = Math.floor(now / 1000) % 30;
    const code = generateTotpCode(secret, { timestampMs: now });
    if (secInWindow <= 27 && (!previouslyUsedCode || code !== previouslyUsedCode)) {
      return code;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function generateInvalidTotpCode(secret: string): string {
  const now = Date.now();
  // Excluir ventana vigente y adyacentes (±30 s) para evitar coincidencias accidentales
  const validAdjacentCodes = new Set([
    generateTotpCode(secret, { timestampMs: now - 30_000 }),
    generateTotpCode(secret, { timestampMs: now }),
    generateTotpCode(secret, { timestampMs: now + 30_000 }),
  ]);
  for (const candidate of ["000000", "111111", "222222", "333333"]) {
    if (!validAdjacentCodes.has(candidate)) {
      return candidate;
    }
  }
  return "999999";
}

test.describe("Fase 2.2 — MFA TOTP administrativo obligatorio, RBAC y auditoría AAL2 (desktop + mobile)", () => {
  test("bloquea acceso a /admin y /api/admin/session para anónimos y usuarios comunes sin filtrar controles admin", async ({
    page,
    request,
  }) => {
    // 1. Anónimo -> /admin redirige a /login?next=%2Fadmin con no-store; /api/admin/session -> 401
    const rawAdmin = await request.get("/admin", { maxRedirects: 0 });
    expect(rawAdmin.status()).toBe(307);
    expect(rawAdmin.headers()["location"] ?? "").toContain(
      "/login?next=%2Fadmin",
    );
    expect(rawAdmin.headers()["cache-control"] ?? "").toContain("no-store");

    const anonApi = await request.get("/api/admin/session");
    expect(anonApi.status()).toBe(401);
    expect(anonApi.headers()["cache-control"] ?? "").toContain("no-store");

    // 2. Registrar y confirmar un usuario sintético común (rol 'user')
    const uid = crypto.randomBytes(6).toString("hex");
    const email = `e2e-regular-${uid}@turnosbahia.test`;
    const password = `UsuarioSeg9!${uid}`;

    await page.goto("/registro", { waitUntil: "networkidle" });
    const beforeMs = Date.now();
    await page.getByLabel("Nombre y apellido").fill("Cliente Común");
    await page.getByLabel("Correo electrónico").fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(password);
    await page.getByLabel("Confirmar contraseña", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(page.getByRole("status").filter({hasText:"enlace de confirmación"})).toContainText("enlace de confirmación");

    const confirmLink = await waitForAuthEmailLink({
      recipientEmail: email,
      afterTimestampMs: beforeMs,
    });
    await page.goto(confirmLink, { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/cuenta/);

    // En /cuenta NO debe verse el botón al panel admin para usuarios comunes
    await expect(page.getByRole("link", { name: "Ir al panel admin" })).toHaveCount(0);

    // Intentar entrar a /admin, /mfa/enrolar y /mfa/verificar -> redirige limpio a /cuenta
    await page.goto("/admin", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/cuenta/);
    await page.goto("/mfa/enrolar", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/cuenta/);
    await page.goto("/mfa/verificar", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/cuenta/);

    // GET /api/admin/session como usuario común -> 403 FORBIDDEN_ROLE + no-store
    const userApi = await page.request.get("/api/admin/session");
    expect(userApi.status()).toBe(403);
    expect(userApi.headers()["cache-control"] ?? "").toContain("no-store");
    expect((await userApi.json()).code).toBe("FORBIDDEN_ROLE");

    await test.step("2.5 · alta de un titular y protección de enlaces reservados", async () => {
      await page.goto("/admin/establecimientos");
      await expect(page).toHaveURL(/\/cuenta/);
      await page.getByRole("link", { name: "Mis establecimientos" }).click();
      await page.getByRole("link", { name: "Sumá tu negocio" }).click();
      await page.getByLabel("Nombre comercial").fill(`Estudio ${uid}`);
      await page.getByRole("combobox", { name: "Categoría" }).selectOption({ label: "Barberías" });
      const slug = page.getByLabel(/Enlace del establecimiento/);
      await slug.fill("admin");
      await page.getByRole("button", { name: "Enviar a revisión" }).click();
      await expect(page.locator("form").getByRole("alert")).toContainText("reservado");
      await expect(slug).toBeFocused();
      await slug.fill(`estudio-${uid}`);
      await page.getByRole("button", { name: "Cambiar tema claro u oscuro" }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.getByRole("button", { name: "Enviar a revisión" }).click();
      await expect(page).toHaveURL(/\/cuenta\/establecimientos$/);
      const created = page.getByRole("article").filter({ hasText: uid });
      await expect(created).toContainText("En revisión");
      await expect(created).toContainText("Plan Free");
    });
  });

  test("flujo completo de platform_admin sintético: AAL1 bloqueado -> abandono QR + descarte explícito AAL1 -> enrolamiento TOTP -> AAL2 + respaldo -> reingreso TOTP -> recuperación por correo con desafío TOTP preservando MFA", async ({
    page, browser, baseURL,
  }) => {
    test.setTimeout(120_000);

    const { migrationUrl, adminDbUrl } = requireE2ePromotionEnv();
    const uid = crypto.randomBytes(6).toString("hex");
    const email = `e2e-admin-${uid}@turnosbahia.test`;
    const password = `AdminSeg9!${uid}`;

    // 1. Registrar y confirmar usuario sintético
    await page.goto("/registro", { waitUntil: "networkidle" });
    const beforeMs = Date.now();
    await page.getByLabel("Nombre y apellido").fill("Admin Sintético");
    await page.getByLabel("Correo electrónico").fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(password);
    await page.getByLabel("Confirmar contraseña", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(page.getByRole("status").filter({hasText:"enlace de confirmación"})).toContainText("enlace de confirmación");

    const confirmLink = await waitForAuthEmailLink({
      recipientEmail: email,
      afterTimestampMs: beforeMs,
    });
    await page.goto(confirmLink, { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/cuenta/);

    // Obtener UUID del usuario sintético desde Supabase Auth local usando su email confirmado
    const postgres = (await import("postgres")).default;
    const adminLookupSql = postgres(adminDbUrl, { prepare: false, max: 1 });
    let syntheticUserId: string;
    try {
      const [row] = await adminLookupSql<{ id: string }[]>`
        SELECT id FROM auth.users WHERE lower(email) = lower(${email}) LIMIT 1
      `;
      if (!row?.id) {
        throw new Error(`Usuario sintético ${email} no encontrado en auth.users`);
      }
      syntheticUserId = row.id;
    } finally {
      await adminLookupSql.end({ timeout: 5 });
    }

    // 2. Promover por UUID verificado mediante el procedimiento aislado (HIGH-01)
    const promoted = await promoteUserToPlatformAdmin({
      userId: syntheticUserId,
      migrationDbUrl: migrationUrl,
      verifyIdentity: createAdminDbIdentityVerifier(adminDbUrl),
    });
    expect(promoted.changed).toBe(true);
    expect(promoted.currentRole).toBe("platform_admin");

    // 3. Como platform_admin en AAL1 sin MFA: /api/admin/session -> 403 MFA_ENROLLMENT_REQUIRED
    const aal1UnenrolledApi = await page.request.get("/api/admin/session");
    expect(aal1UnenrolledApi.status()).toBe(403);
    expect((await aal1UnenrolledApi.json()).code).toBe("MFA_ENROLLMENT_REQUIRED");

    // Ir a /admin -> redirige sin bucle a /mfa/enrolar?next=%2Fadmin
    await page.goto("/admin", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/mfa\/enrolar/);

    // Verificar ausencia de overflow horizontal en desktop y mobile
    const enrollOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(enrollOverflow).toBe(false);

    // HIGH-02: contraseña incorrecta NO genera QR
    await page.getByLabel("Contraseña actual", { exact: true }).fill("ClaveErronea999!");
    await page.getByRole("button", { name: "Generar código QR" }).click();
    await expect(page.getByText("La contraseña actual no es correcta.").first()).toBeVisible();

    // HIGH-01: generar QR inicial y simular abandono (recargar /mfa/enrolar sin confirmar)
    await page.getByLabel("Nombre del dispositivo (opcional)", { exact: true }).fill("QR Abandonado");
    await page.getByLabel("Contraseña actual", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Generar código QR" }).click();
    await expect(page.getByTestId("mfa-manual-secret")).toBeVisible();

    // Recargar página: debe detectar el factor pendiente y NO borrarlo automáticamente
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByTestId("mfa-pending-factor-notice")).toBeVisible();
    await expect(page.getByTestId("mfa-pending-factor-notice")).toContainText(
      "QR Abandonado",
    );

    // Intentar generar nuevo QR SIN marcar descarte explícito -> bloqueado
    await page.getByLabel("Nombre del dispositivo (opcional)", { exact: true }).fill("Celular Principal");
    await page.getByLabel("Contraseña actual", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Generar código QR" }).click();
    await expect(page.getByRole("alert").first()).toContainText("pendiente");

    // Marcar descarte explícito del QR abandonado + confirmar contraseña -> reemplazo seguro vía AAL1
    await page
      .getByLabel(
        "Confirmar descarte del enrolamiento pendiente abandonado y generar un nuevo código QR",
        { exact: true },
      )
      .check();
    await page.getByLabel("Nombre del dispositivo (opcional)", { exact: true }).fill("Celular Principal");
    await page.getByLabel("Contraseña actual", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Generar código QR" }).click();

    const secretEl = page.getByTestId("mfa-manual-secret");
    await expect(secretEl).toBeVisible();
    const secret1 = (await secretEl.textContent())?.trim() ?? "";
    expect(secret1.length).toBeGreaterThanOrEqual(16);

    // ADR-017: confirmar que el formulario de verificación incluye operationId UUID generado en servidor
    const initialOperationId = await page
      .locator('input[name="operationId"]')
      .first()
      .inputValue();
    expect(initialOperationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const qrImg = page.getByAltText(
      "Código QR para vincular tu aplicación autenticadora de dos pasos",
    );
    await expect(qrImg).toBeVisible();
    expect(await qrImg.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);

    // Verificar que ningún secreto TOTP ni token se almacena en localStorage/sessionStorage/document.cookie
    const storageCheck = await page.evaluate((sec) => {
      const allLocal = JSON.stringify(localStorage);
      const allSession = JSON.stringify(sessionStorage);
      return {
        inLocal: allLocal.includes(sec),
        inSession: allSession.includes(sec),
        inCookie: document.cookie.includes(sec),
      };
    }, secret1);
    expect(storageCheck).toEqual({
      inLocal: false,
      inSession: false,
      inCookie: false,
    });

    // 4. Ingresar código TOTP real -> activar factor y aterrizar en /admin (AAL2)
    const code1 = await waitForFreshTotpCode(secret1);
    await page.getByLabel("Código de 6 dígitos", { exact: true }).fill(code1);
    await page
      .getByRole("button", { name: "Activar segundo factor e ingresar" })
      .click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByTestId("admin-aal-badge")).toHaveText("AAL2");
    await expect(page.getByTestId("admin-verified-factors")).toContainText(
      "Celular Principal",
    );
    await expect(page.getByTestId("admin-audit-table")).toContainText(
      "mfa.enroll_initial.verified",
    );

    // Verificar responsive sin overflow en /admin
    const adminOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(adminOverflow).toBe(false);

    await test.step("2.5 · gestión de categorías con segundo factor verificado", async () => {
      await page.getByRole("link", { name: "Gestionar establecimientos" }).click();
      await expect(page.getByRole("heading", { name: "Establecimientos", exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Categorías" }).click();
      const create = page.locator("section").filter({ hasText: "Nueva categoría" });
      await create.getByLabel("Nombre").fill(`Rubro ${uid}`);
      await create.getByLabel("Enlace corto").fill(`rubro-${uid}`);
      await create.getByRole("button", { name: "Crear categoría" }).click();
      const category = page.locator("details").filter({ hasText: uid });
      await expect(category.locator("summary")).toContainText("Activa");
      await category.locator("summary").click();
      await category.getByLabel("Estado").selectOption("false");
      await category.getByRole("button", {name:"Guardar cambios"}).click();
      await expect(category.locator("summary")).toContainText("Inactiva");
      await page.goto("/admin", { waitUntil: "networkidle" });
    });

    // HIGH-03: no existe botón de eliminar factor en la UI
    await expect(
      page.getByRole("button", { name: /eliminar|borrar|desvincular/i }),
    ).toHaveCount(0);

    // GET /api/admin/session en AAL2 -> 200 OK + no-store
    const aal2Api = await page.request.get("/api/admin/session");
    expect(aal2Api.status()).toBe(200);
    expect(aal2Api.headers()["cache-control"] ?? "").toContain("no-store");
    const aal2Body = await aal2Api.json();
    expect(aal2Body.ok).toBe(true);
    expect(aal2Body.actor.aal).toBe("aal2");
    expect(aal2Body.actor.verifiedTotpFactorCount).toBe(1);

    // 5. Registrar segundo factor TOTP de respaldo desde /admin (HIGH-03)
    await page.getByLabel("Nombre del dispositivo de respaldo", { exact: true }).fill("Llave Respaldo");
    await page.getByLabel("Confirmá tu contraseña actual", { exact: true }).fill(password);
    await page
      .getByRole("button", { name: "Registrar autenticador de respaldo" })
      .click();

    const backupSecretEl = page.getByTestId("mfa-manual-secret");
    await expect(backupSecretEl).toBeVisible();
    const secret2 = (await backupSecretEl.textContent())?.trim() ?? "";
    expect(secret2.length).toBeGreaterThanOrEqual(16);
    expect(secret2).not.toBe(secret1);

    const backupOperationId = await page
      .locator('input[name="operationId"]')
      .first()
      .inputValue();
    expect(backupOperationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(backupOperationId).not.toBe(initialOperationId);

    const code2 = await waitForFreshTotpCode(secret2);
    await page
      .getByLabel("Código de 6 dígitos del dispositivo de respaldo", { exact: true })
      .fill(code2);
    await page
      .getByRole("button", { name: "Confirmar autenticador de respaldo" })
      .click();
    await expect(page.getByTestId("admin-verified-factors")).toContainText(
      "Llave Respaldo",
    );

    // 6. Cerrar sesión y volver a ingresar (sesión fresca AAL1 con MFA ya enrolado)
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("Correo electrónico", { exact: true }).fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Iniciar sesión" }).click();
    await expect(page).toHaveURL(/\/cuenta/);

    // En AAL1 con factor activo: /api/admin/session -> 403 MFA_AAL2_REQUIRED
    const aal1EnrolledApi = await page.request.get("/api/admin/session");
    expect(aal1EnrolledApi.status()).toBe(403);
    expect((await aal1EnrolledApi.json()).code).toBe("MFA_AAL2_REQUIRED");

    // HIGH-02: intentar visitar /mfa/enrolar desde AAL1 NO permite reiniciar MFA -> redirige a /mfa/verificar
    await page.goto("/mfa/enrolar", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/mfa\/verificar/);

    const challengeForm = page.getByTestId("mfa-challenge-form");
    const principalRadio = challengeForm.getByLabel("Celular Principal", {
      exact: true,
    });
    const codeInput = challengeForm.getByLabel(
      "Código de verificación (6 dígitos)",
      { exact: true },
    );
    const submitButton = challengeForm.getByRole("button", {
      name: "Verificar y acceder al panel",
    });

    // Seleccionar explícitamente el autenticador principal en el selector multi-factor
    await principalRadio.check();

    // MEDIUM-05: código inválido garantizado distinto al TOTP vigente (±1 ventana)
    const invalidCode = generateInvalidTotpCode(secret1);
    await codeInput.fill(invalidCode);
    await submitButton.click();

    // Esperar el mensaje específico de rechazo dentro del formulario (evitando <next-route-announcer>)
    // y confirmar que la acción anterior concluyó antes de ingresar el siguiente código
    await expect(
      challengeForm
        .getByRole("alert")
        .filter({ hasText: "Código incorrecto o vencido. Intentá nuevamente." }),
    ).toBeVisible();
    await expect(challengeForm).toHaveAttribute("aria-busy", "false");
    await expect(submitButton).toBeEnabled();
    await expect(codeInput).toBeEditable();
    await expect(principalRadio).toBeEnabled();

    // Código válido del autenticador principal eleva a AAL2 y entra a /admin
    await principalRadio.check();
    const freshCode1 = await waitForFreshTotpCode(secret1, code1);
    await codeInput.fill(freshCode1);
    await submitButton.click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByTestId("admin-aal-badge")).toHaveText("AAL2");

    const finalApi = await page.request.get("/api/admin/session");
    expect(finalApi.status()).toBe(200);
    expect((await finalApi.json()).actor.verifiedTotpFactorCount).toBe(2);

    await test.step("2.5 y 3 · moderar, asignar plan, configurar agenda y conservar profesional", async () => {
      const owner = await browser.newPage({ baseURL, viewport:page.viewportSize() });
      try { await exerciseCatalog(page,owner,uid); }
      finally { await owner.close(); }
    });

    await test.step("Métricas de la plataforma con MFA",async()=>{
      await page.getByRole("link",{name:"Ver métricas"}).click();
      await expect(page.getByRole("heading",{name:"Distribución de planes"})).toBeVisible();
      await page.getByRole("link",{name:"7 días",exact:true}).click();
      await expect(page).toHaveURL(/metricas\?dias=7$/);
      await page.getByText("Ver datos por día",{exact:true}).click();
      await expect(page.locator(".mt-scroll tbody tr")).toHaveCount(7);
      await expect(page.locator(".mt-board")).not.toContainText(email);
      await expect(page.getByRole("heading",{name:"Ingresos por suscripciones"})).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
      await page.getByRole("link",{name:"Administración",exact:true}).click();
      await expect(page).toHaveURL(/\/admin$/);
    });

    // 7. MEDIUM-02: recuperación real de contraseña por correo con MFA activo preservando ADR-015 y MFA
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(page).toHaveURL(/\/login/);

    await page.goto("/recuperar", { waitUntil: "networkidle" });
    const beforeRecMs = Date.now();
    await page.getByLabel("Correo electrónico").fill(email);
    await page
      .getByRole("button", { name: "Enviar enlace de recuperación" })
      .click();
    await expect(page.getByRole("status").filter({hasText:"enlace"})).toContainText("enlace");

    const recLink = await waitForAuthEmailLink({
      recipientEmail: email,
      afterTimestampMs: beforeRecMs,
    });
    await page.goto(recLink, { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/recuperar\/nueva-clave/);

    // Debe exigir desafío TOTP ANTES de mostrar el formulario de nueva contraseña
    await expect(
      page.getByRole("button", { name: "Confirmar código y continuar" }),
    ).toBeVisible();
    await page.getByLabel("Llave Respaldo").check();
    const recCode2 = await waitForFreshTotpCode(secret2, code2);
    await page.getByLabel("Código de verificación (6 dígitos)", { exact: true }).fill(recCode2);
    await page
      .getByRole("button", { name: "Confirmar código y continuar" })
      .click();

    // Tras verificar TOTP (preservando session_id), aparece el formulario de nueva contraseña
    const recoveredPassword = `ClaveAdminRec9!${uid}`;
    await expect(page.getByLabel("Nueva contraseña", { exact: true })).toBeVisible();
    await page.getByLabel("Nueva contraseña", { exact: true }).fill(recoveredPassword);
    await page.getByLabel("Confirmar nueva contraseña", { exact: true }).fill(recoveredPassword);
    await page
      .getByRole("button", { name: "Guardar nueva contraseña" })
      .click();
    await expect(page).toHaveURL(/\/login\?status=password_recovered/);

    // Reingresar con la nueva clave -> arranca en AAL1 y /admin vuelve a exigir TOTP (MFA intacto)
    await page.getByLabel("Correo electrónico", { exact: true }).fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(recoveredPassword);
    await page.getByRole("button", { name: "Iniciar sesión" }).click();
    await expect(page).toHaveURL(/\/cuenta/);

    await page.goto("/admin", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/mfa\/verificar/);
  });
});
