import "server-only";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { decryptAes256Gcm } from "@/lib/crypto";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import {
  claimNotificationOutboxBatch,
  completeNotificationDelivery,
  getNotificationQueueHealthForWorker,
  renewNotificationLease,
  type ClaimedNotificationOutboxItem,
  type NotificationEncryptionConfig,
} from "@/modules/notifications/outbox.repo";
import type { EmailTransport } from "@/modules/notifications/resend-transport";
import {
  buildNotificationEnvelopeAad,
  computeRetryDelaySeconds,
  decryptedNotificationEnvelopeSchema,
  evaluateNotificationQueueAlerts,
  type NotificationQueueAlerts,
  type NotificationQueueHealth,
} from "@/modules/notifications/schemas";
import { renderNotificationEmail } from "@/modules/notifications/templates";

const RESEND_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PRE_SEND_SAFETY_MARGIN_SECONDS = 15;

export type PreSendValidationResult =
  | { readonly proceed: true }
  | {
      readonly proceed: false;
      readonly reasonCode: string;
      readonly reasonSummary: string;
    };

export type NotificationPreSendValidator = (
  item: ClaimedNotificationOutboxItem,
) => Promise<PreSendValidationResult>;

export interface ProcessNotificationOutboxOptions {
  readonly transport: EmailTransport;
  readonly appUrl: string;
  readonly encryption: NotificationEncryptionConfig;
  readonly resolveDecryptionKey?: (keyVersion: number) => string;
  readonly limit?: number;
  readonly leaseSeconds?: number;
  readonly safetyMarginSeconds?: number;
  readonly onlyId?: bigint | null;
  readonly preSendValidator?: NotificationPreSendValidator;
  readonly now?: () => Date;
}

export interface ProcessNotificationOutboxSummary {
  readonly claimed: number;
  readonly sent: number;
  readonly retried: number;
  readonly cancelled: number;
  readonly deadLettered: number;
  readonly fenced: number;
  readonly queueHealth: NotificationQueueHealth;
  readonly alerts: NotificationQueueAlerts;
}

function isPastIdempotencyWindowForRetry(
  item: ClaimedNotificationOutboxItem,
  nowMs: number,
  safetyMarginMs: number,
): boolean {
  if (item.attempts <= 1 || !item.firstAttemptAt) {
    return false;
  }
  return (
    nowMs + safetyMarginMs >=
    item.firstAttemptAt.getTime() + RESEND_IDEMPOTENCY_WINDOW_MS
  );
}

/**
 * Despachador recuperable de `public.notification_outbox` (Fase 2.4 / M-06 / 2.4-H01..H03 / 2.4-M01..M02):
 * 1. Reclama DE A UNA fila justo antes de enviarla (`FOR UPDATE SKIP LOCKED`, `claim_token`, `lease_until`),
 *    evitando que filas posteriores de un lote lento venzan su lease esperando en memoria (2.4-H02).
 * 2. Excluye fail-closed notificaciones con `expectedBookingVersion` cuando no hay `preSendValidator` (2.4-M02).
 * 3. Aísla sobres malformados por fila hacia `dead_letter` sin revertir el resto del lote (2.4-M01).
 * 4. Antes del HTTP, revalida caducidad, margen de ventana de 24 h (en reintentos) y renueva/verifica
 *    condicionalmente el lease y `claim_token` en PostgreSQL si el margen restante es insuficiente (2.4-H02).
 * 5. Ejecuta Resend HTTP fuera de toda transacción SQL y persiste el resultado con fencing `claim_token`.
 */
