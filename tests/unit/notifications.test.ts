import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invokeNotificationsCronEndpoint } from "@/db/run-notifications-worker";
import { parseRuntimeEnv } from "@/lib/env";
import { verifyCronAuthorizationHeader } from "@/modules/notifications/cron-auth";
import { createResendHttpTransport } from "@/modules/notifications/resend-transport";
import {
  buildNotificationEnvelopeAad,
  computeRetryDelaySeconds,
  cronDispatchBodySchema,
  evaluateNotificationQueueAlerts,
  idempotencyKeySchema,
  maskEmailAddress,
  notificationPayloadSchema,
} from "@/modules/notifications/schemas";
import {
  escapeHtml,
  renderNotificationEmail,
} from "@/modules/notifications/templates";

const BASE_ENV: Record<string, string> = {
  NODE_ENV: "test",
  APP_URL: "http://127.0.0.1:3000",
  DATABASE_URL: "postgresql://turnosbahia_app:test@127.0.0.1:54322/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_local_test_key_123456",
  ENCRYPTION_KEY: "a".repeat(64),
  ENCRYPTION_KEY_VERSION: "1",
  DNI_PEPPER: "b".repeat(32),
  OTP_PEPPER: "c".repeat(32),
  CREDIT_PEPPER: "d".repeat(32),
  PORTAL_SESSION_SECRET: "e".repeat(32),
  CRON_SECRET: "f".repeat(32),
};

