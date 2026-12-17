import { NextResponse, type NextRequest } from "next/server";
import { getRuntimeDb } from "@/db";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { recordAuditLog } from "@/modules/identity/audit.repo";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";
import { evaluateAuthorization } from "@/modules/identity/rbac";
import {
  getAuthenticatedActor,
  toAuthorizationActor,
} from "@/modules/identity/session";
import {
  getNotificationQueueHealthForAdmin,
  listSanitizedDeadLetterNotifications,
} from "@/modules/notifications/outbox.repo";
import { evaluateNotificationQueueAlerts } from "@/modules/notifications/schemas";

export const dynamic = "force-dynamic";

function jsonNoStore(body: unknown, status: number): NextResponse {
  const response = NextResponse.json(body, { status });
  applyAuthNoCacheHeaders(response.headers);
  return response;
}

/**
 * Exposición saneada de `dead_letter` y alertas operativas de cola/cuota (ARCHITECTURE.md §7).
 * Requiere `platform_admin` verificado con `AAL2`. Nunca expone sobres cifrados ni correos completos.
 */
export async function GET(request: NextRequest) {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    return jsonNoStore(
      { error: "Autenticación requerida.", code: "UNAUTHENTICATED" },
      401,
    );
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.incidents.manage",
  );

  if (!decision.allowed) {
    try {
      await recordAuditLog(getRuntimeDb(), {
        actorUserId: actor.userId,
        actorAal: actor.aal,
        action: "admin.notifications_dead_letter.denied",
        targetType: "admin_route",
        targetId: "/api/admin/notifications/dead-letter",
        metadata: { reason: decision.reason },
      });
    } catch (err) {
      logger.warn("audit.record_failed", {
        action: "admin.notifications_dead_letter.denied",
        ...toSafeErrorMetadata(err),
      });
    }

    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return jsonNoStore(
        {
          error:
            "No pudimos verificar el estado del segundo factor en este momento.",
          code: "MFA_STATE_UNKNOWN",
        },
        503,
      );
    }

    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return jsonNoStore(
        {
          error:
            "Existe una inconsistencia MFA bloqueada pendiente de resolución fuera de banda.",
          code: "MFA_STATE_INCONSISTENT",
        },
        409,
      );
    }

    return jsonNoStore(
      { error: "Acceso administrativo denegado.", code: decision.reason },
      403,
    );
  }

  const limitParam = request.nextUrl.searchParams.get("limit");
  let limit = 50;
  if (limitParam !== null) {
    if (!/^[0-9]{1,3}$/.test(limitParam)) {
      return jsonNoStore(
        { error: "Parámetro limit inválido.", code: "INVALID_QUERY" },
        400,
      );
    }
    const parsedLimit = Number.parseInt(limitParam, 10);
    if (parsedLimit < 1 || parsedLimit > 100) {
      return jsonNoStore(
        { error: "limit debe estar entre 1 y 100.", code: "INVALID_QUERY" },
        400,
      );
    }
    limit = parsedLimit;
  }

  try {
    const db = getRuntimeDb();
    const [items, queueHealth] = await Promise.all([
      listSanitizedDeadLetterNotifications(db, {
        actorUserId: actor.userId,
        actorAal: actor.aal,
        limit,
      }),
      getNotificationQueueHealthForAdmin(db, {
        actorUserId: actor.userId,
        actorAal: actor.aal,
      }),
    ]);

    const alerts = evaluateNotificationQueueAlerts(queueHealth);

    return jsonNoStore(
      {
        ok: true,
        deadLetter: items.map((item) => ({
          id: item.id.toString(),
          idempotencyKey: item.idempotencyKey,
          establishmentId: item.establishmentId?.toString() ?? null,
          bookingId: item.bookingId?.toString() ?? null,
          type: item.type,
          channel: item.channel,
          priority: item.priority,
          recipientMasked: item.recipientMasked,
          status: item.status,
          attempts: item.attempts,
          maxAttempts: item.maxAttempts,
          lastErrorCode: item.lastErrorCode,
          lastError: item.lastError,
          requiresManualReview: item.requiresManualReview,
          scheduledFor: item.scheduledFor.toISOString(),
          expiresAt: item.expiresAt?.toISOString() ?? null,
          firstAttemptAt: item.firstAttemptAt?.toISOString() ?? null,
          createdAt: item.createdAt.toISOString(),
          updatedAt: item.updatedAt.toISOString(),
        })),
        queueHealth,
        alerts,
      },
      200,
    );
  } catch (err) {
    logger.error(
      "admin.notifications_dead_letter_failed",
      toSafeErrorMetadata(err),
    );
    return jsonNoStore(
      {
        error: "No pudimos consultar la cola de notificaciones en este momento.",
        code: "INTERNAL_ERROR",
      },
      500,
    );
  }
}
