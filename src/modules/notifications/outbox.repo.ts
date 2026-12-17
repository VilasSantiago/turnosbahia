import "server-only";
import { sql, type SQLWrapper } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  runWithActorContext,
  runWithNotificationWorkerContext,
  type TransactionActorAal,
} from "@/db/context";
import type {
  NotificationChannel,
  NotificationStatus,
  NotificationType,
} from "@/db/schema/notifications";
import { encryptAes256Gcm, type EncryptedPayload } from "@/lib/crypto";
import {
  buildNotificationEnvelopeAad,
  idempotencyKeySchema,
  maskEmailAddress,
  NOTIFICATION_PRIORITY_BY_TYPE,
  notificationPayloadSchema,
  recipientEmailSchema,
  type NotificationPayload,
  type NotificationQueueHealth,
} from "@/modules/notifications/schemas";

export interface NotificationSqlExecutor {
  execute: (query: SQLWrapper) => Promise<unknown>;
}

export interface NotificationEncryptionConfig {
  readonly keyHex: string;
  readonly keyVersion: number;
}

export interface EnqueueNotificationParams {
  readonly idempotencyKey: string;
  readonly recipientEmail: string;
  readonly payload: NotificationPayload;
  readonly encryption: NotificationEncryptionConfig;
  readonly establishmentId?: bigint | null;
  readonly bookingId?: bigint | null;
  readonly expectedBookingVersion?: number | null;
  readonly priority?: number;
  readonly scheduledFor?: Date;
  readonly expiresAt?: Date | null;
  readonly maxAttempts?: number;
}

export interface EnqueueNotificationResult {
  readonly id: bigint;
  readonly enqueued: boolean;
}

export interface ClaimedNotificationOutboxItem {
  readonly id: bigint;
  readonly idempotencyKey: string;
  readonly establishmentId: bigint | null;
  readonly bookingId: bigint | null;
  readonly expectedBookingVersion: number | null;
  readonly type: NotificationType;
  readonly channel: NotificationChannel;
  readonly priority: number;
  readonly recipientMasked: string;
  readonly encryptedEnvelope: EncryptedPayload | null;
  readonly envelopeMalformed: boolean;
  readonly scheduledFor: Date;
  readonly expiresAt: Date | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly claimToken: string;
  readonly leaseUntil: Date;
  readonly firstAttemptAt: Date | null;
  readonly createdAt: Date;
}

