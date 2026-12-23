import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { categories } from "./categories";
import { plans } from "./plans";
import { profiles } from "./profiles";

export const MODERATION_STATUSES = [
  "pending_review",
  "approved",
  "rejected",
  "suspended",
] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

export const SUBSCRIPTION_STATUSES = [
  "active",
  "past_due",
  "cancelled",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const ESTABLISHMENT_MEMBER_ROLES = ["owner", "staff"] as const;
export type EstablishmentMemberRole =
  (typeof ESTABLISHMENT_MEMBER_ROLES)[number];

export const establishments = pgTable(
  "establishments",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    publicId: uuid("public_id").notNull().defaultRandom().unique(),
    slug: text("slug").notNull().unique(),
    categoryId: bigint("category_id", { mode: "bigint" })
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    logoUrl: text("logo_url"),
    whatsappContact: text("whatsapp_contact"),
    countryCode: text("country_code").notNull().default("AR"),
    province: text("province").notNull().default("Buenos Aires"),
    city: text("city").notNull().default("Bahía Blanca"),
    neighborhood: text("neighborhood"),
    addressLine: text("address_line"),
    timezone: text("timezone")
      .notNull()
      .default("America/Argentina/Buenos_Aires"),
    minBookingNoticeMinutes: integer("min_booking_notice_minutes")
      .notNull()
      .default(60),
    maxBookingAdvanceDays: integer("max_booking_advance_days")
      .notNull()
      .default(60),
    slotIntervalMinutes: integer("slot_interval_minutes")
      .notNull()
      .default(30),
    cancellationWindowHours: integer("cancellation_window_hours")
      .notNull()
      .default(24),
    maxReschedulesPerBooking: integer("max_reschedules_per_booking")
      .notNull()
      .default(1),
    depositPolicyAcceptedAt: timestamp("deposit_policy_accepted_at", {
      withTimezone: true,
    }),
    depositPolicyVersion: text("deposit_policy_version"),
    depositPolicyAcceptedBy: uuid("deposit_policy_accepted_by").references(
      () => profiles.id,
      { onDelete: "restrict" },
    ),
    moderationStatus: text("moderation_status")
      .$type<ModerationStatus>()
      .notNull()
      .default("pending_review"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => profiles.id, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("establishments_category_id_idx").on(table.categoryId),
    index("establishments_directory_idx").on(
      table.moderationStatus,
      table.city,
      table.categoryId,
    ),
  ],
);

export const establishmentSubscriptions = pgTable(
  "establishment_subscriptions",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    establishmentId: bigint("establishment_id", { mode: "bigint" })
      .notNull()
      .unique()
      .references(() => establishments.id, { onDelete: "restrict" }),
    planId: bigint("plan_id", { mode: "bigint" })
      .notNull()
      .references(() => plans.id, { onDelete: "restrict" }),
    status: text("status")
      .$type<SubscriptionStatus>()
      .notNull()
      .default("active"),
    extraProfessionalsCount: integer("extra_professionals_count")
      .notNull()
      .default(0),
    currentPeriodStart: timestamp("current_period_start", {
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    pendingPlanId: bigint("pending_plan_id", { mode: "bigint" })
      .references(() => plans.id, { onDelete: "restrict" }),
    pendingRequestId: uuid("pending_request_id"),
    pendingRequestedBy: uuid("pending_requested_by").references(() => profiles.id, { onDelete: "restrict" }),
    pendingProfessionalId: bigint("pending_professional_id", { mode: "bigint" }),
    assignedBy: uuid("assigned_by").references(() => profiles.id, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("establishment_subscriptions_plan_id_idx").on(table.planId),
    index("subscriptions_due_idx").on(table.currentPeriodEnd, table.id)
      .where(sql`${table.pendingPlanId} is not null`),
    index("subscriptions_pending_plan_idx").on(table.pendingPlanId)
      .where(sql`${table.pendingPlanId} is not null`),
    index("subscriptions_pending_admin_idx").on(table.pendingRequestedBy)
      .where(sql`${table.pendingRequestedBy} is not null`),
    index("subscriptions_pending_agenda_idx").on(table.establishmentId, table.pendingProfessionalId)
      .where(sql`${table.pendingProfessionalId} is not null`),
    foreignKey({
      name: "subscription_pending_agenda_fk",
      columns: [table.establishmentId, table.pendingProfessionalId],
      foreignColumns: [professionals.establishmentId, professionals.id],
    }).onDelete("restrict"),
    check("subscription_pending_consistency", sql`
      (${table.pendingPlanId} is null and ${table.pendingRequestId} is null
        and ${table.pendingRequestedBy} is null and ${table.pendingProfessionalId} is null)
      or (${table.pendingPlanId} is not null and ${table.pendingPlanId} <> ${table.planId}
        and ${table.pendingRequestId} is not null and ${table.pendingRequestedBy} is not null
        and ${table.currentPeriodEnd} is not null)`),
  ],
);

export const professionals = pgTable(
  "professionals",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    publicId: uuid("public_id").notNull().defaultRandom().unique(),
    establishmentId: bigint("establishment_id", { mode: "bigint" })
      .notNull()
      .references(() => establishments.id, { onDelete: "restrict" }),
    displayName: text("display_name").notNull(),
    bio: text("bio"),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("professionals_establishment_id_id_key").on(
      table.establishmentId,
      table.id,
    ),
    index("professionals_establishment_active_idx").on(
      table.establishmentId,
      table.isActive,
      table.sortOrder,
    ),
  ],
);

export const establishmentMembers = pgTable(
  "establishment_members",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    establishmentId: bigint("establishment_id", { mode: "bigint" })
      .notNull()
      .references(() => establishments.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "restrict" }),
    role: text("role").$type<EstablishmentMemberRole>().notNull(),
    professionalId: bigint("professional_id", { mode: "bigint" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("establishment_members_establishment_user_key").on(
      table.establishmentId,
      table.userId,
    ),
    foreignKey({
      name: "establishment_members_same_establishment_professional_fkey",
      columns: [table.establishmentId, table.professionalId],
      foreignColumns: [professionals.establishmentId, professionals.id],
    }).onDelete("restrict"),
    check(
      "establishment_members_role_check",
      sql`${table.role} IN ('owner', 'staff') AND (${table.role} <> 'staff' OR ${table.professionalId} IS NOT NULL)`,
    ),
    index("establishment_members_user_active_idx").on(
      table.userId,
      table.isActive,
      table.establishmentId,
    ),
  ],
);

export type EstablishmentRow = typeof establishments.$inferSelect;
export type EstablishmentSubscriptionRow =
  typeof establishmentSubscriptions.$inferSelect;
export type ProfessionalRow = typeof professionals.$inferSelect;
export type EstablishmentMemberRow = typeof establishmentMembers.$inferSelect;
