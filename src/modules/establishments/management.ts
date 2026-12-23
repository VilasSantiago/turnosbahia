import { z } from "zod";
import { MODERATION_STATUSES } from "@/db/schema/establishments";
import { PLAN_CODES } from "@/db/schema/plans";
import { localDateTimeToUtc } from "@/lib/time";
import { createEstablishmentSchema } from "./schemas";

const id = z.string().regex(/^[1-9]\d{0,18}$/, "Elegí una opción válida.")
  .transform(BigInt).refine(v => v <= 9223372036854775807n, "Identificador inválido.");
const version = z.string().regex(/^\d{1,10}$/);

export const registrationSchema = createEstablishmentSchema.pick({
  name: true, slug: true, initialProfessionalName: true, description: true,
  whatsappContact: true, neighborhood: true, addressLine: true, city: true,
}).extend({ categoryId: id }).strict();

export const categorySchema = z.strictObject({
  categoryId: id.optional(),
  version: version.optional(),
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().min(2).max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  sortOrder: z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.int32().nonnegative()),
  active: z.enum(["true", "false"]).transform(v => v === "true"),
}).refine(data => (data.categoryId === undefined) === (data.version === undefined));

export const moderationSchema = z.strictObject({
  establishmentId: id, version,
  from: z.enum(MODERATION_STATUSES),
  to: z.enum(["approved", "rejected", "suspended"]),
}).refine(({ from, to }) => {
  if (from === "pending_review") return to === "approved" || to === "rejected";
  return from === "approved" ? to === "suspended" : to === "approved";
});

const periodEnd = z.union([z.literal(""), z.iso.datetime({ local: true, precision: -1 })
  .refine(value => value.length === 16)]).optional().transform((value, ctx) => {
    if (!value) return null;
    try {
      return localDateTimeToUtc(value.slice(0, 10), value.slice(11));
    } catch {
      ctx.addIssue({ code: "custom", message: "Revisá la fecha de cierre." });
      return z.NEVER;
    }
  });

export const planSchema = z.strictObject({
  establishmentId: id, version, from: z.enum(PLAN_CODES), to: z.enum(PLAN_CODES), periodEnd,
}).refine(data => data.from !== data.to);

export const requestSchema = z.strictObject({ establishmentId: id, requestId: z.uuid() });
export const selectionSchema = requestSchema.extend({ professionalId: id });
