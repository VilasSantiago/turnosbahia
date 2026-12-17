import { beforeEach, describe, expect, it, vi } from "vitest";
import { encryptAes256Gcm } from "@/lib/crypto";
import type { ClaimedNotificationOutboxItem } from "@/modules/notifications/outbox.repo";
import type { EmailTransport } from "@/modules/notifications/resend-transport";
import { buildNotificationEnvelopeAad } from "@/modules/notifications/schemas";

const {
  claimBatchMock,
  completeDeliveryMock,
  renewLeaseMock,
  getQueueHealthMock,
} = vi.hoisted(() => ({
  claimBatchMock: vi.fn(),
  completeDeliveryMock: vi.fn(),
  renewLeaseMock: vi.fn(),
  getQueueHealthMock: vi.fn(),
}));

vi.mock("@/modules/notifications/outbox.repo", () => ({
  claimNotificationOutboxBatch: claimBatchMock,
  completeNotificationDelivery: completeDeliveryMock,
  renewNotificationLease: renewLeaseMock,
  getNotificationQueueHealthForWorker: getQueueHealthMock,
}));

import { processNotificationOutboxBatch } from "@/modules/notifications/dispatcher";

const KEY_HEX = "a".repeat(64);
const EMPTY_HEALTH = {
  pendingDueCount: 0,
  processingCount: 0,
  abandonedProcessingCount: 0,
  deadLetterCount: 0,
  manualReviewCount: 0,
  oldestPendingAgeSeconds: 0,
  sentLast24hCount: 0,
  sentCurrentMonthCount: 0,
  quotaRateLimitedLastHourCount: 0,
};

function makeClaimedAdminItem(
  id: bigint,
  nowMs: number,
  overrides?: Partial<ClaimedNotificationOutboxItem>,
): ClaimedNotificationOutboxItem {
  const idempotencyKey = overrides?.idempotencyKey ?? `disp:item:${id.toString()}`;
  const type = overrides?.type ?? "admin_establishment_pending";
  const payload =
    type === "client_dni_otp"
      ? { type: "client_dni_otp" as const, otpCode: "123456", expiresInMinutes: 10 }
      : {
          type: "admin_establishment_pending" as const,
          establishmentName: "Local Prueba",
          establishmentSlug: "local-prueba",
          categoryName: "Peluquerías",
          city: "Bahía Blanca",
          ownerDisplayName: "Ana",
        };
  const envelope = encryptAes256Gcm(
    JSON.stringify({ recipient: "dest@example.com", payload }),
    {
      keyHex: KEY_HEX,
      keyVersion: 1,
      aad: buildNotificationEnvelopeAad(idempotencyKey, type),
    },
  );

  return {
    id,
    idempotencyKey,
    establishmentId: type === "client_dni_otp" ? null : 10n,
    bookingId: null,
    expectedBookingVersion: null,
    type,
    channel: "email",
    priority: type === "client_dni_otp" ? 10 : 25,
    recipientMasked: "d***t@example.com",
    encryptedEnvelope: envelope,
    envelopeMalformed: false,
    scheduledFor: new Date(nowMs - 1000),
    expiresAt: null,
    attempts: 1,
    maxAttempts: 5,
    claimToken: `00000000-0000-4000-8000-${id.toString().padStart(12, "0")}`,
    leaseUntil: new Date(nowMs + 15_000),
    firstAttemptAt: new Date(nowMs),
    createdAt: new Date(nowMs - 2000),
    ...overrides,
  };
}

