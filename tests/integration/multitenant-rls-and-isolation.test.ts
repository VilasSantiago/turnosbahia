import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeDb } from "@/db";
import { runWithActorContext } from "@/db/context";
import {
  createAdminDbIdentityVerifier,
  formatPromoteAdminFailureContext,
  PromoteAdminError,
  promoteUserToPlatformAdmin,
} from "@/db/promote-admin";
import * as schema from "@/db/schema";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { listActiveCategories } from "@/modules/establishments/categories.repo";
import {
  assignStaffMemberToProfessional,
  createEstablishmentWithOwner,
  createProfessionalForEstablishment,
  getEstablishmentByIdForActor,
  getProfessionalForActor,
  listEstablishmentMembersForActor,
  listEstablishmentProfessionals,
  listMyEstablishments,
  updateEstablishmentProfile,
  updateProfessionalForEstablishment,
} from "@/modules/establishments/establishments.repo";
import {
  buildTenantAuthorizationActor,
  resolveEstablishmentCommercialContext,
  resolveEstablishmentMembership,
  TenantAccessError,
} from "@/modules/establishments/tenant-context";
import { listRecentAuditLogs, recordAuditLog } from "@/modules/identity/audit.repo";
import {
  evaluateAuthorization,
  type AccountIdentity,
} from "@/modules/identity/rbac";
import {
  getEstablishmentSubscription,
  listPlans,
} from "@/modules/subscriptions/plans.repo";
import {
  createConfirmedPlatformAdmin,
  createSyntheticUser,
  requireSupabaseAdminDbUrl,
} from "./mfa-test-helpers";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";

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

