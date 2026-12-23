import { z } from "zod";
import type { NotificationType } from "@/db/schema/notifications";

export const NOTIFICATION_PRIORITY_BY_TYPE: Record<NotificationType, number> = {
  client_dni_otp: 10,
  admin_establishment_pending: 25,
  establishment_moderation_result: 30,
  deposit_credit_issued: 30,
  booking_confirmed: 35,
  booking_cancelled: 35,
  booking_rescheduled: 35,
  booking_reminder: 70,
};

export const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9:._-]{8,160}$/;

export const recipientEmailSchema = z
  .email("El correo destinatario debe ser válido")
  .trim()
  .toLowerCase()
  .max(254, "El correo destinatario excede el límite permitido");

export const idempotencyKeySchema = z
  .string()
  .trim()
  .regex(
    IDEMPOTENCY_KEY_REGEX,
    "idempotencyKey debe tener entre 8 y 160 caracteres alfanuméricos o :._-",
  );

const nonEmptyShortText = (max = 120) => z.string().trim().min(1).max(max);

export const notificationPayloadSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("admin_establishment_pending"),
      establishmentName: nonEmptyShortText(100),
      establishmentSlug: nonEmptyShortText(60),
      categoryName: nonEmptyShortText(80),
      city: nonEmptyShortText(80),
      ownerDisplayName: nonEmptyShortText(120),
    })
    .strict(),
  z
    .object({
      type: z.literal("establishment_moderation_result"),
      establishmentName: nonEmptyShortText(100),
      decision: z.enum(["approved", "rejected", "suspended"]),
      reasonSummary: z.string().trim().max(240).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("booking_confirmed"),
      reference: z.uuid().optional(),
      establishmentName: nonEmptyShortText(100),
      professionalName: nonEmptyShortText(100),
      serviceName: nonEmptyShortText(120),
      startsAtLocalLabel: nonEmptyShortText(80),
      addressLabel: z.string().trim().max(180).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("booking_cancelled"),
      establishmentName: nonEmptyShortText(100),
      serviceName: nonEmptyShortText(120),
      startsAtLocalLabel: nonEmptyShortText(80),
      cancelledBy: z.enum(["client", "professional"]),
      creditIssued: z.boolean(),
      creditReview: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("booking_rescheduled"),
      establishmentName: nonEmptyShortText(100),
      professionalName: nonEmptyShortText(100),
      serviceName: nonEmptyShortText(120),
      previousStartsAtLocalLabel: nonEmptyShortText(80),
      newStartsAtLocalLabel: nonEmptyShortText(80),
    })
    .strict(),
  z
    .object({
      type: z.literal("booking_reminder"),
      establishmentName: nonEmptyShortText(100),
      professionalName: nonEmptyShortText(100),
      serviceName: nonEmptyShortText(120),
      startsAtLocalLabel: nonEmptyShortText(80),
      addressLabel: z.string().trim().max(180).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("deposit_credit_issued"),
      establishmentName: nonEmptyShortText(100),
      creditCode: z.string().trim().min(6).max(40),
      expiresAtLocalLabel: nonEmptyShortText(80),
    })
    .strict(),
  z
    .object({
      type: z.literal("client_dni_otp"),
      operation: z.enum(["link","login","change"]).optional(),
      otpCode: z.string().trim().regex(/^[0-9]{4,10}$/),
      expiresInMinutes: z.number().int().min(1).max(30),
    })
    .strict(),
]);

export type NotificationPayload = z.infer<typeof notificationPayloadSchema>;

export const decryptedNotificationEnvelopeSchema = z
  .object({
    recipient: recipientEmailSchema,
    payload: notificationPayloadSchema,
  })
  .strict();

export type DecryptedNotificationEnvelope = z.infer<
  typeof decryptedNotificationEnvelopeSchema
>;