export interface SanitizedDeadLetterItem {
  readonly id: bigint;
  readonly idempotencyKey: string;
  readonly establishmentId: bigint | null;
  readonly bookingId: bigint | null;
  readonly type: NotificationType;
  readonly channel: NotificationChannel;
  readonly priority: number;
  readonly recipientMasked: string;
  readonly status: NotificationStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly lastErrorCode: string | null;
  readonly lastError: string | null;
  readonly requiresManualReview: boolean;
  readonly scheduledFor: Date;
  readonly expiresAt: Date | null;
  readonly firstAttemptAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function toBigIntOrNull(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  return BigInt(String(value));
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function toDateOrNull(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return toDate(value);
}

function tryParseEnvelopeJson(raw: unknown): EncryptedPayload | null {
  let obj: Record<string, unknown> | null = null;
  try {
    const candidate = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      obj = candidate as Record<string, unknown>;
    }
  } catch {
    return null;
  }

  if (
    !obj ||
    typeof obj.ciphertext !== "string" ||
    obj.ciphertext.trim().length === 0 ||
    typeof obj.iv !== "string" ||
    obj.iv.trim().length === 0 ||
    typeof obj.authTag !== "string" ||
    obj.authTag.trim().length === 0 ||
    typeof obj.keyVersion !== "number" ||
    !Number.isInteger(obj.keyVersion) ||
    obj.keyVersion < 1
  ) {
    return null;
  }

  return {
    ciphertext: obj.ciphertext,
    iv: obj.iv,
    authTag: obj.authTag,
    keyVersion: obj.keyVersion,
  };
}

/**
 * Encola una notificación transaccionalmente dentro de la transacción de negocio activa
 * (`private.enqueue_notification`), cifrando destinatario y payload con AES-256-GCM + AAD.
 */
export async function enqueueNotificationInTransaction(
  tx: NotificationSqlExecutor,
  params: EnqueueNotificationParams,
): Promise<EnqueueNotificationResult> {
  const cleanKey = idempotencyKeySchema.parse(params.idempotencyKey);
  const normalizedEmail = recipientEmailSchema.parse(params.recipientEmail);
  const parsedPayload = notificationPayloadSchema.parse(params.payload);

  if (
    (parsedPayload.type === "client_dni_otp" ||
      parsedPayload.type === "booking_reminder") &&
    !params.expiresAt
  ) {
    throw new Error(
      `Las notificaciones de tipo ${parsedPayload.type} exigen expiresAt obligatorio.`,
    );
  }

  const priority =
    params.priority ?? NOTIFICATION_PRIORITY_BY_TYPE[parsedPayload.type];
  const maxAttempts = params.maxAttempts ?? 5;
  const scheduledForParam = params.scheduledFor
    ? params.scheduledFor.toISOString()
    : null;
  const maskedRecipient = maskEmailAddress(normalizedEmail);

  const envelope = encryptAes256Gcm(
    JSON.stringify({
      recipient: normalizedEmail,
      payload: parsedPayload,
    }),
    {
      keyHex: params.encryption.keyHex,
      keyVersion: params.encryption.keyVersion,
      aad: buildNotificationEnvelopeAad(cleanKey, parsedPayload.type),
    },
  );
  const envelopeJson = JSON.stringify(envelope);

  const establishmentIdParam =
    params.establishmentId !== undefined && params.establishmentId !== null
      ? params.establishmentId.toString()
      : null;
  const bookingIdParam =
    params.bookingId !== undefined && params.bookingId !== null
      ? params.bookingId.toString()
      : null;
  const expectedVersionParam =
    params.expectedBookingVersion !== undefined &&
    params.expectedBookingVersion !== null
      ? params.expectedBookingVersion
      : null;

  const rows = (await tx.execute(sql`
    SELECT id, enqueued
    FROM private.enqueue_notification(
      ${cleanKey}::text,
      ${parsedPayload.type}::text,
      ${maskedRecipient}::text,
      ${envelopeJson}::text::jsonb,
      ${establishmentIdParam}::bigint,
      ${bookingIdParam}::bigint,
      ${expectedVersionParam}::integer,
      ${priority}::smallint,
      ${scheduledForParam}::timestamptz,
      ${params.expiresAt ? params.expiresAt.toISOString() : null}::timestamptz,
      ${maxAttempts}::smallint
    )
  `)) as Array<{ id: string | number | bigint; enqueued: boolean }>;

  const row = rows[0];
  if (!row) {
    throw new Error("Respuesta vacía de private.enqueue_notification");
  }

  return {
    id: BigInt(row.id),
    enqueued: Boolean(row.enqueued),
  };
}

/**
 * Encola una notificación abriendo el contexto transaccional del actor (o anónimo si `actorUserId` es null).
 */
export async function enqueueNotification<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: EnqueueNotificationParams & {
    readonly actorUserId?: string | null;
    readonly actorAal?: TransactionActorAal;
  },
): Promise<EnqueueNotificationResult> {
  if (params.actorUserId) {
    return runWithActorContext(
      db,
      {
        userId: params.actorUserId,
        aal: params.actorAal ?? "aal1",
      },
      async (tx) => enqueueNotificationInTransaction(tx, params),
    );
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
    await tx.execute(sql`SELECT set_config('request.jwt.claim.sub', '', true)`);
    await tx.execute(sql`SELECT set_config('app.actor_aal', '', true)`);
    await tx.execute(sql`SELECT set_config('app.worker_scope', '', true)`);
    return enqueueNotificationInTransaction(tx, params);
  });
}

/**
 * Reclama un lote de notificaciones vencidas/recuperables con `FOR UPDATE SKIP LOCKED`,
 * asigna `claim_token` + `lease_until` y confirma la transacción antes de cualquier HTTP.
 */
