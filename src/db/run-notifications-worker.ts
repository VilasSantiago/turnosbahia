/**
 * Ejecutor local / externo CLI para invocar el endpoint protegido de despacho
 * `POST /api/internal/cron/notifications` (H-05 — independiente de Vercel Hobby).
 *
 * Uso:
 *   APP_URL=http://127.0.0.1:3000 CRON_SECRET=... npx tsx src/db/run-notifications-worker.ts --limit 20
 *
 * Nunca importar desde el runtime web (`eslint.config.mjs`).
 */
import { logger, toSafeErrorMetadata } from "../lib/logger";

export interface RunNotificationsWorkerParams {
  readonly appUrl: string;
  readonly cronSecret: string;
  readonly limit?: number;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface ValidatedCronDispatchSummary {
  readonly ok: true;
  readonly claimed: number;
  readonly sent: number;
  readonly retried: number;
  readonly cancelled: number;
  readonly deadLettered: number;
  readonly fenced: number;
}

export type WorkerErrorCode =
  | "UNEXPECTED_REDIRECT"
  | "HTTP_ERROR"
  | "NON_JSON_RESPONSE"
  | "INVALID_JSON_BODY"
  | "INVALID_RESPONSE_CONTRACT";

export type RunNotificationsWorkerResult =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly summary: ValidatedCronDispatchSummary;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly errorCode: WorkerErrorCode;
      readonly summary: null;
    };

function isNonNegativeSafeInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0
  );
}

function validateCronDispatchSummary(
  payload: unknown,
): ValidatedCronDispatchSummary | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const obj = payload as Record<string, unknown>;
  if (obj.ok !== true) {
    return null;
  }
  if (
    !isNonNegativeSafeInt(obj.claimed) ||
    !isNonNegativeSafeInt(obj.sent) ||
    !isNonNegativeSafeInt(obj.retried) ||
    !isNonNegativeSafeInt(obj.cancelled) ||
    !isNonNegativeSafeInt(obj.deadLettered) ||
    !isNonNegativeSafeInt(obj.fenced)
  ) {
    return null;
  }

  return {
    ok: true,
    claimed: obj.claimed,
    sent: obj.sent,
    retried: obj.retried,
    cancelled: obj.cancelled,
    deadLettered: obj.deadLettered,
    fenced: obj.fenced,
  };
}

/**
 * Invoca `POST /api/internal/cron/notifications` exigiendo contrato estricto de éxito
 * (HTTP 200, JSON válido, `ok: true`, contadores enteros no negativos y sin redirecciones, 2.4-M04).
 */
export async function invokeNotificationsCronEndpoint(
  params: RunNotificationsWorkerParams,
): Promise<RunNotificationsWorkerResult> {
  const baseUrl = params.appUrl.trim().replace(/\/+$/, "");
  if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
    throw new Error("APP_URL inválida para ejecutor de notificaciones.");
  }
  if (!params.cronSecret || params.cronSecret.length < 32) {
    throw new Error("CRON_SECRET obligatoria (>= 32 caracteres).");
  }

  const limit = Math.max(1, Math.min(50, Math.trunc(params.limit ?? 20)));
  const timeoutMs = Math.max(1000, Math.min(60_000, params.timeoutMs ?? 20_000));
  const fetchFn = params.fetchImpl ?? fetch;

  const response = await fetchFn(`${baseUrl}/api/internal/cron/notifications`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.cronSecret}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ limit }),
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (response.status >= 300 && response.status < 400) {
    return {
      ok: false,
      status: response.status,
      errorCode: "UNEXPECTED_REDIRECT",
      summary: null,
    };
  }

  if (response.status !== 200) {
    return {
      ok: false,
      status: response.status,
      errorCode: "HTTP_ERROR",
      summary: null,
    };
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return {
      ok: false,
      status: response.status,
      errorCode: "NON_JSON_RESPONSE",
      summary: null,
    };
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      errorCode: "INVALID_JSON_BODY",
      summary: null,
    };
  }

  const validated = validateCronDispatchSummary(parsed);
  if (!validated) {
    return {
      ok: false,
      status: response.status,
      errorCode: "INVALID_RESPONSE_CONTRACT",
      summary: null,
    };
  }

  return {
    ok: true,
    status: 200,
    summary: validated,
  };
}

function parseLimitArg(argv: string[]): number {
  const idx = argv.indexOf("--limit");
  if (idx === -1) return 20;
  const raw = argv[idx + 1];
  if (!raw || !/^[0-9]{1,2}$/.test(raw)) {
    throw new Error("Uso: --limit <1..50>");
  }
  const parsed = Number.parseInt(raw, 10);
  if (parsed < 1 || parsed > 50) {
    throw new Error("limit debe estar entre 1 y 50.");
  }
  return parsed;
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("run-notifications-worker.ts");

if (isDirectExecution) {
  (async () => {
    const appUrl = process.env.APP_URL?.trim() ?? "";
    const cronSecret = process.env.CRON_SECRET?.trim() ?? "";
    const limit = parseLimitArg(process.argv.slice(2));

    const result = await invokeNotificationsCronEndpoint({
      appUrl,
      cronSecret,
      limit,
    });

    if (!result.ok) {
      logger.error("worker.notifications_run_failed", {
        status: result.status,
        errorCode: result.errorCode,
      });
      process.exit(1);
    }

    logger.info("worker.notifications_run_ok", {
      status: result.status,
      claimed: result.summary.claimed,
      sent: result.summary.sent,
      retried: result.summary.retried,
      cancelled: result.summary.cancelled,
      deadLettered: result.summary.deadLettered,
      fenced: result.summary.fenced,
    });
  })().catch((err) => {
    logger.error("worker.notifications_run_error", toSafeErrorMetadata(err));
    process.exit(1);
  });
}
