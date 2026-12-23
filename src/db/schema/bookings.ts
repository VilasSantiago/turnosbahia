import { sql } from "drizzle-orm";
import {
  bigint, boolean, jsonb, customType, date, foreignKey, index, integer, numeric, pgSchema, pgTable, text, timestamp, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { establishments } from "./establishments";
import { addons, assignments } from "./catalog";

const id=()=>bigint("id",{mode:"bigint"}).primaryKey().generatedAlwaysAsIdentity();
const tenant=()=>bigint("establishment_id",{mode:"bigint"}).notNull().references(()=>establishments.id);
const amount=(name:string,precision=12)=>numeric(name,{precision,scale:2}).notNull();
const instant=(name:string)=>timestamp(name,{withTimezone:true});
const range=customType<{data:string}>({dataType:()=>"tstzrange"});
const publicId=()=>uuid("public_id").notNull().unique().defaultRandom();

const privateSchema=pgSchema("private");
// Solo funciones de 0016 tienen acceso a estas tablas privadas desde la aplicación.
export const clientIdentities=privateSchema.table("client_identities",{
  id:id(),dniHash:text("dni_hash").notNull(),emailNormalized:text("email_normalized").notNull(),
  verifiedAt:instant("verified_at").notNull().default(sql`clock_timestamp()`),revokedAt:instant("revoked_at"),
},t=>[unique().on(t.dniHash,t.emailNormalized),unique().on(t.id,t.dniHash)]);
export const portalSessions=privateSchema.table("portal_sessions",{
  tokenHash:text("token_hash").primaryKey(),identityId:bigint("identity_id",{mode:"bigint"}).notNull().references(()=>clientIdentities.id),
  expiresAt:instant("expires_at").notNull(),revokedAt:instant("revoked_at"),
},t=>[index("portal_sessions_identity").on(t.identityId),index("portal_sessions_expiry").on(t.expiresAt)]);

// La migración 0014 define los CHECK, la exclusión GiST, los triggers y los permisos de escritura.
export const establishmentClients=pgTable("establishment_clients",{
  id:id(),publicId:publicId(),establishmentId:tenant(),clientDniHash:text("client_dni_hash").notNull(),
  fullName:text("full_name").notNull(),email:text("email").notNull(),phone:text("phone").notNull(),
  notes:text("notes").notNull().default(""),isBlocked:boolean("is_blocked").notNull().default(false),
},t=>[unique().on(t.establishmentId,t.id),unique().on(t.establishmentId,t.clientDniHash)]);

export const bookings=pgTable("bookings",{
  id:id(),publicId:publicId(),establishmentId:tenant(),professionalId:bigint("professional_id",{mode:"bigint"}).notNull(),
  serviceId:bigint("service_id",{mode:"bigint"}).notNull(),clientIdentityId:bigint("client_identity_id",{mode:"bigint"}),
  clientDniHash:text("client_dni_hash").notNull(),clientName:text("client_name").notNull(),
  clientEmail:text("client_email").notNull(),clientPhone:text("client_phone").notNull(),
  source:text("source").notNull(),requestId:uuid("request_id").notNull(),requestHash:text("request_hash").notNull(),
  startsAt:instant("starts_at").notNull(),endsAt:instant("ends_at").notNull(),
  timeRange:range("time_range").generatedAlwaysAs(sql`tstzrange(starts_at,ends_at,'[)')`),
  status:text("status").notNull(),version:integer("version").notNull().default(1),
  holdExpiresAt:instant("hold_expires_at"),paymentStatus:text("payment_status").notNull().default("none"),
  depositPolicyVersion:text("deposit_policy_version"),
  quotaMonth:date("quota_month").notNull(),
  countsTowardQuota:boolean("counts_toward_quota").generatedAlwaysAs(sql`status not in ('cancelled_by_professional','expired')`),
  rescheduleCount:integer("reschedule_count").notNull().default(0),snapshotTimezone:text("snapshot_timezone").notNull(),
  snapshotServiceName:text("snapshot_service_name").notNull(),snapshotPricingMode:text("snapshot_pricing_mode").notNull(),
  snapshotDurationMinutes:integer("snapshot_duration_minutes").notNull(),snapshotBufferMinutes:integer("snapshot_buffer_minutes").notNull(),
  snapshotBasePrice:amount("snapshot_base_price"),snapshotAddonsTotal:amount("snapshot_addons_total",16),
  snapshotTotalPrice:amount("snapshot_total_price",16),snapshotDepositAmount:amount("snapshot_deposit_amount").default("0"),
  snapshotCurrency:text("snapshot_currency").notNull().default("ARS"),
  snapshotCancellationWindowHours:integer("snapshot_cancellation_window_hours").notNull(),
  cancelledAt:instant("cancelled_at"),createdAt:instant("created_at").notNull().default(sql`clock_timestamp()`),
},t=>[
  uniqueIndex("booking_credit_owner").on(t.establishmentId,t.id,t.clientIdentityId,t.clientDniHash),
  unique().on(t.establishmentId,t.id),unique().on(t.establishmentId,t.source,t.requestId),
  foreignKey({columns:[t.establishmentId,t.clientDniHash],foreignColumns:[establishmentClients.establishmentId,establishmentClients.clientDniHash]}),
  foreignKey({columns:[t.establishmentId,t.professionalId,t.serviceId],
    foreignColumns:[assignments.establishmentId,assignments.professionalId,assignments.serviceId]}),
  foreignKey({name:"booking_verified_pair",columns:[t.clientIdentityId,t.clientDniHash],foreignColumns:[clientIdentities.id,clientIdentities.dniHash]}),
  index("portal_bookings").on(t.clientIdentityId,t.startsAt.desc(),t.id.desc()).where(sql`client_identity_id is not null`),
  index("mp_pending_dni").on(t.clientDniHash,t.holdExpiresAt).where(sql`status='pending_payment'`),
  index("booking_deposit_obligation").on(t.establishmentId).where(sql`status in ('confirmed','pending_payment') and payment_status in ('paid','covered_by_credit')`),
  index("bookings_month_idx").on(t.establishmentId,t.quotaMonth).where(sql`counts_toward_quota`),
  index("bookings_client_idx").on(t.establishmentId,t.clientDniHash,t.startsAt.desc()),
  index("bookings_agenda_idx").on(t.establishmentId,t.professionalId,t.startsAt),
  index("bookings_offer_idx").on(t.establishmentId,t.professionalId,t.serviceId),
  index("bookings_expire_idx").on(t.establishmentId,t.holdExpiresAt).where(sql`status='pending_payment'`),
]);

export const bookingAddons=pgTable("booking_addons",{
  id:id(),establishmentId:bigint("establishment_id",{mode:"bigint"}).notNull(),
  bookingId:bigint("booking_id",{mode:"bigint"}).notNull(),addonId:bigint("addon_id",{mode:"bigint"}).notNull(),
  snapshotName:text("snapshot_name").notNull(),snapshotExtraDurationMinutes:integer("snapshot_extra_duration_minutes").notNull(),
  snapshotExtraPrice:amount("snapshot_extra_price"),
},t=>[
  unique().on(t.establishmentId,t.bookingId,t.addonId),
  foreignKey({columns:[t.establishmentId,t.bookingId],foreignColumns:[bookings.establishmentId,bookings.id]}),
  foreignKey({columns:[t.establishmentId,t.addonId],foreignColumns:[addons.establishmentId,addons.id]}),
  index("booked_extras_idx").on(t.establishmentId,t.addonId),
]);

export const verificationChallenges=privateSchema.table("dni_verification_challenges",{
  id:uuid("id").primaryKey(),purpose:text("purpose").notNull(),scopeHash:text("scope_hash").notNull(),
  dniHash:text("dni_hash").notNull(),emailHash:text("email_hash").notNull(),newEmailHash:text("new_email_hash"),
  bookingId:bigint("booking_id",{mode:"bigint"}).references(()=>bookings.id),
  identityId:bigint("identity_id",{mode:"bigint"}).references(()=>clientIdentities.id),
  sessionHash:text("session_hash"),otpHash:text("otp_hash").notNull(),attempts:integer("attempts").notNull().default(0),
  expiresAt:instant("expires_at").notNull(),consumedAt:instant("consumed_at"),
  createdAt:instant("created_at").notNull().default(sql`clock_timestamp()`),
},t=>[uniqueIndex("portal_otp_active").on(t.scopeHash).where(sql`consumed_at is null`),
  index("portal_otp_expiry").on(t.expiresAt),index("portal_otp_identity").on(t.identityId),
  index("portal_otp_booking").on(t.bookingId)]);

export const creditSandbox=privateSchema.table("credit_sandbox",{
  establishmentId:tenant().primaryKey(),
});
export const depositCredits=pgTable("deposit_credits",{
  id:id(),publicId:publicId(),establishmentId:tenant(),
  clientIdentityId:bigint("client_identity_id",{mode:"bigint"}).notNull(),clientDniHash:text("client_dni_hash").notNull(),
  originBookingId:bigint("origin_booking_id",{mode:"bigint"}).notNull().unique(),
  noticeBookingId:bigint("notice_booking_id",{mode:"bigint"}).notNull().unique(),
  redeemedBookingId:bigint("redeemed_booking_id",{mode:"bigint"}).unique(),
  originalDepositAmount:amount("original_deposit_amount"),coversFullNextDeposit:boolean("covers_full_next_deposit").notNull().default(true),
  codeHash:text("code_hash").unique(),codeLast4:text("code_last4"),codeEncrypted:jsonb("code_encrypted"),
  status:text("status").notNull().default("active"),reviewRequired:boolean("review_required").notNull().default(false),
  createdAt:instant("created_at").notNull(),expiresAt:instant("expires_at").notNull(),redeemedAt:instant("redeemed_at"),
},t=>[
  ...[t.originBookingId,t.noticeBookingId,t.redeemedBookingId].map(booking=>foreignKey({
    columns:[t.establishmentId,booking,t.clientIdentityId,t.clientDniHash],
    foreignColumns:[bookings.establishmentId,bookings.id,bookings.clientIdentityId,bookings.clientDniHash],
  })),
  index("credits_establishment_fk").on(t.establishmentId),
  index("credits_holder").on(t.clientIdentityId,t.expiresAt).where(sql`status='active'`),
  index("credits_local").on(t.establishmentId,t.expiresAt).where(sql`status='active'`),
  index("credits_expiry").on(t.expiresAt).where(sql`status='active' AND NOT review_required`),
]);
