import { describe, expect, it } from "vitest";
import {
  categorySchema, moderationSchema, planSchema, selectionSchema, registrationSchema,
} from "@/modules/establishments/management";

describe("Alta, moderación y planes", () => {
  const registration = {
    name: "Estudio Sur", initialProfessionalName: "Laura Ruiz",
    categoryId: "4", slug: "Estudio Sur",
  };
  it("normaliza la dirección y deja el estado y el dueño en el servidor", () => {
    expect(registrationSchema.parse(registration)).toMatchObject({
      slug: "estudio-sur", categoryId: 4n, city: "Bahía Blanca",
    });
    expect(registrationSchema.safeParse({ ...registration, moderationStatus: "approved" }).success).toBe(false);
    expect(registrationSchema.safeParse({ ...registration, slug: "admin" }).success).toBe(false);
  });
  it("bloquea IDs fuera de bigint y desactivaciones ambiguas", () => {
    const form = { name: "Salud", slug: "salud", sortOrder: "10", active: "true" };
    expect(categorySchema.parse(form).active).toBe(true);
    expect(categorySchema.safeParse({ ...form, active: "yes" }).success).toBe(false);
    expect(categorySchema.safeParse({ ...form, slug: "a/b" }).success).toBe(false);
    expect(selectionSchema.safeParse({ establishmentId: "1", professionalId: "9223372036854775808", requestId: crypto.randomUUID() }).success).toBe(false);
  });
  it("solo admite transiciones válidas con versión de la ficha", () => {
    const decision = { establishmentId: "1", from: "pending_review", to: "approved", version: "123" };
    expect(moderationSchema.safeParse(decision).success).toBe(true);
    expect(moderationSchema.safeParse({ ...decision, to: "suspended" }).success).toBe(false);
    expect(moderationSchema.safeParse({ ...decision, from: "approved" }).success).toBe(false);
    expect(moderationSchema.safeParse({ ...decision, version: "" }).success).toBe(false);
  });
  it("convierte el cierre argentino a UTC sin aceptar fechas imposibles", () => {
    const plan = { establishmentId: "1", from: "unlimited", to: "pro", periodEnd: "2027-01-31T23:30", version: "9" };
    expect(planSchema.parse(plan).periodEnd?.toISOString()).toBe("2027-02-01T02:30:00.000Z");
    expect(planSchema.safeParse({ ...plan, periodEnd: "2027-02-30T23:30" }).success).toBe(false);
    expect(planSchema.safeParse({ ...plan, to: "unlimited" }).success).toBe(false);
    expect(planSchema.safeParse({ ...plan, to: "gold" }).success).toBe(false);
  });
});
