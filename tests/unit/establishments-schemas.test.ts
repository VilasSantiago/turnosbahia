import { describe, expect, it } from "vitest";
import {
  formatPromoteAdminFailureContext,
  PromoteAdminError,
} from "@/db/promote-admin";
import { recordAuditLogInTransaction } from "@/modules/identity/audit.repo";
import {
  assignStaffMemberSchema,
  createEstablishmentSchema,
  createProfessionalSchema,
  updateEstablishmentProfileSchema,
  updateProfessionalSchema,
} from "@/modules/establishments/schemas";
import {
  isReservedEstablishmentSlug,
  normalizeEstablishmentSlug,
  RESERVED_ESTABLISHMENT_SLUGS,
  validateEstablishmentSlug,
} from "@/modules/establishments/slugs";
import {
  buildTenantAuthorizationActor,
  TenantAccessError,
} from "@/modules/establishments/tenant-context";
import {
  evaluateAuthorization,
  type AccountIdentity,
} from "@/modules/identity/rbac";

const REGULAR_USER: AccountIdentity = {
  userId: "11111111-1111-4111-8111-111111111111",
  platformRole: "user",
  aal: "aal1",
  mfaState: "not_applicable",
  hasVerifiedTotpFactor: false,
  mfaVerifiedAtUnixSec: null,
};

const ADMIN_USER: AccountIdentity = {
  userId: "22222222-2222-4222-8222-222222222222",
  platformRole: "platform_admin",
  aal: "aal2",
  mfaState: "confirmed_enrolled",
  hasVerifiedTotpFactor: true,
  mfaVerifiedAtUnixSec: Math.floor(Date.now() / 1000),
};