describe("Fase 2.3 — Esquema multi-tenant, FKs compuestas (H-03), CHECKs (M-05), FORCE RLS y anti-IDOR entre locales y agendas (H-04)", () => {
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

    const activeCategories = await listActiveCategories(runtimeDb);
    expect(activeCategories.length).toBeGreaterThanOrEqual(5);
    defaultCategoryId = activeCategories[0]!.id;
  });

  const published: string[] = [];
  afterAll(async () => {
    if (published.length) await migratorSql!`
      update public.establishments set moderation_status='suspended'
      where id in ${migratorSql!(published)} and moderation_status='approved'`;
    await runtimeSql?.end({ timeout: 5 });
    await singleConnSql?.end({ timeout: 5 });
    await migratorSql?.end({ timeout: 5 });
    await adminSql?.end({ timeout: 5 });
  });

  it("verifica propiedad turnosbahia_migrator, FORCE RLS, bloqueo Data API, privilegios mínimos, helpers SECURITY DEFINER y cero FKs sin índice", async () => {
    const tables = [
      "categories",
      "plans",
      "establishments",
      "establishment_subscriptions",
      "professionals",
      "establishment_members",
    ];

    const tableRows = await adminSql!<
      {
        relname: string;
        owner: string;
        rls: boolean;
        force_rls: boolean;
        anon_any: boolean;
        auth_any: boolean;
        portal_any: boolean;
        app_del: boolean;
        app_ins: boolean;
        app_upd: boolean;
      }[]
    >`
      SELECT
        c.relname,
        pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity AS rls,
        c.relforcerowsecurity AS force_rls,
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
        has_table_privilege('turnosbahia_app', c.oid, 'DELETE') AS app_del,
        has_table_privilege('turnosbahia_app', c.oid, 'INSERT') AS app_ins,
        has_table_privilege('turnosbahia_app', c.oid, 'UPDATE') AS app_upd
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = ANY(${tables})
      ORDER BY c.relname
    `;

    expect(tableRows).toHaveLength(6);
    for (const t of tableRows) {
      expect(t.owner, t.relname).toBe("turnosbahia_migrator");
      expect(t.rls, t.relname).toBe(true);
      expect(t.force_rls, t.relname).toBe(true);
      expect(t.anon_any, `${t.relname} anon`).toBe(false);
      expect(t.auth_any, `${t.relname} authenticated`).toBe(false);
      expect(t.portal_any, `${t.relname} portal`).toBe(false);
      expect(t.app_del, `${t.relname} app DELETE`).toBe(false);

      if (t.relname === "plans" || t.relname === "establishment_subscriptions") {
        expect(t.app_ins, `${t.relname} app INSERT`).toBe(false);
        expect(t.app_upd, `${t.relname} app UPDATE`).toBe(false);
      }
      if (t.relname === "establishments") {
        expect(t.app_ins, "establishments INSERT directo bloqueado").toBe(false);
      }
    }

    // Verificar helpers SECURITY DEFINER con search_path="" y EXECUTE mínimo
    const fnRows = await adminSql!<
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
          'is_establishment_member',
          'is_establishment_owner',
          'current_actor_professional_id',
          'can_access_professional',
          'create_establishment_with_owner',
          'change_plan',
          'choose_retained_agenda',
          'apply_due_plan_reductions'
        )
      ORDER BY p.proname
    `;

    expect(fnRows).toHaveLength(8);
    for (const fn of fnRows) {
      expect(fn.owner, fn.proname).toBe("turnosbahia_migrator");
      expect(fn.secdef, fn.proname).toBe(true);
      expect(fn.proconfig, fn.proname).toContain('search_path=""');
      expect(fn.pub_exec, fn.proname).toBe(false);
      expect(fn.anon_exec, fn.proname).toBe(false);
      expect(fn.auth_exec, fn.proname).toBe(false);
      expect(fn.portal_exec, fn.proname).toBe(false);
      expect(fn.app_exec, fn.proname).toBe(true);
    }

    // Verificar cero claves foráneas sin índice cubriente en las tablas de Fase 2.3 + audit_logs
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
        AND rel.relname = ANY(${[...tables, "audit_logs"]})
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

    // Verificar semillas idempotentes de planes aprobados
    const allPlans = await listPlans(runtimeDb);
    expect(allPlans.map((p) => p.code)).toEqual(["free", "pro", "unlimited"]);
    expect(allPlans[0]?.monthlyBookingLimit).toBe(15);
    expect(allPlans[0]?.maxProfessionalsIncluded).toBe(1);
    expect(allPlans[0]?.depositsEnabled).toBe(false);
    expect(allPlans[1]?.monthlyBookingLimit).toBe(300);
    expect(allPlans[1]?.depositsEnabled).toBe(true);
    expect(allPlans.map(p => p.monthlyPriceUsd)).toEqual([0, 10, 35]);
    expect(allPlans[1]?.maxProfessionalsIncluded).toBe(1);
    expect(allPlans[2]?.monthlyBookingLimit).toBeNull();
    expect(allPlans[2]?.maxProfessionalsIncluded).toBe(5);
    expect(allPlans[2]?.extraProfessionalAllowed).toBe(true);
    expect(allPlans[2]?.depositsEnabled).toBe(true);
  });

  it("impone FKs compuestas (H-03), CHECKs (M-05), slugs reservados (L-02), FK en audit_logs y bloqueos anti-autoescalamiento en PostgreSQL", async () => {
    const ownerA = await createSyntheticRegularUser("mt-h03-a", "Dueña A H03");
    const ownerB = await createSyntheticRegularUser("mt-h03-b", "Dueño B H03");
    const staffUser = await createSyntheticRegularUser("mt-h03-s", "Staff H03");
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "mt-h03-adm",
      fullName: "Admin H03",
    });

    const slugA = `local-h03-a-${Date.now()}`;
    const slugB = `local-h03-b-${Date.now()}`;

    const estA = await createEstablishmentWithOwner(runtimeDb, {
      actor: ownerA.account,
      input: {
        name: "Peluquería Sur A",
        slug: slugA,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Ana Profesional",
      },
    });
    const estB = await createEstablishmentWithOwner(runtimeDb, {
      actor: ownerB.account,
      input: {
        name: "Barbería Norte B",
        slug: slugB,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Bruno Profesional",
      },
    });

    // 1. L-02: slug reservado rechazado directamente en PostgreSQL
    await expect(
      migratorSql!`
        INSERT INTO public.establishments (name, slug, category_id)
        VALUES ('Falso Admin', 'mi-turno', ${defaultCategoryId.toString()}::bigint)
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "23514");

    // 2. M-05: aprobar establecimiento sin approved_at/approved_by rechazado por CHECK
    await expect(
      migratorSql!`
        UPDATE public.establishments
        SET moderation_status = 'approved'
        WHERE id = ${estA.establishmentId.toString()}::bigint
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "23514");

    // 3. H-03: FK compuesta rechaza asignar un professional_id del Local B a un miembro del Local A
    await expect(
      assignStaffMemberToProfessional(runtimeDb, {
        actor: ownerA.account,
        establishmentId: estA.establishmentId,
        input: {
          staffUserId: staffUser.id,
          professionalId: estB.professionalId,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "23503");

    // 4. H-04 / M-05: staff sin professional_id rechazado en PostgreSQL
    await expect(
      migratorSql!`
        INSERT INTO public.establishment_members (establishment_id, user_id, role, professional_id)
        VALUES (${estA.establishmentId.toString()}::bigint, ${staffUser.id}::uuid, 'staff', NULL)
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "23514");

    // 5. HIGH-02 coherencia: platform_admin NO puede recibir membresía comercial ni crear local
    await expect(
      assignStaffMemberToProfessional(runtimeDb, {
        actor: ownerA.account,
        establishmentId: estA.establishmentId,
        input: {
          staffUserId: admin.id,
          professionalId: estA.professionalId,
        },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: admin.id, aal: "aal2" },
        async (tx) =>
          tx.execute(sql`
            SELECT * FROM private.create_establishment_with_owner(
              'Local Admin Prohibido',
              ${`admin-prohibido-${Date.now()}`},
              ${defaultCategoryId.toString()}::bigint,
              'Admin Prof'
            )
          `),
      ),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // 6. Dueño NO puede auto-aprobar su establecimiento vía turnosbahia_app
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: ownerA.id, aal: "aal1" },
        async (tx) =>
          tx.execute(sql`
            UPDATE public.establishments
            SET moderation_status = 'approved',
                approved_at = now(),
                approved_by = ${ownerA.id}::uuid
            WHERE id = ${estA.establishmentId.toString()}::bigint
          `),
      ),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // 7. Dueño NO puede aceptar política de señas en local pending_review o plan free
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: ownerA.id, aal: "aal1" },
        async (tx) =>
          tx.execute(sql`
            UPDATE public.establishments
            SET deposit_policy_accepted_at = now(),
                deposit_policy_version = 'v1',
                deposit_policy_accepted_by = ${ownerA.id}::uuid
            WHERE id = ${estA.establishmentId.toString()}::bigint
          `),
      ),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // 8. extra_professionals_count > 0 rechazado en plan free
    await expect(
      migratorSql!`
        UPDATE public.establishment_subscriptions
        SET extra_professionals_count = 1
        WHERE establishment_id = ${estA.establishmentId.toString()}::bigint
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "23514");

    // 9. FK audit_logs.establishment_id rechaza ID inexistente y record_audit_log bloquea falsificar local ajeno
    await expect(
      recordAuditLog(runtimeDb, {
        actorUserId: admin.id,
        actorAal: "aal2",
        establishmentId: 999_999_999n,
        action: "admin.test.invalid_fk",
        targetType: "establishment",
        targetId: "999999999",
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "23503");

    await expect(
      recordAuditLog(runtimeDb, {
        actorUserId: ownerA.id,
        establishmentId: estB.establishmentId,
        action: "establishment.spoofed",
        targetType: "establishment",
        targetId: estB.establishmentPublicId,
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");
  });

  it("garantiza aislamiento anti-IDOR entre 2 establecimientos y aislamiento estricto entre 2 agendas del mismo local (H-04)", async () => {
    const ownerA = await createSyntheticRegularUser("mt-iso-oa", "Owner A");
    const ownerB = await createSyntheticRegularUser("mt-iso-ob", "Owner B");
    const staff1 = await createSyntheticRegularUser("mt-iso-s1", "Staff 1");
    const staff2 = await createSyntheticRegularUser("mt-iso-s2", "Staff 2");
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "mt-iso-adm",
      fullName: "Admin Aislamiento",
    });

    const estA = await createEstablishmentWithOwner(runtimeDb, {
      actor: ownerA.account,
      input: {
        name: "Estudio A",
        slug: `estudio-a-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Agenda A1",
      },
    });
    const estB = await createEstablishmentWithOwner(runtimeDb, {
      actor: ownerB.account,
      input: {
        name: "Estudio B",
        slug: `estudio-b-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Agenda B1",
      },
    });

    published.push(String(estA.establishmentId), String(estB.establishmentId));
    // Aprobar ambos locales vía migrador (simula escenario más exigente: ambos locales aprobados)
    await migratorSql!`
      UPDATE public.establishments
      SET moderation_status = 'approved',
          approved_at = now(),
          approved_by = ${admin.id}::uuid
      WHERE id IN (${estA.establishmentId.toString()}::bigint, ${estB.establishmentId.toString()}::bigint)
    `;

    // En plan free (límite 1), crear un 2.º profesional en Local A falla en PostgreSQL
    await expect(
      createProfessionalForEstablishment(runtimeDb, {
        actor: ownerA.account,
        establishmentId: estA.establishmentId,
        input: { displayName: "Agenda A2 Bloqueada Free" },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // Asignar plan unlimited a Local A vía migrador (solo setup de test; sin mutación runtime por P2)
    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET plan_id = (SELECT id FROM public.plans WHERE code = 'unlimited')
      WHERE establishment_id = ${estA.establishmentId.toString()}::bigint
    `;

    // Ahora Owner A puede crear Agenda A2 y asignar Staff 1 -> A1, Staff 2 -> A2
    const profA2 = await createProfessionalForEstablishment(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      input: { displayName: "Agenda A2", sortOrder: 1 },
    });

    await assignStaffMemberToProfessional(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      input: { staffUserId: staff1.id, professionalId: estA.professionalId },
    });
    await assignStaffMemberToProfessional(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      input: { staffUserId: staff2.id, professionalId: profA2.id },
    });

    // 1. Aislamiento ENTRE LOCALES (Tenant A vs Tenant B, ambos aprobados)
    expect(
      await getEstablishmentByIdForActor(runtimeDb, {
        userId: ownerA.id,
        establishmentId: estB.establishmentId,
      }),
    ).toBeNull();
    expect(
      await listEstablishmentProfessionals(runtimeDb, {
        userId: ownerA.id,
        establishmentId: estB.establishmentId,
      }),
    ).toEqual([]);
    expect(
      await listEstablishmentMembersForActor(runtimeDb, {
        userId: ownerA.id,
        establishmentId: estB.establishmentId,
      }),
    ).toEqual([]);
    expect(
      await getEstablishmentSubscription(runtimeDb, {
        userId: ownerA.id,
        establishmentId: estB.establishmentId,
      }),
    ).toBeNull();
    await expect(
      updateEstablishmentProfile(runtimeDb, {
        actor: ownerA.account,
        establishmentId: estB.establishmentId,
        input: { name: "Secuestro B" },
      }),
    ).rejects.toThrow(TenantAccessError);

    const ownerAList = await listMyEstablishments(runtimeDb, { userId: ownerA.id });
    expect(ownerAList.map((e) => e.establishmentId)).toEqual([estA.establishmentId]);
    expect(ownerAList[0]?.planCode).toBe("unlimited");

    // 2. Aislamiento ENTRE AGENDAS DEL MISMO LOCAL (H-04: Staff 1 vs Agenda A2)
    const staff1Profs = await listEstablishmentProfessionals(runtimeDb, {
      userId: staff1.id,
      establishmentId: estA.establishmentId,
    });
    expect(staff1Profs.map((p) => p.id)).toEqual([estA.professionalId]);

    const staff2Profs = await listEstablishmentProfessionals(runtimeDb, {
      userId: staff2.id,
      establishmentId: estA.establishmentId,
    });
    expect(staff2Profs.map((p) => p.id)).toEqual([profA2.id]);

    // Staff 1 puede ver A1 pero recibe null sobre A2 (RBAC + RLS)
    expect(
      (
        await getProfessionalForActor(runtimeDb, {
          actor: staff1.account,
          establishmentId: estA.establishmentId,
          professionalId: estA.professionalId,
        })
      )?.id,
    ).toBe(estA.professionalId);
    expect(
      await getProfessionalForActor(runtimeDb, {
        actor: staff1.account,
        establishmentId: estA.establishmentId,
        professionalId: profA2.id,
      }),
    ).toBeNull();

    // Staff 1 solo ve su propia fila en establishment_members (jamás la de Owner A ni Staff 2)
    const staff1Members = await listEstablishmentMembersForActor(runtimeDb, {
      userId: staff1.id,
      establishmentId: estA.establishmentId,
    });
    expect(staff1Members).toHaveLength(1);
    expect(staff1Members[0]?.userId).toBe(staff1.id);

    // Staff 1 NO puede modificar perfil, crear/editar profesionales ni autoescalar rol
    await expect(
      updateEstablishmentProfile(runtimeDb, {
        actor: staff1.account,
        establishmentId: estA.establishmentId,
        input: { name: "Cambio Staff" },
      }),
    ).rejects.toThrow(TenantAccessError);

    await expect(
      updateProfessionalForEstablishment(runtimeDb, {
        actor: staff1.account,
        establishmentId: estA.establishmentId,
        professionalId: profA2.id,
        input: { displayName: "Hack A2" },
      }),
    ).rejects.toThrow(TenantAccessError);

    // SQL directo como Staff 1: 0 filas actualizadas al intentar autoescalarse a owner
    const staffSelfEscalateRows = await runWithActorContext(
      runtimeDb,
      { userId: staff1.id, aal: "aal1" },
      async (tx) =>
        tx.execute(sql`
          UPDATE public.establishment_members
          SET role = 'owner'
          WHERE user_id = ${staff1.id}::uuid
          RETURNING id
        `),
    );
    expect(staffSelfEscalateRows).toHaveLength(0);

    // Owner A ve todas las agendas y membresías de su local y puede editar perfil
    expect(
      (
        await listEstablishmentProfessionals(runtimeDb, {
          userId: ownerA.id,
          establishmentId: estA.establishmentId,
        })
      ).map((p) => p.id),
    ).toEqual([estA.professionalId, profA2.id]);

    expect(
      await listEstablishmentMembersForActor(runtimeDb, {
        userId: ownerA.id,
        establishmentId: estA.establishmentId,
      }),
    ).toHaveLength(3);

    const updatedEstA = await updateEstablishmentProfile(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      input: { neighborhood: "Barrio Universitario" },
    });
    expect(updatedEstA.neighborhood).toBe("Barrio Universitario");

    // 3. Fail-closed al desactivar profesional asignado a Staff 2 y al desactivar suscripción
    await updateProfessionalForEstablishment(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      professionalId: profA2.id,
      input: { isActive: false },
    });
    expect(
      await resolveEstablishmentMembership(runtimeDb, {
        userId: staff2.id,
        establishmentId: estA.establishmentId,
      }),
    ).toBeNull();
    expect(
      await listEstablishmentProfessionals(runtimeDb, {
        userId: staff2.id,
        establishmentId: estA.establishmentId,
      }),
    ).toEqual([]);
    expect(
      await getEstablishmentByIdForActor(runtimeDb, {
        userId: staff2.id,
        establishmentId: estA.establishmentId,
      }),
    ).toBeNull();

    // Desactivar membresía de Staff 2 -> tampoco ve su propia fila inactiva en establishment_members
    await migratorSql!`
      UPDATE public.establishment_members
      SET is_active = false
      WHERE establishment_id = ${estA.establishmentId.toString()}::bigint
        AND user_id = ${staff2.id}::uuid
    `;
    expect(
      await listEstablishmentMembersForActor(runtimeDb, {
        userId: staff2.id,
        establishmentId: estA.establishmentId,
      }),
    ).toEqual([]);

    // Suscripción no activa ('past_due') bloquea nuevas altas de profesionales en BD
    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET status = 'past_due'
      WHERE establishment_id = ${estA.establishmentId.toString()}::bigint
    `;
    await expect(
      createProfessionalForEstablishment(runtimeDb, {
        actor: ownerA.account,
        establishmentId: estA.establishmentId,
        input: { displayName: "Bloqueado Past Due" },
      }),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");
    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET status = 'active'
      WHERE establishment_id = ${estA.establishmentId.toString()}::bigint
    `;

    // 4. CommercialContext derivado en servidor + RBAC establishment.mp.connect
    const commA = await resolveEstablishmentCommercialContext(runtimeDb, {
      userId: ownerA.id,
      establishmentId: estA.establishmentId,
    });
    expect(commA).toEqual({
      establishmentId: estA.establishmentId,
      moderationStatus: "approved",
      planAllowsDeposits: true,
    });
    const ownerAActor = buildTenantAuthorizationActor(ownerA.account, {
      establishmentId: estA.establishmentId,
      role: "owner",
      professionalId: estA.professionalId,
      isActive: true,
    });
    expect(
      evaluateAuthorization(ownerAActor, "establishment.mp.connect", {
        establishmentId: estA.establishmentId,
        commercialContext: commA ?? undefined,
      }),
    ).toEqual({ allowed: true });

    const commB = await resolveEstablishmentCommercialContext(runtimeDb, {
      userId: ownerB.id,
      establishmentId: estB.establishmentId,
    });
    expect(commB).toEqual({
      establishmentId: estB.establishmentId,
      moderationStatus: "approved",
      planAllowsDeposits: false,
    });
    const ownerBActor = buildTenantAuthorizationActor(ownerB.account, {
      establishmentId: estB.establishmentId,
      role: "owner",
      professionalId: estB.professionalId,
      isActive: true,
    });
    expect(
      evaluateAuthorization(ownerBActor, "establishment.mp.connect", {
        establishmentId: estB.establishmentId,
        commercialContext: commB ?? undefined,
      }),
    ).toEqual({ allowed: false, reason: "PLAN_NOT_ELIGIBLE" });

    // 5. Admin AAL1 bloqueado (0 filas); Admin AAL2 accede y ve auditoría con actor_role='establishment_owner'
    expect(
      await getEstablishmentByIdForActor(runtimeDb, {
        userId: admin.id,
        aal: "aal1",
        establishmentId: estA.establishmentId,
      }),
    ).toBeNull();
    expect(
      (
        await getEstablishmentByIdForActor(runtimeDb, {
          userId: admin.id,
          aal: "aal2",
          establishmentId: estA.establishmentId,
        })
      )?.id,
    ).toBe(estA.establishmentId);

    const recentAudit = await listRecentAuditLogs(runtimeDb, {
      actorUserId: admin.id,
      actorAal: "aal2",
      limit: 30,
    });
    const createdEvent = recentAudit.find(
      (e) =>
        e.action === "establishment.created" &&
        e.establishmentId === estA.establishmentId,
    );
    expect(createdEvent?.actorRole).toBe("establishment_owner");
    const updatedEvent = recentAudit.find(
      (e) =>
        e.action === "establishment.profile.updated" &&
        e.establishmentId === estA.establishmentId,
    );
    expect(updatedEvent?.actorRole).toBe("establishment_owner");
  });

  it("impone límite concurrente de 5 profesionales en Plan Ilimitado y limpia contexto RLS al reutilizar conexión física tras COMMIT y ROLLBACK", async () => {
    const owner = await createSyntheticRegularUser("mt-conc-o", "Owner Conc");
    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Salón Concurrente",
        slug: `salon-concurrente-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Profesional Base 1",
      },
    });

    // Habilitar plan unlimited (límite 5 incluidos)
    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET plan_id = (SELECT id FROM public.plans WHERE code = 'unlimited')
      WHERE establishment_id = ${est.establishmentId.toString()}::bigint
    `;

    // Lanzar 6 altas simultáneas sobre pool con múltiples conexiones (ya existe 1 -> solo 4 deben pasar)
    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, (_, idx) =>
        createProfessionalForEstablishment(runtimeDb, {
          actor: owner.account,
          establishmentId: est.establishmentId,
          input: { displayName: `Profesional Conc ${idx + 2}`, sortOrder: idx + 1 },
        }),
      ),
    );

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    expect(fulfilled).toHaveLength(4);
    expect(rejected).toHaveLength(2);

    const allActiveProfs = await listEstablishmentProfessionals(runtimeDb, {
      userId: owner.id,
      establishmentId: est.establishmentId,
    });
    expect(allActiveProfs.filter((p) => p.isActive)).toHaveLength(5);

    // Reutilización de la MISMA conexión física (max: 1) tras COMMIT y ROLLBACK -> 0 fugas sin contexto
    let pidCommit = 0;
    let pidRollback = 0;
    let pidNoCtx = 0;

    await runWithActorContext(
      singleConnDb,
      { userId: owner.id, aal: "aal1" },
      async (tx) => {
        const [p] = (await tx.execute(
          sql`SELECT pg_backend_pid()::int AS pid`,
        )) as unknown as { pid: number }[];
        pidCommit = p!.pid;
        const rows = await tx.select().from(schema.establishments);
        expect(rows.some((r) => r.id === est.establishmentId)).toBe(true);
      },
    );

    await expect(
      runWithActorContext(
        singleConnDb,
        { userId: owner.id, aal: "aal1" },
        async (tx) => {
          const [p] = (await tx.execute(
            sql`SELECT pg_backend_pid()::int AS pid`,
          )) as unknown as { pid: number }[];
          pidRollback = p!.pid;
          throw new Error("FORCED_ROLLBACK_TEST");
        },
      ),
    ).rejects.toThrow("FORCED_ROLLBACK_TEST");

    // Consulta sin contexto de actor en la MISMA conexión física -> 0 filas en todas las tablas privadas
    const [noCtxProbe] = await singleConnSql!<
      {
        pid: number;
        est_count: number;
        prof_count: number;
        mem_count: number;
        sub_count: number;
      }[]
    >`
      SELECT
        pg_backend_pid()::int AS pid,
        (SELECT count(*)::int FROM public.establishments) AS est_count,
        (SELECT count(*)::int FROM public.professionals) AS prof_count,
        (SELECT count(*)::int FROM public.establishment_members) AS mem_count,
        (SELECT count(*)::int FROM public.establishment_subscriptions) AS sub_count
    `;
    pidNoCtx = noCtxProbe!.pid;
    expect(pidCommit).toBe(pidRollback);
    expect(pidRollback).toBe(pidNoCtx);
    expect(noCtxProbe?.est_count).toBe(0);
    expect(noCtxProbe?.prof_count).toBe(0);
    expect(noCtxProbe?.mem_count).toBe(0);
    expect(noCtxProbe?.sub_count).toBe(0);
  });

  it("2.3-H01: revierte atómicamente cada mutación comercial ante fallo al auditar y persiste exactamente 1 evento en éxito", async () => {
    const owner = await createSyntheticRegularUser("mt-h01-o", "Dueña H01");
    const staff = await createSyntheticRegularUser("mt-h01-s", "Staff H01");

    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Estudio Atómico Inicial",
        slug: `estudio-atomico-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Profesional Base H01",
      },
    });

    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET plan_id = (SELECT id FROM public.plans WHERE code = 'unlimited')
      WHERE establishment_id = ${est.establishmentId.toString()}::bigint
    `;

    const triggerName = `test_fail_audit_${est.establishmentId.toString()}`;
    const fnName = `private.test_fail_audit_fn_${est.establishmentId.toString()}`;

    await migratorSql!.unsafe(`
      CREATE OR REPLACE FUNCTION ${fnName}()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.establishment_id = ${est.establishmentId.toString()}::bigint THEN
          RAISE EXCEPTION 'FORCED_AUDIT_INSERT_FAILURE' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS ${triggerName} ON public.audit_logs;
      CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON public.audit_logs
        FOR EACH ROW
        EXECUTE FUNCTION ${fnName}();
    `);

    try {
      // 1. updateEstablishmentProfile falla al auditar -> cambio revertido en otra conexión
      await expect(
        updateEstablishmentProfile(runtimeDb, {
          actor: owner.account,
          establishmentId: est.establishmentId,
          input: { name: "Nombre NO Persistido" },
        }),
      ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "P0001");

      const [estAfterFailedUpdate] = await migratorSql!<
        { name: string; audit_count: number }[]
      >`
        SELECT
          e.name,
          (
            SELECT count(*)::int
            FROM public.audit_logs a
            WHERE a.establishment_id = e.id
              AND a.action = 'establishment.profile.updated'
          ) AS audit_count
        FROM public.establishments e
        WHERE e.id = ${est.establishmentId.toString()}::bigint
      `;
      expect(estAfterFailedUpdate?.name).toBe("Estudio Atómico Inicial");
      expect(estAfterFailedUpdate?.audit_count).toBe(0);

      // 2. createProfessionalForEstablishment falla al auditar -> alta revertida en otra conexión
      await expect(
        createProfessionalForEstablishment(runtimeDb, {
          actor: owner.account,
          establishmentId: est.establishmentId,
          input: { displayName: "Prof Fantasma H01" },
        }),
      ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "P0001");

      const [profCountAfterFailedCreate] = await migratorSql!<
        { prof_count: number; audit_count: number }[]
      >`
        SELECT
          (
            SELECT count(*)::int
            FROM public.professionals pr
            WHERE pr.establishment_id = ${est.establishmentId.toString()}::bigint
          ) AS prof_count,
          (
            SELECT count(*)::int
            FROM public.audit_logs a
            WHERE a.establishment_id = ${est.establishmentId.toString()}::bigint
              AND a.action = 'professional.created'
          ) AS audit_count
      `;
      expect(profCountAfterFailedCreate?.prof_count).toBe(1);
      expect(profCountAfterFailedCreate?.audit_count).toBe(0);

      // 3. updateProfessionalForEstablishment falla al auditar -> cambio revertido en otra conexión
      await expect(
        updateProfessionalForEstablishment(runtimeDb, {
          actor: owner.account,
          establishmentId: est.establishmentId,
          professionalId: est.professionalId,
          input: { displayName: "Prof Editado NO Persistido" },
        }),
      ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "P0001");

      const [profAfterFailedUpdate] = await migratorSql!<
        { display_name: string; audit_count: number }[]
      >`
        SELECT
          pr.display_name,
          (
            SELECT count(*)::int
            FROM public.audit_logs a
            WHERE a.establishment_id = pr.establishment_id
              AND a.action = 'professional.updated'
          ) AS audit_count
        FROM public.professionals pr
        WHERE pr.id = ${est.professionalId.toString()}::bigint
      `;
      expect(profAfterFailedUpdate?.display_name).toBe("Profesional Base H01");
      expect(profAfterFailedUpdate?.audit_count).toBe(0);

      // 4. assignStaffMemberToProfessional falla al auditar -> staff NO obtiene membresía ni acceso
      await expect(
        assignStaffMemberToProfessional(runtimeDb, {
          actor: owner.account,
          establishmentId: est.establishmentId,
          input: {
            staffUserId: staff.id,
            professionalId: est.professionalId,
          },
        }),
      ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "P0001");

      const [memberAfterFailedAssign] = await migratorSql!<
        { member_count: number; audit_count: number }[]
      >`
        SELECT
          (
            SELECT count(*)::int
            FROM public.establishment_members m
            WHERE m.establishment_id = ${est.establishmentId.toString()}::bigint
              AND m.user_id = ${staff.id}::uuid
          ) AS member_count,
          (
            SELECT count(*)::int
            FROM public.audit_logs a
            WHERE a.establishment_id = ${est.establishmentId.toString()}::bigint
              AND a.action = 'establishment.staff.assigned'
          ) AS audit_count
      `;
      expect(memberAfterFailedAssign?.member_count).toBe(0);
      expect(memberAfterFailedAssign?.audit_count).toBe(0);
      expect(
        await getEstablishmentByIdForActor(runtimeDb, {
          userId: staff.id,
          establishmentId: est.establishmentId,
        }),
      ).toBeNull();
    } finally {
      await migratorSql!.unsafe(`
        DROP TRIGGER IF EXISTS ${triggerName} ON public.audit_logs;
        DROP FUNCTION IF EXISTS ${fnName}();
      `);
    }

    // En éxito: cada operación persiste el cambio y EXACTAMENTE 1 evento con actor y local correctos
    const updatedEst = await updateEstablishmentProfile(runtimeDb, {
      actor: owner.account,
      establishmentId: est.establishmentId,
      input: { name: "Estudio Atómico Confirmado" },
    });
    expect(updatedEst.name).toBe("Estudio Atómico Confirmado");

    const createdProf = await createProfessionalForEstablishment(runtimeDb, {
      actor: owner.account,
      establishmentId: est.establishmentId,
      input: { displayName: "Profesional 2 H01" },
    });
    expect(createdProf.displayName).toBe("Profesional 2 H01");

    const updatedProf = await updateProfessionalForEstablishment(runtimeDb, {
      actor: owner.account,
      establishmentId: est.establishmentId,
      professionalId: createdProf.id,
      input: { displayName: "Profesional 2 Actualizado" },
    });
    expect(updatedProf.displayName).toBe("Profesional 2 Actualizado");

    const assignedStaff = await assignStaffMemberToProfessional(runtimeDb, {
      actor: owner.account,
      establishmentId: est.establishmentId,
      input: {
        staffUserId: staff.id,
        professionalId: createdProf.id,
      },
    });
    expect(assignedStaff.userId).toBe(staff.id);

    const auditRows = await migratorSql!<
      {
        action: string;
        actor_user_id: string | null;
        actor_role: string;
        establishment_id: string | null;
        target_id: string;
      }[]
    >`
      SELECT action, actor_user_id, actor_role, establishment_id::text, target_id
      FROM public.audit_logs
      WHERE establishment_id = ${est.establishmentId.toString()}::bigint
        AND action IN (
          'establishment.profile.updated',
          'professional.created',
          'professional.updated',
          'establishment.staff.assigned'
        )
      ORDER BY id ASC
    `;

    expect(auditRows).toHaveLength(4);
    for (const expected of [
      { action: "establishment.profile.updated", targetId: updatedEst.publicId },
      { action: "professional.created", targetId: createdProf.publicId },
      { action: "professional.updated", targetId: updatedProf.publicId },
      { action: "establishment.staff.assigned", targetId: assignedStaff.id.toString() },
    ]) {
      const matches = auditRows.filter((r) => r.action === expected.action);
      expect(matches, expected.action).toHaveLength(1);
      expect(matches[0]?.actor_user_id).toBe(owner.id);
      expect(matches[0]?.actor_role).toBe("establishment_owner");
      expect(matches[0]?.establishment_id).toBe(est.establishmentId.toString());
      expect(matches[0]?.target_id).toBe(expected.targetId);
    }
  });

  it("2.3-H02: bloquea promoción a platform_admin con membresía comercial (dueño/staff) y serializa carreras contra alta de local y asignación", async () => {
    const verifyIdentity = createAdminDbIdentityVerifier(adminDbUrl);
    const soleOwner = await createSyntheticRegularUser("mt-h02-own", "Dueño Único H02");
    const activeStaff = await createSyntheticRegularUser("mt-h02-stf", "Staff Activo H02");
    const cleanUser = await createSyntheticRegularUser("mt-h02-cln", "Cuenta Limpia H02");

    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: soleOwner.account,
      input: {
        name: "Local H02",
        slug: `local-h02-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Agenda H02",
      },
    });
    await assignStaffMemberToProfessional(runtimeDb, {
      actor: soleOwner.account,
      establishmentId: est.establishmentId,
      input: {
        staffUserId: activeStaff.id,
        professionalId: est.professionalId,
      },
    });

    // 1. Dueño único rechazado en CLI y en BD directa, rol preservado y 0 eventos de promoción
    let ownerPromoteErr: unknown;
    try {
      await promoteUserToPlatformAdmin({
        userId: soleOwner.id,
        migrationDbUrl: migrationUrl,
        verifyIdentity,
      });
    } catch (err) {
      ownerPromoteErr = err;
    }
    expect(ownerPromoteErr).toBeInstanceOf(PromoteAdminError);
    expect((ownerPromoteErr as PromoteAdminError).code).toBe(
      "COMMERCIAL_MEMBERSHIP_CONFLICT",
    );
    expect(formatPromoteAdminFailureContext(ownerPromoteErr)).toMatchObject({
      errorCode: "COMMERCIAL_MEMBERSHIP_CONFLICT",
      reason: expect.stringMatching(/membresía comercial/i),
    });

    await expect(
      migratorSql!`
        UPDATE public.profiles
        SET platform_role = 'platform_admin'
        WHERE id = ${soleOwner.id}::uuid
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    const [ownerCheck] = await migratorSql!<
      { platform_role: string; promo_audits: number }[]
    >`
      SELECT
        p.platform_role,
        (
          SELECT count(*)::int
          FROM public.audit_logs a
          WHERE a.action = 'cli.admin.promoted'
            AND a.target_id = ${soleOwner.id}
        ) AS promo_audits
      FROM public.profiles p
      WHERE p.id = ${soleOwner.id}::uuid
    `;
    expect(ownerCheck?.platform_role).toBe("user");
    expect(ownerCheck?.promo_audits).toBe(0);

    // 2. Staff activo rechazado en CLI y en BD directa, rol preservado y 0 eventos de promoción
    await expect(
      promoteUserToPlatformAdmin({
        userId: activeStaff.id,
        migrationDbUrl: migrationUrl,
        verifyIdentity,
      }),
    ).rejects.toThrow(/membresía comercial/i);

    await expect(
      migratorSql!`
        UPDATE public.profiles
        SET platform_role = 'platform_admin'
        WHERE id = ${activeStaff.id}::uuid
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    const [staffCheck] = await migratorSql!<
      { platform_role: string; promo_audits: number }[]
    >`
      SELECT
        p.platform_role,
        (
          SELECT count(*)::int
          FROM public.audit_logs a
          WHERE a.action = 'cli.admin.promoted'
            AND a.target_id = ${activeStaff.id}
        ) AS promo_audits
      FROM public.profiles p
      WHERE p.id = ${activeStaff.id}::uuid
    `;
    expect(staffCheck?.platform_role).toBe("user");
    expect(staffCheck?.promo_audits).toBe(0);

    // 3. Cuenta sin membresías -> promovida exitosamente con exactamente 1 evento
    const promotedClean = await promoteUserToPlatformAdmin({
      userId: cleanUser.id,
      migrationDbUrl: migrationUrl,
      verifyIdentity,
    });
    expect(promotedClean.changed).toBe(true);
    expect(promotedClean.currentRole).toBe("platform_admin");
    expect(promotedClean.auditLogId).not.toBeNull();

    // 4. Carreras reales (Promise.allSettled): promoción vs alta de establecimiento (3 rondas)
    for (let round = 0; round < 3; round++) {
      const candidate = await createSyntheticRegularUser(
        `mt-h02-r1-${round}`,
        `Candidato Alta ${round}`,
      );
      const [promoRes, createRes] = await Promise.allSettled([
        promoteUserToPlatformAdmin({
          userId: candidate.id,
          migrationDbUrl: migrationUrl,
          verifyIdentity,
        }),
        createEstablishmentWithOwner(runtimeDb, {
          actor: candidate.account,
          input: {
            name: `Local Carrera ${round}`,
            slug: `local-carrera-${round}-${Date.now()}`,
            categoryId: defaultCategoryId,
            initialProfessionalName: `Prof Carrera ${round}`,
          },
        }),
      ]);

      const succeeded = [promoRes, createRes].filter(
        (r) => r.status === "fulfilled",
      );
      const failed = [promoRes, createRes].filter(
        (r) => r.status === "rejected",
      );
      expect(succeeded, `ronda alta ${round}`).toHaveLength(1);
      expect(failed, `ronda alta ${round}`).toHaveLength(1);

      const [state] = await migratorSql!<
        { platform_role: string; memberships: number; promo_audits: number }[]
      >`
        SELECT
          p.platform_role,
          (SELECT count(*)::int FROM public.establishment_members m WHERE m.user_id = p.id) AS memberships,
          (SELECT count(*)::int FROM public.audit_logs a WHERE a.action = 'cli.admin.promoted' AND a.target_id = p.id::text) AS promo_audits
        FROM public.profiles p
        WHERE p.id = ${candidate.id}::uuid
      `;
      if (promoRes.status === "fulfilled") {
        expect(state?.platform_role).toBe("platform_admin");
        expect(state?.memberships).toBe(0);
        expect(state?.promo_audits).toBe(1);
      } else {
        expect(state?.platform_role).toBe("user");
        expect(state?.memberships).toBe(1);
        expect(state?.promo_audits).toBe(0);
      }
    }

    // 5. Carreras reales (Promise.allSettled): promoción vs asignación de staff (3 rondas)
    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET plan_id = (SELECT id FROM public.plans WHERE code = 'unlimited')
      WHERE establishment_id = ${est.establishmentId.toString()}::bigint
    `;

    for (let round = 0; round < 3; round++) {
      const candidate = await createSyntheticRegularUser(
        `mt-h02-r2-${round}`,
        `Candidato Staff ${round}`,
      );
      const prof = await createProfessionalForEstablishment(runtimeDb, {
        actor: soleOwner.account,
        establishmentId: est.establishmentId,
        input: { displayName: `Prof Staff Race ${round}` },
      });

      const [promoRes, assignRes] = await Promise.allSettled([
        promoteUserToPlatformAdmin({
          userId: candidate.id,
          migrationDbUrl: migrationUrl,
          verifyIdentity,
        }),
        assignStaffMemberToProfessional(runtimeDb, {
          actor: soleOwner.account,
          establishmentId: est.establishmentId,
          input: {
            staffUserId: candidate.id,
            professionalId: prof.id,
          },
        }),
      ]);

      const succeeded = [promoRes, assignRes].filter(
        (r) => r.status === "fulfilled",
      );
      const failed = [promoRes, assignRes].filter(
        (r) => r.status === "rejected",
      );
      expect(succeeded, `ronda staff ${round}`).toHaveLength(1);
      expect(failed, `ronda staff ${round}`).toHaveLength(1);

      const [state] = await migratorSql!<
        { platform_role: string; memberships: number; promo_audits: number }[]
      >`
        SELECT
          p.platform_role,
          (SELECT count(*)::int FROM public.establishment_members m WHERE m.user_id = p.id) AS memberships,
          (SELECT count(*)::int FROM public.audit_logs a WHERE a.action = 'cli.admin.promoted' AND a.target_id = p.id::text) AS promo_audits
        FROM public.profiles p
        WHERE p.id = ${candidate.id}::uuid
      `;
      if (promoRes.status === "fulfilled") {
        expect(state?.platform_role).toBe("platform_admin");
        expect(state?.memberships).toBe(0);
        expect(state?.promo_audits).toBe(1);
      } else {
        expect(state?.platform_role).toBe("user");
        expect(state?.memberships).toBe(1);
        expect(state?.promo_audits).toBe(0);
      }
    }

    // 6. Interleaving determinístico: TX de alta adquiere FOR SHARE y queda abierta mientras promoción espera -> al commitear alta, promoción DEBE fallar
    const detUser = await createSyntheticRegularUser(
      "mt-h02-det",
      "Determinístico H02",
    );
    const blockerSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 1,
    });
    try {
      let releaseCreateTx!: () => void;
      let createLockAcquired!: () => void;
      const createLocked = new Promise<void>((resolve) => {
        createLockAcquired = resolve;
      });
      const allowCommit = new Promise<void>((resolve) => {
        releaseCreateTx = resolve;
      });

      const createTxPromise = blockerSql.begin(async (tx) => {
        await tx`SELECT set_config('request.jwt.claim.sub', ${detUser.id}, true)`;
        await tx`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`;
        await tx`SELECT set_config('app.actor_aal', 'aal1', true)`;
        await tx`
          SELECT * FROM private.create_establishment_with_owner(
            'Local Bloqueo Determinístico',
            ${`local-det-${Date.now()}`},
            ${defaultCategoryId.toString()}::bigint,
            'Prof Det'
          )
        `;
        createLockAcquired();
        await allowCommit;
      });

      await createLocked;

      // Iniciar promoción mientras la TX de alta mantiene el bloqueo compartido sobre public.profiles
      const promoteWaitPromise = migratorSql!`
        UPDATE public.profiles
        SET platform_role = 'platform_admin'
        WHERE id = ${detUser.id}::uuid
      `.then(
        () => ({ ok: true as const }),
        (err: unknown) => ({ ok: false as const, code: getPgCode(err) }),
      );

      // Pequeña pausa para que UPDATE entre a esperar el lock sobre profiles y luego liberar commit
      await new Promise((r) => setTimeout(r, 120));
      releaseCreateTx();

      await createTxPromise;
      const promoteResult = await promoteWaitPromise;
      expect(promoteResult).toEqual({ ok: false, code: "42501" });

      const [detState] = await migratorSql!<
        { platform_role: string; memberships: number }[]
      >`
        SELECT
          p.platform_role,
          (SELECT count(*)::int FROM public.establishment_members m WHERE m.user_id = p.id) AS memberships
        FROM public.profiles p
        WHERE p.id = ${detUser.id}::uuid
      `;
      expect(detState?.platform_role).toBe("user");
      expect(detState?.memberships).toBe(1);
    } finally {
      await blockerSql.end({ timeout: 5 });
    }

    // 7. Interleaving determinístico inverso: promoción adquiere FOR UPDATE y queda abierta mientras
    //    assignStaffMemberToProfessional espera FOR SHARE -> al commitear promoción, asignación DEBE fallar
    const detReverseUser = await createSyntheticRegularUser(
      "mt-h02-det2",
      "Determinístico Inverso H02",
    );
    const detReverseProf = await createProfessionalForEstablishment(runtimeDb, {
      actor: soleOwner.account,
      establishmentId: est.establishmentId,
      input: { displayName: "Prof Det Reverse H02" },
    });
    const promoBlockerSql = postgres(migrationUrl, {
      prepare: false,
      max: 1,
    });
    try {
      let releasePromoTx!: () => void;
      let promoLockAcquired!: () => void;
      const promoLocked = new Promise<void>((resolve) => {
        promoLockAcquired = resolve;
      });
      const allowPromoCommit = new Promise<void>((resolve) => {
        releasePromoTx = resolve;
      });

      const promoTxPromise = promoBlockerSql.begin(async (tx) => {
        await tx`
          SELECT id
          FROM public.profiles
          WHERE id = ${detReverseUser.id}::uuid
          FOR UPDATE
        `;
        await tx`
          UPDATE public.profiles
          SET platform_role = 'platform_admin', updated_at = now()
          WHERE id = ${detReverseUser.id}::uuid
        `;
        promoLockAcquired();
        await allowPromoCommit;
      });

      await promoLocked;

      const assignWaitPromise = assignStaffMemberToProfessional(runtimeDb, {
        actor: soleOwner.account,
        establishmentId: est.establishmentId,
        input: {
          staffUserId: detReverseUser.id,
          professionalId: detReverseProf.id,
        },
      }).then(
        () => ({ ok: true as const }),
        (err: unknown) => ({ ok: false as const, code: getPgCode(err) }),
      );

      await new Promise((r) => setTimeout(r, 120));
      releasePromoTx();

      await promoTxPromise;
      const assignResult = await assignWaitPromise;
      expect(assignResult).toEqual({ ok: false, code: "42501" });

      const [detRevState] = await migratorSql!<
        { platform_role: string; memberships: number }[]
      >`
        SELECT
          p.platform_role,
          (SELECT count(*)::int FROM public.establishment_members m WHERE m.user_id = p.id) AS memberships
        FROM public.profiles p
        WHERE p.id = ${detReverseUser.id}::uuid
      `;
      expect(detRevState?.platform_role).toBe("platform_admin");
      expect(detRevState?.memberships).toBe(0);
    } finally {
      await promoBlockerSql.end({ timeout: 5 });
    }
  });

  it("2.3-H03: impide a admin AAL2 y runtime alterar o borrar política de señas en local elegible, preservando registro original y moderación legítima", async () => {
    const owner = await createSyntheticRegularUser("mt-h03p-o", "Dueña H03P");
    const staff = await createSyntheticRegularUser("mt-h03p-s", "Staff H03P");
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "mt-h03p-adm",
      fullName: "Admin H03P",
    });

    // 1. Verificar privilegios por columna sobre public.establishments para turnosbahia_app
    const colPrivs = await adminSql!<
      { column_name: string; can_update: boolean }[]
    >`
      SELECT
        col AS column_name,
        has_column_privilege('turnosbahia_app', 'public.establishments', col, 'UPDATE') AS can_update
      FROM unnest(ARRAY[
        'id',
        'public_id',
        'created_at',
        'deposit_policy_accepted_at',
        'deposit_policy_accepted_by',
        'deposit_policy_version',
        'name',
        'moderation_status',
        'approved_at',
        'approved_by'
      ]) AS col
    `;
    const privMap = new Map(colPrivs.map((c) => [c.column_name, c.can_update]));
    expect(privMap.get("id")).toBe(false);
    expect(privMap.get("public_id")).toBe(false);
    expect(privMap.get("created_at")).toBe(false);
    expect(privMap.get("deposit_policy_accepted_at")).toBe(false);
    expect(privMap.get("deposit_policy_accepted_by")).toBe(false);
    expect(privMap.get("deposit_policy_version")).toBe(false);
    expect(privMap.get("name")).toBe(true);
    expect(privMap.get("moderation_status")).toBe(true);
    expect(privMap.get("approved_at")).toBe(true);
    expect(privMap.get("approved_by")).toBe(true);

    const est = await createEstablishmentWithOwner(runtimeDb, {
      actor: owner.account,
      input: {
        name: "Local Señas H03",
        slug: `local-senas-h03-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Agenda Señas",
      },
    });

    published.push(String(est.establishmentId));
    // 2. Moderación legítima por platform_admin AAL2 (pending_review -> approved) continúa funcionando
    await runWithActorContext(
      runtimeDb,
      { userId: admin.id, aal: "aal2" },
      async (tx) => {
        await tx.execute(sql`
          UPDATE public.establishments
          SET moderation_status = 'approved',
              approved_at = now(),
              approved_by = ${admin.id}::uuid
          WHERE id = ${est.establishmentId.toString()}::bigint
        `);
      },
    );

    // Elevar a Plan Ilimitado vía migrador (escenario de local elegible para señas)
    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET plan_id = (SELECT id FROM public.plans WHERE code = 'unlimited')
      WHERE establishment_id = ${est.establishmentId.toString()}::bigint
    `;

    // 3. Admin AAL2 NO puede aceptar política de señas en local aprobado + Plan Ilimitado
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: admin.id, aal: "aal2" },
        async (tx) =>
          tx.execute(sql`
            UPDATE public.establishments
            SET deposit_policy_accepted_at = now(),
                deposit_policy_version = 'v1-admin',
                deposit_policy_accepted_by = ${admin.id}::uuid
            WHERE id = ${est.establishmentId.toString()}::bigint
          `),
      ),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // Dueño tampoco puede modificar directamente desde runtime hasta habilitar el flujo dedicado
    await expect(
      runWithActorContext(
        runtimeDb,
        { userId: owner.id, aal: "aal1" },
        async (tx) =>
          tx.execute(sql`
            UPDATE public.establishments
            SET deposit_policy_accepted_at = now(),
                deposit_policy_version = 'v1-direct',
                deposit_policy_accepted_by = ${owner.id}::uuid
            WHERE id = ${est.establishmentId.toString()}::bigint
          `),
      ),
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // 4. Trigger rechaza incluso a migrador si deposit_policy_accepted_by NO es owner activo (ej. admin o staff)
    await assignStaffMemberToProfessional(runtimeDb, {
      actor: owner.account,
      establishmentId: est.establishmentId,
      input: { staffUserId: staff.id, professionalId: est.professionalId },
    });
    await expect(
      migratorSql!`
        UPDATE public.establishments
        SET deposit_policy_accepted_at = now(),
            deposit_policy_version = 'v1',
            deposit_policy_accepted_by = ${admin.id}::uuid
        WHERE id = ${est.establishmentId.toString()}::bigint
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    await expect(
      migratorSql!`
        UPDATE public.establishments
        SET deposit_policy_accepted_at = now(),
            deposit_policy_version = 'v1',
            deposit_policy_accepted_by = ${staff.id}::uuid
        WHERE id = ${est.establishmentId.toString()}::bigint
      `,
    ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

    // Registrar evidencia original válida del dueño vía migrador para probar manipulación posterior
    const [originalPolicy] = await migratorSql!<
      {
        deposit_policy_accepted_at: Date;
        deposit_policy_accepted_by: string;
        deposit_policy_version: string;
      }[]
    >`
      UPDATE public.establishments
      SET deposit_policy_accepted_at = '2026-12-17T12:00:00Z'::timestamptz,
          deposit_policy_version = 'v1.0-ar',
          deposit_policy_accepted_by = ${owner.id}::uuid
      WHERE id = ${est.establishmentId.toString()}::bigint
      RETURNING deposit_policy_accepted_at, deposit_policy_accepted_by, deposit_policy_version
    `;
    expect(originalPolicy?.deposit_policy_accepted_by).toBe(owner.id);
    expect(originalPolicy?.deposit_policy_version).toBe("v1.0-ar");

    // 5. Cambio aislado de firmante, cambio aislado de versión y borrado (NULL) rechazados para admin AAL2 y dueño
    for (const actorCtx of [
      { userId: admin.id, aal: "aal2" as const },
      { userId: owner.id, aal: "aal1" as const },
    ]) {
      await expect(
        runWithActorContext(runtimeDb, actorCtx, async (tx) =>
          tx.execute(sql`
            UPDATE public.establishments
            SET deposit_policy_accepted_by = ${admin.id}::uuid
            WHERE id = ${est.establishmentId.toString()}::bigint
          `),
        ),
      ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

      await expect(
        runWithActorContext(runtimeDb, actorCtx, async (tx) =>
          tx.execute(sql`
            UPDATE public.establishments
            SET deposit_policy_version = 'v2-tampered'
            WHERE id = ${est.establishmentId.toString()}::bigint
          `),
        ),
      ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");

      await expect(
        runWithActorContext(runtimeDb, actorCtx, async (tx) =>
          tx.execute(sql`
            UPDATE public.establishments
            SET deposit_policy_accepted_at = NULL,
                deposit_policy_accepted_by = NULL,
                deposit_policy_version = NULL
            WHERE id = ${est.establishmentId.toString()}::bigint
          `),
        ),
      ).rejects.toSatisfy((e: unknown) => getPgCode(e) === "42501");
    }

    // 6. Moderación legítima (approved -> suspended -> approved) y edición de perfil preservan intacta la evidencia original
    await runWithActorContext(
      runtimeDb,
      { userId: admin.id, aal: "aal2" },
      async (tx) => {
        await tx.execute(sql`
          UPDATE public.establishments
          SET moderation_status = 'suspended'
          WHERE id = ${est.establishmentId.toString()}::bigint
        `);
        await tx.execute(sql`
          UPDATE public.establishments
          SET moderation_status = 'approved',
              approved_at = now(),
              approved_by = ${admin.id}::uuid
          WHERE id = ${est.establishmentId.toString()}::bigint
        `);
      },
    );

    const edited = await updateEstablishmentProfile(runtimeDb, {
      actor: owner.account,
      establishmentId: est.establishmentId,
      input: { neighborhood: "Centro" },
    });
    expect(edited.neighborhood).toBe("Centro");

    const [preserved] = await migratorSql!<
      {
        moderation_status: string;
        deposit_policy_accepted_at: Date;
        deposit_policy_accepted_by: string;
        deposit_policy_version: string;
      }[]
    >`
      SELECT
        moderation_status,
        deposit_policy_accepted_at,
        deposit_policy_accepted_by,
        deposit_policy_version
      FROM public.establishments
      WHERE id = ${est.establishmentId.toString()}::bigint
    `;
    expect(preserved?.moderation_status).toBe("approved");
    expect(preserved?.deposit_policy_accepted_at.toISOString()).toBe(
      originalPolicy?.deposit_policy_accepted_at.toISOString(),
    );
    expect(preserved?.deposit_policy_accepted_by).toBe(owner.id);
    expect(preserved?.deposit_policy_version).toBe("v1.0-ar");
  });

  it("2.3-M01: private.can_access_professional valida pertenencia real del par (local, profesional) para dueño, staff y admin AAL2", async () => {
    const ownerA = await createSyntheticRegularUser("mt-m01-oa", "Owner A M01");
    const ownerB = await createSyntheticRegularUser("mt-m01-ob", "Owner B M01");
    const staffA1 = await createSyntheticRegularUser("mt-m01-s1", "Staff A1 M01");
    const staffA2 = await createSyntheticRegularUser("mt-m01-s2", "Staff A2 M01");
    const admin = await createConfirmedPlatformAdmin({
      runtimeEnv,
      runtimeDb,
      migrationUrl,
      adminDbUrl,
      prefix: "mt-m01-adm",
      fullName: "Admin M01",
    });

    const estA = await createEstablishmentWithOwner(runtimeDb, {
      actor: ownerA.account,
      input: {
        name: "Local M01 A",
        slug: `local-m01-a-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Prof A1 M01",
      },
    });
    const estB = await createEstablishmentWithOwner(runtimeDb, {
      actor: ownerB.account,
      input: {
        name: "Local M01 B",
        slug: `local-m01-b-${Date.now()}`,
        categoryId: defaultCategoryId,
        initialProfessionalName: "Prof B1 M01",
      },
    });

    await migratorSql!`
      UPDATE public.establishment_subscriptions
      SET plan_id = (SELECT id FROM public.plans WHERE code = 'unlimited')
      WHERE establishment_id = ${estA.establishmentId.toString()}::bigint
    `;
    const profA2 = await createProfessionalForEstablishment(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      input: { displayName: "Prof A2 M01" },
    });

    await assignStaffMemberToProfessional(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      input: { staffUserId: staffA1.id, professionalId: estA.professionalId },
    });
    await assignStaffMemberToProfessional(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      input: { staffUserId: staffA2.id, professionalId: profA2.id },
    });
    // Desactivar profA2 para comprobar que staffA2 pierde acceso pero ownerA lo conserva
    await updateProfessionalForEstablishment(runtimeDb, {
      actor: ownerA.account,
      establishmentId: estA.establishmentId,
      professionalId: profA2.id,
      input: { isActive: false },
    });

    async function probeCanAccess(
      userId: string,
      aal: "aal1" | "aal2",
      establishmentId: bigint | null,
      professionalId: bigint | null,
    ): Promise<boolean> {
      return runWithActorContext(runtimeDb, { userId, aal }, async (tx) => {
        const rows = (await tx.execute(sql`
          SELECT private.can_access_professional(
            ${establishmentId !== null ? establishmentId.toString() : null}::bigint,
            ${professionalId !== null ? professionalId.toString() : null}::bigint
          ) AS allowed
        `)) as unknown as { allowed: boolean }[];
        return Boolean(rows[0]?.allowed);
      });
    }

    const nonexistentProfId = 999_999_999n;

    // Owner A: válido (activo e inactivo) = true; cruzado, inexistente, ajeno y null = false
    expect(await probeCanAccess(ownerA.id, "aal1", estA.establishmentId, estA.professionalId)).toBe(true);
    expect(await probeCanAccess(ownerA.id, "aal1", estA.establishmentId, profA2.id)).toBe(true);
    expect(await probeCanAccess(ownerA.id, "aal1", estA.establishmentId, estB.professionalId)).toBe(false);
    expect(await probeCanAccess(ownerA.id, "aal1", estA.establishmentId, nonexistentProfId)).toBe(false);
    expect(await probeCanAccess(ownerA.id, "aal1", estB.establishmentId, estB.professionalId)).toBe(false);
    expect(await probeCanAccess(ownerA.id, "aal1", estA.establishmentId, null)).toBe(false);
    expect(await probeCanAccess(ownerA.id, "aal1", null, estA.professionalId)).toBe(false);

    // Staff A1: solo su propia agenda activa = true; otra agenda del local, cruzado e inexistente = false
    expect(await probeCanAccess(staffA1.id, "aal1", estA.establishmentId, estA.professionalId)).toBe(true);
    expect(await probeCanAccess(staffA1.id, "aal1", estA.establishmentId, profA2.id)).toBe(false);
    expect(await probeCanAccess(staffA1.id, "aal1", estA.establishmentId, estB.professionalId)).toBe(false);
    expect(await probeCanAccess(staffA1.id, "aal1", estA.establishmentId, nonexistentProfId)).toBe(false);

    // Staff A2: profesional desactivado = false (fail-closed)
    expect(await probeCanAccess(staffA2.id, "aal1", estA.establishmentId, profA2.id)).toBe(false);

    // Admin AAL2: par válido = true; par cruzado e inexistente = false; Admin AAL1 = false
    expect(await probeCanAccess(admin.id, "aal2", estA.establishmentId, estA.professionalId)).toBe(true);
    expect(await probeCanAccess(admin.id, "aal2", estA.establishmentId, estB.professionalId)).toBe(false);
    expect(await probeCanAccess(admin.id, "aal2", estA.establishmentId, nonexistentProfId)).toBe(false);
    expect(await probeCanAccess(admin.id, "aal1", estA.establishmentId, estA.professionalId)).toBe(false);
  });
});
