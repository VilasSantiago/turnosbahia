import { validateNotice } from "@/modules/bookings/repo";
import { fixtureBooking } from "./booking-fixture";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as cronNotificationsPost } from "@/app/api/internal/cron/notifications/route";
import { getRuntimeSql, type RuntimeDb } from "@/db";
import {
  runWithActorContext,
  runWithNotificationWorkerContext,
} from "@/db/context";
import { invokeNotificationsCronEndpoint } from "@/db/run-notifications-worker";
import * as schema from "@/db/schema";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import { createEstablishmentWithOwner } from "@/modules/establishments/establishments.repo";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import type { AccountIdentity } from "@/modules/identity/rbac";
import {
  dispatchOutboxNotificationBestEffort,
  processNotificationOutboxBatch,
} from "@/modules/notifications/dispatcher";
import {
  cancelPendingNotifications,
  claimNotificationOutboxBatch,
  completeNotificationDelivery,
  enqueueNotification,
  enqueueNotificationInTransaction,
  getNotificationQueueHealthForAdmin,
  listSanitizedDeadLetterNotifications,
} from "@/modules/notifications/outbox.repo";
import {
  createResendHttpTransport,
  type EmailTransport,
} from "@/modules/notifications/resend-transport";
import {
  createConfirmedPlatformAdmin,
  createSyntheticUser,
  requireSupabaseAdminDbUrl,
} from "./mfa-test-helpers";

function toRegularAccount(userId: string): AccountIdentity {
  return {
    userId,
    platformRole: "user",
    aal: "aal1",
    mfaState: "not_applicable",
    hasVerifiedTotpFactor: false,
    mfaVerifiedAtUnixSec: null,
  };
}

function getPgCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof rec.code === "string") return rec.code;
  if (typeof rec.cause?.code === "string") return rec.cause.code;
  return undefined;
}

interface MockResendCall {
  readonly authorization: string;
  readonly idempotencyKey: string;
  readonly body: Record<string, unknown>;
}

