import "server-only";

export interface SendEmailRequest {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

export type SendEmailResult =
  | {
      readonly status: "sent";
      readonly providerMessageId: string;
    }
  | {
      readonly status: "retryable_failure";
      readonly errorCode:
        | "PROVIDER_RATE_LIMITED"
        | "PROVIDER_QUOTA_EXCEEDED";
      readonly errorSummary: string;
      readonly retryAfterSeconds: number | null;
      readonly uncertain: false;
    }
  | {
      readonly status: "uncertain_retryable";
      readonly errorCode:
        | "PROVIDER_TIMEOUT"
        | "PROVIDER_NETWORK_ERROR"
        | "PROVIDER_SERVER_ERROR"
        | "PROVIDER_CONCURRENT_IDEMPOTENT_REQUEST"
        | "PROVIDER_MALFORMED_RESPONSE";
      readonly errorSummary: string;
      readonly retryAfterSeconds: number | null;
      readonly uncertain: true;
    }
  | {
      readonly status: "permanent_failure";
      readonly errorCode:
        | "PROVIDER_AUTH_ERROR"
        | "PROVIDER_VALIDATION_ERROR"
        | "PROVIDER_IDEMPOTENT_PAYLOAD_MISMATCH"
        | "PROVIDER_IDEMPOTENCY_CONFLICT"
        | "PROVIDER_CLIENT_ERROR";
      readonly errorSummary: string;
      readonly requiresManualReview: boolean;
    };

export interface EmailTransport {
  readonly providerName: "resend";
  send(request: SendEmailRequest): Promise<SendEmailResult>;
}

export interface ResendHttpTransportOptions {
  readonly apiKey: string;
  readonly fromEmail: string;
  readonly apiBaseUrl: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^[0-9]+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    return Number.isFinite(secs) && secs >= 0 ? Math.min(secs, 3600) : null;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const diffSecs = Math.ceil((dateMs - Date.now()) / 1000);
    return Math.max(1, Math.min(diffSecs, 3600));
  }
  return null;
}

async function readSafeJsonObject(
  response: Response,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Transporte HTTP oficial de Resend (`POST /emails`) con Node.js 24 `fetch` nativo,
 * cero dependencias externas adicionales, `Idempotency-Key` estable por notificación
 * (ventana de 24 h) y clasificación fail-closed de timeouts, cuota y respuestas inciertas.
 */
export function createResendHttpTransport(
  options: ResendHttpTransportOptions,
): EmailTransport {
  const baseUrl = options.apiBaseUrl.replace(/\/+$/, "");
  const timeoutMs = Math.max(1000, Math.min(30_000, options.timeoutMs ?? 10_000));
  const fetchFn = options.fetchImpl ?? fetch;

  return {
    providerName: "resend",
    async send(request: SendEmailRequest): Promise<SendEmailResult> {
      let response: Response;
      try {
        response = await fetchFn(`${baseUrl}/emails`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": request.idempotencyKey,
          },
          body: JSON.stringify({
            from: `Turnos Bahía <${options.fromEmail}>`,
            to: [request.to],
            subject: request.subject,
            html: request.html,
            text: request.text,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const isTimeout =
          err instanceof Error &&
          (err.name === "TimeoutError" || err.name === "AbortError");
        return {
          status: "uncertain_retryable",
          errorCode: isTimeout ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR",
          errorSummary: isTimeout
            ? "Timeout al esperar respuesta de Resend; resultado de entrega incierto."
            : "Error de red al invocar Resend; resultado de entrega incierto.",
          retryAfterSeconds: null,
          uncertain: true,
        };
      }

      if (response.status === 200 || response.status === 201) {
        const body = await readSafeJsonObject(response);
        const messageId =
          typeof body?.id === "string" ? body.id.trim() : "";
        if (messageId.length >= 2 && messageId.length <= 160) {
          return { status: "sent", providerMessageId: messageId };
        }
        return {
          status: "uncertain_retryable",
          errorCode: "PROVIDER_MALFORMED_RESPONSE",
          errorSummary:
            "Resend respondió éxito HTTP sin identificador de mensaje válido; resultado incierto.",
          retryAfterSeconds: null,
          uncertain: true,
        };
      }

      if (response.status === 429) {
        const body = await readSafeJsonObject(response);
        const errorName =
          typeof body?.name === "string" ? body.name.toLowerCase() : "";
        const isQuota =
          errorName.includes("quota") ||
          errorName.includes("daily_quota") ||
          errorName.includes("monthly_quota");
        return {
          status: "retryable_failure",
          errorCode: isQuota
            ? "PROVIDER_QUOTA_EXCEEDED"
            : "PROVIDER_RATE_LIMITED",
          errorSummary: isQuota
            ? "Cuota de envío de Resend alcanzada; reintento diferido."
            : "Límite de tasa temporal de Resend alcanzado; reintento diferido.",
          retryAfterSeconds: parseRetryAfterSeconds(
            response.headers.get("retry-after"),
          ),
          uncertain: false,
        };
      }

      if (response.status === 409) {
        const body = await readSafeJsonObject(response);
        const errorName =
          typeof body?.name === "string" ? body.name.trim().toLowerCase() : "";

        // 2.4-M03: clasificar conflictos Resend según nombre oficial de error
        if (errorName === "concurrent_idempotent_requests") {
          return {
            status: "uncertain_retryable",
            errorCode: "PROVIDER_CONCURRENT_IDEMPOTENT_REQUEST",
            errorSummary:
              "Resend informó una solicitud idempotente concurrente en curso; se reintentará con la misma clave.",
            retryAfterSeconds: parseRetryAfterSeconds(
              response.headers.get("retry-after"),
            ),
            uncertain: true,
          };
        }

        if (errorName === "invalid_idempotent_request") {
          return {
            status: "permanent_failure",
            errorCode: "PROVIDER_IDEMPOTENT_PAYLOAD_MISMATCH",
            errorSummary:
              "Resend rechazó la clave de idempotencia por divergencia de contenido; requiere revisión manual sin rotar la clave.",
            requiresManualReview: true,
          };
        }

        return {
          status: "permanent_failure",
          errorCode: "PROVIDER_IDEMPOTENCY_CONFLICT",
          errorSummary:
            "Resend devolvió un conflicto HTTP 409 no clasificable; requiere revisión manual antes de reenviar.",
          requiresManualReview: true,
        };
      }

      if (response.status >= 500) {
        return {
          status: "uncertain_retryable",
          errorCode: "PROVIDER_SERVER_ERROR",
          errorSummary:
            "Error interno temporal en Resend (HTTP 5xx); resultado de entrega incierto.",
          retryAfterSeconds: parseRetryAfterSeconds(
            response.headers.get("retry-after"),
          ),
          uncertain: true,
        };
      }

      if (response.status === 401 || response.status === 403) {
        return {
          status: "permanent_failure",
          errorCode: "PROVIDER_AUTH_ERROR",
          errorSummary:
            "Resend rechazó la autenticación o permisos del remitente.",
          requiresManualReview: true,
        };
      }

      if (response.status === 400 || response.status === 422) {
        return {
          status: "permanent_failure",
          errorCode: "PROVIDER_VALIDATION_ERROR",
          errorSummary:
            "Resend rechazó la solicitud por validación permanente del destinatario o formato.",
          requiresManualReview: false,
        };
      }

      return {
        status: "permanent_failure",
        errorCode: "PROVIDER_CLIENT_ERROR",
        errorSummary:
          "Resend devolvió un rechazo permanente de cliente (HTTP 4xx).",
        requiresManualReview: true,
      };
    },
  };
}