describe("2.4-H02 y 2.4-M02 — Despacho fila por fila, renovación/fencing previo a HTTP, margen de caducidad/24 h y bloqueo sin validador", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getQueueHealthMock.mockResolvedValue(EMPTY_HEALTH);
    completeDeliveryMock.mockResolvedValue({ applied: true, finalStatus: "sent" });
  });

  it("lote lento (3 envíos de 8 s con lease de 15 s): reclama cada fila justo antes de enviarla sin iniciar ningún HTTP con lease vencido", async () => {
    let clockMs = Date.parse("2026-12-17T12:00:00Z");
    let nextId = 1n;
    const observedStartOffsets: number[] = [];

    claimBatchMock.mockImplementation(async (_db, params) => {
      expect(params.limit).toBe(1);
      if (nextId > 3n) return [];
      const item = makeClaimedAdminItem(nextId, clockMs, {
        leaseUntil: new Date(clockMs + 15_000),
      });
      nextId++;
      return [item];
    });

    const slowTransport: EmailTransport = {
      providerName: "resend",
      async send(req) {
        observedStartOffsets.push(clockMs);
        clockMs += 8_000; // cada envío tarda 8 s
        return { status: "sent", providerMessageId: `msg_${req.idempotencyKey}` };
      },
    };

    const res = await processNotificationOutboxBatch({} as never, {
      transport: slowTransport,
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 3,
      leaseSeconds: 15,
      safetyMarginSeconds: 5,
      now: () => new Date(clockMs),
    });

    expect(res.claimed).toBe(3);
    expect(res.sent).toBe(3);
    expect(res.fenced).toBe(0);
    // Cada fila fue reclamada con un lease fresco al inicio de su turno (0 s, 8 s, 16 s)
    expect(observedStartOffsets).toEqual([
      Date.parse("2026-12-17T12:00:00Z"),
      Date.parse("2026-12-17T12:00:08Z"),
      Date.parse("2026-12-17T12:00:16Z"),
    ]);
    expect(renewLeaseMock).not.toHaveBeenCalled();
  });

  it("pérdida de titularidad antes de HTTP: si preSendValidator demora y otro worker tomó el lease, aborta SIN llamar al transporte", async () => {
    let clockMs = Date.parse("2026-12-17T12:00:00Z");
    const item = makeClaimedAdminItem(10n, clockMs, {
      leaseUntil: new Date(clockMs + 15_000),
    });
    claimBatchMock.mockResolvedValueOnce([item]).mockResolvedValueOnce([]);
    renewLeaseMock.mockResolvedValueOnce({
      renewed: false,
      leaseUntil: null,
      reason: "OWNERSHIP_LOST",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 15,
      safetyMarginSeconds: 5,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs += 12_000; // quedan solo 3 s < margen de 5 s -> obliga a renovar/verificar lease
        return { proceed: true };
      },
    });

    expect(renewLeaseMock).toHaveBeenCalledTimes(1);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(completeDeliveryMock).not.toHaveBeenCalled();
    expect(res.fenced).toBe(1);
    expect(res.sent).toBe(0);
  });

  it("cruce de caducidad (expiresAt) y ventana de 24 h durante espera: cancela OTP y deriva reintento fuera de ventana a dead_letter con 0 llamadas HTTP", async () => {
    let clockMs = Date.parse("2026-12-17T12:00:00Z");
    const otpItem = makeClaimedAdminItem(20n, clockMs, {
      type: "client_dni_otp",
      expiresAt: new Date(clockMs + 12_000),
      leaseUntil: new Date(clockMs + 60_000),
    });
    const retryPast24h = makeClaimedAdminItem(21n, clockMs, {
      attempts: 2,
      firstAttemptAt: new Date(clockMs - (24 * 3600 - 10) * 1000), // vencen 24 h en 10 s
      leaseUntil: new Date(clockMs + 60_000),
    });

    claimBatchMock
      .mockResolvedValueOnce([otpItem])
      .mockResolvedValueOnce([retryPast24h])
      .mockResolvedValueOnce([]);
    completeDeliveryMock
      .mockResolvedValueOnce({ applied: true, finalStatus: "cancelled" })
      .mockResolvedValueOnce({ applied: true, finalStatus: "dead_letter" });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs += 2_000;
        return { proceed: true };
      },
    });

    expect(sendSpy).not.toHaveBeenCalled();
    expect(res.cancelled).toBe(1);
    expect(res.deadLettered).toBe(1);
    expect(completeDeliveryMock).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        id: 20n,
        outcome: "cancelled",
        errorCode: "EXPIRED_OTP_BEFORE_SEND",
      }),
    );
    expect(completeDeliveryMock).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        id: 21n,
        outcome: "dead_letter",
        errorCode: "RETRY_PAST_IDEMPOTENCY_WINDOW",
        requiresManualReview: true,
      }),
    );
  });

  it("2.4-M02: si falta preSendValidator, pide includeBookingVersioned=false y jamás envía filas con expectedBookingVersion", async () => {
    const nowMs = Date.parse("2026-12-17T12:00:00Z");
    const versionedItem = makeClaimedAdminItem(30n, nowMs, {
      bookingId: 500n,
      expectedBookingVersion: 2,
    });
    claimBatchMock.mockResolvedValueOnce([versionedItem]).mockResolvedValueOnce([]);
    completeDeliveryMock.mockResolvedValueOnce({
      applied: true,
      finalStatus: "pending",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 2,
    });

    expect(claimBatchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ includeBookingVersioned: false }),
    );
    expect(sendSpy).not.toHaveBeenCalled();
    expect(res.retried).toBe(1);
  });
});