describe("Fase 2.3 — Slugs reservados (L-02), validación de esquemas (M-05) y contexto tenant RBAC", () => {
  it("normaliza slugs con acentos, mayúsculas y signos, y bloquea rutas reservadas críticas (L-02)", () => {
    expect(normalizeEstablishmentSlug("  Peluquería Bahía — Centro!  ")).toBe(
      "peluqueria-bahia-centro",
    );
    expect(normalizeEstablishmentSlug("Barbería Ñandú #1")).toBe(
      "barberia-nandu-1",
    );

    const valid = validateEstablishmentSlug("Peluquería Don Bosco");
    expect(valid).toEqual({ ok: true, slug: "peluqueria-don-bosco" });

    for (const reserved of [
      "api",
      "admin",
      "login",
      "mi-turno",
      "registro",
      "recuperar",
      "cuenta",
      "mfa",
      "webhooks",
      "cron",
      "health",
    ]) {
      expect(RESERVED_ESTABLISHMENT_SLUGS.has(reserved)).toBe(true);
      expect(isReservedEstablishmentSlug(reserved)).toBe(true);
      const res = validateEstablishmentSlug(reserved.toUpperCase());
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe("RESERVED");
      }
    }

    expect(validateEstablishmentSlug("ab")).toMatchObject({
      ok: false,
      code: "TOO_SHORT",
    });
    expect(validateEstablishmentSlug("a".repeat(61))).toMatchObject({
      ok: false,
      code: "TOO_LONG",
    });
  });

  it("valida createEstablishmentSchema con defaults de Bahía Blanca y rechaza entradas inválidas (M-05)", () => {
    const ok = createEstablishmentSchema.parse({
      name: "Barbería Alem",
      slug: "Barbería Alem!",
      categoryId: "1",
      initialProfessionalName: "Martín Pérez",
      whatsappContact: "+54 9 291 412-3456",
    });

    expect(ok.slug).toBe("barberia-alem");
    expect(ok.categoryId).toBe(1n);
    expect(ok.countryCode).toBe("AR");
    expect(ok.province).toBe("Buenos Aires");
    expect(ok.city).toBe("Bahía Blanca");
    expect(ok.timezone).toBe("America/Argentina/Buenos_Aires");
    expect(ok.whatsappContact).toBe("5492914123456");

    expect(() =>
      createEstablishmentSchema.parse({
        name: "Local Test",
        slug: "admin",
        categoryId: 1n,
        initialProfessionalName: "Ana Gómez",
      }),
    ).toThrow();

    expect(() =>
      createEstablishmentSchema.parse({
        name: "Local Test",
        slug: "local-valido",
        categoryId: 1n,
        initialProfessionalName: "Ana Gómez",
        timezone: "Mars/Olympus",
      }),
    ).toThrow();

    expect(() =>
      createEstablishmentSchema.parse({
        name: "Local Test",
        slug: "local-valido",
        categoryId: 0n,
        initialProfessionalName: "Ana Gómez",
      }),
    ).toThrow();
  });

  it("updateEstablishmentProfileSchema es estricto y rechaza campos de moderación o URLs no HTTPS", () => {
    const valid = updateEstablishmentProfileSchema.parse({
      name: "Estudio Sur",
      logoUrl: "https://cdn.example.com/logo.png",
      slotIntervalMinutes: 30,
      cancellationWindowHours: 24,
      maxReschedulesPerBooking: 2,
    });
    expect(valid.slotIntervalMinutes).toBe(30);

    // Rechaza intento de inyectar campos privilegiados vía .strict()
    expect(() =>
      updateEstablishmentProfileSchema.parse({
        name: "Estudio Sur",
        moderationStatus: "approved",
      }),
    ).toThrow();

    // Rechaza logoUrl HTTP inseguro o javascript:
    expect(() =>
      updateEstablishmentProfileSchema.parse({
        logoUrl: "http://insecure.example/logo.png",
      }),
    ).toThrow();
    expect(() =>
      updateEstablishmentProfileSchema.parse({
        logoUrl: "javascript:alert(1)",
      }),
    ).toThrow();

    expect(
      createProfessionalSchema.parse({ displayName: "Sofía Ruiz" }).displayName,
    ).toBe("Sofía Ruiz");
    expect(
      updateProfessionalSchema.parse({ isActive: false }).isActive,
    ).toBe(false);
    expect(() =>
      updateProfessionalSchema.parse({ establishmentId: 99n }),
    ).toThrow();

    expect(
      assignStaffMemberSchema.parse({
        staffUserId: "33333333-3333-4333-8333-333333333333",
        professionalId: "42",
      }).professionalId,
    ).toBe(42n);
  });

  it("buildTenantAuthorizationActor rechaza mezclar platform_admin con membresía y aplica aislamiento de agendas (H-04)", () => {
    expect(() =>
      buildTenantAuthorizationActor(ADMIN_USER, {
        establishmentId: 10n,
        role: "owner",
        professionalId: 100n,
        isActive: true,
      }),
    ).toThrow(TenantAccessError);

    const staffActor = buildTenantAuthorizationActor(REGULAR_USER, {
      establishmentId: 10n,
      role: "staff",
      professionalId: 101n,
      isActive: true,
    });

    // Staff puede operar únicamente su propia agenda
    expect(
      evaluateAuthorization(staffActor, "agenda.manage_own", {
        establishmentId: 10n,
        professionalId: 101n,
      }),
    ).toEqual({ allowed: true });

    // Staff bloqueado sobre otra agenda del mismo local
    expect(
      evaluateAuthorization(staffActor, "agenda.manage_own", {
        establishmentId: 10n,
        professionalId: 102n,
      }),
    ).toEqual({ allowed: false, reason: "SCOPE_MISMATCH" });

    // Staff bloqueado sobre gestión de catálogo o profesionales del local
    expect(
      evaluateAuthorization(staffActor, "establishment.professionals.manage", {
        establishmentId: 10n,
      }),
    ).toEqual({ allowed: false, reason: "FORBIDDEN_ROLE" });
  });

  it("recordAuditLogInTransaction reutiliza la transacción recibida y sanea metadatos sensibles (2.3-H01)", async () => {
    const capturedQueries: unknown[] = [];
    const fakeTx = {
      execute: async (query: unknown) => {
        capturedQueries.push(query);
        return [{ id: "42" }];
      },
    };

    const auditId = await recordAuditLogInTransaction(fakeTx, {
      establishmentId: 10n,
      action: "establishment.profile.updated",
      targetType: "establishment",
      targetId: "pub-123",
      metadata: {
        updatedFields: ["name"],
        password: "super-secret-password",
        dni: "30111222",
      },
    });

    expect(auditId).toBe(42n);
    expect(capturedQueries).toHaveLength(1);
    const serialized = JSON.stringify(capturedQueries[0]);
    expect(serialized).toContain("establishment.profile.updated");
    expect(serialized).toContain("[REDACTED]");
    expect(serialized).not.toContain("super-secret-password");
    expect(serialized).not.toContain("30111222");
  });

  it("formatPromoteAdminFailureContext expone motivo estático de conflicto comercial sin filtrar mensajes crudos ni secretos (2.3-H02)", () => {
    const conflict = new PromoteAdminError(
      "COMMERCIAL_MEMBERSHIP_CONFLICT",
      "No se puede promover a platform_admin una cuenta con membresía comercial en establecimientos.",
    );
    expect(formatPromoteAdminFailureContext(conflict)).toEqual({
      errorName: "PromoteAdminError",
      errorCode: "COMMERCIAL_MEMBERSHIP_CONFLICT",
      reason:
        "No se puede promover a platform_admin una cuenta con membresía comercial en establecimientos.",
    });

    const rawError = new Error(
      "postgresql://turnosbahia_migrator:SUPER_SECRET_PWD@127.0.0.1:54322/postgres failed",
    );
    const formattedRaw = formatPromoteAdminFailureContext(rawError);
    expect(formattedRaw).toEqual({ errorName: "Error" });
    expect(JSON.stringify(formattedRaw)).not.toContain("SUPER_SECRET_PWD");
  });
});