export async function claimNotificationOutboxBatch<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params?: {
    readonly limit?: number;
    readonly leaseSeconds?: number;
    readonly onlyId?: bigint | null;
    readonly includeBookingVersioned?: boolean;
    readonly idempotencyMarginSeconds?: number;
  },
): Promise<ClaimedNotificationOutboxItem[]> {
  const limit = Math.max(1, Math.min(50, Math.trunc(params?.limit ?? 1)));
  const leaseSeconds = Math.max(
    10,
    Math.min(300, Math.trunc(params?.leaseSeconds ?? 60)),
  );
  const onlyIdParam =
    params?.onlyId !== undefined && params?.onlyId !== null
      ? params.onlyId.toString()
      : null;
  const includeBookingVersioned = Boolean(params?.includeBookingVersioned);
  const idempotencyMarginSeconds = Math.max(
    0,
    Math.min(300, Math.trunc(params?.idempotencyMarginSeconds ?? 15)),
  );

  return runWithNotificationWorkerContext(db, async (tx) => {
    const rows = (await tx.execute(sql`
      SELECT
        id,
        idempotency_key,
        establishment_id,
        booking_id,
        expected_booking_version,
        type,
        channel,
        priority,
        recipient_masked,
        encrypted_envelope,
        scheduled_for,
        expires_at,
        attempts,
        max_attempts,
        claim_token,
        lease_until,
        first_attempt_at,
        created_at
      FROM private.claim_notification_outbox_batch(
        ${limit}::integer,
        ${leaseSeconds}::integer,
        ${onlyIdParam}::bigint,
        ${includeBookingVersioned}::boolean,
        ${idempotencyMarginSeconds}::integer
      )
    `)) as unknown as Array<Record<string, unknown>>;

    return rows.map((row) => {
      const parsedEnvelope = tryParseEnvelopeJson(row.encrypted_envelope);
      return {
        id: BigInt(String(row.id)),
        idempotencyKey: String(row.idempotency_key),
        establishmentId: toBigIntOrNull(row.establishment_id),
        bookingId: toBigIntOrNull(row.booking_id),
        expectedBookingVersion: toNumberOrNull(row.expected_booking_version),
        type: String(row.type) as NotificationType,
        channel: String(row.channel) as NotificationChannel,
        priority: Number(row.priority),
        recipientMasked: String(row.recipient_masked),
        encryptedEnvelope: parsedEnvelope,
        envelopeMalformed: parsedEnvelope === null,
        scheduledFor: toDate(row.scheduled_for),
        expiresAt: toDateOrNull(row.expires_at),
        attempts: Number(row.attempts),
        maxAttempts: Number(row.max_attempts),
        claimToken: String(row.claim_token),
        leaseUntil: toDate(row.lease_until),
        firstAttemptAt: toDateOrNull(row.first_attempt_at),
        createdAt: toDate(row.created_at),
      };
    });
  });
}

export interface RenewNotificationLeaseResult {
  readonly renewed: boolean;
  readonly leaseUntil: Date | null;
  readonly reason:
    | "OK"
    | "NOT_FOUND"
    | "OWNERSHIP_LOST"
    | "EXPIRED"
    | "PAST_IDEMPOTENCY_WINDOW";
}

/**
 * Renueva condicionalmente el lease de una notificación en `processing` verificando
 * estado, `claim_token`, `expires_at` y margen de la ventana de 24 h antes de HTTP (2.4-H02).
 */
export async function renewNotificationLease<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    readonly id: bigint;
    readonly claimToken: string;
    readonly leaseSeconds?: number;
    readonly idempotencyMarginSeconds?: number;
  },
): Promise<RenewNotificationLeaseResult> {
  const leaseSeconds = Math.max(
    10,
    Math.min(300, Math.trunc(params.leaseSeconds ?? 60)),
  );
  const idempotencyMarginSeconds = Math.max(
    0,
    Math.min(300, Math.trunc(params.idempotencyMarginSeconds ?? 15)),
  );

  return runWithNotificationWorkerContext(db, async (tx) => {
    const rows = (await tx.execute(sql`
      SELECT renewed, lease_until, reason
      FROM private.renew_notification_lease(
        ${params.id.toString()}::bigint,
        ${params.claimToken}::uuid,
        ${leaseSeconds}::integer,
        ${idempotencyMarginSeconds}::integer
      )
    `)) as unknown as Array<{
      renewed: boolean;
      lease_until: unknown;
      reason: string;
    }>;

    const row = rows[0];
    if (!row) {
      throw new Error("Respuesta vacía de private.renew_notification_lease");
    }

    return {
      renewed: Boolean(row.renewed),
      leaseUntil: toDateOrNull(row.lease_until),
      reason: String(row.reason) as RenewNotificationLeaseResult["reason"],
    };
  });
}

