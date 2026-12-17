import { bigint, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { establishments } from "./establishments";

export const AUDIT_ACTOR_ROLES = [
  "public_guest",
  "client_dni_session",
  "user",
  "staff",
  "establishment_owner",
  "platform_admin_aal1",
  "platform_admin",
  "system",
  "cli_bootstrap",
] as const;

export type AuditActorRole = (typeof AUDIT_ACTOR_ROLES)[number];

/**
 * Tabla append-only `public.audit_logs` conforme a docs/DATABASE.md §3.5.
 * - En Fase 2.3 se incorporó la FK `audit_logs_establishment_id_fkey` hacia `public.establishments(id)`.
 * - El runtime (`turnosbahia_app`) no posee INSERT/UPDATE/DELETE directos; inserta únicamente
 *   mediante `private.record_audit_log(...)` derivando actor_user_id y actor_role en servidor,
 *   y lee exclusivamente bajo FORCE RLS `private.is_platform_admin()`.
 */
export const auditLogs = pgTable("audit_logs", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  actorUserId: uuid("actor_user_id"),
  actorRole: text("actor_role").$type<AuditActorRole>().notNull(),
  establishmentId: bigint("establishment_id", { mode: "bigint" }).references(
    () => establishments.id,
    { onDelete: "restrict" },
  ),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  metadataJson: jsonb("metadata_json")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type AuditLogRow = typeof auditLogs.$inferSelect;
