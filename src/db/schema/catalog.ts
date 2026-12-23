import { sql } from "drizzle-orm";
import {
  bigint, boolean, customType, date, foreignKey, index, integer, numeric, pgTable, primaryKey,
  smallint, text, time, timestamp, unique, uuid, type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { establishments, professionals } from "./establishments";

const id = () => bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity();
const tenant = () => bigint("establishment_id", { mode: "bigint" }).notNull()
  .references(() => establishments.id, { onDelete: "restrict" });
const agenda = () => bigint("professional_id", { mode: "bigint" }).notNull();
const money = (name: string) => numeric(name, { precision: 12, scale: 2 });
const active = () => boolean("is_active").notNull().default(true);
function professionalKey(t: { establishmentId: AnyPgColumn; professionalId: AnyPgColumn }) {
  return foreignKey({ columns: [t.establishmentId, t.professionalId],
    foreignColumns: [professionals.establishmentId, professionals.id] }).onDelete("restrict");
}

export const services = pgTable("services", {
  id: id(), publicId: uuid("public_id").notNull().defaultRandom().unique(),
  establishmentId: tenant(), name: text("name").notNull(), description: text("description"),
  duration: integer("duration_minutes").notNull(), buffer: integer("buffer_after_minutes").notNull().default(0),
  price: money("price").notNull(), pricing: text("pricing_mode").$type<"fixed" | "starting_from">().notNull().default("fixed"),
  depositEnabled: boolean("deposit_enabled").notNull().default(false),
  depositType: text("deposit_type").$type<"percentage" | "fixed">(), deposit: money("deposit_value"),
  active: active(),
}, t => [unique().on(t.establishmentId,t.id)]);

function serviceKey(t: { establishmentId: AnyPgColumn; serviceId: AnyPgColumn }) {
  return foreignKey({columns:[t.establishmentId,t.serviceId],
    foreignColumns:[services.establishmentId,services.id]}).onDelete("restrict");
}

export const addons = pgTable("service_addons", {
  id:id(), establishmentId:tenant(), serviceId:bigint("service_id",{mode:"bigint"}),
  name:text("name").notNull(), duration:integer("extra_duration_minutes").notNull().default(0),
  price:money("extra_price").notNull().default("0"), active:active(),
}, t=>[serviceKey(t), unique().on(t.establishmentId,t.id), index("addons_service_idx").on(t.establishmentId,t.serviceId)]);

export const assignments = pgTable("professional_services", {
  establishmentId:tenant(), professionalId:agenda(), serviceId:bigint("service_id",{mode:"bigint"}).notNull(),
  duration:integer("duration_override_minutes"), price:money("price_override"), active:active(),
}, t=>[professionalKey(t),serviceKey(t),primaryKey({columns:[t.professionalId,t.serviceId]}),
  unique().on(t.establishmentId,t.professionalId,t.serviceId),index("assignments_service_idx").on(t.establishmentId,t.serviceId)]);

// Las exclusiones GiST sobre rangos semiabiertos se declaran en la migración SQL 0013.
export const weeklyHours = pgTable("working_hours", {
  id:id(), establishmentId:tenant(), professionalId:agenda(), day:smallint("day_of_week").notNull(),
  start:time("start_time").notNull(), end:time("end_time").notNull(), active:active(),
}, t=>[professionalKey(t),index("weekly_prof_idx").on(t.establishmentId,t.professionalId,t.day)]);

export const exceptions = pgTable("schedule_exceptions", {
  id:id(), establishmentId:tenant(), professionalId:agenda(), date:date("exception_date").notNull(),
  isClosed:boolean("is_closed").notNull(), reason:text("reason"),
}, t=>[professionalKey(t),unique().on(t.professionalId,t.date),index("exceptions_prof_idx").on(t.establishmentId,t.professionalId)]);

export const exceptionRanges = pgTable("schedule_exception_ranges", {
  id:id(), exceptionId:bigint("exception_id",{mode:"bigint"}).notNull().references(()=>exceptions.id,{onDelete:"cascade"}),
  start:time("start_time").notNull(), end:time("end_time").notNull(),
}, t=>[index("exception_ranges_parent_idx").on(t.exceptionId)]);

const range = customType<{ data: string }>({dataType: () => "tstzrange"});
export const blocks = pgTable("time_blocks", {
  id:id(), establishmentId:tenant(), professionalId:agenda(),
  startsAt:timestamp("starts_at",{withTimezone:true}).notNull(),
  endsAt:timestamp("ends_at",{withTimezone:true}).notNull(),
  timeRange:range("time_range").generatedAlwaysAs(sql`tstzrange(starts_at,ends_at,'[)')`),
  reason:text("reason"),
}, t=>[professionalKey(t),index("blocks_prof_idx").on(t.establishmentId,t.professionalId),
  index("blocks_overlap_idx").using("gist",t.professionalId,t.timeRange)]);
