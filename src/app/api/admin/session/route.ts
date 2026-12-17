import { NextResponse } from "next/server";
import { getRuntimeDb } from "@/db";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import {
  listRecentAuditLogs,
  recordAuditLog,
} from "@/modules/identity/audit.repo";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";
import { evaluateAuthorization } from "@/modules/identity/rbac";
import {
  getAuthenticatedActor,
  toAuthorizationActor,
} from "@/modules/identity/session";

export const dynamic = "force-dynamic";

function jsonNoStore(body: unknown, status: number): NextResponse {
  const response = NextResponse.json(body, { status });
  applyAuthNoCacheHeaders(response.headers);
  return response;
}

/**
 * Route Handler administrativo protegido (Fase 2.2 — RBAC deny-by-default + AAL2).
 * - Sin sesión válida -> 401 UNAUTHENTICATED.
 * - Usuario común o administrador en AAL1 / sin TOTP -> 403 con código seguro + auditoría.
 * - `platform_admin` verificado en AAL2 -> 200 con metadatos seguros y lectura RLS de auditoría.
 * Siempre incluye encabezados anti-caché estrictos (`Cache-Control: no-store`, `CDN-Cache-Control: no-store`).
 */
export async function GET() {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    return jsonNoStore(
      {
        error: "Autenticación requerida.",
        code: "UNAUTHENTICATED",
      },
      401,
    );
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.panel.access",
  );

  if (!decision.allowed) {
    try {
      await recordAuditLog(getRuntimeDb(), {
        actorUserId: actor.userId,
        actorAal: actor.aal,
        action: "admin.api_session.denied",
        targetType: "admin_route",
        targetId: "/api/admin/session",
        metadata: { reason: decision.reason },
      });
    } catch (err) {
      logger.warn("audit.record_failed", {
        action: "admin.api_session.denied",
        ...toSafeErrorMetadata(err),
      });
    }

    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return jsonNoStore(
        {
          error:
            "No pudimos verificar el estado del segundo factor en este momento. Intentá nuevamente.",
          code: "MFA_STATE_UNKNOWN",
        },
        503,
      );
    }

    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return jsonNoStore(
        {
          error:
            "Existe una inconsistencia MFA bloqueada pendiente de resolución administrativa fuera de banda.",
          code: "MFA_STATE_INCONSISTENT",
        },
        409,
      );
    }

    return jsonNoStore(
      {
        error: "Acceso administrativo denegado.",
        code: decision.reason,
      },
      403,
    );
  }

  try {
    const recentAudit = await listRecentAuditLogs(getRuntimeDb(), {
      actorUserId: actor.userId,
      actorAal: actor.aal,
      limit: 10,
    });

    return jsonNoStore(
      {
        ok: true,
        actor: {
          userId: actor.userId,
          platformRole: actor.platformRole,
          aal: actor.aal,
          verifiedTotpFactorCount: actor.verifiedTotpFactors.length,
        },
        recentAuditCount: recentAudit.length,
      },
      200,
    );
  } catch (err) {
    logger.error("admin.session_endpoint_failed", toSafeErrorMetadata(err));
    return jsonNoStore(
      {
        error: "No pudimos consultar el estado administrativo en este momento.",
        code: "INTERNAL_ERROR",
      },
      500,
    );
  }
}