export async function processNotificationOutboxBatch<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  options: ProcessNotificationOutboxOptions,
): Promise<ProcessNotificationOutboxSummary> {
  const nowFn = options.now ?? (() => new Date());
  const maxItems = options.onlyId
    ? 1
    : Math.max(1, Math.min(50, Math.trunc(options.limit ?? 10)));
  const leaseSeconds = Math.max(
    10,
    Math.min(300, Math.trunc(options.leaseSeconds ?? 60)),
  );
  const safetyMarginSeconds = Math.max(
    1,
    Math.min(
      Math.max(1, leaseSeconds - 1),
      Math.trunc(
        options.safetyMarginSeconds ?? DEFAULT_PRE_SEND_SAFETY_MARGIN_SECONDS,
      ),
    ),
  );
  const safetyMarginMs = safetyMarginSeconds * 1000;
  const includeBookingVersioned = Boolean(options.preSendValidator);

  const resolveKey =
    options.resolveDecryptionKey ??
    ((keyVersion: number) => {
      if (keyVersion !== options.encryption.keyVersion) {
        throw new Error(`Versión de clave no soportada: ${keyVersion}`);
      }
      return options.encryption.keyHex;
    });

  let claimed = 0;
  let sent = 0;
  let retried = 0;
  let cancelled = 0;
  let deadLettered = 0;
  let fenced = 0;

  for (let i = 0; i < maxItems; i++) {
    const claimedBatch = await claimNotificationOutboxBatch(db, {
      limit: 1,
      leaseSeconds,
      onlyId: options.onlyId ?? null,
      includeBookingVersioned,
      idempotencyMarginSeconds: safetyMarginSeconds,
    });

    if (claimedBatch.length === 0) {
      break;
    }

    const item = claimedBatch[0]!;
    claimed++;

    // 1. Defensa en profundidad (2.4-M02): nunca enviar fila con versión esperada sin validador
    if (item.expectedBookingVersion !== null && !options.preSendValidator) {
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "retry",
        errorCode: "BOOKING_VALIDATOR_REQUIRED",
        errorSummary:
          "Despacho diferido: falta validador de versión de reserva en este despachador.",
        retryAfterSeconds: 60,
        requiresManualReview: false,
      });
      if (!res.applied) {
        fenced++;
      } else if (res.finalStatus === "pending") {
        retried++;
      } else if (res.finalStatus === "cancelled") {
        cancelled++;
      } else {
        deadLettered++;
      }
      continue;
    }

    // 2. Comprobar caducidad antes de validar/descifrar
    if (item.expiresAt && item.expiresAt.getTime() <= nowFn().getTime()) {
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "cancelled",
        errorCode:
          item.type === "client_dni_otp"
            ? "EXPIRED_OTP_BEFORE_SEND"
            : "OBSOLETE_BEFORE_SEND",
        errorSummary:
          "Notificación vencida al momento del despacho; descartada sin enviar.",
      });
      if (!res.applied) {
        fenced++;
      } else {
        cancelled++;
      }
      continue;
    }

    // 3. Aislamiento por fila de sobres malformados (2.4-M01) sin abortar el lote
    if (item.envelopeMalformed || !item.encryptedEnvelope) {
      logger.error("notifications.envelope_malformed", {
        notificationId: item.id.toString(),
        type: item.type,
      });
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "dead_letter",
        errorCode: "ENVELOPE_MALFORMED",
        errorSummary:
          "Sobre cifrado malformado; fila aislada para revisión manual sin bloquear el lote.",
        requiresManualReview: true,
      });
      if (!res.applied) {
        fenced++;
      } else {
        deadLettered++;
      }
      continue;
    }

    // 4. Comprobar versión/cancelación del recurso de dominio antes de emitir HTTP
    if (options.preSendValidator) {
      let validation: PreSendValidationResult;
      try {
        validation = await options.preSendValidator(item);
      } catch (err) {
        logger.warn("notifications.presend_validation_error", {
          notificationId: item.id.toString(),
          type: item.type,
          ...toSafeErrorMetadata(err),
        });
        const res = await completeNotificationDelivery(db, {
          id: item.id,
          claimToken: item.claimToken,
          outcome: "retry",
          errorCode: "PRESEND_VALIDATION_ERROR",
          errorSummary:
            "Error temporal al validar vigencia del recurso antes del envío.",
          retryAfterSeconds: computeRetryDelaySeconds(item.attempts, null),
          requiresManualReview: false,
        });
        if (!res.applied) {
          fenced++;
        } else if (res.finalStatus === "pending") {
          retried++;
        } else if (res.finalStatus === "cancelled") {
          cancelled++;
        } else {
          deadLettered++;
        }
        continue;
      }

      if (!validation.proceed) {
        const res = await completeNotificationDelivery(db, {
          id: item.id,
          claimToken: item.claimToken,
          outcome: "cancelled",
          errorCode: validation.reasonCode,
          errorSummary: validation.reasonSummary,
        });
        if (!res.applied) {
          fenced++;
        } else {
          cancelled++;
        }
        continue;
      }
    }

    // 5. Descifrar sobre AES-256-GCM con AAD ligado a (idempotencyKey, type)
    let recipient: string;
    let subject: string;
    let html: string;
    let text: string;
    try {
      const keyHex = resolveKey(item.encryptedEnvelope.keyVersion);
      const plaintext = decryptAes256Gcm(item.encryptedEnvelope, {
        keyHex,
        aad: buildNotificationEnvelopeAad(item.idempotencyKey, item.type),
      });
      const parsedEnvelope = decryptedNotificationEnvelopeSchema.parse(
        JSON.parse(plaintext),
      );
      if (parsedEnvelope.payload.type !== item.type) {
        throw new Error("Discrepancia entre tipo del sobre y columna type");
      }
      recipient = parsedEnvelope.recipient;
      const rendered = renderNotificationEmail(parsedEnvelope.payload, {
        appUrl: options.appUrl,
      });
      subject = rendered.subject;
      html = rendered.html;
      text = rendered.text;
    } catch (err) {
      logger.error("notifications.envelope_decrypt_failed", {
        notificationId: item.id.toString(),
        type: item.type,
        ...toSafeErrorMetadata(err),
      });
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "dead_letter",
        errorCode: "ENVELOPE_DECRYPTION_FAILED",
        errorSummary:
          "No se pudo descifrar o validar el sobre de notificación; requiere revisión.",
        requiresManualReview: true,
      });
      if (!res.applied) {
        fenced++;
      } else {
        deadLettered++;
      }
      continue;
    }

    // 6. Revalidación pre-HTTP tras cualquier espera (2.4-H02):
    //    (a) caducidad con margen, (b) ventana de 24 h en reintentos, (c) titularidad/lease vivo
    const preHttpNowMs = nowFn().getTime();

    if (
      item.expiresAt &&
      item.expiresAt.getTime() <= preHttpNowMs + safetyMarginMs
    ) {
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "cancelled",
        errorCode:
          item.type === "client_dni_otp"
            ? "EXPIRED_OTP_BEFORE_SEND"
            : "OBSOLETE_BEFORE_SEND",
        errorSummary:
          "Notificación vencida antes de iniciar la petición HTTP; descartada sin enviar.",
      });
      if (!res.applied) {
        fenced++;
      } else {
        cancelled++;
      }
      continue;
    }

    if (isPastIdempotencyWindowForRetry(item, preHttpNowMs, safetyMarginMs)) {
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "dead_letter",
        errorCode: "RETRY_PAST_IDEMPOTENCY_WINDOW",
        errorSummary:
          "Reintento fuera de la ventana de idempotencia de 24 h antes de iniciar HTTP; requiere revisión manual.",
        requiresManualReview: true,
      });
      if (!res.applied) {
        fenced++;
      } else {
        deadLettered++;
      }
      continue;
    }

    // Si el lease restante es menor al margen de seguridad de la petición, verificar/renovar
    // condicionalmente en PostgreSQL; si perdimos titularidad, abortar SIN llamar a HTTP.
    // Tras una renovación positiva, reconsultar el reloj y volver a verificar caducidad,
    // ventana de 24 h y el `leaseUntil` efectivo devuelto antes de iniciar HTTP (2.4-H02).
    const initialLeaseUntilMs = item.leaseUntil.getTime();
    if (
      !Number.isFinite(initialLeaseUntilMs) ||
      preHttpNowMs + safetyMarginMs >= initialLeaseUntilMs
    ) {
      const renewal = await renewNotificationLease(db, {
        id: item.id,
        claimToken: item.claimToken,
        leaseSeconds,
        idempotencyMarginSeconds: safetyMarginSeconds,
      });

      if (!renewal.renewed) {
        if (renewal.reason === "EXPIRED") {
          const res = await completeNotificationDelivery(db, {
            id: item.id,
            claimToken: item.claimToken,
            outcome: "cancelled",
            errorCode:
              item.type === "client_dni_otp"
                ? "EXPIRED_OTP_BEFORE_SEND"
                : "OBSOLETE_BEFORE_SEND",
            errorSummary:
              "Notificación vencida al renovar el lease previo a HTTP; descartada.",
          });
          if (!res.applied) {
            fenced++;
          } else {
            cancelled++;
          }
        } else if (renewal.reason === "PAST_IDEMPOTENCY_WINDOW") {
          const res = await completeNotificationDelivery(db, {
            id: item.id,
            claimToken: item.claimToken,
            outcome: "dead_letter",
            errorCode: "RETRY_PAST_IDEMPOTENCY_WINDOW",
            errorSummary:
              "Reintento fuera de la ventana de 24 h al renovar lease previo a HTTP; requiere revisión manual.",
            requiresManualReview: true,
          });
          if (!res.applied) {
            fenced++;
          } else {
            deadLettered++;
          }
        } else {
          fenced++;
          logger.warn("notifications.pre_http_ownership_lost", {
            notificationId: item.id.toString(),
            type: item.type,
            reason: renewal.reason,
          });
        }
        continue;
      }

      const postRenewalNowMs = nowFn().getTime();

      if (
        item.expiresAt &&
        item.expiresAt.getTime() <= postRenewalNowMs + safetyMarginMs
      ) {
        const res = await completeNotificationDelivery(db, {
          id: item.id,
          claimToken: item.claimToken,
          outcome: "cancelled",
          errorCode:
            item.type === "client_dni_otp"
              ? "EXPIRED_OTP_BEFORE_SEND"
              : "OBSOLETE_BEFORE_SEND",
          errorSummary:
            "Notificación vencida tras renovar el lease previo a HTTP; descartada sin enviar.",
        });
        if (!res.applied) {
          fenced++;
        } else {
          cancelled++;
        }
        continue;
      }

      if (
        isPastIdempotencyWindowForRetry(item, postRenewalNowMs, safetyMarginMs)
      ) {
        const res = await completeNotificationDelivery(db, {
          id: item.id,
          claimToken: item.claimToken,
          outcome: "dead_letter",
          errorCode: "RETRY_PAST_IDEMPOTENCY_WINDOW",
          errorSummary:
            "Reintento fuera de la ventana de idempotencia de 24 h tras renovar el lease; requiere revisión manual.",
          requiresManualReview: true,
        });
        if (!res.applied) {
          fenced++;
        } else {
          deadLettered++;
        }
        continue;
      }

      const effectiveLeaseUntilMs = renewal.leaseUntil?.getTime() ?? Number.NaN;
      if (
        !Number.isFinite(effectiveLeaseUntilMs) ||
        postRenewalNowMs + safetyMarginMs >= effectiveLeaseUntilMs
      ) {
        const res = await completeNotificationDelivery(db, {
          id: item.id,
          claimToken: item.claimToken,
          outcome: "retry",
          errorCode: "PRE_HTTP_LEASE_MARGIN_INSUFFICIENT",
          errorSummary:
            "Margen de titularidad insuficiente tras renovar el lease previo a HTTP; trabajo devuelto para reintento seguro sin enviar.",
          retryAfterSeconds: 5,
          requiresManualReview: false,
        });
        if (!res.applied) {
          fenced++;
          logger.warn("notifications.pre_http_ownership_lost", {
            notificationId: item.id.toString(),
            type: item.type,
            reason: "POST_RENEWAL_LEASE_MARGIN_INSUFFICIENT",
          });
        } else if (res.finalStatus === "pending") {
          retried++;
        } else if (res.finalStatus === "cancelled") {
          cancelled++;
        } else {
          deadLettered++;
        }
        continue;
      }
    }

    // 7. Envío HTTP externo FUERA de toda transacción SQL usando Idempotency-Key estable
    const sendResult = await options.transport.send({
      to: recipient,
      subject,
      html,
      text,
      idempotencyKey: item.idempotencyKey,
    });

    // 8. Persistir resultado validando fencing token (claim_token)
    if (sendResult.status === "sent") {
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "sent",
        providerMessageId: sendResult.providerMessageId,
      });
      if (!res.applied) {
        fenced++;
        logger.warn("notifications.stale_claim_fenced", {
          notificationId: item.id.toString(),
          type: item.type,
          attemptedOutcome: "sent",
          currentStatus: res.finalStatus,
        });
      } else {
        sent++;
      }
      continue;
    }

    if (
      sendResult.status === "retryable_failure" ||
      sendResult.status === "uncertain_retryable"
    ) {
      const delaySeconds = computeRetryDelaySeconds(
        item.attempts,
        sendResult.retryAfterSeconds,
      );
      const res = await completeNotificationDelivery(db, {
        id: item.id,
        claimToken: item.claimToken,
        outcome: "retry",
        errorCode: sendResult.errorCode,
        errorSummary: sendResult.errorSummary,
        retryAfterSeconds: delaySeconds,
        requiresManualReview: sendResult.uncertain,
      });

      if (!res.applied) {
        fenced++;
        logger.warn("notifications.stale_claim_fenced", {
          notificationId: item.id.toString(),
          type: item.type,
          attemptedOutcome: "retry",
          currentStatus: res.finalStatus,
        });
      } else if (res.finalStatus === "pending") {
        retried++;
      } else if (res.finalStatus === "cancelled") {
        cancelled++;
      } else {
        deadLettered++;
      }
      continue;
    }

    // permanent_failure -> dead_letter inmediato sin reintentos inútiles
    const res = await completeNotificationDelivery(db, {
      id: item.id,
      claimToken: item.claimToken,
      outcome: "dead_letter",
      errorCode: sendResult.errorCode,
      errorSummary: sendResult.errorSummary,
      requiresManualReview: sendResult.requiresManualReview,
    });
    if (!res.applied) {
      fenced++;
      logger.warn("notifications.stale_claim_fenced", {
        notificationId: item.id.toString(),
        type: item.type,
        attemptedOutcome: "dead_letter",
        currentStatus: res.finalStatus,
      });
    } else {
      deadLettered++;
    }
  }

  const queueHealth = await getNotificationQueueHealthForWorker(db);
  const alerts = evaluateNotificationQueueAlerts(queueHealth);

  if (
    alerts.queueAgeWarning ||
    alerts.dailyQuotaWarning ||
    alerts.monthlyQuotaWarning ||
    alerts.providerRateLimited ||
    alerts.manualReviewPending ||
    alerts.abandonedLeasesDetected
  ) {
    logger.warn("notifications.queue_health_alert", {
      pendingDueCount: queueHealth.pendingDueCount,
      abandonedProcessingCount: queueHealth.abandonedProcessingCount,
      deadLetterCount: queueHealth.deadLetterCount,
      manualReviewCount: queueHealth.manualReviewCount,
      oldestPendingAgeSeconds: queueHealth.oldestPendingAgeSeconds,
      sentLast24hCount: queueHealth.sentLast24hCount,
      sentCurrentMonthCount: queueHealth.sentCurrentMonthCount,
      quotaRateLimitedLastHourCount: queueHealth.quotaRateLimitedLastHourCount,
      alerts,
    });
  }

  return {
    claimed,
    sent,
    retried,
    cancelled,
    deadLettered,
    fenced,
    queueHealth,
    alerts,
  };
}

/**
 * Despacho inmediato best-effort POST-COMMIT para notificaciones prioritarias (ej. OTP o alta al Admin).
 * Jamás reemplaza al Transactional Outbox: si falla o el transporte está deshabilitado,
 * la fila permanece persistida y recuperable para el programador periódico.
 */
export async function dispatchOutboxNotificationBestEffort<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  options: Omit<ProcessNotificationOutboxOptions, "limit" | "onlyId"> & {
    readonly notificationId: bigint;
  },
): Promise<{ readonly attempted: boolean; readonly sent: boolean }> {
  try {
    const summary = await processNotificationOutboxBatch(db, {
      ...options,
      limit: 1,
      onlyId: options.notificationId,
    });
    return {
      attempted: summary.claimed > 0,
      sent: summary.sent > 0,
    };
  } catch (err) {
    logger.warn("notifications.best_effort_dispatch_failed", {
      notificationId: options.notificationId.toString(),
      ...toSafeErrorMetadata(err),
    });
    return { attempted: false, sent: false };
  }
}