export const cronDispatchBodySchema = z
  .object({
    limit: z.number().int().min(1).max(50).optional(),
    leaseSeconds: z.number().int().min(15).max(300).optional(),
  })
  .strict();

export function buildNotificationEnvelopeAad(
  idempotencyKey: string,
  type: NotificationType,
): string {
  return `notification_outbox:${idempotencyKey}:${type}`;
}

/**
 * Enmascara una dirección de correo para trazabilidad segura en dead_letter y logs
 * sin exponer PII completa (Ley 25.326 / ARCHITECTURE.md §7).
 */
export function maskEmailAddress(email: string): string {
  const normalized = recipientEmailSchema.parse(email);
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0) {
    return "***";
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (local.length === 1) {
    return `*@${domain}`;
  }
  if (local.length === 2) {
    return `${local[0]}*@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

/**
 * Calcula espera exponencial acotada en segundos para reintentos de outbox.
 * Respeta `Retry-After` del proveedor cuando es mayor al backoff base.
 */
export function computeRetryDelaySeconds(
  attemptNumber: number,
  retryAfterSeconds?: number | null,
): number {
  const safeAttempt = Math.max(1, Math.trunc(attemptNumber));
  const exponential = 30 * 2 ** (safeAttempt - 1);
  const candidate =
    typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds)
      ? Math.max(exponential, Math.trunc(retryAfterSeconds))
      : exponential;
  return Math.max(5, Math.min(3600, candidate));
}

export interface NotificationQueueHealth {
  readonly pendingDueCount: number;
  readonly processingCount: number;
  readonly abandonedProcessingCount: number;
  readonly deadLetterCount: number;
  readonly manualReviewCount: number;
  readonly oldestPendingAgeSeconds: number;
  readonly sentLast24hCount: number;
  readonly sentCurrentMonthCount: number;
  readonly quotaRateLimitedLastHourCount: number;
}

export interface NotificationQueueAlerts {
  readonly queueAgeWarning: boolean;
  readonly dailyQuotaWarning: boolean;
  readonly dailyQuotaCritical: boolean;
  readonly monthlyQuotaWarning: boolean;
  readonly monthlyQuotaCritical: boolean;
  readonly providerRateLimited: boolean;
  readonly manualReviewPending: boolean;
  readonly abandonedLeasesDetected: boolean;
}

// Umbrales operativos calibrados sobre Resend Free (100/día, 3.000/mes — ARCHITECTURE.md §9)
export const QUEUE_ALERT_THRESHOLDS = {
  oldestPendingAgeWarningSeconds: 300,
  dailyQuotaWarningCount: 80,
  dailyQuotaCriticalCount: 95,
  monthlyQuotaWarningCount: 2400,
  monthlyQuotaCriticalCount: 2850,
} as const;

export function evaluateNotificationQueueAlerts(
  health: NotificationQueueHealth,
): NotificationQueueAlerts {
  return {
    queueAgeWarning:
      health.oldestPendingAgeSeconds >=
      QUEUE_ALERT_THRESHOLDS.oldestPendingAgeWarningSeconds,
    dailyQuotaWarning:
      health.sentLast24hCount >= QUEUE_ALERT_THRESHOLDS.dailyQuotaWarningCount,
    dailyQuotaCritical:
      health.sentLast24hCount >= QUEUE_ALERT_THRESHOLDS.dailyQuotaCriticalCount,
    monthlyQuotaWarning:
      health.sentCurrentMonthCount >=
      QUEUE_ALERT_THRESHOLDS.monthlyQuotaWarningCount,
    monthlyQuotaCritical:
      health.sentCurrentMonthCount >=
      QUEUE_ALERT_THRESHOLDS.monthlyQuotaCriticalCount,
    providerRateLimited: health.quotaRateLimitedLastHourCount > 0,
    manualReviewPending: health.manualReviewCount > 0,
    abandonedLeasesDetected: health.abandonedProcessingCount > 0,
  };
}
