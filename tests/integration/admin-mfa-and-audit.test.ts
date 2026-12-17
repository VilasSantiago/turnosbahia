import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithActorContext } from "@/db/context";
import {
  createAdminDbIdentityVerifier,
  promoteUserToPlatformAdmin,
} from "@/db/promote-admin";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import {
  listRecentAuditLogs,
  recordAuditLog,
} from "@/modules/identity/audit.repo";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";
import {
  createSyntheticUser,
  requireSupabaseAdminDbUrl,
} from "./mfa-test-helpers";

describe("Fase 2.2 (Capa 2 — Integración App BD) — Promoción CLI (HIGH-01), audit_logs append-only + FORCE RLS (0003) y privilegios/invariantes de coordinación MFA (0004)", () => {
  let runtimeSql: ReturnType<typeof postgres> | undefined;
  let migratorSql: ReturnType<typeof postgres> | undefined;
  let adminSql: ReturnType<typeof postgres> | undefined;
  let runtimeDb: ReturnType<typeof drizzle>;
  let runtimeEnv: ReturnType<typeof parseRuntimeEnv>;
  let migrationUrl: string;
  let adminDbUrl: string;

  beforeAll(() => {
    runtimeEnv = parseRuntimeEnv(process.env);
    const migrationEnv = parseMigrationEnv(process.env);
    migrationUrl = migrationEnv.DATABASE_MIGRATION_URL;
    adminDbUrl = requireSupabaseAdminDbUrl();

    runtimeSql = postgres(runtimeEnv.DATABASE_URL, {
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
    runtimeDb = drizzle(runtimeSql);
  });

  afterAll(async () => {
    await runtimeSql?.end({ timeout: 5 });
    await migratorSql?.end({ timeout: 5 });
    await adminSql?.end({ timeout: 5 });
  });

  it("HIGH-01: verifica que turnosbahia_migrator NO posee SELECT en auth.users y prueba promoción CLI por UUID verificado", async () => {
    const [privs] = await adminSql!<
      {
        migrator_auth_users_select: boolean;
        migrator_auth_id_select: boolean;
        migrator_auth_confirmed_select: boolean;
        app_auth_users_select: boolean;
        app_audit_select: boolean;
        app_audit_insert: boolean;
        app_audit_update: boolean;
        app_audit_delete: boolean;
        portal_audit_select: boolean;
        portal_record_exec: boolean;
        audit_rls: boolean;
        audit_force_rls: boolean;
        audit_owner: string;
      }[]
    >`
      SELECT
        has_table_privilege('turnosbahia_migrator', 'auth.users', 'SELECT') AS migrator_auth_users_select,
        has_column_privilege('turnosbahia_migrator', 'auth.users', 'id', 'SELECT') AS migrator_auth_id_select,
        has_column_privilege('turnosbahia_migrator', 'auth.users', 'email_confirmed_at', 'SELECT') AS migrator_auth_confirmed_select,
        has_table_privilege('turnosbahia_app', 'auth.users', 'SELECT') AS app_auth_users_select,
        has_table_privilege('turnosbahia_app', 'public.audit_logs', 'SELECT') AS app_audit_select,
        has_table_privilege('turnosbahia_app', 'public.audit_logs', 'INSERT') AS app_audit_insert,
        has_table_privilege('turnosbahia_app', 'public.audit_logs', 'UPDATE') AS app_audit_update,
        has_table_privilege('turnosbahia_app', 'public.audit_logs', 'DELETE') AS app_audit_delete,
        has_table_privilege('turnosbahia_portal', 'public.audit_logs', 'SELECT') AS portal_audit_select,
        has_function_privilege('turnosbahia_portal', 'private.record_audit_log(text, text, text, jsonb, bigint)', 'EXECUTE') AS portal_record_exec,
        c.relrowsecurity AS audit_rls,
        c.relforcerowsecurity AS audit_force_rls,
        pg_get_userbyid(c.relowner) AS audit_owner
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'audit_logs'
    `;

    expect(privs).toBeDefined();
    const p = privs!;
    expect(p.migrator_auth_users_select).toBe(false);
    expect(p.migrator_auth_id_select).toBe(false);
    expect(p.migrator_auth_confirmed_select).toBe(false);
    expect(p.app_auth_users_select).toBe(false);
    expect(p.app_audit_select).toBe(true);
    expect(p.app_audit_insert).toBe(false);
    expect(p.app_audit_update).toBe(false);
    expect(p.app_audit_delete).toBe(false);
    expect(p.portal_audit_select).toBe(false);
    expect(p.portal_record_exec).toBe(false);
    expect(p.audit_rls).toBe(true);
    expect(p.audit_force_rls).toBe(true);
    expect(p.audit_owner).toBe("turnosbahia_migrator");

    const verifyIdentity = createAdminDbIdentityVerifier(adminDbUrl);

    // 1. UUID inválido y UUID inexistente rechazados
    await expect(
      promoteUserToPlatformAdmin({
        userId: "no-es-un-uuid",
        migrationDbUrl: migrationUrl,
        verifyIdentity,
      }),
    ).rejects.toThrow(/UUID válido/);

    await expect(
      promoteUserToPlatformAdmin({
        userId: randomUUID(),
        migrationDbUrl: migrationUrl,
        verifyIdentity,
      }),
    ).rejects.toThrow(/no existe/);

    // 2. Usuario sintético SIN correo confirmado -> RECHAZADO
    const unconfirmed = await createSyntheticUser(runtimeEnv, "int-unconf", {
      confirmEmail: false,
    });
    await expect(
      promoteUserToPlatformAdmin({
        userId: unconfirmed.id,
        migrationDbUrl: migrationUrl,
        verifyIdentity,
      }),
    ).rejects.toThrow(/no está confirmado/);

    // 3. Usuario sintético CON correo confirmado y perfil creado -> promovido + auditoría + idempotencia
    const confirmed = await createSyntheticUser(runtimeEnv, "int-admin-cli", {
      confirmEmail: true,
    });
    await ensureProfileForUser(runtimeDb, {
      userId: confirmed.id,
      fullName: "Admin CLI Sintético",
    });

    const firstPromote = await promoteUserToPlatformAdmin({
      userId: confirmed.id,
      migrationDbUrl: migrationUrl,
      verifyIdentity,
    });
    expect(firstPromote.changed).toBe(true);
    expect(firstPromote.currentRole).toBe("platform_admin");
    expect(firstPromote.auditLogId).not.toBeNull();

    const secondPromote = await promoteUserToPlatformAdmin({
      userId: confirmed.id,
      migrationDbUrl: migrationUrl,
      verifyIdentity,
    });
    expect(secondPromote.changed).toBe(false);
    expect(secondPromote.currentRole).toBe("platform_admin");
    expect(secondPromote.auditLogId).toBeNull();
  });

  it("Etapa 4: audit_logs es append-only, impide falsificación de eventos/atributos, aplica FORCE RLS AAL2 y limpia app.actor_aal tras COMMIT y ROLLBACK", async () => {
    const verifyIdentity = createAdminDbIdentityVerifier(adminDbUrl);
    const regularUser = await createSyntheticUser(
      runtimeEnv,
      "int-regular-audit",
      {
        confirmEmail: true,
      },
    );
    const adminUser = await createSyntheticUser(runtimeEnv, "int-admin-audit", {
      confirmEmail: true,
    });

    await ensureProfileForUser(runtimeDb, {
      userId: regularUser.id,
      fullName: "Usuario Normal",
    });
    await ensureProfileForUser(runtimeDb, {
      userId: adminUser.id,
      fullName: "Admin Audit Sintético",
    });
    await promoteUserToPlatformAdmin({
      userId: adminUser.id,
      migrationDbUrl: migrationUrl,
      verifyIdentity,
    });

    // 1. turnosbahia_app NO puede INSERT/UPDATE/DELETE directo sobre public.audit_logs (42501)
    await expect(
      runtimeSql!`
        INSERT INTO public.audit_logs (actor_role, action, target_type, target_id)
        VALUES ('platform_admin', 'forged.direct', 'test', '1')
      `,
    ).rejects.toMatchObject({ code: "42501" });

    // 2. private.record_audit_log bloquea acciones reservadas a CLI/privilegios desde runtime (42501)
    await expect(
      recordAuditLog(runtimeDb, {
        actorUserId: adminUser.id,
        actorAal: "aal2",
        action: "cli.admin.promoted",
        targetType: "profile",
        targetId: regularUser.id,
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } });

    await expect(
      recordAuditLog(runtimeDb, {
        actorUserId: adminUser.id,
        actorAal: "aal2",
        action: "admin.privilege.escalate",
        targetType: "profile",
        targetId: regularUser.id,
      }),
    ).rejects.toMatchObject({ cause: { code: "42501" } });

    // 3. Defensa en profundidad SQL: rechaza otpauth:// o data:image/svg+xml directo en metadata_json
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: adminUser.id, aal: "aal2" },
        async (tx) => {
          await tx.execute(sql`
            SELECT private.record_audit_log(
              'mfa.raw_attempt',
              'mfa_factor',
              'f-1',
              '{"uri":"otpauth://totp/x?secret=LEAKED"}'::jsonb,
              NULL
            )
          `);
        },
      ),
    ).rejects.toMatchObject({ cause: { code: "22023" } });

    // 4. recordAuditLog deriva actor_role en servidor y redacta secretos TOTP/QR/PII
    const auditIdUser = await recordAuditLog(runtimeDb, {
      actorUserId: regularUser.id,
      actorAal: "aal2", // Aunque se pase aal2, un user NUNCA obtiene actor_role='platform_admin'
      action: "admin.panel.denied",
      targetType: "admin_route",
      targetId: "/admin",
      metadata: {
        totpSecret: "JBSWY3DPEHPK3PXPFORTEST",
        qrCode: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        email: "victim@bahia.test",
        safeReason: "FORBIDDEN_ROLE",
      },
    });
    const auditIdAdminAal1 = await recordAuditLog(runtimeDb, {
      actorUserId: adminUser.id,
      actorAal: "aal1",
      action: "mfa.challenge.started",
      targetType: "mfa_factor",
      targetId: "factor-test-1",
    });
    const auditIdAdminAal2 = await recordAuditLog(runtimeDb, {
      actorUserId: adminUser.id,
      actorAal: "aal2",
      action: "mfa.challenge.verified",
      targetType: "mfa_factor",
      targetId: "factor-test-1",
    });

    // 5. Append-only trigger impide UPDATE y DELETE incluso a turnosbahia_migrator (42501)
    await expect(
      migratorSql!`
        UPDATE public.audit_logs SET action = 'tampered' WHERE id = ${auditIdAdminAal2.toString()}::bigint
      `,
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      migratorSql!`
        DELETE FROM public.audit_logs WHERE id = ${auditIdAdminAal2.toString()}::bigint
      `,
    ).rejects.toMatchObject({ code: "42501" });

    // 6. FORCE RLS SELECT: user (incluso con aal2) -> 0 filas; admin AAL1 -> 0 filas; admin AAL2 -> visible
    const rowsAsUser = await listRecentAuditLogs(runtimeDb, {
      actorUserId: regularUser.id,
      actorAal: "aal2",
      limit: 50,
    });
    expect(rowsAsUser).toHaveLength(0);

    const rowsAsAdminAal1 = await listRecentAuditLogs(runtimeDb, {
      actorUserId: adminUser.id,
      actorAal: "aal1",
      limit: 50,
    });
    expect(rowsAsAdminAal1).toHaveLength(0);

    const rowsAsAdminAal2 = await listRecentAuditLogs(runtimeDb, {
      actorUserId: adminUser.id,
      actorAal: "aal2",
      limit: 50,
    });
    expect(rowsAsAdminAal2.length).toBeGreaterThanOrEqual(3);

    const userRow = rowsAsAdminAal2.find((r) => r.id === auditIdUser);
    const aal1Row = rowsAsAdminAal2.find((r) => r.id === auditIdAdminAal1);
    const aal2Row = rowsAsAdminAal2.find((r) => r.id === auditIdAdminAal2);

    expect(userRow?.actorRole).toBe("user");
    expect(aal1Row?.actorRole).toBe("platform_admin_aal1");
    expect(aal2Row?.actorRole).toBe("platform_admin");

    const serializedUserMeta = JSON.stringify(userRow?.metadataJson ?? {});
    expect(serializedUserMeta).not.toContain("JBSWY3DPEHPK3PXPFORTEST");
    expect(serializedUserMeta).not.toContain("data:image/svg+xml");
    expect(serializedUserMeta).not.toContain("victim@bahia.test");
    expect(serializedUserMeta).toContain("FORBIDDEN_ROLE");

    // 7. Reutilización de la misma conexión física (max: 1): limpieza estricta tras COMMIT y ROLLBACK
    const pidDuringCommit = await runWithActorContext(
      runtimeDb,
      { userId: adminUser.id, aal: "aal2" },
      async (tx) => {
        const res = await tx.execute(sql`
          SELECT
            pg_backend_pid() AS pid,
            private.current_actor_aal() AS aal,
            private.is_platform_admin() AS is_admin
        `);
        const row = res[0] as { pid: number; aal: string; is_admin: boolean };
        expect(row.aal).toBe("aal2");
        expect(row.is_admin).toBe(true);
        return row.pid;
      },
    );

    const [afterCommit] = await runtimeSql!<
      {
        pid: number;
        raw_aal: string | null;
        fn_aal: string | null;
        is_admin: boolean;
        visible_rows: string;
      }[]
    >`
      SELECT
        pg_backend_pid() AS pid,
        current_setting('app.actor_aal', true) AS raw_aal,
        private.current_actor_aal() AS fn_aal,
        private.is_platform_admin() AS is_admin,
        (SELECT count(*)::text FROM public.audit_logs) AS visible_rows
    `;
    expect(afterCommit).toBeDefined();
    expect(afterCommit!.pid).toBe(pidDuringCommit);
    expect(afterCommit!.raw_aal === null || afterCommit!.raw_aal === "").toBe(
      true,
    );
    expect(afterCommit!.fn_aal).toBeNull();
    expect(afterCommit!.is_admin).toBe(false);
    expect(afterCommit!.visible_rows).toBe("0");

    // Ahora probamos ROLLBACK sobre la misma conexión física
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: adminUser.id, aal: "aal2" },
        async (tx) => {
          const res = await tx.execute(
            sql`SELECT private.is_platform_admin() AS is_admin`,
          );
          expect((res[0] as { is_admin: boolean }).is_admin).toBe(true);
          throw new Error("FORCED_ROLLBACK_CHECK");
        },
      ),
    ).rejects.toThrow("FORCED_ROLLBACK_CHECK");

    const [afterRollback] = await runtimeSql!<
      {
        pid: number;
        raw_aal: string | null;
        fn_aal: string | null;
        is_admin: boolean;
      }[]
    >`
      SELECT
        pg_backend_pid() AS pid,
        current_setting('app.actor_aal', true) AS raw_aal,
        private.current_actor_aal() AS fn_aal,
        private.is_platform_admin() AS is_admin
    `;
    expect(afterRollback).toBeDefined();
    expect(afterRollback!.pid).toBe(pidDuringCommit);
    expect(
      afterRollback!.raw_aal === null || afterRollback!.raw_aal === "",
    ).toBe(true);
    expect(afterRollback!.fn_aal).toBeNull();
    expect(afterRollback!.is_admin).toBe(false);
  });

  it("ADR-017 / 0004: verifica propiedad, índices, REVOKE ALL en private.mfa_operations y privilegios mínimos de sus funciones", async () => {
    const [meta] = await adminSql!<
      {
        table_owner: string;
        app_select: boolean;
        app_insert: boolean;
        app_update: boolean;
        app_delete: boolean;
        portal_select: boolean;
        anon_select: boolean;
        authenticated_select: boolean;
        app_get_active: boolean;
        app_begin_enroll: boolean;
        app_claim_step: boolean;
        app_finalize_step: boolean;
        app_quarantine: boolean;
        app_resolve_blocked: boolean;
        portal_get_active: boolean;
        portal_quarantine: boolean;
        portal_resolve_blocked: boolean;
        migrator_quarantine: boolean;
        migrator_resolve_blocked: boolean;
        has_unique_active_index: boolean;
      }[]
    >`
      SELECT
        pg_get_userbyid(c.relowner) AS table_owner,
        has_table_privilege('turnosbahia_app', 'private.mfa_operations', 'SELECT') AS app_select,
        has_table_privilege('turnosbahia_app', 'private.mfa_operations', 'INSERT') AS app_insert,
        has_table_privilege('turnosbahia_app', 'private.mfa_operations', 'UPDATE') AS app_update,
        has_table_privilege('turnosbahia_app', 'private.mfa_operations', 'DELETE') AS app_delete,
        has_table_privilege('turnosbahia_portal', 'private.mfa_operations', 'SELECT') AS portal_select,
        has_table_privilege('anon', 'private.mfa_operations', 'SELECT') AS anon_select,
        has_table_privilege('authenticated', 'private.mfa_operations', 'SELECT') AS authenticated_select,
        has_function_privilege('turnosbahia_app', 'private.get_active_mfa_operation(uuid)', 'EXECUTE') AS app_get_active,
        has_function_privilege('turnosbahia_app', 'private.begin_mfa_enroll_operation(uuid, uuid, text, uuid[], uuid[], integer)', 'EXECUTE') AS app_begin_enroll,
        has_function_privilege('turnosbahia_app', 'private.claim_mfa_operation_step(uuid, uuid, uuid, text, uuid, integer)', 'EXECUTE') AS app_claim_step,
        has_function_privilege('turnosbahia_app', 'private.finalize_mfa_operation_step(uuid, uuid, uuid, uuid, text, uuid, text, integer)', 'EXECUTE') AS app_finalize_step,
        has_function_privilege('turnosbahia_app', 'private.quarantine_mfa_operation(uuid, uuid, text)', 'EXECUTE') AS app_quarantine,
        has_function_privilege('turnosbahia_app', 'private.resolve_blocked_mfa_operation(uuid, uuid, text)', 'EXECUTE') AS app_resolve_blocked,
        has_function_privilege('turnosbahia_portal', 'private.get_active_mfa_operation(uuid)', 'EXECUTE') AS portal_get_active,
        has_function_privilege('turnosbahia_portal', 'private.quarantine_mfa_operation(uuid, uuid, text)', 'EXECUTE') AS portal_quarantine,
        has_function_privilege('turnosbahia_portal', 'private.resolve_blocked_mfa_operation(uuid, uuid, text)', 'EXECUTE') AS portal_resolve_blocked,
        has_function_privilege('turnosbahia_migrator', 'private.quarantine_mfa_operation(uuid, uuid, text)', 'EXECUTE') AS migrator_quarantine,
        has_function_privilege('turnosbahia_migrator', 'private.resolve_blocked_mfa_operation(uuid, uuid, text)', 'EXECUTE') AS migrator_resolve_blocked,
        EXISTS (
          SELECT 1
          FROM pg_indexes
          WHERE schemaname = 'private'
            AND tablename = 'mfa_operations'
            AND indexname = 'mfa_operations_one_active_per_user_uidx'
            AND indexdef LIKE '%blocked_inconsistent%'
        ) AS has_unique_active_index
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'private' AND c.relname = 'mfa_operations'
    `;

    expect(meta).toBeDefined();
    const m = meta!;
    expect(m.table_owner).toBe("turnosbahia_migrator");
    expect(m.app_select).toBe(false);
    expect(m.app_insert).toBe(false);
    expect(m.app_update).toBe(false);
    expect(m.app_delete).toBe(false);
    expect(m.portal_select).toBe(false);
    expect(m.anon_select).toBe(false);
    expect(m.authenticated_select).toBe(false);
    expect(m.app_get_active).toBe(true);
    expect(m.app_begin_enroll).toBe(true);
    expect(m.app_claim_step).toBe(true);
    expect(m.app_finalize_step).toBe(true);
    expect(m.app_quarantine).toBe(false);
    expect(m.app_resolve_blocked).toBe(false);
    expect(m.portal_get_active).toBe(false);
    expect(m.portal_quarantine).toBe(false);
    expect(m.portal_resolve_blocked).toBe(false);
    expect(m.migrator_quarantine).toBe(true);
    expect(m.migrator_resolve_blocked).toBe(true);
    expect(m.has_unique_active_index).toBe(true);

    // Confirmar denegación efectiva 42501 desde runtime sobre tabla y sobre funciones CLI
    await expect(
      runtimeSql!`SELECT * FROM private.mfa_operations LIMIT 1`,
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      runtimeSql!`
        SELECT * FROM private.quarantine_mfa_operation(
          ${randomUUID()}::uuid,
          ${randomUUID()}::uuid,
          'intento-runtime-prohibido'
        )
      `,
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      runtimeSql!`
        SELECT * FROM private.resolve_blocked_mfa_operation(
          ${randomUUID()}::uuid,
          ${randomUUID()}::uuid,
          'intento-runtime-prohibido'
        )
      `,
    ).rejects.toMatchObject({ code: "42501" });
  });
});