describe("Fase 2.4 — Esquemas, plantillas anti-XSS, transporte Resend HTTP, CRON_SECRET y env fail-fast", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enmascara correos sin exponer PII y valida idempotencyKey + payloads estrictos", () => {
    expect(maskEmailAddress("Santiago.Lopez@Example.COM")).toBe(
      "s***z@example.com",
    );
    expect(maskEmailAddress("ab@bahia.ar")).toBe("a*@bahia.ar");
    expect(maskEmailAddress("x@bahia.ar")).toBe("*@bahia.ar");

    expect(idempotencyKeySchema.parse("admin:est:42:pending")).toBe(
      "admin:est:42:pending",
    );
    expect(() => idempotencyKeySchema.parse("bad\r\nheader")).toThrow();
    expect(() => idempotencyKeySchema.parse("short")).toThrow();

    expect(
      buildNotificationEnvelopeAad("admin:est:42:pending", "admin_establishment_pending"),
    ).toBe("notification_outbox:admin:est:42:pending:admin_establishment_pending");

    const parsed = notificationPayloadSchema.parse({
      type: "client_dni_otp",
      otpCode: "482910",
      expiresInMinutes: 10,
    });
    expect(parsed.type).toBe("client_dni_otp");

    // Rechaza propiedades no declaradas (.strict()) y OTP no numérico
    expect(() =>
      notificationPayloadSchema.parse({
        type: "client_dni_otp",
        otpCode: "482910",
        expiresInMinutes: 10,
        extra: true,
      }),
    ).toThrow();
    expect(() =>
      notificationPayloadSchema.parse({
        type: "client_dni_otp",
        otpCode: "ABC123",
        expiresInMinutes: 10,
      }),
    ).toThrow();

    expect(cronDispatchBodySchema.parse({ limit: 15, leaseSeconds: 90 })).toEqual({
      limit: 15,
      leaseSeconds: 90,
    });
    expect(() => cronDispatchBodySchema.parse({ limit: 51 })).toThrow();
  });

  it("escapa HTML contra inyección XSS en todas las plantillas transaccionales", () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'ok'`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;ok&#39;",
    );

    const renderedAdmin = renderNotificationEmail(
      {
        type: "admin_establishment_pending",
        establishmentName: `Peluquería <img src=x onerror=alert(1)>`,
        establishmentSlug: "peluqueria-sur",
        categoryName: "Peluquerías & Barberías",
        city: "Bahía Blanca",
        ownerDisplayName: `Ana "Admin" <script>`,
      },
      { appUrl: "https://turnosbahia.example.com/" },
    );

    expect(renderedAdmin.html).not.toContain("<img");
    expect(renderedAdmin.html).not.toContain("<script>");
    expect(renderedAdmin.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(renderedAdmin.html).toContain(
      "https://turnosbahia.example.com/admin",
    );
    expect(renderedAdmin.text).toContain("https://turnosbahia.example.com/admin");

    const renderedOtp = renderNotificationEmail(
      {
        type: "client_dni_otp",
        otpCode: "123456",
        expiresInMinutes: 10,
      },
      { appUrl: "https://turnosbahia.example.com" },
    );
    expect(renderedOtp.subject).toContain("verificación");
    expect(renderedOtp.html).toContain("123456");

    const review=renderNotificationEmail({
      type:"booking_cancelled",cancelledBy:"client",creditIssued:false,creditReview:true,
      establishmentName:"Estudio Sur",serviceName:"Corte",startsAtLocalLabel:"16/01/2027",
    },{appUrl:"https://turnosbahia.example.com"});
    for(const body of [review.html,review.text]){
      expect(body).toContain("en revisión");
      expect(body).not.toContain("100%");
    }
    const renderedCredit = renderNotificationEmail(
      {
        type: "deposit_credit_issued",
        establishmentName: "Estudio Sur",
        creditCode: "TB-9988-ABCD",
        expiresAtLocalLabel: "16/01/2027",
      },
      { appUrl: "https://turnosbahia.example.com" },
    );
    expect(renderedCredit.html).toContain("30 días corridos");
    expect(renderedCredit.html).toContain("100%");
    expect(renderedCredit.html).toContain("TB-9988-ABCD");
  });

  it("verifica Authorization: Bearer <CRON_SECRET> en tiempo constante y rechaza formatos inválidos", () => {
    const secret = "x".repeat(48);
    expect(verifyCronAuthorizationHeader(`Bearer ${secret}`, secret)).toBe(true);
    expect(verifyCronAuthorizationHeader(`Bearer ${"x".repeat(47)}y`, secret)).toBe(
      false,
    );
    expect(verifyCronAuthorizationHeader(`Basic ${secret}`, secret)).toBe(false);
    expect(verifyCronAuthorizationHeader(null, secret)).toBe(false);
    expect(verifyCronAuthorizationHeader(`Bearer ${secret}`, "short")).toBe(false);
  });

  it("valida configuración fail-fast de EMAIL_TRANSPORT_MODE, RESEND_API_KEY y RESEND_API_BASE_URL", () => {
    // Por defecto: disabled sin requerir credenciales externas
    const defaultEnv = parseRuntimeEnv(BASE_ENV);
    expect(defaultEnv.EMAIL_TRANSPORT_MODE).toBe("disabled");
    expect(defaultEnv.RESEND_API_BASE_URL).toBe("https://api.resend.com");

    // Modo resend sin API key o sin remitente -> falla fail-fast
    expect(() =>
      parseRuntimeEnv({
        ...BASE_ENV,
        EMAIL_TRANSPORT_MODE: "resend",
      }),
    ).toThrow(/RESEND_API_KEY/);

    expect(() =>
      parseRuntimeEnv({
        ...BASE_ENV,
        EMAIL_TRANSPORT_MODE: "resend",
        RESEND_API_KEY: "invalid_key_prefix_123456",
        RESEND_FROM_EMAIL: "notificaciones@turnosbahia.com.ar",
      }),
    ).toThrow(/RESEND_API_KEY/);

    // Loopback permitido solo en entorno local/test
    const localOverride = parseRuntimeEnv({
      ...BASE_ENV,
      EMAIL_TRANSPORT_MODE: "resend",
      RESEND_API_KEY: "re_local_test_key_1234567890",
      RESEND_FROM_EMAIL: "notificaciones@turnosbahia.com.ar",
      RESEND_API_BASE_URL: "http://127.0.0.1:4567",
    });
    expect(localOverride.RESEND_API_BASE_URL).toBe("http://127.0.0.1:4567");

    // En producción o host externo arbitrario -> rechazado fail-fast (anti-SSRF/exfiltración)
    expect(() =>
      parseRuntimeEnv({
        ...BASE_ENV,
        NODE_ENV: "production",
        APP_URL: "https://app.turnosbahia.com.ar",
        NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co",
        TRUSTED_PROXY_MODE: "reverse_proxy",
        EMAIL_TRANSPORT_MODE: "resend",
        RESEND_API_KEY: "re_prod_test_key_1234567890",
        RESEND_FROM_EMAIL: "notificaciones@turnosbahia.com.ar",
        RESEND_API_BASE_URL: "https://evil.example.com",
      }),
    ).toThrow(/RESEND_API_BASE_URL/);

    expect(() =>
      parseRuntimeEnv({
        ...BASE_ENV,
        NODE_ENV: "production",
        APP_URL: "http://127.0.0.1:3000",
        RESEND_API_BASE_URL: "http://127.0.0.1:4567",
      }),
    ).toThrow(/RESEND_API_BASE_URL/);
  });

  it("ResendHttpTransport clasifica 200, respuesta malformada, 429 cuota/rate-limit, 409, 5xx, timeout y 4xx sin filtrar secretos", async () => {
    const capturedHeaders: Array<HeadersInit | undefined> = [];
    const apiKey = "re_super_secret_key_99999999";

    const makeTransport = (fetchImpl: typeof fetch) =>
      createResendHttpTransport({
        apiKey,
        fromEmail: "notificaciones@turnosbahia.com.ar",
        apiBaseUrl: "http://127.0.0.1:9999",
        timeoutMs: 2000,
        fetchImpl,
      });

    const sampleReq = {
      to: "cliente@example.com",
      subject: "Prueba",
      html: "<p>Hola</p>",
      text: "Hola",
      idempotencyKey: "booking:10:confirmed",
    };

    // 1. 200 OK con id válido + headers Bearer e Idempotency-Key
    const okRes = await makeTransport(async (_url, init) => {
      capturedHeaders.push(init?.headers);
      return new Response(JSON.stringify({ id: "re_email_12345" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }).send(sampleReq);
    expect(okRes).toEqual({ status: "sent", providerMessageId: "re_email_12345" });
    expect(capturedHeaders[0]).toMatchObject({
      Authorization: `Bearer ${apiKey}`,
      "Idempotency-Key": "booking:10:confirmed",
    });

    // 2. 200 sin id -> incierto
    const malformed = await makeTransport(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ).send(sampleReq);
    expect(malformed).toMatchObject({
      status: "uncertain_retryable",
      errorCode: "PROVIDER_MALFORMED_RESPONSE",
      uncertain: true,
    });

    // 3. 429 daily_quota_exceeded con Retry-After
    const quota = await makeTransport(async () =>
      new Response(
        JSON.stringify({
          name: "daily_quota_exceeded",
          message: `raw secret ${apiKey}`,
        }),
        { status: 429, headers: { "retry-after": "180" } },
      ),
    ).send(sampleReq);
    expect(quota).toMatchObject({
      status: "retryable_failure",
      errorCode: "PROVIDER_QUOTA_EXCEEDED",
      retryAfterSeconds: 180,
      uncertain: false,
    });
    expect(JSON.stringify(quota)).not.toContain(apiKey);

    // 4. 2.4-M03: clasificar conflictos HTTP 409 según nombre oficial de Resend
    const concurrent409 = await makeTransport(async () =>
      new Response(
        JSON.stringify({ name: "concurrent_idempotent_requests" }),
        { status: 409, headers: { "retry-after": "15" } },
      ),
    ).send(sampleReq);
    expect(concurrent409).toMatchObject({
      status: "uncertain_retryable",
      errorCode: "PROVIDER_CONCURRENT_IDEMPOTENT_REQUEST",
      retryAfterSeconds: 15,
      uncertain: true,
    });

    const mismatch409 = await makeTransport(async () =>
      new Response(
        JSON.stringify({
          name: "invalid_idempotent_request",
          message: `raw payload diff ${apiKey}`,
        }),
        { status: 409 },
      ),
    ).send(sampleReq);
    expect(mismatch409).toMatchObject({
      status: "permanent_failure",
      errorCode: "PROVIDER_IDEMPOTENT_PAYLOAD_MISMATCH",
      requiresManualReview: true,
    });
    expect(JSON.stringify(mismatch409)).not.toContain(apiKey);

    const unparseable409 = await makeTransport(async () =>
      new Response(`<html>raw conflict ${apiKey}</html>`, {
        status: 409,
        headers: { "content-type": "text/html" },
      }),
    ).send(sampleReq);
    expect(unparseable409).toMatchObject({
      status: "permanent_failure",
      errorCode: "PROVIDER_IDEMPOTENCY_CONFLICT",
      requiresManualReview: true,
    });
    expect(JSON.stringify(unparseable409)).not.toContain(apiKey);
    expect(JSON.stringify(unparseable409)).not.toContain("<html>");

    // 5. 503 servidor caído -> incierto reintentable
    const serverErr = await makeTransport(async () =>
      new Response("unavailable", { status: 503 }),
    ).send(sampleReq);
    expect(serverErr).toMatchObject({
      status: "uncertain_retryable",
      errorCode: "PROVIDER_SERVER_ERROR",
      uncertain: true,
    });

    // 6. TimeoutError -> incierto reintentable
    const timeoutErr = await makeTransport(async () => {
      const err = new Error("aborted");
      err.name = "TimeoutError";
      throw err;
    }).send(sampleReq);
    expect(timeoutErr).toMatchObject({
      status: "uncertain_retryable",
      errorCode: "PROVIDER_TIMEOUT",
      uncertain: true,
    });

    // 7. 422 validación -> fallo permanente (dead_letter inmediato)
    const validationErr = await makeTransport(async () =>
      new Response(JSON.stringify({ name: "validation_error" }), { status: 422 }),
    ).send(sampleReq);
    expect(validationErr).toMatchObject({
      status: "permanent_failure",
      errorCode: "PROVIDER_VALIDATION_ERROR",
      requiresManualReview: false,
    });

    // 8. 401 auth -> fallo permanente con revisión manual
    const authErr = await makeTransport(async () =>
      new Response("{}", { status: 401 }),
    ).send(sampleReq);
    expect(authErr).toMatchObject({
      status: "permanent_failure",
      errorCode: "PROVIDER_AUTH_ERROR",
      requiresManualReview: true,
    });
  });

  it("calcula backoff exponencial acotado y evalúa alertas operativas de antigüedad y cuota", () => {
    expect(computeRetryDelaySeconds(1)).toBe(30);
    expect(computeRetryDelaySeconds(2)).toBe(60);
    expect(computeRetryDelaySeconds(3)).toBe(120);
    expect(computeRetryDelaySeconds(4)).toBe(240);
    expect(computeRetryDelaySeconds(1, 180)).toBe(180);
    expect(computeRetryDelaySeconds(1, 99_999)).toBe(3600);

    const healthy = evaluateNotificationQueueAlerts({
      pendingDueCount: 2,
      processingCount: 0,
      abandonedProcessingCount: 0,
      deadLetterCount: 0,
      manualReviewCount: 0,
      oldestPendingAgeSeconds: 45,
      sentLast24hCount: 20,
      sentCurrentMonthCount: 500,
      quotaRateLimitedLastHourCount: 0,
    });
    expect(Object.values(healthy).every((v) => v === false)).toBe(true);

    const alerted = evaluateNotificationQueueAlerts({
      pendingDueCount: 15,
      processingCount: 2,
      abandonedProcessingCount: 1,
      deadLetterCount: 3,
      manualReviewCount: 1,
      oldestPendingAgeSeconds: 600,
      sentLast24hCount: 96,
      sentCurrentMonthCount: 2900,
      quotaRateLimitedLastHourCount: 2,
    });
    expect(alerted).toEqual({
      queueAgeWarning: true,
      dailyQuotaWarning: true,
      dailyQuotaCritical: true,
      monthlyQuotaWarning: true,
      monthlyQuotaCritical: true,
      providerRateLimited: true,
      manualReviewPending: true,
      abandonedLeasesDetected: true,
    });
  });

  it("run-notifications-worker valida contrato estricto 200 JSON y rechaza HTML, JSON inválido, ok:false y redirecciones (2.4-M04)", async () => {
    let calledUrl = "";
    let calledAuth = "";
    let calledBody = "";
    let calledRedirect = "";

    // 1. Cola vacía real -> éxito validado
    const emptyOk = await invokeNotificationsCronEndpoint({
      appUrl: "http://127.0.0.1:3100/",
      cronSecret: "s".repeat(40),
      limit: 12,
      fetchImpl: async (url, init) => {
        calledUrl = String(url);
        calledAuth =
          (init?.headers as Record<string, string>)?.Authorization ?? "";
        calledBody = String(init?.body ?? "");
        calledRedirect = String(init?.redirect ?? "");
        return new Response(
          JSON.stringify({
            ok: true,
            claimed: 0,
            sent: 0,
            retried: 0,
            cancelled: 0,
            deadLettered: 0,
            fenced: 0,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      },
    });

    expect(calledUrl).toBe("http://127.0.0.1:3100/api/internal/cron/notifications");
    expect(calledAuth).toBe(`Bearer ${"s".repeat(40)}`);
    expect(calledRedirect).toBe("manual");
    expect(JSON.parse(calledBody)).toEqual({ limit: 12 });
    expect(emptyOk).toEqual({
      ok: true,
      status: 200,
      summary: {
        ok: true,
        claimed: 0,
        sent: 0,
        retried: 0,
        cancelled: 0,
        deadLettered: 0,
        fenced: 0,
      },
    });

    // 2. HTML 200 -> rechazado (jamás informar éxito falso)
    const html200 = await invokeNotificationsCronEndpoint({
      appUrl: "http://127.0.0.1:3100",
      cronSecret: "s".repeat(40),
      fetchImpl: async () =>
        new Response("<!doctype html><html><body>Login</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    });
    expect(html200).toEqual({
      ok: false,
      status: 200,
      errorCode: "NON_JSON_RESPONSE",
      summary: null,
    });

    // 3. JSON inválido con HTTP 200 -> rechazado
    const invalidJson = await invokeNotificationsCronEndpoint({
      appUrl: "http://127.0.0.1:3100",
      cronSecret: "s".repeat(40),
      fetchImpl: async () =>
        new Response("{not-valid-json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(invalidJson).toEqual({
      ok: false,
      status: 200,
      errorCode: "INVALID_JSON_BODY",
      summary: null,
    });

    // 4. Respuesta negativa / contrato incompleto -> rechazado
    const negativeJson = await invokeNotificationsCronEndpoint({
      appUrl: "http://127.0.0.1:3100",
      cronSecret: "s".repeat(40),
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: false, claimed: 0 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(negativeJson).toEqual({
      ok: false,
      status: 200,
      errorCode: "INVALID_RESPONSE_CONTRACT",
      summary: null,
    });

    const missingCounters = await invokeNotificationsCronEndpoint({
      appUrl: "http://127.0.0.1:3100",
      cronSecret: "s".repeat(40),
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, claimed: 1, sent: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(missingCounters).toEqual({
      ok: false,
      status: 200,
      errorCode: "INVALID_RESPONSE_CONTRACT",
      summary: null,
    });

    // 5. Redirección inesperada (302) -> rechazada sin seguirla
    const redirect302 = await invokeNotificationsCronEndpoint({
      appUrl: "http://127.0.0.1:3100",
      cronSecret: "s".repeat(40),
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:3100/login" },
        }),
    });
    expect(redirect302).toEqual({
      ok: false,
      status: 302,
      errorCode: "UNEXPECTED_REDIRECT",
      summary: null,
    });

    await expect(
      invokeNotificationsCronEndpoint({
        appUrl: "ftp://invalid",
        cronSecret: "s".repeat(40),
      }),
    ).rejects.toThrow(/APP_URL/);

    await expect(
      invokeNotificationsCronEndpoint({
        appUrl: "http://127.0.0.1:3100",
        cronSecret: "short",
      }),
    ).rejects.toThrow(/CRON_SECRET/);
  });

  it("Route Handler /api/internal/cron/notifications rechaza GET (405), auth inválida (401) y modo disabled (503) con no-store", async () => {
    const { GET, POST } = await import(
      "@/app/api/internal/cron/notifications/route"
    );

    const getRes = await GET();
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");
    expect(getRes.headers.get("cache-control")).toContain("no-store");

    const unauthRes = await POST(
      new NextRequest("http://127.0.0.1:3000/api/internal/cron/notifications", {
        method: "POST",
      }),
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toContain("no-store");

    const disabledRes = await POST(
      new NextRequest("http://127.0.0.1:3000/api/internal/cron/notifications", {
        method: "POST",
        headers: {
          authorization: `Bearer ${process.env.CRON_SECRET}`,
        },
      }),
    );
    expect(disabledRes.status).toBe(503);
    expect(await disabledRes.json()).toMatchObject({
      ok: false,
      code: "EMAIL_TRANSPORT_DISABLED",
    });
  });
});
