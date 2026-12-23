import { z } from "zod";
import { validateEstablishmentSlug } from "@/modules/establishments/slugs";

const clean = (length:number) => z.string().trim().max(length).refine(value=>!/[\p{Cc}]/u.test(value));
export const slugSchema = z.string().regex(/^[a-z0-9-]{3,60}$/).refine(value=>{
  const slug = validateEstablishmentSlug(value);
  return slug.ok && !value.includes("--") && !value.startsWith("-") && !value.endsWith("-");
});
const day = z.iso.date().refine(v=>v>="2000-01-01" && v<="2100-12-31");
export function parseDay(value:unknown) { return day.safeParse(value).data; }
export const filters = z.object({
  q:clean(80).default(""), category:clean(80).default(""), area:clean(80).default(""),
  service:clean(100).default(""), page:z.coerce.number().int().min(1).max(10000).default(1),
});
export function normalizeDni(value:string) { return value.replaceAll(".",""); }
const selection = {
  slug:slugSchema, professional:z.uuid(), service:z.uuid(), date:day,
  extras:z.array(z.string().regex(/^[1-9]\d{0,18}$/)).max(100)
    .refine(v=>new Set(v).size===v.length).transform(v=>v.sort()),
};
export const availabilityInput = z.strictObject(selection);
export const bookingInput = z.strictObject({
  ...selection, requestId:z.uuid(), start:z.iso.datetime({precision:3}),
  price:z.int().nonnegative(), duration:z.int().positive().max(1440), occupied:z.int().positive().max(1440),
  name:clean(100).min(2), email:z.string().trim().toLowerCase().pipe(z.email().max(254)),
  phone:z.string().trim().max(32).regex(/^\+?[0-9 ()-]+$/).transform(v=>v.replace(/[ ()-]/g,""))
    .pipe(z.string().regex(/^\+?\d{7,15}$/)),
  dni:z.string().trim().regex(/^(?:\d{7,8}|\d{1,2}\.\d{3}\.\d{3})$/).transform(normalizeDni),
});
export type BookingInput = z.infer<typeof bookingInput>;
export const statusInput = z.strictObject({ booking:z.uuid(), status:z.enum(["completed","no_show","cancelled_by_professional"]) });
export const clientInput = z.strictObject({ client:z.uuid(), notes:z.string().trim().max(1000),
  blocked:z.enum(["yes","no"]),version:z.string().regex(/^\d{1,10}$/) });
