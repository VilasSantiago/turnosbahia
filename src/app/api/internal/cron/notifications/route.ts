import { NextResponse, type NextRequest } from "next/server";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";
import { verifyCronAuthorizationHeader } from "@/modules/notifications/cron-auth";
import { validateNotice } from "@/modules/bookings/repo";
import { processNotificationOutboxBatch } from "@/modules/notifications/dispatcher";
import { createResendHttpTransport } from "@/modules/notifications/resend-transport";
import { cronDispatchBodySchema } from "@/modules/notifications/schemas";

export const dynamic = "force-dynamic";

function jsonNoStore(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): NextResponse {
  const response = NextResponse.json(body, { status });
  applyAuthNoCacheHeaders(response.headers);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      response.headers.set(k, v);
    }
  }
  return response;
}

/**
 * Endpoint interno de despacho de `notification_outbox` invocado por un programador
 * independiente de Vercel Hobby (H-05) o el ejecutor local de pruebas (`CRON_SECRET`).
 */
export async function POST(request: NextRequest) {
  const env = getRuntimeEnv();

  const authorized = verifyCronAuthorizationHeader(
    request.headers.get("authorization"),
    env.CRON_SECRET,
  );
  if (!authorized) {
    return jsonNoStore(
      { ok: false, code: "UNAUTHORIZED" },
      401,
    );
  }

  if (
    env.EMAIL_TRANSPORT_MODE !== "resend" ||
    !env.RESEND_API_KEY ||
    !env.RESEND_FROM_EMAIL
  ) {
    return jsonNoStore(
      {
        ok: false,
        code: "EMAIL_TRANSPORT_DISABLED",
        error:
          "El transporte de correo transaccional no está habilitado en este entorno.",
      },
      503,
    );
  }

  let limit = 20;
  let leaseSeconds = 60;
  const rawText = (await request.text()).trim();
  if (rawText.length > 1024) {
    return jsonNoStore({ ok: false, code: "PAYLOAD_TOO_LARGE" }, 413);
  }
  if (rawText.length > 0) {
    try {
      const rawBody: unknown = JSON.parse(rawText);
      const parsed = cronDispatchBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        return jsonNoStore({ ok: false, code: "INVALID_BODY" }, 400);
      }
      if (parsed.data.limit !== undefined) limit = parsed.data.limit;
      if (parsed.data.leaseSeconds !== undefined) {
        leaseSeconds = parsed.data.leaseSeconds;
      }
    } catch {
      return jsonNoStore({ ok: false, code: "INVALID_JSON" }, 400);
    }
  }

  try {
    const transport = createResendHttpTransport({
      apiKey: env.RESEND_API_KEY,
      fromEmail: env.RESEND_FROM_EMAIL,
      apiBaseUrl: env.RESEND_API_BASE_URL,
    });

    const summary = await processNotificationOutboxBatch(getRuntimeDb(), {
      transport,
      preSendValidator: validateNotice(getRuntimeDb()),
      appUrl: env.APP_URL,
      encryption: {
        keyHex: env.ENCRYPTION_KEY,
        keyVersion: env.ENCRYPTION_KEY_VERSION,
      },
      limit,
      leaseSeconds,
    });

    return jsonNoStore(
      {
        ok: true,
        claimed: summary.claimed,
        sent: summary.sent,
        retried: summary.retried,
        cancelled: summary.cancelled,
        deadLettered: summary.deadLettered,
        fenced: summary.fenced,
        queueHealth: summary.queueHealth,
        alerts: summary.alerts,
      },
      200,
    );
  } catch (err) {
    logger.error("cron.notifications_dispatch_failed", toSafeErrorMetadata(err));
    return jsonNoStore(
      { ok: false, code: "INTERNAL_ERROR" },
      500,
    );
  }
}

export async function GET() {
  return jsonNoStore(
    { ok: false, code: "METHOD_NOT_ALLOWED" },
    405,
    { Allow: "POST" },
  );
}
