import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_UNIT_ENV } from "../setup/unit-env";
import { POST } from "@/app/api/internal/cron/plan-reductions/route";
import { registerShop, decide, saveCategory, changePlan, finishReduction } from "@/modules/establishments/actions";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), admin: vi.fn(), env: vi.fn(), create: vi.fn(), limit: vi.fn(),
  apply: vi.fn(), mutation: vi.fn(), dispatch: vi.fn(), headers: vi.fn(),
}));
vi.mock("@/db", () => ({ getRuntimeDb: () => ({}) }));
vi.mock("@/lib/env", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/env")>(), getRuntimeEnv: mocks.env }));
vi.mock("@/lib/rate-limit", () => ({ consumeRateLimit: mocks.limit }));
vi.mock("@/modules/identity/session", () => ({
  requireAuthenticatedActor: mocks.auth, requireAdminActor: mocks.admin,
}));
vi.mock("@/modules/establishments/establishments.repo", () => ({ createEstablishmentWithOwner: mocks.create }));
vi.mock("@/modules/establishments/management.repo", () => ({
  moderate: mocks.mutation, manageCategory: mocks.mutation, setPlan: mocks.mutation,
  applyReduction: mocks.mutation, applyDueReductions: mocks.apply, StaleFormError: class extends Error {},
}));
vi.mock("@/modules/notifications/dispatcher", () => ({ dispatchOutboxNotificationBestEffort: mocks.dispatch }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
afterEach(() => { vi.unstubAllEnvs(); });
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error("redirect " + path); } }));

const owner = { userId: crypto.randomUUID(), fullName: "Ana Díaz", platformRole: "user", emailConfirmedAt: "2026-01-01" };
const env = { ...TEST_UNIT_ENV, EMAIL_TRANSPORT_MODE: "disabled", ADMIN_NOTIFICATION_EMAIL: "admin@example.test" };
function registration() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    name: "Ana Estudio", slug: "ana-estudio", categoryId: "1", initialProfessionalName: "Ana Díaz",
    userId: crypto.randomUUID(), moderationStatus: "approved", planCode: "unlimited",
    recipientEmail: "otro@example.test", city: "Otra ciudad",
  })) form.append(key, value);
  return form;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue(owner);
  mocks.env.mockReturnValue(env);
  mocks.limit.mockResolvedValue({ allowed: true });
  mocks.create.mockResolvedValue({ notificationId: 10n });
});

describe("Fase 2.5 · acciones de servidor", () => {
  it("solo omite el aviso para una solicitud autenticada del piloto sin transporte", async () => {
    const password = "a1".repeat(32);
    vi.stubEnv("PILOT_PASSWORD", password);
    mocks.env.mockReturnValue({...env, APP_URL: "https://piloto.test", ADMIN_NOTIFICATION_EMAIL: undefined});
    mocks.headers.mockResolvedValueOnce(new Headers()).mockResolvedValue(new Headers({
      authorization: "Basic " + Buffer.from("piloto:" + password).toString("base64"),
    }));
    expect((await registerShop({}, registration())).error).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
    await expect(registerShop({}, registration())).rejects.toThrow("redirect /cuenta/establecimientos");
    const data = mocks.create.mock.calls[0]?.[1];
    expect(data.notice).toBeUndefined();
    expect(data.input).not.toHaveProperty("moderationStatus");
    expect(mocks.dispatch).not.toHaveBeenCalled();
    mocks.env.mockReturnValue({...env, APP_URL: "https://piloto.test", EMAIL_TRANSPORT_MODE: "resend", ADMIN_NOTIFICATION_EMAIL: undefined});
    expect((await registerShop({}, registration())).error).toBeTruthy();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("deriva titular, destinatario y localidad del servidor y no envía en modo local deshabilitado", async () => {
    await expect(registerShop({}, registration())).rejects.toThrow("redirect /cuenta/establecimientos");
    const data = mocks.create.mock.calls[0]?.[1];
    expect(data.actor).toBe(owner);
    expect(data.input.city).toBe("Bahía Blanca");
    expect(data.input).not.toHaveProperty("planCode");
    expect(data.input).not.toHaveProperty("moderationStatus");
    expect(data.notice).toMatchObject({ recipientEmail: env.ADMIN_NOTIFICATION_EMAIL, ownerDisplayName: owner.fullName });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("deniega altas administrativas, no confirmadas, sin correo configurado o limitadas", async () => {
    mocks.auth.mockResolvedValueOnce({ ...owner, platformRole: "platform_admin" })
      .mockResolvedValueOnce({ ...owner, emailConfirmedAt: null });
    mocks.env.mockReturnValueOnce({ ...env, ADMIN_NOTIFICATION_EMAIL: undefined })
      .mockReturnValueOnce({ ...env, APP_URL: "https://turnosbahia.test" });
    mocks.limit.mockResolvedValue({ allowed: false });
    for (let i = 0; i < 5; i++) expect((await registerShop({}, registration())).error).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("los slugs reservados no llegan a PostgreSQL y un duplicado no revela el error SQL", async () => {
    const form = registration();
    form.set("slug", "cuenta");
    expect((await registerShop({}, form)).field).toBe("slug");
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.create.mockRejectedValue({ cause: { code: "23505", message: "SQL privado" } });
    expect(await registerShop({}, registration())).toEqual({ field: "slug", error: "Ese enlace ya está en uso. Elegí otro." });
  });

  it("protege cada acción administrativa aun si se llama fuera de su página", async () => {
    mocks.admin.mockRejectedValue(new Error("MFA requerido"));
    for (const action of [decide, saveCategory, changePlan, finishReduction]) {
      await expect(action({}, new FormData())).rejects.toThrow("MFA requerido");
    }
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});

describe("Tarea interna de reducciones", () => {
  function request(token: string) {
    return POST(new Request("http://localhost/api/internal/cron/plan-reductions", {
      method: "POST", headers: { authorization: "Bearer " + token },
    }));
  }

  it("rechaza credenciales incorrectas antes de abrir una transacción", async () => {
    const response = await request("invalido");
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.apply).not.toHaveBeenCalled();
  });
  it("ejecuta el lote autorizado sin depender de Resend", async () => {
    mocks.apply.mockResolvedValue(2);
    const response = await request(env.CRON_SECRET);
    expect(await response.json()).toEqual({ ok: true, applied: 2 });
    expect(mocks.apply).toHaveBeenCalledTimes(1);
  });
  it("bloquea la operación si falla el control de créditos y no filtra detalles", async () => {
    mocks.apply.mockRejectedValue(new Error("SQL privado"));
    const response = await request(env.CRON_SECRET);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
  });
});
