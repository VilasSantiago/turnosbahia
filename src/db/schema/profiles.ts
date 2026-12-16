import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const PLATFORM_ROLES = ["user", "platform_admin"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

/**
 * Perfiles de usuario (Fase 2.1 — ADR-014 + MEDIUM-01 + MEDIUM-03).
 * La FK física `profiles.id -> auth.users(id)` se aplica mediante
 * `supabase/bootstrap/01-profiles-auth-fk.sql` manteniendo `turnosbahia_migrator`
 * como propietario final y `turnosbahia_app` sin BYPASSRLS.
 */
export const profiles = pgTable(
  "profiles",
  {
    id: uuid("id").primaryKey(),
    platformRole: text("platform_role")
      .$type<PlatformRole>()
      .notNull()
      .default("user"),
    fullName: text("full_name").notNull(),
    phone: text("phone"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "profiles_platform_role_check",
      sql`${table.platformRole} IN ('user', 'platform_admin')`,
    ),
    check(
      "profiles_full_name_length_check",
      sql`length(btrim(${table.fullName})) BETWEEN 2 AND 100`,
    ),
    check(
      "profiles_phone_length_check",
      sql`${table.phone} IS NULL OR length(btrim(${table.phone})) BETWEEN 6 AND 30`,
    ),
  ],
);

export type ProfileRow = typeof profiles.$inferSelect;
