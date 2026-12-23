import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { bookings } from "./bookings";
import { establishments } from "@/db/schema/establishments";
import type { EncryptedPayload } from "@/lib/crypto";

export type NotificationType =
  | "admin_establishment_pending"
  | "establishment_moderation_result"
  | "booking_confirmed"
  | "booking_cancelled"
  | "booking_rescheduled"
  | "booking_reminder"
  | "deposit_credit_issued"
  | "client_dni_otp";

export type NotificationChannel = "email";

export type NotificationStatus =
  | "pending"
  | "processing"
  | "sent"
  | "cancelled"
  | "dead_letter";

export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    idempotencyKey: text("idempotency_key").notNull(),
    establishmentId: bigint("establishment_id", { mode: "bigint" }).references(
      () => establishments.id,
      { onDelete: "restrict" },
    ),
    bookingId: bigint("booking_id", { mode: "bigint" }),
    expectedBookingVersion: integer("expected_booking_version"),
    type: text("type").$type<NotificationType>().notNull(),
    channel: text("channel")
      .$type<NotificationChannel>()
      .notNull()
      .default("email"),
    priority: smallint("priority").notNull().default(50),
    recipientMasked: text("recipient_masked").notNull(),
    encryptedEnvelope: jsonb("encrypted_envelope").$type<EncryptedPayload | null>(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true })
      .notNull()
      .defaultNow(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    status: text("status")
      .$type<NotificationStatus>()
      .notNull()
      .default("pending"),
    attempts: smallint("attempts").notNull().default(0),
    maxAttempts: smallint("max_attempts").notNull().default(5),
    claimToken: uuid("claim_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    providerName: text("provider_name").notNull().default("resend"),
    providerMessageId: text("provider_message_id"),
    lastErrorCode: text("last_error_code"),
    lastError: text("last_error"),
    requiresManualReview: boolean("requires_manual_review")
      .notNull()
      .default(false),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({ name:"notification_booking_fk", columns:[table.establishmentId,table.bookingId],
      foreignColumns:[bookings.establishmentId,bookings.id] }),
    index("notification_booking_idx").on(table.establishmentId,table.bookingId),
    unique("notification_outbox_idempotency_key_key").on(table.idempotencyKey),
    check(
      "notification_outbox_status_check",
      sql`${table.status} IN ('pending', 'processing', 'sent', 'cancelled', 'dead_letter')`,
    ),
    index("notification_outbox_establishment_id_idx").on(table.establishmentId),
  ],
);

export type NotificationOutboxRow = typeof notificationOutbox.$inferSelect;