describe("Fase 2.4 — Transactional Outbox (notification_outbox), Resend HTTP, concurrencia SKIP LOCKED, recuperación M-06 y dead_letter saneado", () => {
  let runtimeSql: ReturnType<typeof postgres> | undefined;
  let singleConnSql: ReturnType<typeof postgres> | undefined;
  let migratorSql: ReturnType<typeof postgres> | undefined;
  let adminSql: ReturnType<typeof postgres> | undefined;
  let runtimeDb: RuntimeDb;
  let singleConnDb: RuntimeDb;
  let runtimeEnv: ReturnType<typeof parseRuntimeEnv>;
  let migrationUrl: string;
  let adminDbUrl: string;
  let defaultCategoryId: bigint;
  let encryptionConfig: { keyHex: string; keyVersion: number };

  let mockServer: http.Server | undefined;
  let mockBaseUrl = "";
  let mockHandler: (
    call: MockResendCall,
    res: http.ServerResponse,
  ) => void = (_call, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "re_default_ok" }));
  };
  const mockCalls: MockResendCall[] = [];

  async function createSyntheticRegularUser(prefix: string, fullName: string) {
    const user = await createSyntheticUser(runtimeEnv, prefix, {
      confirmEmail: true,
    });
    await ensureProfileForUser(runtimeDb, {
      userId: user.id,
      fullName,
    });
    return {
      ...user,
      account: toRegularAccount(user.id),
    };
  }

  beforeAll(async () => {
    runtimeEnv = parseRuntimeEnv(process.env);
    migrationUrl = parseMigrationEnv(process.env).DATABASE_MIGRATION_URL;
    adminDbUrl = requireSupabaseAdminDbUrl();
    encryptionConfig = {
      keyHex: runtimeEnv.ENCRYPTION_KEY,
      keyVersion: runtimeEnv.ENCRYPTION_KEY_VERSION,
    };

    runtimeSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 8,
    });
    singleConnSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 1,
    });
    migratorSql = postgres(migrationUrl, {
      prepare: false,
      max: 1,
    });
    adminSql = postgres(adminDbUrl, {
      prepare: false,
      max: 1,
    });

    runtimeDb = drizzle(runtimeSql, { schema });
    singleConnDb = drizzle(singleConnSql, { schema });

    const categories = await listActiveCategories(runtimeDb);
    defaultCategoryId = categories[0]!.id;

    // Servidor HTTP local efímero en 127.0.0.1 para probar el transporte HTTP real de Resend sin red externa
    mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        const call: MockResendCall = {
          authorization: String(req.headers.authorization ?? ""),
          idempotencyKey: String(req.headers["idempotency-key"] ?? ""),
          body: parsed,
        };
        mockCalls.push(call);
        mockHandler(call, res);
      });
    });

    await new Promise<void>((resolve) => {
      mockServer!.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = mockServer.address() as AddressInfo;
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
    }
    await runtimeSql?.end({ timeout: 5 });
    await singleConnSql?.end({ timeout: 5 });
    await migratorSql?.end({ timeout: 5 });
    await adminSql?.end({ timeout: 5 });
    try {
      await getRuntimeSql().end({ timeout: 5 });
    } catch {
      // Ignorar si getRuntimeSql no fue inicializado
    }
  });

  it("verifica propiedad turnosbahia_migrator, FORCE RLS, cero acceso directo a tabla, cero FKs sin índice, permisos de funciones y limpieza de app.worker_scope tras COMMIT/ROLLBACK", async () => {
    const [tableMeta] = await adminSql!<
      {
        owner: string;
        rls: boolean;
        force_rls: boolean;
        pub_any: boolean;
        anon_any: boolean;
        auth_any: boolean;
        portal_any: boolean;
        app_any: boolean;
      }[]
    >`
      SELECT
        pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity AS rls,
        c.relforcerowsecurity AS force_rls,
        (
          has_table_privilege('public', c.oid, 'SELECT')
          OR has_table_privilege('public', c.oid, 'INSERT')
          OR has_table_privilege('public', c.oid, 'UPDATE')
          OR has_table_privilege('public', c.oid, 'DELETE')
        ) AS pub_any,
        (
          has_table_privilege('anon', c.oid, 'SELECT')
          OR has_table_privilege('anon', c.oid, 'INSERT')
          OR has_table_privilege('anon', c.oid, 'UPDATE')
          OR has_table_privilege('anon', c.oid, 'DELETE')
        ) AS anon_any,
        (
          has_table_privilege('authenticated', c.oid, 'SELECT')
          OR has_table_privilege('authenticated', c.oid, 'INSERT')
          OR has_table_privilege('authenticated', c.oid, 'UPDATE')
          OR has_table_privilege('authenticated', c.oid, 'DELETE')
        ) AS auth_any,
        (
          has_table_privilege('turnosbahia_portal', c.oid, 'SELECT')
          OR has_table_privilege('turnosbahia_portal', c.oid, 'INSERT')
          OR has_table_privilege('turnosbahia_portal', c.oid, 'UPDATE')
          OR has_table_privilege('turnosbahia_portal', c.oid, 'DELETE')
        ) AS portal_any,
        (
          has_table_privilege('turnosbahia_app', c.oid, 'SELECT')
          OR has_table_privilege('turnosbahia_app', c.oid, 'INSERT')
          OR has_table_privilege('turnosbahia_app', c.oid, 'UPDATE')
          OR has_table_privilege('turnosbahia_app', c.oid, 'DELETE')
        ) AS app_any
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'notification_outbox'
    `;

    expect(tableMeta).toEqual({
      owner: "turnosbahia_migrator",
      rls: true,
      force_rls: true,
      pub_any: false,
      anon_any: false,
      auth_any: false,
      portal_any: false,
      app_any: false,
    });

    // Cero FKs sin índice en notification_outbox
    const unindexedFks = await adminSql!<
      { table_name: string; conname: string }[]
    >`
      SELECT
        c.conrelid::regclass::text AS table_name,
        c.conname
      FROM pg_constraint c
      JOIN pg_class rel ON rel.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = rel.relnamespace
      WHERE c.contype = 'f'
        AND n.nspname = 'public'
        AND rel.relname = 'notification_outbox'
        AND NOT EXISTS (
          SELECT 1
          FROM pg_index i
          WHERE i.indrelid = c.conrelid
            AND i.indisvalid
            AND (
              string_to_array(i.indkey::text, ' ')::int2[]
            )[1:array_length(c.conkey, 1)] = c.conkey::int2[]
        )
    `;
    expect(unindexedFks).toEqual([]);

    // Propiedad, SECURITY DEFINER, search_path="" y privilegios EXECUTE de las 8 funciones
    const fns = await adminSql!<
      {
        proname: string;
        owner: string;
        secdef: boolean;
        proconfig: string[] | null;
        pub_exec: boolean;
        anon_exec: boolean;
        auth_exec: boolean;
        portal_exec: boolean;
        app_exec: boolean;
      }[]
    >`
      SELECT
        p.proname,
        pg_get_userbyid(p.proowner) AS owner,
        p.prosecdef AS secdef,
        p.proconfig,
        has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
        has_function_privilege('turnosbahia_portal', p.oid, 'EXECUTE') AS portal_exec,
        has_function_privilege('turnosbahia_app', p.oid, 'EXECUTE') AS app_exec
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'private'
        AND p.proname IN (
          'protect_notification_outbox_invariants',
          'is_notification_worker_context',
          'enqueue_notification',
          'claim_notification_outbox_batch',
          'renew_notification_lease',
          'complete_notification_delivery',
          'cancel_pending_notifications',
          'list_dead_letter_notifications',
          'get_notification_queue_health'
        )
      ORDER BY p.proname
    `;

    expect(fns).toHaveLength(9);
    for (const fn of fns) {
      expect(fn.owner, fn.proname).toBe("turnosbahia_migrator");
      expect(fn.secdef, fn.proname).toBe(true);
      expect(fn.proconfig, fn.proname).toContain('search_path=""');
      expect(fn.pub_exec, fn.proname).toBe(false);
      expect(fn.anon_exec, fn.proname).toBe(false);
      expect(fn.auth_exec, fn.proname).toBe(false);
      expect(fn.portal_exec, fn.proname).toBe(false);
      const shouldAppExec =
        fn.proname !== "protect_notification_outbox_invariants" &&
        fn.proname !== "is_notification_worker_context";
      expect(fn.app_exec, fn.proname).toBe(shouldAppExec);
    }

    // Llamar claim sin contexto worker -> rechazado 42501
    await expect(
      runtimeSql!`SELECT * FROM private.claim_notification_outbox_batch(1, 60, NULL, false, 15)`,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // Reutilización de conexión física (max: 1) tras COMMIT y ROLLBACK de runWithNotificationWorkerContext -> limpia app.worker_scope
    let pidCommit = 0;
    let pidRollback = 0;
    await runWithNotificationWorkerContext(singleConnDb, async (tx) => {
      const [r] = (await tx.execute(
        sql`SELECT pg_backend_pid()::int AS pid, current_setting('app.worker_scope', true) AS scope`,
      )) as unknown as { pid: number; scope: string }[];
      pidCommit = r!.pid;
      expect(r?.scope).toBe("notification_dispatcher");
    });

    await expect(
      runWithNotificationWorkerContext(singleConnDb, async (tx) => {
        const [r] = (await tx.execute(
          sql`SELECT pg_backend_pid()::int AS pid`,
        )) as unknown as { pid: number }[];
        pidRollback = r!.pid;
        throw new Error("FORCED_WORKER_ROLLBACK");
      }),
    ).rejects.toThrow("FORCED_WORKER_ROLLBACK");

    const [afterProbe] = await singleConnSql!<
      { pid: number; scope: string | null }[]
    >`
      SELECT pg_backend_pid()::int AS pid, current_setting('app.worker_scope', true) AS scope
    `;
    expect(pidCommit).toBe(pidRollback);
    expect(pidRollback).toBe(afterProbe!.pid);
    expect(afterProbe?.scope || "").toBe("");
  });

  it("encola atómicamente con cifrado AES-256-GCM + AAD, idempotencia segura, autorización, entrega HTTP Resend real, purga del sobre y bloqueo terminal", async () => {
    const owner = await createSyntheticRegularUser("nt-own", "Dueña Notif");
    const outsider = await createSyntheticRegularUser("nt-out", "Ajeno Notif");
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "nt-adm",
      fullName: "Admin Notif",
    });

    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Peluquería Bahía Outbox",
        slug: `peluqueria-outbox-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Lucía Gómez",
      },
    });

    const keyRollback = `admin:est:${est.establishmentId.toString()}:rollback:${Date.now()}`;
    // 1. Atomicidad: un rollback revierte el encolado en la misma TX
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: owner.id, aal: "aal1" },
        async (tx) => {
          await enqueueNotificationInTransaction(tx, {
            idempotencyKey: keyRollback,
            recipientEmail: "admin-secret@turnosbahia.test",
            establishmentId: est.establishmentId,
            encryption: encryptionConfig,
            payload: {
              type: "admin_establishment_pending",
              establishmentName: "Peluquería Bahía Outbox",
              establishmentSlug: est.slug,
              categoryName: "Peluquerías",
              city: "Bahía Blanca",
              ownerDisplayName: "Dueña Notif",
            },
          });
          throw new Error("ROLLBACK_BUSINESS_TX");
        },
      ),
    ).rejects.toThrow("ROLLBACK_BUSINESS_TX");

    const [afterRollback] = await migratorSql!<{ c: number }[]>`
      SELECT count(*)::int AS c FROM public.notification_outbox WHERE idempotency_key = ${keyRollback}
    `;
    expect(afterRollback?.c).toBe(0);

    // 2. Autorización: ajeno y anónimo NO pueden encolar avisos comerciales ni cancelaciones/créditos
    await expect(
      enqueueNotification(runtimeDb, {
        actorUserId: null,
        idempotencyKey: `anon:cancel:${est.establishmentId.toString()}:${Date.now()}`,
        recipientEmail: "cliente@turnosbahia.test",
        establishmentId: est.establishmentId,
        bookingId: 9001n,
        encryption: encryptionConfig,
        payload: {
          type: "booking_cancelled",
          establishmentName: "Peluquería Bahía Outbox",
          serviceName: "Corte",
          startsAtLocalLabel: "18/12 10:00",
          cancelledBy: "client",
          creditIssued: false,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    await expect(
      enqueueNotification(runtimeDb, {
        actorUserId: outsider.id,
        idempotencyKey: `forged:admin:${est.establishmentId.toString()}:${Date.now()}`,
        recipientEmail: "admin@turnosbahia.test",
        establishmentId: est.establishmentId,
        encryption: encryptionConfig,
        payload: {
          type: "admin_establishment_pending",
          establishmentName: "Forjado",
          establishmentSlug: est.slug,
          categoryName: "Peluquerías",
          city: "Bahía Blanca",
          ownerDisplayName: "Ajeno",
        },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    await expect(
      enqueueNotification(runtimeDb, {
        actorUserId: owner.id,
        idempotencyKey: `forged:mod:${est.establishmentId.toString()}:${Date.now()}`,
        recipientEmail: "owner@turnosbahia.test",
        establishmentId: est.establishmentId,
        encryption: encryptionConfig,
        payload: {
          type: "establishment_moderation_result",
          establishmentName: "Peluquería Bahía Outbox",
          decision: "approved",
        },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // 3. Encolado legítimo + idempotencia + detección de colisión cruzada
    const validKey = `admin:est:${est.establishmentId.toString()}:pending:${Date.now()}`;
    const first = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: validKey,
      recipientEmail: "admin.secreto@turnosbahia.test",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Peluquería Bahía Outbox",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Dueña Notif",
      },
    });
    expect(first.enqueued).toBe(true);

    // Repetición idempotente -> mismo id, enqueued: false
    const replay = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: validKey,
      recipientEmail: "admin.secreto@turnosbahia.test",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Peluquería Bahía Outbox",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Dueña Notif",
      },
    });
    expect(replay).toEqual({ id: first.id, enqueued: false });

    // Colisión con otro tipo sobre la misma idempotency_key -> rechazada 23505
    await expect(
      enqueueNotification(runtimeDb, {
        actorUserId: admin.id,
        actorAal: "aal2",
        idempotencyKey: validKey,
        recipientEmail: "owner@turnosbahia.test",
        establishmentId: est.establishmentId,
        encryption: encryptionConfig,
        payload: {
          type: "establishment_moderation_result",
          establishmentName: "Peluquería Bahía Outbox",
          decision: "approved",
        },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "23505");

    // Verificar en PostgreSQL que el correo y texto plano NO existen en claro en la fila
    const [storedRaw] = await migratorSql!<
      { recipient_masked: string; envelope_text: string }[]
    >`
      SELECT recipient_masked, encrypted_envelope::text AS envelope_text
      FROM public.notification_outbox
      WHERE id = ${first.id.toString()}::bigint
    `;
    expect(storedRaw?.recipient_masked).toBe("a***o@turnosbahia.test");
    expect(storedRaw?.envelope_text).not.toContain("admin.secreto@turnosbahia.test");
    expect(storedRaw?.envelope_text).not.toContain("Peluquería Bahía Outbox");

    // 4. Despacho real contra mock HTTP local de Resend usando createResendHttpTransport
    mockCalls.length = 0;
    mockHandler = (_call, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "re_live_local_001" }));
    };

    const transport = createResendHttpTransport({
      apiKey: "re_local_integration_test_key_1234",
      fromEmail: "notificaciones@turnosbahia.com.ar",
      apiBaseUrl: mockBaseUrl,
      timeoutMs: 3000,
    });

    const summary = await processNotificationOutboxBatch(runtimeDb, {
      transport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: first.id,
      limit: 1,
    });

    expect(summary.claimed).toBe(1);
    expect(summary.sent).toBe(1);
    expect(mockCalls).toHaveLength(1);
    expect(mockCalls[0]?.authorization).toBe(
      "Bearer re_local_integration_test_key_1234",
    );
    expect(mockCalls[0]?.idempotencyKey).toBe(validKey);
    expect(mockCalls[0]?.body.to).toEqual(["admin.secreto@turnosbahia.test"]);

    // Al pasar a `sent`, el sobre cifrado se purga a NULL y el estado es terminal inmutable
    const [sentRow] = await migratorSql!<
      {
        status: string;
        provider_message_id: string | null;
        encrypted_envelope: unknown;
        claim_token: string | null;
      }[]
    >`
      SELECT status, provider_message_id, encrypted_envelope, claim_token
      FROM public.notification_outbox
      WHERE id = ${first.id.toString()}::bigint
    `;
    expect(sentRow).toEqual({
      status: "sent",
      provider_message_id: "re_live_local_001",
      encrypted_envelope: null,
      claim_token: null,
    });

    await expect(
      migratorSql!`
        UPDATE public.notification_outbox
        SET status = 'pending'
        WHERE id = ${first.id.toString()}::bigint
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");
  });

  it("prioriza OTP, garantiza exclusión concurrente SKIP LOCKED entre 5 workers, aplica fencing token (claim_token) y valida versión/cancelación previa al envío", async () => {
    const owner = await createSyntheticRegularUser("nt-conc", "Dueño Conc");
    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Barbería Concurrencia",
        slug: `barberia-conc-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Carlos Staff",
      },
    });

    const nowMs = Date.now();
    // 1. Priorización OTP: encolar recordatorio primero (priority=70) y OTP después (priority=10)
    const reminder = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `prio:rem:${nowMs}`,
      recipientEmail: "cliente.rem@example.com",
      establishmentId: est.establishmentId,
      bookingId: await fixtureBooking(migratorSql!,est.establishmentId,2),
      expectedBookingVersion: 1,
      expiresAt: new Date(nowMs + 3_600_000),
      encryption: encryptionConfig,
      payload: {
        type: "booking_reminder",
        establishmentName: "Barbería Concurrencia",
        professionalName: "Carlos Staff",
        serviceName: "Corte",
        startsAtLocalLabel: "18/12 10:00",
      },
    });
    const otp = await enqueueNotification(runtimeDb, {
      actorUserId: null,
      idempotencyKey: `prio:otp:${nowMs}`,
      recipientEmail: "cliente.otp@example.com",
      expiresAt: new Date(nowMs + 600_000),
      encryption: encryptionConfig,
      payload: {
        type: "client_dni_otp",
        otpCode: "774411",
        expiresInMinutes: 10,
      },
    });

    // Reclamar solo 1 -> debe salir el OTP (priority 10) antes que el reminder (priority 70)
    const firstClaim = await claimNotificationOutboxBatch(runtimeDb, {
      limit: 1,
      leaseSeconds: 60,
    });
    expect(firstClaim).toHaveLength(1);
    expect(firstClaim[0]?.id).toBe(otp.id);
    expect(firstClaim[0]?.type).toBe("client_dni_otp");

    // 2. Zombie worker fencing: expira lease del OTP, Worker 2 reclama con nuevo token y completa `sent`;
    //    Worker 1 rezagado intenta completar con token viejo -> applied=false, cero sobrescritura
    const staleToken = firstClaim[0]!.claimToken;
    await migratorSql!`
      UPDATE public.notification_outbox
      SET lease_until = now() - interval '5 seconds'
      WHERE id = ${otp.id.toString()}::bigint
    `;

    const reclaim = await claimNotificationOutboxBatch(runtimeDb, {
      limit: 1,
      leaseSeconds: 60,
      onlyId: otp.id,
    });
    expect(reclaim).toHaveLength(1);
    expect(reclaim[0]?.claimToken).not.toBe(staleToken);
    expect(reclaim[0]?.attempts).toBe(2);

    const winnerRes = await completeNotificationDelivery(runtimeDb, {
      id: otp.id,
      claimToken: reclaim[0]!.claimToken,
      outcome: "sent",
      providerMessageId: "re_otp_winner_1",
    });
    expect(winnerRes).toEqual({ applied: true, finalStatus: "sent" });

    const zombieRes = await completeNotificationDelivery(runtimeDb, {
      id: otp.id,
      claimToken: staleToken,
      outcome: "retry",
      errorCode: "PROVIDER_TIMEOUT",
      errorSummary: "Intento rezagado",
    });
    expect(zombieRes).toEqual({ applied: false, finalStatus: "sent" });

    // 3. Validación previa al envío (versión de reserva obsoleta) -> cancelado sin llamar al transporte
    let transportCalledForStale = 0;
    const spyTransport: EmailTransport = {
      providerName: "resend",
      async send() {
        transportCalledForStale++;
        return { status: "sent", providerMessageId: "should_not_send" };
      },
    };
    const staleSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: spyTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: reminder.id,
      preSendValidator: async (item) => {
        expect(item.expectedBookingVersion).toBe(1);
        return {
          proceed: false,
          reasonCode: "SUPERSEDED_BOOKING_VERSION",
          reasonSummary: "La reserva fue reprogramada antes del envío.",
        };
      },
    });
    expect(staleSummary.cancelled).toBe(1);
    expect(transportCalledForStale).toBe(0);

    // 4. Cancelación transaccional de recordatorios pendientes (`cancelPendingNotifications`)
    const cancelledBooking = await fixtureBooking(migratorSql!,est.establishmentId,6);
    const remCancel = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `cancel:rem:${nowMs}`,
      recipientEmail: "cliente.cancel@example.com",
      establishmentId: est.establishmentId,
      bookingId: cancelledBooking,
      expectedBookingVersion: 1,
      scheduledFor: new Date(nowMs + 1_800_000),
      expiresAt: new Date(nowMs + 3_600_000),
      encryption: encryptionConfig,
      payload: {
        type: "booking_reminder",
        establishmentName: "Barbería Concurrencia",
        professionalName: "Carlos Staff",
        serviceName: "Barba",
        startsAtLocalLabel: "19/12 11:00",
      },
    });
    const cancelledCount = await cancelPendingNotifications(runtimeDb, {
      actorUserId: owner.id,
      establishmentId: est.establishmentId,
      bookingId: cancelledBooking,
      types: ["booking_reminder"],
      reasonCode: "BOOKING_CANCELLED",
    });
    expect(cancelledCount).toBe(1);
    const [cancelledRow] = await migratorSql!<
      { status: string; encrypted_envelope: unknown }[]
    >`
      SELECT status, encrypted_envelope
      FROM public.notification_outbox
      WHERE id = ${remCancel.id.toString()}::bigint
    `;
    expect(cancelledRow).toEqual({ status: "cancelled", encrypted_envelope: null });

    // 5. Concurrencia real SKIP LOCKED: 4 notificaciones due + 5 workers reclamando en paralelo -> 0 duplicados
    const batchIds: bigint[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await enqueueNotification(runtimeDb, {
        actorUserId: owner.id,
        idempotencyKey: `skip:lock:${nowMs}:${i}`,
        recipientEmail: `conc${i}@example.com`,
        establishmentId: est.establishmentId,
        priority: 2,
        encryption: encryptionConfig,
        payload: {
          type: "booking_confirmed",
          establishmentName: "Barbería Concurrencia",
          professionalName: "Carlos Staff",
          serviceName: `Servicio ${i}`,
          startsAtLocalLabel: "20/12 15:00",
        },
      });
      batchIds.push(res.id);
    }

    const parallelClaims = await Promise.all(
      Array.from({ length: 5 }, () =>
        claimNotificationOutboxBatch(runtimeDb, { limit: 1, leaseSeconds: 60 }),
      ),
    );
    try {
      const claimedIds = parallelClaims
        .flat()
        .map((item) => item.id)
        .filter((id) => batchIds.includes(id));

      expect(new Set(claimedIds).size).toBe(claimedIds.length);
      expect(claimedIds).toHaveLength(4);
    } finally {
      // Completar las reclamadas para dejar cola limpia en ejecuciones repetidas
      for (const item of parallelClaims.flat()) {
        await completeNotificationDelivery(runtimeDb, {
          id: item.id,
          claimToken: item.claimToken,
          outcome: "sent",
          providerMessageId: `re_conc_${item.id.toString()}`,
        });
      }
    }
  });

  it("M-06 / Criterio #11: cubre OTP vencido, recordatorio obsoleto tras caída, caída proveedor + reintento con misma Idempotency-Key, cuota agotada (429), abandono >24h -> dead_letter saneado (Admin AAL2)", async () => {
    const owner = await createSyntheticRegularUser("nt-m06-o", "Owner M06");
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "nt-m06-adm",
      fullName: "Admin M06",
    });

    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Estudio Resiliencia M06",
        slug: `estudio-m06-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Sofía M06",
      },
    });

    const ts = Date.now();
    let httpSendCount = 0;
    const sentIdempotencyKeys: string[] = [];

    // 1. OTP vencido antes del envío -> cancelado automáticamente sin invocar transporte
    const expiredOtp = await enqueueNotification(runtimeDb, {
      actorUserId: null,
      idempotencyKey: `m06:otp:exp:${ts}`,
      recipientEmail: "otp.vencido@example.com",
      expiresAt: new Date(Date.now() + 300),
      encryption: encryptionConfig,
      payload: {
        type: "client_dni_otp",
        otpCode: "998877",
        expiresInMinutes: 1,
      },
    });
    // Esperar vencimiento real del OTP antes de que el worker lo reclame
    await new Promise((r) => setTimeout(r, 450));

    const neverCalledTransport: EmailTransport = {
      providerName: "resend",
      async send(req) {
        httpSendCount++;
        sentIdempotencyKeys.push(req.idempotencyKey);
        return { status: "sent", providerMessageId: "re_unexpected" };
      },
    };
    const expOtpSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: neverCalledTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: expiredOtp.id,
    });
    expect(expOtpSummary.claimed).toBe(0);
    expect(httpSendCount).toBe(0);
    const [expOtpRow] = await migratorSql!<
      { status: string; last_error_code: string | null; encrypted_envelope: unknown }[]
    >`
      SELECT status, last_error_code, encrypted_envelope
      FROM public.notification_outbox
      WHERE id = ${expiredOtp.id.toString()}::bigint
    `;
    expect(expOtpRow).toEqual({
      status: "cancelled",
      last_error_code: "EXPIRED_OTP_BEFORE_SEND",
      encrypted_envelope: null,
    });

    // 2. Recordatorio abandonado por worker caído cuyo turno ya pasó -> descartado sin reenviar
    const obsoleteRem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m06:rem:obs:${ts}`,
      recipientEmail: "rem.obsoleto@example.com",
      establishmentId: est.establishmentId,
      bookingId: await fixtureBooking(migratorSql!,est.establishmentId,3),
      expectedBookingVersion: 1,
      expiresAt: new Date(Date.now() + 350),
      encryption: encryptionConfig,
      payload: {
        type: "booking_reminder",
        establishmentName: "Estudio Resiliencia M06",
        professionalName: "Sofía M06",
        serviceName: "Peinado",
        startsAtLocalLabel: "17/12 10:00",
      },
    });
    // Worker reclama (con validador de versión habilitado) y muere; vence tanto el lease como expires_at
    const remClaimed = await claimNotificationOutboxBatch(runtimeDb, {
      onlyId: obsoleteRem.id,
      limit: 1,
      includeBookingVersioned: true,
    });
    expect(remClaimed).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 450));
    await migratorSql!`
      UPDATE public.notification_outbox
      SET lease_until = now() - interval '2 minutes'
      WHERE id = ${obsoleteRem.id.toString()}::bigint
    `;
    await processNotificationOutboxBatch(runtimeDb, {
      transport: neverCalledTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: obsoleteRem.id,
    });
    expect(httpSendCount).toBe(0);
    const [obsRemRow] = await migratorSql!<
      { status: string; last_error_code: string | null }[]
    >`
      SELECT status, last_error_code
      FROM public.notification_outbox
      WHERE id = ${obsoleteRem.id.toString()}::bigint
    `;
    expect(obsRemRow).toEqual({
      status: "cancelled",
      last_error_code: "OBSOLETE_BEFORE_SEND",
    });

    // 3. Caída temporal del proveedor (HTTP 503) -> reintento exponencial -> recuperación con MISMA Idempotency-Key
    const retryKey = `m06:retry:503:${ts}`;
    const retryItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: retryKey,
      recipientEmail: "cliente.retry@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio Resiliencia M06",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M06",
      },
    });

    mockCalls.length = 0;
    let attemptCounter = 0;
    mockHandler = (_call, res) => {
      attemptCounter++;
      if (attemptCounter === 1) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "provider down" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "re_recovered_2nd_try" }));
    };
    const liveTransport = createResendHttpTransport({
      apiKey: "re_local_m06_key_123456789",
      fromEmail: "notificaciones@turnosbahia.com.ar",
      apiBaseUrl: mockBaseUrl,
    });

    const firstAttemptSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: retryItem.id,
    });
    expect(firstAttemptSummary.retried).toBe(1);

    // Adelantar next_attempt_at para simular paso del backoff exponencial y reintentar
    await migratorSql!`
      UPDATE public.notification_outbox
      SET next_attempt_at = now() - interval '1 second'
      WHERE id = ${retryItem.id.toString()}::bigint
    `;
    const secondAttemptSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: retryItem.id,
    });
    expect(secondAttemptSummary.sent).toBe(1);
    expect(mockCalls).toHaveLength(2);
    expect(mockCalls[0]?.idempotencyKey).toBe(retryKey);
    expect(mockCalls[1]?.idempotencyKey).toBe(retryKey);

    // 4. Cuota agotada (HTTP 429 daily_quota_exceeded) -> diferido + alerta operativa activa
    const quotaItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m06:quota:429:${ts}`,
      recipientEmail: "cliente.cuota@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio Resiliencia M06",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M06",
      },
    });
    mockHandler = (_call, res) => {
      res.writeHead(429, {
        "content-type": "application/json",
        "retry-after": "120",
      });
      res.end(JSON.stringify({ name: "daily_quota_exceeded" }));
    };
    const quotaSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: quotaItem.id,
    });
    expect(quotaSummary.retried).toBe(1);
    expect(quotaSummary.alerts.providerRateLimited).toBe(true);
    expect(quotaSummary.queueHealth.quotaRateLimitedLastHourCount).toBeGreaterThanOrEqual(
      1,
    );

    // 5. Abandono fuera de ventana de idempotencia de 24 h -> dead_letter + requires_manual_review sin reenviar
    const past24hItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m06:past24h:${ts}`,
      recipientEmail: "cliente.sensible.pii@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio Resiliencia M06",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M06",
      },
    });
    await claimNotificationOutboxBatch(runtimeDb, { onlyId: past24hItem.id });
    await migratorSql!`
      UPDATE public.notification_outbox
      SET lease_until = now() - interval '1 hour',
          first_attempt_at = now() - interval '25 hours'
      WHERE id = ${past24hItem.id.toString()}::bigint
    `;

    httpSendCount = 0;
    await processNotificationOutboxBatch(runtimeDb, {
      transport: neverCalledTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: past24hItem.id,
    });
    expect(httpSendCount).toBe(0);

    // 6. Lectura saneada de dead_letter: bloqueada a usuario común y admin AAL1; permitida a admin AAL2 sin PII ni sobres
    await expect(
      listSanitizedDeadLetterNotifications(runtimeDb, {
        actorUserId: owner.id,
        actorAal: "aal1",
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    await expect(
      listSanitizedDeadLetterNotifications(runtimeDb, {
        actorUserId: admin.id,
        actorAal: "aal1",
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    const deadLetters = await listSanitizedDeadLetterNotifications(runtimeDb, {
      actorUserId: admin.id,
      actorAal: "aal2",
      limit: 50,
    });
    const matchedDlq = deadLetters.find((d) => d.id === past24hItem.id);
    expect(matchedDlq).toBeDefined();
    expect(matchedDlq?.status).toBe("dead_letter");
    expect(matchedDlq?.requiresManualReview).toBe(true);
    expect(matchedDlq?.lastErrorCode).toBe("ABANDONED_PAST_IDEMPOTENCY_WINDOW");
    expect(matchedDlq?.recipientMasked).toBe("c***i@example.com");
    expect(JSON.stringify(matchedDlq, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(
      "cliente.sensible.pii@example.com",
    );

    const adminHealth = await getNotificationQueueHealthForAdmin(runtimeDb, {
      actorUserId: admin.id,
      actorAal: "aal2",
    });
    expect(adminHealth.deadLetterCount).toBeGreaterThanOrEqual(1);
    expect(adminHealth.manualReviewCount).toBeGreaterThanOrEqual(1);

    // 7. Despacho inmediato post-commit (best-effort) sobre un único ítem
    const urgentItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m06:urgent:${ts}`,
      recipientEmail: "urgente@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio Resiliencia M06",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M06",
      },
    });
    mockHandler = (_call, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "re_urgent_immediate_1" }));
    };
    const urgentRes = await dispatchOutboxNotificationBestEffort(runtimeDb, {
      notificationId: urgentItem.id,
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
    });
    expect(urgentRes).toEqual({ attempted: true, sent: true });

    // 8. Agotamiento de max_attempts en error incierto -> dead_letter con requires_manual_review=true,
    //    y fallo permanente en client_dni_otp purga encrypted_envelope = NULL
    const exhaustItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m06:exhaust:${ts}`,
      recipientEmail: "exhaust@example.com",
      establishmentId: est.establishmentId,
      maxAttempts: 2,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio Resiliencia M06",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M06",
      },
    });
    mockHandler = (_call, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "down" }));
    };
    const try1 = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: exhaustItem.id,
    });
    expect(try1.retried).toBe(1);
    await migratorSql!`
      UPDATE public.notification_outbox
      SET next_attempt_at = now() - interval '1 second'
      WHERE id = ${exhaustItem.id.toString()}::bigint
    `;
    const try2 = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: exhaustItem.id,
    });
    expect(try2.deadLettered).toBe(1);
    const [exhaustRow] = await migratorSql!<
      { status: string; requires_manual_review: boolean; attempts: number }[]
    >`
      SELECT status, requires_manual_review, attempts
      FROM public.notification_outbox
      WHERE id = ${exhaustItem.id.toString()}::bigint
    `;
    expect(exhaustRow).toEqual({
      status: "dead_letter",
      requires_manual_review: true,
      attempts: 2,
    });

    const otpPermFail = await enqueueNotification(runtimeDb, {
      actorUserId: null,
      idempotencyKey: `m06:otp:perm:${ts}`,
      recipientEmail: "bad.otp@example.com",
      expiresAt: new Date(Date.now() + 300_000),
      encryption: encryptionConfig,
      payload: {
        type: "client_dni_otp",
        otpCode: "554433",
        expiresInMinutes: 5,
      },
    });
    mockHandler = (_call, res) => {
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ name: "validation_error" }));
    };
    const otpFailSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: otpPermFail.id,
    });
    expect(otpFailSummary.deadLettered).toBe(1);
    const otpFailRowQuery = await migratorSql!<
      { status: string; encrypted_envelope: unknown }[]
    >`
      SELECT status, encrypted_envelope
      FROM public.notification_outbox
      WHERE id = ${otpPermFail.id.toString()}::bigint
    `;
    expect(otpFailRowQuery[0]).toEqual({
      status: "dead_letter",
      encrypted_envelope: null,
    });
  });

  it("2.4-H01 y 2.4-H03: reintento pending >24 h escala a dead_letter con 0 pendientes residuales, entrega inicial programada preservada y OTP abandonado purga sobre cifrado", async () => {
    const owner = await createSyntheticRegularUser("nt-h01-o", "Owner H01");
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "nt-h01-adm",
      fullName: "Admin H01",
    });
    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Local H01 Ventana 24h",
        slug: `local-h01-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Prof H01",
      },
    });
    const ts = Date.now();

    // 1. 2.4-H01: aviso sin caducidad sufre fallo temporal -> vuelve a pending -> interrupción >24 h
    const retryPendingKey = `h01:pending24h:${ts}`;
    const retryPending = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: retryPendingKey,
      recipientEmail: "admin.h01@turnosbahia.test",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Local H01 Ventana 24h",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner H01",
      },
    });

    mockHandler = (_call, res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "temp outage" }));
    };
    const liveTransport = createResendHttpTransport({
      apiKey: "re_local_h01_key_123456789",
      fromEmail: "notificaciones@turnosbahia.com.ar",
      apiBaseUrl: mockBaseUrl,
    });
    const firstFail = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: retryPending.id,
    });
    expect(firstFail.retried).toBe(1);

    // Simular interrupción del programador >24 h estando en `pending`
    await migratorSql!`
      UPDATE public.notification_outbox
      SET first_attempt_at = now() - interval '25 hours',
          next_attempt_at = now() - interval '1 hour'
      WHERE id = ${retryPending.id.toString()}::bigint
    `;

    let unexpectedHttpCalls = 0;
    const zeroCallTransport: EmailTransport = {
      providerName: "resend",
      async send() {
        unexpectedHttpCalls++;
        return { status: "sent", providerMessageId: "should_not_send" };
      },
    };

    // Reanudar ciclo -> 0 HTTP, pasa a dead_letter con revisión manual y 0 pendientes residuales
    const cycle1 = await processNotificationOutboxBatch(runtimeDb, {
      transport: zeroCallTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: retryPending.id,
    });
    expect(cycle1.claimed).toBe(0);
    expect(unexpectedHttpCalls).toBe(0);

    const deadLetters = await listSanitizedDeadLetterNotifications(runtimeDb, {
      actorUserId: admin.id,
      actorAal: "aal2",
      limit: 50,
    });
    const h01Entry = deadLetters.find((d) => d.id === retryPending.id);
    expect(h01Entry).toBeDefined();
    expect(h01Entry?.lastErrorCode).toBe("RETRY_PAST_IDEMPOTENCY_WINDOW");
    expect(h01Entry?.requiresManualReview).toBe(true);

    // Repetir ciclo -> 0 pendientes residuales para ese registro
    await processNotificationOutboxBatch(runtimeDb, {
      transport: zeroCallTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: retryPending.id,
    });
    const [residualPending] = await migratorSql!<{ c: number }[]>`
      SELECT count(*)::int AS c
      FROM public.notification_outbox
      WHERE id = ${retryPending.id.toString()}::bigint
        AND status = 'pending'
    `;
    expect(residualPending?.c).toBe(0);

    // Preservar primera entrega programada (`first_attempt_at IS NULL`) creada hace >24 h
    const scheduledFirst = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `h01:first_sched:${ts}`,
      recipientEmail: "admin.first@turnosbahia.test",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Local H01 Ventana 24h",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner H01",
      },
    });
    mockHandler = (_call, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "re_first_scheduled_ok" }));
    };
    const firstDeliveryRes = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: scheduledFirst.id,
    });
    expect(firstDeliveryRes.sent).toBe(1);

    // 2. 2.4-H03: OTP aún vigente con 1 intento permitido -> worker abandona -> vence lease -> dead_letter + manual review + sobre NULO
    const otpAbandonMax = await enqueueNotification(runtimeDb, {
      actorUserId: null,
      idempotencyKey: `h03:otp:max:${ts}`,
      recipientEmail: "otp.abandon.max@example.com",
      expiresAt: new Date(Date.now() + 600_000),
      maxAttempts: 1,
      encryption: encryptionConfig,
      payload: {
        type: "client_dni_otp",
        otpCode: "112233",
        expiresInMinutes: 10,
      },
    });
    const claimedMax = await claimNotificationOutboxBatch(runtimeDb, {
      onlyId: otpAbandonMax.id,
      limit: 1,
    });
    expect(claimedMax).toHaveLength(1);
    await migratorSql!`
      UPDATE public.notification_outbox
      SET lease_until = now() - interval '30 seconds'
      WHERE id = ${otpAbandonMax.id.toString()}::bigint
    `;

    await processNotificationOutboxBatch(runtimeDb, {
      transport: zeroCallTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: otpAbandonMax.id,
    });
    expect(unexpectedHttpCalls).toBe(0);
    const [otpMaxRow] = await migratorSql!<
      {
        status: string;
        requires_manual_review: boolean;
        encrypted_envelope: unknown;
        last_error_code: string | null;
      }[]
    >`
      SELECT status, requires_manual_review, encrypted_envelope, last_error_code
      FROM public.notification_outbox
      WHERE id = ${otpAbandonMax.id.toString()}::bigint
    `;
    expect(otpMaxRow).toEqual({
      status: "dead_letter",
      requires_manual_review: true,
      encrypted_envelope: null,
      last_error_code: "ABANDONED_MAX_ATTEMPTS_REACHED",
    });

    // 3. 2.4-H03: OTP aún vigente abandonado fuera de ventana de 24 h -> dead_letter + sobre NULO + 0 reenvíos
    const otpAbandon24h = await enqueueNotification(runtimeDb, {
      actorUserId: null,
      idempotencyKey: `h03:otp:24h:${ts}`,
      recipientEmail: "otp.abandon.24h@example.com",
      expiresAt: new Date(Date.now() + 600_000),
      maxAttempts: 5,
      encryption: encryptionConfig,
      payload: {
        type: "client_dni_otp",
        otpCode: "445566",
        expiresInMinutes: 10,
      },
    });
    await claimNotificationOutboxBatch(runtimeDb, {
      onlyId: otpAbandon24h.id,
      limit: 1,
    });
    await migratorSql!`
      UPDATE public.notification_outbox
      SET lease_until = now() - interval '30 seconds',
          first_attempt_at = now() - interval '25 hours'
      WHERE id = ${otpAbandon24h.id.toString()}::bigint
    `;
    await processNotificationOutboxBatch(runtimeDb, {
      transport: zeroCallTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: otpAbandon24h.id,
    });
    expect(unexpectedHttpCalls).toBe(0);
    const [otp24hRow] = await migratorSql!<
      {
        status: string;
        requires_manual_review: boolean;
        encrypted_envelope: unknown;
        last_error_code: string | null;
      }[]
    >`
      SELECT status, requires_manual_review, encrypted_envelope, last_error_code
      FROM public.notification_outbox
      WHERE id = ${otpAbandon24h.id.toString()}::bigint
    `;
    expect(otp24hRow).toEqual({
      status: "dead_letter",
      requires_manual_review: true,
      encrypted_envelope: null,
      last_error_code: "ABANDONED_PAST_IDEMPOTENCY_WINDOW",
    });
  });

  it("2.4-H02, 2.4-M01, 2.4-M02 y 2.4-M04: dos trabajadores con pérdida de titularidad, aislamiento de sobre malformado en lote mixto, bloqueo de versión de reserva en cron y recorrido CLI -> POST -> transporte local", async () => {
    const owner = await createSyntheticRegularUser("nt-m-o", "Owner M");
    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Local Mixto M",
        slug: `local-mixto-m-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Prof M",
      },
    });
    const ts = Date.now();

    // 1. 2.4-M01: enqueue rechaza tipos inválidos (keyVersion como string) y lote mixto aísla fila corrupta sin bloquear fila válida
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: owner.id, aal: "aal1" },
        async (tx) =>
          tx.execute(sql`
            SELECT * FROM private.enqueue_notification(
              ${`m01:bad:enq:${ts}`}::text,
              'admin_establishment_pending'::text,
              'a***b@example.com'::text,
              '{"ciphertext":"aa","iv":"bb","authTag":"cc","keyVersion":"1"}'::jsonb,
              ${est.establishmentId.toString()}::bigint
            )
          `),
      ),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "22023");

    // Reservar prioridades 1 y 2 para ambos lotes de prueba. Los avisos normales (10–70)
    // pueden quedar pendientes de otras suites y desplazar estas filas del lote acotado.
    // Inyectar fila OTP corrupta (keyVersion como string) directamente vía migrador + encolar fila válida
    const [corruptOtp] = await migratorSql!<{ id: string }[]>`
      INSERT INTO public.notification_outbox (
        idempotency_key,
        type,
        priority,
        recipient_masked,
        encrypted_envelope,
        expires_at,
        status
      )
      VALUES (
        ${`m01:corrupt:otp:${ts}`},
        'client_dni_otp',
        1,
        'b***d@example.com',
        '{"ciphertext":"aa","iv":"bb","authTag":"cc","keyVersion":"1"}'::jsonb,
        now() + interval '10 minutes',
        'pending'
      )
      RETURNING id::text
    `;
    const corruptOtpId = BigInt(corruptOtp!.id);

    const validInMixed = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m01:valid:admin:${ts}`,
      priority: 2,
      recipientEmail: "valid.mixed@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Local Mixto M",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M",
      },
    });

    mockCalls.length = 0;
    mockHandler = (_call, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "re_mixed_valid_ok" }));
    };
    const liveTransport = createResendHttpTransport({
      apiKey: "re_local_m_key_1234567890",
      fromEmail: "notificaciones@turnosbahia.com.ar",
      apiBaseUrl: mockBaseUrl,
    });

    const mixedSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      limit: 5,
    });
    expect(mixedSummary.deadLettered).toBeGreaterThanOrEqual(1);
    expect(mixedSummary.sent).toBeGreaterThanOrEqual(1);
    expect(
      mockCalls.filter((c) => c.idempotencyKey === `m01:valid:admin:${ts}`),
    ).toHaveLength(1);

    const [corruptAfter] = await migratorSql!<
      {
        status: string;
        requires_manual_review: boolean;
        encrypted_envelope: unknown;
        last_error_code: string | null;
      }[]
    >`
      SELECT status, requires_manual_review, encrypted_envelope, last_error_code
      FROM public.notification_outbox
      WHERE id = ${corruptOtpId.toString()}::bigint
    `;
    expect(corruptAfter).toEqual({
      status: "dead_letter",
      requires_manual_review: true,
      encrypted_envelope: null,
      last_error_code: "ENVELOPE_MALFORMED",
    });

    const [validAfter] = await migratorSql!<{ status: string }[]>`
      SELECT status FROM public.notification_outbox WHERE id = ${validInMixed.id.toString()}::bigint
    `;
    expect(validAfter?.status).toBe("sent");

    // 2. 2.4-H02 en PostgreSQL real: dos trabajadores, pérdida de titularidad antes de HTTP -> trabajador desactualizado NO llama HTTP ni sobrescribe
    const raceItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `h02:two:workers:${ts}`,
      recipientEmail: "race.workers@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Local Mixto M",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M",
      },
    });

    let worker1SendCalls = 0;
    let worker1ClockMs = Date.now();
    const worker1Transport: EmailTransport = {
      providerName: "resend",
      async send() {
        worker1SendCalls++;
        return { status: "sent", providerMessageId: "re_worker1_should_not_win" };
      },
    };

    const worker1Summary = await processNotificationOutboxBatch(runtimeDb, {
      transport: worker1Transport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: raceItem.id,
      leaseSeconds: 15,
      safetyMarginSeconds: 5,
      now: () => new Date(worker1ClockMs),
      preSendValidator: async () => {
        // Simular que Worker 1 se traba, vence su lease y Worker 2 toma titularidad y completa `sent`
        await migratorSql!`
          UPDATE public.notification_outbox
          SET lease_until = now() - interval '5 seconds'
          WHERE id = ${raceItem.id.toString()}::bigint
        `;
        const w2Claim = await claimNotificationOutboxBatch(runtimeDb, {
          onlyId: raceItem.id,
          limit: 1,
        });
        expect(w2Claim).toHaveLength(1);
        await completeNotificationDelivery(runtimeDb, {
          id: raceItem.id,
          claimToken: w2Claim[0]!.claimToken,
          outcome: "sent",
          providerMessageId: "re_worker2_real_winner",
        });
        worker1ClockMs += 12_000; // fuerza verificación/renovación de lease antes de HTTP
        return { proceed: true };
      },
    });
    expect(worker1SendCalls).toBe(0);
    expect(worker1Summary.fenced).toBe(1);
    const [raceFinal] = await migratorSql!<
      { status: string; provider_message_id: string | null }[]
    >`
      SELECT status, provider_message_id
      FROM public.notification_outbox
      WHERE id = ${raceItem.id.toString()}::bigint
    `;
    expect(raceFinal).toEqual({
      status: "sent",
      provider_message_id: "re_worker2_real_winner",
    });

    // 3. 2.4-M02 + 2.4-M04: recorrido real CLI -> POST /api/internal/cron/notifications habilitado -> transporte local
    //    - El cron con validador real cancela el recordatorio cuya versión ya no coincide
    //    - Aviso al administrador SÍ se envía por el cron
    //    - Con validador simulado: versión obsoleta se cancela y versión vigente se envía
    const versionedRem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m02:cron:rem:${ts}`,
      priority: 2,
      recipientEmail: "rem.versioned@example.com",
      establishmentId: est.establishmentId,
      bookingId: await fixtureBooking(migratorSql!,est.establishmentId,4),
      expectedBookingVersion: 2,
      expiresAt: new Date(Date.now() + 3_600_000),
      encryption: encryptionConfig,
      payload: {
        type: "booking_reminder",
        establishmentName: "Local Mixto M",
        professionalName: "Prof M",
        serviceName: "Corte",
        startsAtLocalLabel: "21/12 10:00",
      },
    });
    const adminNotice = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m02:cron:admin:${ts}`,
      priority: 1,
      recipientEmail: "admin.cron@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Local Mixto M",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner M",
      },
    });

    mockCalls.length = 0;
    mockHandler = (_call, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "re_cli_post_enabled_ok" }));
    };

    // Configurar entorno temporal solo para este test invocando el POST handler real vía la CLI
    const prevEnv = {
      EMAIL_TRANSPORT_MODE: process.env.EMAIL_TRANSPORT_MODE,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
      RESEND_API_BASE_URL: process.env.RESEND_API_BASE_URL,
    };
    process.env.EMAIL_TRANSPORT_MODE = "resend";
    process.env.RESEND_API_KEY = "re_local_cli_e2e_key_123456";
    process.env.RESEND_FROM_EMAIL = "notificaciones@turnosbahia.com.ar";
    process.env.RESEND_API_BASE_URL = mockBaseUrl;

    // Resetear caché de env si existiera (getRuntimeEnv cachea por proceso -> reimportar limpio o usar parseRuntimeEnv)
    // Nota: cronNotificationsPost usa getRuntimeEnv(); en este proceso test getRuntimeEnv aún no fue invocado con modo disabled
    // o validamos invocando directamente con un servidor HTTP local conectado a cronNotificationsPost.
    try {
      const cliResult = await invokeNotificationsCronEndpoint({
        appUrl: "http://127.0.0.1:3100",
        cronSecret: runtimeEnv.CRON_SECRET,
        limit: 10,
        fetchImpl: async (url, init) => {
          const nextReq = new NextRequest(String(url), {
            method: init?.method ?? "POST",
            headers: init?.headers,
            body: typeof init?.body === "string" ? init.body : undefined,
          });
          return cronNotificationsPost(nextReq);
        },
      });

      expect(cliResult.ok).toBe(true);
      if (cliResult.ok) {
        expect(cliResult.summary.sent).toBeGreaterThanOrEqual(1);
      }
    } finally {
      if (prevEnv.EMAIL_TRANSPORT_MODE === undefined) {
        delete process.env.EMAIL_TRANSPORT_MODE;
      } else {
        process.env.EMAIL_TRANSPORT_MODE = prevEnv.EMAIL_TRANSPORT_MODE;
      }
      if (prevEnv.RESEND_API_KEY === undefined) {
        delete process.env.RESEND_API_KEY;
      } else {
        process.env.RESEND_API_KEY = prevEnv.RESEND_API_KEY;
      }
      if (prevEnv.RESEND_FROM_EMAIL === undefined) {
        delete process.env.RESEND_FROM_EMAIL;
      } else {
        process.env.RESEND_FROM_EMAIL = prevEnv.RESEND_FROM_EMAIL;
      }
      if (prevEnv.RESEND_API_BASE_URL === undefined) {
        delete process.env.RESEND_API_BASE_URL;
      } else {
        process.env.RESEND_API_BASE_URL = prevEnv.RESEND_API_BASE_URL;
      }
    }

    // El aviso admin SÍ se envió, y el validador real descartó la versión obsoleta
    const [adminNoticeAfter] = await migratorSql!<{ status: string }[]>`
      SELECT status FROM public.notification_outbox WHERE id = ${adminNotice.id.toString()}::bigint
    `;
    expect(adminNoticeAfter?.status).toBe("sent");

    const [versionedRemAfterCron] = await migratorSql!<
      { status: string; attempts: number }[]
    >`
      SELECT status, attempts FROM public.notification_outbox WHERE id = ${versionedRem.id.toString()}::bigint
    `;
    expect(versionedRemAfterCron?.status).toBe("cancelled");
    expect(
      mockCalls.some((c) => c.idempotencyKey === `m02:cron:rem:${ts}`),
    ).toBe(false);

    // Con validador real: versión vigente -> enviado (1 HTTP)
    const currentRem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `m02:cron:rem:current:${ts}`,
      recipientEmail: "rem.current@example.com",
      establishmentId: est.establishmentId,
      bookingId: await fixtureBooking(migratorSql!,est.establishmentId,5),
      expectedBookingVersion: 1,
      expiresAt: new Date(Date.now() + 3_600_000),
      encryption: encryptionConfig,
      payload: {
        type: "booking_reminder",
        establishmentName: "Local Mixto M",
        professionalName: "Prof M",
        serviceName: "Corte",
        startsAtLocalLabel: "21/12 11:00",
      },
    });
    const currentRes = await processNotificationOutboxBatch(runtimeDb, {
      transport: liveTransport,
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: currentRem.id,
      preSendValidator: async (item) => {
        expect(item.expectedBookingVersion).toBe(1);
        const validate=validateNotice(runtimeDb);
        expect(await validate({...item,bookingId:null,expectedBookingVersion:null})).toMatchObject({proceed:false});
        expect(await validate({...item,expectedBookingVersion:null})).toMatchObject({proceed:false});
        return validate(item);
      },
    });
    expect(currentRes.sent).toBe(1);
    expect(
      mockCalls.filter((c) => c.idempotencyKey === `m02:cron:rem:current:${ts}`),
    ).toHaveLength(1);
  });

  it("2.4-H02 y 2.4-H04 (segunda revisión) en PostgreSQL real: revalidación post-renovación con reloj/leaseUntil efectivos y reintento re-reclamado a los 32 s sin filas abandonadas", async () => {
    const owner = await createSyntheticRegularUser("nt-h02h04-o", "Owner H02H04");
    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Estudio H02 H04",
        slug: `estudio-h02h04-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Lucía H02H04",
      },
    });
    const ts = Date.now();

    // --- 2.4-H02 (A): Renovación exitosa con respuesta demorada que cruza el margen de leaseUntil ---
    //     Sin otro trabajador: 0 HTTP y recuperación segura condicionada al token (-> pending).
    const h02LeaseItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `h02:post-renew:lease:${ts}`,
      recipientEmail: "h02.lease@example.com",
      establishmentId: est.establishmentId,
      maxAttempts: 3,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio H02 H04",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner H02H04",
      },
    });

    const t0A = Date.now();
    let stageA: "before_validator" | "pre_renew" | "post_renew" = "before_validator";
    let h02LeaseHttpCalls = 0;

    const h02LeaseSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: {
        providerName: "resend",
        async send() {
          h02LeaseHttpCalls++;
          return { status: "sent", providerMessageId: "re_should_not_send_lease" };
        },
      },
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: h02LeaseItem.id,
      leaseSeconds: 15,
      safetyMarginSeconds: 14,
      now: () => {
        if (stageA === "pre_renew") {
          stageA = "post_renew";
          return new Date(t0A + 2_000); // 2 + 14 >= 15 -> dispara renew_notification_lease real
        }
        if (stageA === "post_renew") {
          return new Date(t0A + 25_000); // respuesta demorada tras vencer leaseUntil (~t0A+15s)
        }
        return new Date(t0A);
      },
      preSendValidator: async () => {
        stageA = "pre_renew";
        return { proceed: true };
      },
    });

    expect(h02LeaseHttpCalls).toBe(0);
    expect(h02LeaseSummary.claimed).toBe(1);
    expect(h02LeaseSummary.retried).toBe(1);
    expect(h02LeaseSummary.sent).toBe(0);
    expect(h02LeaseSummary.fenced).toBe(0);

    const [h02LeaseRow] = await migratorSql!<
      {
        status: string;
        claim_token: string | null;
        lease_until: string | null;
        last_error_code: string | null;
      }[]
    >`
      SELECT status, claim_token::text, lease_until::text, last_error_code
      FROM public.notification_outbox
      WHERE id = ${h02LeaseItem.id.toString()}::bigint
    `;
    expect(h02LeaseRow).toEqual({
      status: "pending",
      claim_token: null,
      lease_until: null,
      last_error_code: "PRE_HTTP_LEASE_MARGIN_INSUFFICIENT",
    });

    // Cancelar nuestra fila sintética de prueba tras verificar su recuperación segura a pending
    // para no dejar trabajo pendiente residual en corridas posteriores
    await migratorSql!`
      UPDATE public.notification_outbox
      SET status = 'cancelled',
          cancelled_at = now(),
          encrypted_envelope = NULL,
          last_error_code = 'TEST_CLEANUP'
      WHERE id = ${h02LeaseItem.id.toString()}::bigint
    `;

    // --- 2.4-H02 (B): Renovación exitosa con respuesta demorada que cruza expiresAt -> cancelled + purga OTP ---
    const t0B = Date.now();
    const h02OtpExp = await enqueueNotification(runtimeDb, {
      actorUserId: null,
      idempotencyKey: `h02:post-renew:otp-exp:${ts}`,
      recipientEmail: "h02.otpexp@example.com",
      expiresAt: new Date(t0B + 70_000),
      encryption: encryptionConfig,
      payload: {
        type: "client_dni_otp",
        otpCode: "445566",
        expiresInMinutes: 2,
      },
    });

    let stageB: "before_validator" | "pre_renew" | "post_renew" = "before_validator";
    let h02ExpHttpCalls = 0;

    const h02ExpSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: {
        providerName: "resend",
        async send() {
          h02ExpHttpCalls++;
          return { status: "sent", providerMessageId: "re_should_not_send_exp" };
        },
      },
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: h02OtpExp.id,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => {
        if (stageB === "pre_renew") {
          stageB = "post_renew";
          return new Date(t0B + 46_000); // 46 + 15 = 61 < 70 (vigente), pero >= 60 -> renueva
        }
        if (stageB === "post_renew") {
          return new Date(t0B + 56_000); // 56 + 15 = 71 >= 70 -> vence caducidad tras renovar
        }
        return new Date(t0B);
      },
      preSendValidator: async () => {
        stageB = "pre_renew";
        return { proceed: true };
      },
    });

    expect(h02ExpHttpCalls).toBe(0);
    expect(h02ExpSummary.cancelled).toBe(1);
    expect(h02ExpSummary.sent).toBe(0);

    const [h02OtpRow] = await migratorSql!<
      {
        status: string;
        last_error_code: string | null;
        encrypted_envelope: unknown;
      }[]
    >`
      SELECT status, last_error_code, encrypted_envelope
      FROM public.notification_outbox
      WHERE id = ${h02OtpExp.id.toString()}::bigint
    `;
    expect(h02OtpRow).toEqual({
      status: "cancelled",
      last_error_code: "EXPIRED_OTP_BEFORE_SEND",
      encrypted_envelope: null,
    });

    // --- 2.4-H02 (C): Renovación exitosa con respuesta demorada que cruza ventana 24 h -> dead_letter + revisión manual ---
    const h02Retry24h = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `h02:post-renew:24h:${ts}`,
      recipientEmail: "h02.24h@example.com",
      establishmentId: est.establishmentId,
      maxAttempts: 5,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio H02 H04",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner H02H04",
      },
    });

    // Primer intento fallido temporalmente para establecer first_attempt_at
    const first24hAttempt = await processNotificationOutboxBatch(runtimeDb, {
      transport: {
        providerName: "resend",
        async send() {
          return {
            status: "retryable_failure",
            errorCode: "PROVIDER_RATE_LIMITED",
            errorSummary: "Temporal",
            retryAfterSeconds: 30,
            uncertain: false,
          };
        },
      },
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: h02Retry24h.id,
    });
    expect(first24hAttempt.retried).toBe(1);

    // Ubicar la ventana de 24 h exactamente a +70 s desde ahora y habilitar el reintento
    await migratorSql!`
      UPDATE public.notification_outbox
      SET first_attempt_at = now() - interval '23 hours 58 minutes 50 seconds',
          next_attempt_at = now() - interval '1 second'
      WHERE id = ${h02Retry24h.id.toString()}::bigint
    `;

    const t0C = Date.now();
    let stageC: "before_validator" | "pre_renew" | "post_renew" = "before_validator";
    let h02WindowHttpCalls = 0;

    const h02WindowSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: {
        providerName: "resend",
        async send() {
          h02WindowHttpCalls++;
          return { status: "sent", providerMessageId: "re_should_not_send_24h" };
        },
      },
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: h02Retry24h.id,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
      now: () => {
        if (stageC === "pre_renew") {
          stageC = "post_renew";
          return new Date(t0C + 46_000); // 46 + 15 = 61 < 70 (en ventana), >= 60 -> renueva
        }
        if (stageC === "post_renew") {
          return new Date(t0C + 56_000); // 56 + 15 = 71 >= 70 -> cruza ventana 24 h
        }
        return new Date(t0C);
      },
      preSendValidator: async () => {
        stageC = "pre_renew";
        return { proceed: true };
      },
    });

    expect(h02WindowHttpCalls).toBe(0);
    expect(h02WindowSummary.deadLettered).toBe(1);
    expect(h02WindowSummary.sent).toBe(0);

    const [h02WindowRow] = await migratorSql!<
      {
        status: string;
        last_error_code: string | null;
        requires_manual_review: boolean;
      }[]
    >`
      SELECT status, last_error_code, requires_manual_review
      FROM public.notification_outbox
      WHERE id = ${h02Retry24h.id.toString()}::bigint
    `;
    expect(h02WindowRow).toEqual({
      status: "dead_letter",
      last_error_code: "RETRY_PAST_IDEMPOTENCY_WINDOW",
      requires_manual_review: true,
    });

    // --- 2.4-H02 (D): Renovación real con margen suficiente -> sale exactamente 1 envío ---
    const h02OkItem = await enqueueNotification(runtimeDb, {
      actorUserId: owner.id,
      idempotencyKey: `h02:post-renew:ok:${ts}`,
      recipientEmail: "h02.ok@example.com",
      establishmentId: est.establishmentId,
      encryption: encryptionConfig,
      payload: {
        type: "admin_establishment_pending",
        establishmentName: "Estudio H02 H04",
        establishmentSlug: est.slug,
        categoryName: "Peluquerías",
        city: "Bahía Blanca",
        ownerDisplayName: "Owner H02H04",
      },
    });

    let h02OkHttpCalls = 0;
    const h02OkSummary = await processNotificationOutboxBatch(runtimeDb, {
      transport: {
        providerName: "resend",
        async send() {
          h02OkHttpCalls++;
          return { status: "sent", providerMessageId: "re_h02_real_renew_ok" };
        },
      },
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      onlyId: h02OkItem.id,
      leaseSeconds: 10,
      safetyMarginSeconds: 8,
      preSendValidator: async () => {
        // Espera real de 2,2 s: dispara renovación real en PostgreSQL (10 - 2,2 = 7,8 < 8)
        // y tras renovar quedan ~10 s > 8 s de margen efectivo real.
        await new Promise((r) => setTimeout(r, 2200));
        return { proceed: true };
      },
    });

    expect(h02OkHttpCalls).toBe(1);
    expect(h02OkSummary.sent).toBe(1);
    expect(h02OkSummary.retried).toBe(0);
    expect(h02OkSummary.fenced).toBe(0);

    // --- 2.4-H04 en PostgreSQL real: escenario de 32 s, maxAttempts=2 y mensaje posterior ---
    // Asegurar que no haya filas vencidas ajenas compitiendo con prioridad <= 15
    const h04Ids: bigint[] = [];
    const h04Keys: string[] = [];
    const baseScheduledMs = Date.now() - 10_000;
    for (let idx = 1; idx <= 6; idx++) {
      const key = `h04:pg:row${idx}:${ts}`;
      const res = await enqueueNotification(runtimeDb, {
        actorUserId: owner.id,
        idempotencyKey: key,
        recipientEmail: `h04.row${idx}@example.com`,
        establishmentId: est.establishmentId,
        priority: 1,
        scheduledFor: new Date(baseScheduledMs + idx * 100),
        maxAttempts: 2,
        encryption: encryptionConfig,
        payload: {
          type: "admin_establishment_pending",
          establishmentName: `Estudio H04 #${idx}`,
          establishmentSlug: est.slug,
          categoryName: "Peluquerías",
          city: "Bahía Blanca",
          ownerDisplayName: "Owner H02H04",
        },
      });
      h04Ids.push(res.id);
      h04Keys.push(key);
    }

    const row1Id = h04Ids[0]!;
    const row1Key = h04Keys[0]!;
    const row5Key = h04Keys[4]!;
    const row6Key = h04Keys[5]!;

    const observedKeys: string[] = [];
    let row1Calls = 0;

    const h04Summary = await processNotificationOutboxBatch(runtimeDb, {
      transport: {
        providerName: "resend",
        async send(req) {
          observedKeys.push(req.idempotencyKey);
          if (req.idempotencyKey === row1Key) {
            row1Calls++;
            if (row1Calls === 1) {
              return {
                status: "retryable_failure",
                errorCode: "PROVIDER_RATE_LIMITED",
                errorSummary: "Fallo temporal simulado (espera 30 s)",
                retryAfterSeconds: 30,
                uncertain: false,
              };
            }
            return { status: "sent", providerMessageId: "re_h04_pg_row1_attempt2" };
          }
          if (req.idempotencyKey === row5Key) {
            // Simular que tras los 4 envíos de 8 s (32 s) la fila 1 vuelve a ser elegible en BD
            await migratorSql!`
              UPDATE public.notification_outbox
              SET next_attempt_at = now() - interval '2 seconds'
              WHERE id = ${row1Id.toString()}::bigint
            `;
          }
          return { status: "sent", providerMessageId: `re_pg_${req.idempotencyKey}` };
        },
      },
      appUrl: runtimeEnv.APP_URL,
      encryption: encryptionConfig,
      limit: 7,
      leaseSeconds: 60,
      safetyMarginSeconds: 15,
    });

    // 7 reclamos exactos (row1 fallo + row2..5 + row1 reintento + row6) y 0 abandonos
    expect(h04Summary.claimed).toBe(7);
    expect(h04Summary.retried).toBe(1);
    expect(h04Summary.sent).toBe(6);
    expect(h04Summary.deadLettered).toBe(0);
    expect(h04Summary.cancelled).toBe(0);
    expect(h04Summary.fenced).toBe(0);

    // La fila 1 realizó 2 envíos HTTP reales preservando exactamente la misma Idempotency-Key
    expect(observedKeys.filter((k) => k === row1Key)).toHaveLength(2);
    // El mensaje posterior (fila 6) fue procesado en el mismo lote
    expect(observedKeys.filter((k) => k === row6Key)).toHaveLength(1);

    const h04RowsFinal = await migratorSql!<
      {
        id: string;
        status: string;
        attempts: number;
        claim_token: string | null;
        lease_until: string | null;
      }[]
    >`
      SELECT id::text, status, attempts, claim_token::text, lease_until::text
      FROM public.notification_outbox
      WHERE id = ANY(${h04Ids.map((id) => id.toString())}::bigint[])
      ORDER BY id ASC
    `;

    expect(h04RowsFinal).toHaveLength(6);
    expect(h04RowsFinal.every((r) => r.status === "sent")).toBe(true);
    expect(h04RowsFinal.every((r) => r.claim_token === null && r.lease_until === null)).toBe(true);
    expect(h04RowsFinal[0]?.attempts).toBe(2);
    expect(h04RowsFinal.slice(1).every((r) => r.attempts === 1)).toBe(true);
  });
});