export interface CompleteNotificationDeliveryParams {
  readonly id: bigint;
  readonly claimToken: string;
  readonly outcome: "sent" | "retry" | "cancelled" | "dead_letter";
  readonly providerMessageId?: string | null;
  readonly errorCode?: string | null;
  readonly errorSummary?: string | null;
  readonly retryAfterSeconds?: number | null;
  readonly requiresManualReview?: boolean;
}

export interface CompleteNotificationDeliveryResult {
  readonly applied: boolean;
  readonly finalStatus: string;
}

/**
 * Persiste el resultado del intento verificando el fencing token (`claimToken`).
 * Si otro worker ya reclamó el registro tras vencer el lease, devuelve `applied: false`.
 */
export async function completeNotificationDelivery<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: CompleteNotificationDeliveryParams,
): Promise<CompleteNotificationDeliveryResult> {
  return runWithNotificationWorkerContext(db, async (tx) => {
    const rows = (await tx.execute(sql`
      SELECT applied, final_status
      FROM private.complete_notification_delivery(
        ${params.id.toString()}::bigint,
        ${params.claimToken}::uuid,
        ${params.outcome}::text,
        ${params.providerMessageId ?? null}::text,
        ${params.errorCode ?? null}::text,
        ${params.errorSummary ?? null}::text,
        ${params.retryAfterSeconds ?? null}::integer,
        ${params.requiresManualReview ?? false}::boolean
      )
    `)) as unknown as Array<{ applied: boolean; final_status: string }>;

    const row = rows[0];
    if (!row) {
      throw new Error("Respuesta vacía de private.complete_notification_delivery");
    }

    return {
      applied: Boolean(row.applied),
      finalStatus: String(row.final_status),
    };
  });
}

/**
 * Cancela notificaciones pendientes de una reserva dentro de la transacción de negocio activa.
 */
export async function cancelPendingNotificationsInTransaction(
  tx: NotificationSqlExecutor,
  params: {
    readonly establishmentId: bigint;
    readonly bookingId: bigint;
    readonly types: readonly NotificationType[];
    readonly reasonCode?: string;
  },
): Promise<number> {
  if (params.types.length === 0) {
    return 0;
  }

  const typesArraySql = sql`ARRAY[${sql.join(
    params.types.map((t) => sql`${t}::text`),
    sql`, `,
  )}]::text[]`;

  const rows = (await tx.execute(sql`
    SELECT private.cancel_pending_notifications(
      ${params.establishmentId.toString()}::bigint,
      ${params.bookingId.toString()}::bigint,
      ${typesArraySql},
      ${params.reasonCode ?? "CANCELLED_BY_WORKFLOW"}::text
    ) AS cancelled_count
  `)) as Array<{ cancelled_count: number | string }>;

  return Number(rows[0]?.cancelled_count ?? 0);
}

export async function cancelPendingNotifications<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    readonly actorUserId: string;
    readonly actorAal?: TransactionActorAal;
    readonly establishmentId: bigint;
    readonly bookingId: bigint;
    readonly types: readonly NotificationType[];
    readonly reasonCode?: string;
  },
): Promise<number> {
  return runWithActorContext(
    db,
    { userId: params.actorUserId, aal: params.actorAal ?? "aal1" },
    async (tx) => cancelPendingNotificationsInTransaction(tx, params),
  );
}