describe("2.4-H02 (segunda revisión) — Revalidación post-renovación con reloj actualizado y leaseUntil efectivo", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getQueueHealthMock.mockResolvedValue(EMPTY_HEALTH);
    completeDeliveryMock.mockResolvedValue({ applied: true, finalStatus: "sent" });
  });

  it("renovación exitosa con respuesta demorada que cruza solo el margen de titularidad (leaseUntil): 0 HTTP y recuperación segura condicionada al token", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    const item = makeClaimedAdminItem(101n, t0, {
      attempts: 1,
      maxAttempts: 5,
      expiresAt: null,
      leaseUntil: new Date(t0 + 15_000),
    });

    claimBatchMock.mockResolvedValueOnce([item]).mockResolvedValueOnce([]);
    renewLeaseMock.mockImplementationOnce(async () => {
      // En BD se renovó en t=2s hasta t=17s, pero la respuesta se procesa recién en t=18s
      clockMs = t0 + 18_000;
      return {
        renewed: true,
        leaseUntil: new Date(t0 + 17_000),
        reason: "OK" as const,
      };
    });
    completeDeliveryMock.mockResolvedValueOnce({
      applied: true,
      finalStatus: "pending",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 15,
      safetyMarginSeconds: 14,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs = t0 + 2_000; // 2 + 14 = 16 >= 15 -> dispara renovación
        return { proceed: true };
      },
    });

    expect(renewLeaseMock).toHaveBeenCalledTimes(1);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(completeDeliveryMock).toHaveBeenCalledTimes(1);
    expect(completeDeliveryMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 101n,
        claimToken: item.claimToken,
        outcome: "retry",
        errorCode: "PRE_HTTP_LEASE_MARGIN_INSUFFICIENT",
        requiresManualReview: false,
      }),
    );
    expect(res.claimed).toBe(1);
    expect(res.sent).toBe(0);
    expect(res.retried).toBe(1);
    expect(res.fenced).toBe(0);
  });

  it("renovación exitosa con respuesta demorada cuando otro trabajador ya reclamó la fila: 0 HTTP y fencing por token sin sobrescribir", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    const item = makeClaimedAdminItem(102n, t0, {
      attempts: 1,
      maxAttempts: 5,
      expiresAt: null,
      leaseUntil: new Date(t0 + 15_000),
    });

    claimBatchMock.mockResolvedValueOnce([item]).mockResolvedValueOnce([]);
    renewLeaseMock.mockImplementationOnce(async () => {
      clockMs = t0 + 18_000;
      return {
        renewed: true,
        leaseUntil: new Date(t0 + 17_000),
        reason: "OK" as const,
      };
    });
    // Simula que otro trabajador ya tomó titularidad y completó el envío antes del cierre
    completeDeliveryMock.mockResolvedValueOnce({
      applied: false,
      finalStatus: "sent",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 15,
      safetyMarginSeconds: 14,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs = t0 + 2_000;
        return { proceed: true };
      },
    });

    expect(sendSpy).not.toHaveBeenCalled();
    expect(completeDeliveryMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 102n,
        claimToken: item.claimToken,
        outcome: "retry",
      }),
    );
    expect(res.claimed).toBe(1);
    expect(res.sent).toBe(0);
    expect(res.retried).toBe(0);
    expect(res.fenced).toBe(1);
  });

  it("renovación exitosa con respuesta demorada que cruza solo la caducidad (expiresAt): 0 HTTP y cancelación condicionada al token", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    const otpItem = makeClaimedAdminItem(103n, t0, {
      type: "client_dni_otp",
      attempts: 1,
      expiresAt: new Date(t0 + 62_000),
      leaseUntil: new Date(t0 + 60_000),
    });

    claimBatchMock.mockResolvedValueOnce([otpItem]).mockResolvedValueOnce([]);
    renewLeaseMock.mockImplementationOnce(async () => {
      // El lease renovado llega hasta t=106s (sobra margen), pero la respuesta llega en t=48s
      // donde 48 + 15 = 63 >= 62 (cruza únicamente expiresAt con margen de seguridad)
      clockMs = t0 + 48_000;
      return {
        renewed: true,
        leaseUntil: new Date(t0 + 106_000),
        reason: "OK" as const,
      };
    });
    completeDeliveryMock.mockResolvedValueOnce({
      applied: true,
      finalStatus: "cancelled",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs = t0 + 46_000; // 46 + 15 = 61 < 62 (aún vigente), pero 61 >= 60 -> renueva
        return { proceed: true };
      },
    });

    expect(renewLeaseMock).toHaveBeenCalledTimes(1);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(completeDeliveryMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 103n,
        claimToken: otpItem.claimToken,
        outcome: "cancelled",
        errorCode: "EXPIRED_OTP_BEFORE_SEND",
      }),
    );
    expect(res.cancelled).toBe(1);
    expect(res.sent).toBe(0);
    expect(res.deadLettered).toBe(0);
  });

  it("renovación exitosa con respuesta demorada que cruza solo la ventana de 24 h (lease 60 s, ventana t=62 s, respuesta en t=63 s): 0 HTTP y dead_letter con revisión manual", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    const retryItem = makeClaimedAdminItem(104n, t0, {
      attempts: 2,
      expiresAt: null,
      firstAttemptAt: new Date(t0 - (24 * 3600 - 62) * 1000), // ventana 24 h termina en t0 + 62 s
      leaseUntil: new Date(t0 + 60_000),
    });

    claimBatchMock.mockResolvedValueOnce([retryItem]).mockResolvedValueOnce([]);
    renewLeaseMock.mockImplementationOnce(async () => {
      // Lease renovado hasta t=106s (sobra margen), pero respuesta llega en t=63s (ventana 24 h vencida)
      clockMs = t0 + 63_000;
      return {
        renewed: true,
        leaseUntil: new Date(t0 + 106_000),
        reason: "OK" as const,
      };
    });
    completeDeliveryMock.mockResolvedValueOnce({
      applied: true,
      finalStatus: "dead_letter",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs = t0 + 46_000; // 46 + 15 = 61 < 62 (aún dentro de ventana), pero 61 >= 60 -> renueva
        return { proceed: true };
      },
    });

    expect(renewLeaseMock).toHaveBeenCalledTimes(1);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(completeDeliveryMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 104n,
        claimToken: retryItem.claimToken,
        outcome: "dead_letter",
        errorCode: "RETRY_PAST_IDEMPOTENCY_WINDOW",
        requiresManualReview: true,
      }),
    );
    expect(res.deadLettered).toBe(1);
    expect(res.sent).toBe(0);
    expect(res.cancelled).toBe(0);
  });

  it("escenario combinado (lease 15 s, margen 14 s, validación en t=2 s, renovación hasta t=17 s, respuesta en t=18 s con ventana 24 h vencida): 0 HTTP y revisión manual", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    const retryItem = makeClaimedAdminItem(105n, t0, {
      attempts: 2,
      expiresAt: null,
      firstAttemptAt: new Date(t0 - (24 * 3600 - 17) * 1000), // ventana 24 h termina en t0 + 17 s
      leaseUntil: new Date(t0 + 15_000),
    });

    claimBatchMock.mockResolvedValueOnce([retryItem]).mockResolvedValueOnce([]);
    renewLeaseMock.mockImplementationOnce(async () => {
      clockMs = t0 + 18_000;
      return {
        renewed: true,
        leaseUntil: new Date(t0 + 17_000),
        reason: "OK" as const,
      };
    });
    completeDeliveryMock.mockResolvedValueOnce({
      applied: true,
      finalStatus: "dead_letter",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 15,
      safetyMarginSeconds: 14,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs = t0 + 2_000;
        return { proceed: true };
      },
    });

    expect(sendSpy).not.toHaveBeenCalled();
    expect(completeDeliveryMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 105n,
        claimToken: retryItem.claimToken,
        outcome: "dead_letter",
        errorCode: "RETRY_PAST_IDEMPOTENCY_WINDOW",
        requiresManualReview: true,
      }),
    );
    expect(res.deadLettered).toBe(1);
    expect(res.sent).toBe(0);
  });

  it("renovación exitosa con margen suficiente en caducidad, ventana de 24 h y leaseUntil: sale un único envío HTTP", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    const retryItem = makeClaimedAdminItem(106n, t0, {
      attempts: 2,
      expiresAt: new Date(t0 + 300_000),
      firstAttemptAt: new Date(t0 - 60_000),
      leaseUntil: new Date(t0 + 60_000),
    });

    claimBatchMock.mockResolvedValueOnce([retryItem]).mockResolvedValueOnce([]);
    renewLeaseMock.mockImplementationOnce(async () => {
      clockMs = t0 + 47_000; // 47 + 15 = 62 < 106 (leaseUntil), < 300 (expiresAt), << 24 h
      return {
        renewed: true,
        leaseUntil: new Date(t0 + 106_000),
        reason: "OK" as const,
      };
    });
    completeDeliveryMock.mockResolvedValueOnce({
      applied: true,
      finalStatus: "sent",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_renewed_single_ok",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs = t0 + 46_000;
        return { proceed: true };
      },
    });

    expect(renewLeaseMock).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(res.claimed).toBe(1);
    expect(res.sent).toBe(1);
    expect(res.retried).toBe(0);
    expect(res.cancelled).toBe(0);
    expect(res.deadLettered).toBe(0);
    expect(res.fenced).toBe(0);
  });

  it("renovación positiva sin leaseUntil efectivo (null): fail-closed, 0 HTTP y recuperación segura condicionada al token", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    const item = makeClaimedAdminItem(107n, t0, {
      attempts: 1,
      expiresAt: null,
      leaseUntil: new Date(t0 + 15_000),
    });

    claimBatchMock.mockResolvedValueOnce([item]).mockResolvedValueOnce([]);
    renewLeaseMock.mockResolvedValueOnce({
      renewed: true,
      leaseUntil: null,
      reason: "OK" as const,
    });
    completeDeliveryMock.mockResolvedValueOnce({
      applied: true,
      finalStatus: "pending",
    });

    const sendSpy = vi.fn().mockResolvedValue({
      status: "sent",
      providerMessageId: "re_unexpected_http",
    });
    const res = await processNotificationOutboxBatch({} as never, {
      transport: { providerName: "resend", send: sendSpy },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 5,
      leaseSeconds: 15,
      safetyMarginSeconds: 14,
      now: () => new Date(clockMs),
      preSendValidator: async () => {
        clockMs = t0 + 2_000;
        return { proceed: true };
      },
    });

    expect(sendSpy).not.toHaveBeenCalled();
    expect(completeDeliveryMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 107n,
        claimToken: item.claimToken,
        outcome: "retry",
        errorCode: "PRE_HTTP_LEASE_MARGIN_INSUFFICIENT",
      }),
    );
    expect(res.retried).toBe(1);
    expect(res.sent).toBe(0);
  });
});

