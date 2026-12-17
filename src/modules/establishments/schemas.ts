import { z } from "zod";
import { DEFAULT_TIMEZONE, isValidIanaTimeZone } from "@/lib/time";
import { validateEstablishmentSlug } from "@/modules/establishments/slugs";

const UUID_SCHEMA = z
  .string()
  .trim()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "Identificador UUID inválido.",
  );

const positiveBigIntSchema = z.union([
  z.bigint().refine((v) => v > 0n, "Debe ser un identificador positivo."),
  z
    .string()
    .trim()
    .regex(/^[1-9][0-9]*$/, "Debe ser un identificador numérico positivo.")
    .transform((v) => BigInt(v)),
]);

const optionalTrimmedText = (min: number, max: number, label: string) =>
  z
    .string()
    .trim()
    .transform((v) => (v.length === 0 ? null : v))
    .nullable()
    .optional()
    .refine(
      (v) => v === undefined || v === null || (v.length >= min && v.length <= max),
      `${label} debe tener entre ${min} y ${max} caracteres.`,
    );

export const establishmentSlugSchema = z
  .string()
  .trim()
  .superRefine((raw, ctx) => {
    const check = validateEstablishmentSlug(raw);
    if (!check.ok) {
      ctx.addIssue({
        code: "custom",
        message: check.message,
      });
    }
  })
  .transform((raw) => {
    const check = validateEstablishmentSlug(raw);
    return check.ok ? check.slug : raw;
  });

export const whatsappContactSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s+()-]/g, ""))
  .transform((v) => (v.length === 0 ? null : v))
  .nullable()
  .optional()
  .refine(
    (v) => v === undefined || v === null || /^[0-9]{8,15}$/.test(v),
    "Ingresá un número de WhatsApp válido (8 a 15 dígitos).",
  );

export const ianaTimeZoneSchema = z
  .string()
  .trim()
  .min(3, "Zona horaria inválida.")
  .max(64, "Zona horaria demasiado extensa.")
  .refine(isValidIanaTimeZone, "Zona horaria IANA inválida.");

export const createEstablishmentSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "El nombre del establecimiento debe tener al menos 2 caracteres.")
    .max(100, "El nombre no puede superar los 100 caracteres."),
  slug: establishmentSlugSchema,
  categoryId: positiveBigIntSchema,
  initialProfessionalName: z
    .string()
    .trim()
    .min(2, "El nombre del profesional inicial debe tener al menos 2 caracteres.")
    .max(100, "El nombre del profesional no puede superar los 100 caracteres."),
  description: optionalTrimmedText(1, 1000, "La descripción"),
  whatsappContact: whatsappContactSchema,
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Código de país ISO-2 inválido.")
    .default("AR"),
  province: z
    .string()
    .trim()
    .min(2, "La provincia debe tener al menos 2 caracteres.")
    .max(80, "La provincia no puede superar los 80 caracteres.")
    .default("Buenos Aires"),
  city: z
    .string()
    .trim()
    .min(2, "La localidad debe tener al menos 2 caracteres.")
    .max(80, "La localidad no puede superar los 80 caracteres.")
    .default("Bahía Blanca"),
  neighborhood: optionalTrimmedText(2, 80, "El barrio o zona"),
  addressLine: optionalTrimmedText(3, 160, "La dirección"),
  timezone: ianaTimeZoneSchema.default(DEFAULT_TIMEZONE),
});

export const updateEstablishmentProfileSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "El nombre del establecimiento debe tener al menos 2 caracteres.")
      .max(100, "El nombre no puede superar los 100 caracteres.")
      .optional(),
    categoryId: positiveBigIntSchema.optional(),
    description: optionalTrimmedText(1, 1000, "La descripción"),
    logoUrl: z
      .string()
      .trim()
      .transform((v) => (v.length === 0 ? null : v))
      .nullable()
      .optional()
      .refine(
        (v) =>
          v === undefined ||
          v === null ||
          (v.length <= 500 && v.startsWith("https://")),
        "El logo debe usar una URL HTTPS válida.",
      ),
    whatsappContact: whatsappContactSchema,
    neighborhood: optionalTrimmedText(2, 80, "El barrio o zona"),
    addressLine: optionalTrimmedText(3, 160, "La dirección"),
    timezone: ianaTimeZoneSchema.optional(),
    minBookingNoticeMinutes: z
      .number()
      .int()
      .min(0)
      .max(43_200)
      .optional(),
    maxBookingAdvanceDays: z.number().int().min(1).max(365).optional(),
    slotIntervalMinutes: z.number().int().min(5).max(120).optional(),
    cancellationWindowHours: z.number().int().min(0).max(720).optional(),
    maxReschedulesPerBooking: z.number().int().min(0).max(10).optional(),
  })
  .strict();

export const createProfessionalSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, "El nombre visible debe tener al menos 2 caracteres.")
    .max(100, "El nombre visible no puede superar los 100 caracteres."),
  bio: optionalTrimmedText(1, 500, "La biografía"),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});

export const updateProfessionalSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, "El nombre visible debe tener al menos 2 caracteres.")
      .max(100, "El nombre visible no puede superar los 100 caracteres.")
      .optional(),
    bio: optionalTrimmedText(1, 500, "La biografía"),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

export const assignStaffMemberSchema = z.object({
  staffUserId: UUID_SCHEMA,
  professionalId: positiveBigIntSchema,
});

export type CreateEstablishmentInput = z.input<typeof createEstablishmentSchema>;
export type UpdateEstablishmentProfileInput = z.input<
  typeof updateEstablishmentProfileSchema
>;
export type CreateProfessionalInput = z.input<typeof createProfessionalSchema>;
export type UpdateProfessionalInput = z.input<typeof updateProfessionalSchema>;
export type AssignStaffMemberInput = z.input<typeof assignStaffMemberSchema>;
