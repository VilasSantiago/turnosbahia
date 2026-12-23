import {sql} from "drizzle-orm";
import {bigint,foreignKey,index,integer,jsonb,numeric,pgSchema,pgTable,text,timestamp,unique,uniqueIndex,uuid} from "drizzle-orm/pg-core";
import {establishments} from "./establishments";
import {profiles} from "./profiles";
import {bookings} from "./bookings";

// La migración define los CHECK, las ACL, RLS forzada y las operaciones de escritura.
const id=()=>bigint("id",{mode:"bigint"}).primaryKey().generatedAlwaysAsIdentity();
const tenant=()=>bigint("establishment_id",{mode:"bigint"}).notNull();
const shop=()=>tenant().references(()=>establishments.id);
const instant=(name:string)=>timestamp(name,{withTimezone:true});
const created=()=>instant("created_at").notNull().default(sql`clock_timestamp()`);
const provider=()=>text("provider").notNull().default("mp");
export const mpAuthorizations=pgSchema("private").table("mp_authorizations",{
  establishmentId:shop().primaryKey(),ownerId:uuid("owner_id").notNull().references(()=>profiles.id),
  nonce:text("nonce").unique().notNull(),verifier:jsonb("verifier"),expiresAt:instant("expires_at").notNull(),
  consumedAt:instant("consumed_at"),
},t=>[index("mp_auth_owner").on(t.ownerId)]);
export const mpAccounts=pgTable("mp_accounts",{
  establishmentId:shop().primaryKey(),generation:uuid("generation").unique().notNull(),
  mpUserId:text("mp_user_id").notNull(),status:text("status").notNull(),tokens:jsonb("tokens"),
  tokenExpiresAt:instant("token_expires_at").notNull(),refreshClaim:uuid("refresh_claim"),refreshUntil:instant("refresh_until"),
},t=>[uniqueIndex("mp_one_collector").on(t.mpUserId).where(sql`status='active'`)]);
export const paymentAttempts=pgTable("payment_attempts",{
  id:id(),establishmentId:shop(),bookingId:bigint("booking_id",{mode:"bigint"}).notNull().unique(),provider:provider(),
  environment:text("environment").notNull().default("test"),accountGeneration:uuid("account_generation").notNull(),
  externalReference:uuid("external_reference").notNull().unique(),expectedCollectorId:text("expected_collector_id").notNull(),
  expectedAmount:numeric("expected_amount",{precision:12,scale:2}).notNull(),currency:text("currency").notNull().default("ARS"),
  ipHash:text("ip_hash").notNull(),mpPreferenceId:text("mp_preference_id").unique(),checkoutUrl:text("checkout_url"),
  status:text("status").notNull().default("created"),reconciliationStatus:text("reconciliation_status").notNull().default("pending"),
  createdAt:created(),nextCheck:instant("next_check").notNull().default(sql`clock_timestamp()+interval '10 minutes'`),
},t=>[unique().on(t.establishmentId,t.id,t.bookingId),
  foreignKey({columns:[t.establishmentId,t.bookingId],foreignColumns:[bookings.establishmentId,bookings.id]}),
  index("mp_attempt_ip").on(t.ipHash,t.createdAt),index("mp_attempt_check").on(t.nextCheck).where(sql`reconciliation_status='pending'`)]);
export const payments=pgTable("payments",{
  id:id(),establishmentId:tenant(),attemptId:bigint("attempt_id",{mode:"bigint"}).notNull(),
  bookingId:bigint("booking_id",{mode:"bigint"}).notNull(),provider:provider(),mpPaymentId:text("mp_payment_id").notNull(),
  paidAmount:numeric("paid_amount",{precision:16,scale:2}).notNull(),currency:text("currency").notNull(),
  status:text("status").notNull(),appliedAt:instant("applied_at"),
},t=>[unique().on(t.provider,t.mpPaymentId),unique().on(t.establishmentId,t.id),
  foreignKey({columns:[t.establishmentId,t.attemptId,t.bookingId],
    foreignColumns:[paymentAttempts.establishmentId,paymentAttempts.id,paymentAttempts.bookingId]}),
  uniqueIndex("mp_single_payment").on(t.bookingId).where(sql`applied_at IS NOT NULL`),index("mp_payments_attempt").on(t.attemptId)]);
export const paymentIncidents=pgTable("payment_incidents",{
  id:id(),establishmentId:tenant(),paymentId:bigint("payment_id",{mode:"bigint"}).notNull(),
  reason:text("reason").notNull(),status:text("status").notNull().default("open"),createdAt:created(),resolvedAt:instant("resolved_at"),
},t=>[unique().on(t.paymentId,t.reason),
  index("mp_unresolved_incidents").on(t.establishmentId).where(sql`status<>'resolved'`),
  foreignKey({columns:[t.establishmentId,t.paymentId],foreignColumns:[payments.establishmentId,payments.id]})]);
export const webhookEvents=pgTable("webhook_events",{
  id:id(),provider:provider(),externalEventId:text("external_event_id").notNull(),resourceId:text("resource_id").notNull(),
  accountContext:text("account_context").notNull(),payloadHash:text("payload_hash").notNull(),source:text("source").notNull(),
  status:text("status").notNull().default("received"),attempts:integer("attempts").notNull().default(0),
  claim:uuid("claim"),leaseUntil:instant("lease_until"),nextRunAt:instant("next_run_at").notNull().default(sql`clock_timestamp()`),
  processedAt:instant("processed_at"),createdAt:created(),
},t=>[unique().on(t.provider,t.externalEventId),index("mp_event_claim").on(t.status,t.nextRunAt,t.leaseUntil)]);