describe("2.4-H04 — Reintento reclamado por segunda vez dentro del mismo lote sin perder intentos ni abandonar filas", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getQueueHealthMock.mockResolvedValue(EMPTY_HEALTH);
  });

  it("escenario de 32 s (fallo temporal de 30 s, maxAttempts=2, 4 envíos de 8 s y 1 mensaje posterior): procesa el segundo intento real con la misma Idempotency-Key y el mensaje posterior sin filas abandonadas", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    let claimSeq = 0;

    interface SimulatedRow {
      id: bigint;
      idempotencyKey: string;
      status: "pending" | "processing" | "sent" | "dead_letter" | "cancelled";
      attempts: number;
      maxAttempts: number;
      nextAttemptAtMs: number;
      claimToken: string | null;
      leaseUntilMs: number | null;
      firstAttemptAtMs: number | null;
      templateItem: ClaimedNotificationOutboxItem;
    }

    const rows: SimulatedRow[] = [
      {
        id: 1n,
        idempotencyKey: "h04:retry:row1",
        status: "pending",
        attempts: 0,
        maxAttempts: 2,
        nextAttemptAtMs: t0 - 1000,
        claimToken: null,
        leaseUntilMs: null,
        firstAttemptAtMs: null,
        templateItem: makeClaimedAdminItem(1n, t0, {
          idempotencyKey: "h04:retry:row1",
          maxAttempts: 2,
        }),
      },
      ...[2n, 3n, 4n, 5n, 6n].map((id) => ({
        id,
        idempotencyKey: `h04:msg:${id.toString()}`,
        status: "pending" as const,
        attempts: 0,
        maxAttempts: 2,
        nextAttemptAtMs: t0 - 1000 + Number(id),
        claimToken: null,
        leaseUntilMs: null,
        firstAttemptAtMs: null,
        templateItem: makeClaimedAdminItem(id, t0, {
          idempotencyKey: `h04:msg:${id.toString()}`,
          maxAttempts: 2,
        }),
      })),
    ];

    let totalDbClaims = 0;
    let totalDbCompletions = 0;

    claimBatchMock.mockImplementation(async (_db, params) => {
      const leaseMs = (params.leaseSeconds ?? 60) * 1000;
      const eligible = rows.find(
        (r) =>
          r.status === "pending" &&
          r.nextAttemptAtMs <= clockMs &&
          r.attempts < r.maxAttempts,
      );
      if (!eligible) return [];

      claimSeq++;
      totalDbClaims++;
      eligible.status = "processing";
      eligible.attempts += 1;
      eligible.claimToken = `00000000-0000-4000-8000-${String(claimSeq).padStart(12, "0")}`;
      eligible.leaseUntilMs = clockMs + leaseMs;
      eligible.firstAttemptAtMs = eligible.firstAttemptAtMs ?? clockMs;

      return [
        {
          ...eligible.templateItem,
          attempts: eligible.attempts,
          maxAttempts: eligible.maxAttempts,
          claimToken: eligible.claimToken,
          leaseUntil: new Date(eligible.leaseUntilMs),
          firstAttemptAt: new Date(eligible.firstAttemptAtMs),
        },
      ];
    });

    completeDeliveryMock.mockImplementation(async (_db, params) => {
      totalDbCompletions++;
      const row = rows.find((r) => r.id === params.id);
      if (!row || row.status !== "processing" || row.claimToken !== params.claimToken) {
        return { applied: false, finalStatus: row?.status ?? "not_found" };
      }

      if (params.outcome === "sent") {
        row.status = "sent";
        row.claimToken = null;
        row.leaseUntilMs = null;
        return { applied: true, finalStatus: "sent" };
      }

      if (params.outcome === "retry") {
        if (row.attempts < row.maxAttempts) {
          row.status = "pending";
          row.claimToken = null;
          row.leaseUntilMs = null;
          row.nextAttemptAtMs = clockMs + (params.retryAfterSeconds ?? 30) * 1000;
          return { applied: true, finalStatus: "pending" };
        }
        row.status = "dead_letter";
        row.claimToken = null;
        row.leaseUntilMs = null;
        return { applied: true, finalStatus: "dead_letter" };
      }

      row.status = params.outcome;
      row.claimToken = null;
      row.leaseUntilMs = null;
      return { applied: true, finalStatus: params.outcome };
    });

    const sentCalls: Array<{ idempotencyKey: string; atSec: number }> = [];
    let row1HttpAttempts = 0;

    const transport: EmailTransport = {
      providerName: "resend",
      async send(req) {
        sentCalls.push({
          idempotencyKey: req.idempotencyKey,
          atSec: Math.round((clockMs - t0) / 1000),
        });
        if (req.idempotencyKey === "h04:retry:row1") {
          row1HttpAttempts++;
          if (row1HttpAttempts === 1) {
            return {
              status: "retryable_failure",
              errorCode: "PROVIDER_RATE_LIMITED",
              errorSummary: "Fallo temporal simulado",
              retryAfterSeconds: 30,
              uncertain: false,
            };
          }
          return { status: "sent", providerMessageId: "re_row1_attempt2_ok" };
        }
        // Los 4 mensajes posteriores (2..5) y el mensaje 6 tardan 8 s cada uno
        clockMs += 8_000;
        return { status: "sent", providerMessageId: `re_${req.idempotencyKey}` };
      },
    };

    const res = await processNotificationOutboxBatch({} as never, {
      transport,
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 10,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => new Date(clockMs),
    });

    // 7 reclamos reales en BD = 7 finalizaciones reales = contadores exactos
    expect(totalDbClaims).toBe(7);
    expect(totalDbCompletions).toBe(7);
    expect(res.claimed).toBe(7);
    expect(res.retried).toBe(1);
    expect(res.sent).toBe(6);
    expect(res.deadLettered).toBe(0);
    expect(res.cancelled).toBe(0);
    expect(res.fenced).toBe(0);
    expect(
      res.sent + res.retried + res.cancelled + res.deadLettered + res.fenced,
    ).toBe(res.claimed);

    // Ninguna fila abandonada en processing ni derivada a dead_letter; todas entregadas
    expect(rows.filter((r) => r.status === "processing")).toHaveLength(0);
    expect(rows.filter((r) => r.status === "dead_letter")).toHaveLength(0);
    expect(rows.every((r) => r.status === "sent")).toBe(true);

    // La fila 1 realizó exactamente 2 envíos HTTP reales conservando su Idempotency-Key
    const row1Calls = sentCalls.filter((c) => c.idempotencyKey === "h04:retry:row1");
    expect(row1Calls).toHaveLength(2);
    expect(row1Calls[0]?.atSec).toBe(0);
    expect(row1Calls[1]?.atSec).toBe(32);
    expect(rows[0]?.attempts).toBe(2);

    // El mensaje posterior (fila 6) también se procesó sin cortarse el lote
    expect(sentCalls.filter((c) => c.idempotencyKey === "h04:msg:6")).toHaveLength(1);
  });

  it("escenario de 32 s con límite exacto (limit=6): procesa el segundo intento real de la fila 1 sin abandonarla y deja la fila 6 intacta en pending para el próximo ciclo", async () => {
    const t0 = Date.parse("2026-12-17T12:00:00Z");
    let clockMs = t0;
    let claimSeq = 0;

    const rows = [1n, 2n, 3n, 4n, 5n, 6n].map((id) => ({
      id,
      idempotencyKey: `h04:lim6:${id.toString()}`,
      status: "pending" as "pending" | "processing" | "sent" | "dead_letter" | "cancelled",
      attempts: 0,
      maxAttempts: 2,
      nextAttemptAtMs: t0 - 1000 + Number(id),
      claimToken: null as string | null,
      templateItem: makeClaimedAdminItem(id, t0, {
        idempotencyKey: `h04:lim6:${id.toString()}`,
        maxAttempts: 2,
      }),
    }));

    claimBatchMock.mockImplementation(async (_db, params) => {
      const leaseMs = (params.leaseSeconds ?? 60) * 1000;
      const eligible = rows.find(
        (r) =>
          r.status === "pending" &&
          r.nextAttemptAtMs <= clockMs &&
          r.attempts < r.maxAttempts,
      );
      if (!eligible) return [];
      claimSeq++;
      eligible.status = "processing";
      eligible.attempts += 1;
      eligible.claimToken = `00000000-0000-4000-8000-${String(claimSeq).padStart(12, "0")}`;
      return [
        {
          ...eligible.templateItem,
          attempts: eligible.attempts,
          claimToken: eligible.claimToken,
          leaseUntil: new Date(clockMs + leaseMs),
          firstAttemptAt: new Date(t0),
        },
      ];
    });

    completeDeliveryMock.mockImplementation(async (_db, params) => {
      const row = rows.find((r) => r.id === params.id);
      if (!row || row.status !== "processing" || row.claimToken !== params.claimToken) {
        return { applied: false, finalStatus: row?.status ?? "not_found" };
      }
      if (params.outcome === "sent") {
        row.status = "sent";
        row.claimToken = null;
        return { applied: true, finalStatus: "sent" };
      }
      row.status = "pending";
      row.claimToken = null;
      row.nextAttemptAtMs = clockMs + (params.retryAfterSeconds ?? 30) * 1000;
      return { applied: true, finalStatus: "pending" };
    });

    let row1Calls = 0;
    const sentKeys: string[] = [];
    const res = await processNotificationOutboxBatch({} as never, {
      transport: {
        providerName: "resend",
        async send(req) {
          sentKeys.push(req.idempotencyKey);
          if (req.idempotencyKey === "h04:lim6:1") {
            row1Calls++;
            if (row1Calls === 1) {
              return {
                status: "retryable_failure",
                errorCode: "PROVIDER_RATE_LIMITED",
                errorSummary: "Fallo temporal",
                retryAfterSeconds: 30,
                uncertain: false,
              };
            }
            return { status: "sent", providerMessageId: "re_lim6_row1_ok" };
          }
          clockMs += 8_000;
          return { status: "sent", providerMessageId: `re_${req.idempotencyKey}` };
        },
      },
      appUrl: "http://127.0.0.1:3000",
      encryption: { keyHex: KEY_HEX, keyVersion: 1 },
      limit: 6,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => new Date(clockMs),
    });

    expect(res.claimed).toBe(6);
    expect(res.retried).toBe(1);
    expect(res.sent).toBe(5);
    expect(res.deadLettered).toBe(0);
    expect(rows.filter((r) => r.status === "processing")).toHaveLength(0);
    expect(rows[0]).toMatchObject({ status: "sent", attempts: 2 });
    expect(rows[5]).toMatchObject({ status: "pending", attempts: 0 });
    expect(sentKeys.filter((k) => k === "h04:lim6:1")).toHaveLength(2);
  });
});