/**
 * Lista notificaciones en `dead_letter` estrictamente saneadas (sin `encrypted_envelope` ni correos completos).
 * Autorizado exclusivamente para `platform_admin` verificado en `AAL2`.
 */
export async function listSanitizedDeadLetterNotifications<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    readonly actorUserId: string;
    readonly actorAal: TransactionActorAal;
    readonly limit?: number;
  },
): Promise<SanitizedDeadLetterItem[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(params.limit ?? 50)));

  return runWithActorContext(
    db,
    { userId: params.actorUserId, aal: params.actorAal },
    async (tx) => {
      const rows = (await tx.execute(sql`
        SELECT
          id,
          idempotency_key,
          establishment_id,
          booking_id,
          type,
          channel,
          priority,
          recipient_masked,
          status,
          attempts,
          max_attempts,
          last_error_code,
          last_error,
          requires_manual_review,
          scheduled_for,
          expires_at,
          first_attempt_at,
          created_at,
          updated_at
        FROM private.list_dead_letter_notifications(${safeLimit}::integer)
      `)) as unknown as Array<Record<string, unknown>>;

      return rows.map((row) => ({
        id: BigInt(String(row.id)),
        idempotencyKey: String(row.idempotency_key),
        establishmentId: toBigIntOrNull(row.establishment_id),
        bookingId: toBigIntOrNull(row.booking_id),
        type: String(row.type) as NotificationType,
        channel: String(row.channel) as NotificationChannel,
        priority: Number(row.priority),
        recipientMasked: String(row.recipient_masked),
        status: String(row.status) as NotificationStatus,
        attempts: Number(row.attempts),
        maxAttempts: Number(row.max_attempts),
        lastErrorCode:
          row.last_error_code !== null && row.last_error_code !== undefined
            ? String(row.last_error_code)
            : null,
        lastError:
          row.last_error !== null && row.last_error !== undefined
            ? String(row.last_error)
            : null,
        requiresManualReview: Boolean(row.requires_manual_review),
        scheduledFor: toDate(row.scheduled_for),
        expiresAt: toDateOrNull(row.expires_at),
        firstAttemptAt: toDateOrNull(row.first_attempt_at),
        createdAt: toDate(row.created_at),
        updatedAt: toDate(row.updated_at),
      }));
    },
  );
}

function mapQueueHealthRow(
  row: Record<string, unknown> | undefined,
): NotificationQueueHealth {
  return {
    pendingDueCount: Number(row?.pending_due_count ?? 0),
    processingCount: Number(row?.processing_count ?? 0),
    abandonedProcessingCount: Number(row?.abandoned_processing_count ?? 0),
    deadLetterCount: Number(row?.dead_letter_count ?? 0),
    manualReviewCount: Number(row?.manual_review_count ?? 0),
    oldestPendingAgeSeconds: Number(row?.oldest_pending_age_seconds ?? 0),
    sentLast24hCount: Number(row?.sent_last_24h_count ?? 0),
    sentCurrentMonthCount: Number(row?.sent_current_month_count ?? 0),
    quotaRateLimitedLastHourCount: Number(
      row?.quota_rate_limited_last_hour_count ?? 0,
    ),
  };
}

export async function getNotificationQueueHealthForAdmin<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: {
    readonly actorUserId: string;
    readonly actorAal: TransactionActorAal;
  },
): Promise<NotificationQueueHealth> {
  return runWithActorContext(
    db,
    { userId: params.actorUserId, aal: params.actorAal },
    async (tx) => {
      const rows = (await tx.execute(sql`
        SELECT * FROM private.get_notification_queue_health()
      `)) as unknown as Array<Record<string, unknown>>;
      return mapQueueHealthRow(rows[0]);
    },
  );
}

export async function getNotificationQueueHealthForWorker<
  TSchema extends Record<string, unknown>,
>(db: PostgresJsDatabase<TSchema>): Promise<NotificationQueueHealth> {
  return runWithNotificationWorkerContext(db, async (tx) => {
    const rows = (await tx.execute(sql`
      SELECT * FROM private.get_notification_queue_health()
    `)) as unknown as Array<Record<string, unknown>>;
    return mapQueueHealthRow(rows[0]);
  });
}
