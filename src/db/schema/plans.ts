import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const PLAN_CODES = ["free", "pro", "unlimited"] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export const plans = pgTable(
  "plans",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    code: text("code").$type<PlanCode>().notNull().unique(),
    name: text("name").notNull(),
    monthlyPriceUsd: integer("monthly_price_usd").notNull(),
    monthlyBookingLimit: integer("monthly_booking_limit"),
    maxProfessionalsIncluded: integer("max_professionals_included").notNull(),
    extraProfessionalAllowed: boolean("extra_professional_allowed")
      .notNull()
      .default(false),
    depositsEnabled: boolean("deposits_enabled").notNull().default(false),
    directoryPriority: integer("directory_priority").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("plans_code_check", sql`${table.code} IN ('free', 'pro', 'unlimited')`),
    check(
      "plans_name_length_check",
      sql`length(btrim(${table.name})) BETWEEN 2 AND 60`,
    ),
    check(
      "plans_limits_check",
      sql`(${table.monthlyBookingLimit} IS NULL OR ${table.monthlyBookingLimit} > 0) AND ${table.maxProfessionalsIncluded} > 0 AND ${table.directoryPriority} >= 0
        AND ((${table.code} = 'unlimited') = (${table.monthlyBookingLimit} IS NULL))
        AND (NOT ${table.extraProfessionalAllowed} OR ${table.code} = 'unlimited')
        AND (NOT ${table.depositsEnabled} OR ${table.code} IN ('pro','unlimited'))
        AND (CASE WHEN ${table.code} = 'free' THEN ${table.monthlyPriceUsd} = 0 ELSE ${table.monthlyPriceUsd} > 0 END)`,
    ),
  ],
);

export type PlanRow = typeof plans.$inferSelect;
