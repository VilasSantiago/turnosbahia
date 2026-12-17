import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithActorContext } from "@/db/context";
import { profiles } from "@/db/schema/profiles";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { consumeRateLimit } from "@/lib/rate-limit";
import {
  ensureProfileForUser,
  getOwnProfile,
  updateOwnProfile,
} from "@/modules/identity/profiles.repo";

describe("Fase 2.1 — Perfiles, ADR-014 FK, RLS (MEDIUM-01/03) y Rate Limiting PG (MEDIUM-04)", () => {
  let runtimeSql: ReturnType<typeof postgres> | undefined;
  let concurrentRuntimeSql: ReturnType<typeof postgres> | undefined;
  let migratorSql: ReturnType<typeof postgres> | undefined;
  let runtimeDb: ReturnType<typeof drizzle>;
  let concurrentRuntimeDb: ReturnType<typeof drizzle>;
  let runtimeEnv: ReturnType<typeof parseRuntimeEnv>;

  beforeAll(() => {
    runtimeEnv = parseRuntimeEnv(process.env);
    const migrationEnv = parseMigrationEnv(process.env);

    runtimeSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 1,
    });
    concurrentRuntimeSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 8,
    });
    migratorSql = postgres(migrationEnv.DATABASE_MIGRATION_URL, {
      prepare: false,
      max: 1,
    });
    runtimeDb = drizzle(runtimeSql);
    concurrentRuntimeDb = drizzle(concurrentRuntimeSql);
  });

  afterAll(async () => {
    await runtimeSql?.end({ timeout: 5 });
    await concurrentRuntimeSql?.end({ timeout: 5 });
    await migratorSql?.end({ timeout: 5 });
  });

  async function createRealAuthUser(prefix: string): Promise<{
    id: string;
    email: string;
    password: string;
  }> {
    const supabase = createClient(
      runtimeEnv.NEXT_PUBLIC_SUPABASE_URL,
      runtimeEnv.SUPABASE_PUBLIC_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const email = `${prefix}-${randomUUID()}@turnosbahia.test`;
    const password = `ClaveSegura9!${randomUUID().slice(0, 8)}`;
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: "Usuario Prueba" } },
    });
    if (error || !data.user) {
      throw new Error(
        `No se pudo crear usuario real en Supabase Auth local: ${error?.message ?? "sin usuario"}`,
      );
    }
    return { id: data.user.id, email, password };
  }

  it("verifica ADR-014: FK física profiles.id -> auth.users(id), ownership de turnosbahia_migrator y restauración exacta de pg_auth_members", async () => {
    const [fkInfo] = await migratorSql!<
      {
        table_owner: string;
        conname: string;
        ref_table: string;
        confdeltype: string;
      }[]
    >`
      SELECT
        pg_get_userbyid(c.relowner) AS table_owner,
        con.conname,
        con.confrelid::regclass::text AS ref_table,
        con.confdeltype::text AS confdeltype
      FROM pg_class c
      JOIN pg_constraint con ON con.conrelid = c.oid
      WHERE c.oid = 'public.profiles'::regclass
        AND con.contype = 'f'
    `;

    expect(fkInfo?.table_owner).toBe("turnosbahia_migrator");
    expect(fkInfo?.conname).toBe("profiles_id_auth_users_fkey");
    expect(fkInfo?.ref_table).toBe("auth.users");
    expect(fkInfo?.confdeltype).toBe("r");

    // Verificar que postgres no conserva INHERIT ni SET residual sobre turnosbahia_migrator
    const memberships = await migratorSql!<
      {
        grantor: string;
        admin_option: boolean;
        inherit_option: boolean;
        set_option: boolean;
      }[]
    >`
      SELECT
        pg_get_userbyid(m.grantor) AS grantor,
        m.admin_option,
        m.inherit_option,
        m.set_option
      FROM pg_auth_members m
      JOIN pg_roles r ON r.oid = m.roleid
      JOIN pg_roles mem ON mem.oid = m.member
      WHERE r.rolname = 'turnosbahia_migrator'
        AND mem.rolname = 'postgres'
    `;

    expect(memberships).toHaveLength(1);
    expect(memberships[0]?.inherit_option).toBe(false);
    expect(memberships[0]?.set_option).toBe(false);

    // La FK física debe rechazar un UUID inexistente en auth.users (SQLSTATE 23503)
    const fakeId = randomUUID();
    let pgCode: string | undefined;
    try {
      await runWithActorContext(runtimeDb, { userId: fakeId }, async (tx) => {
        await tx.insert(profiles).values({
          id: fakeId,
          fullName: "Usuario Inexistente",
        });
      });
    } catch (err: unknown) {
      pgCode =
        (err as { code?: string; cause?: { code?: string } }).code ??
        (err as { cause?: { code?: string } }).cause?.code;
    }
    expect(pgCode).toBe("23503");
  });

  it("verifica privilegios mínimos en public.profiles y private.rate_limit_buckets (sin acceso Data API)", async () => {
    const [privs] = await migratorSql!<
      {
        anon_sel: boolean;
        auth_sel: boolean;
        portal_sel: boolean;
        app_del: boolean;
        app_upd_role: boolean;
        app_upd_name: boolean;
        app_rl_direct: boolean;
        rls_enabled: boolean;
        rls_forced: boolean;
      }[]
    >`
      SELECT
        has_table_privilege('anon', 'public.profiles', 'SELECT') AS anon_sel,
        has_table_privilege('authenticated', 'public.profiles', 'SELECT') AS auth_sel,
        has_table_privilege('turnosbahia_portal', 'public.profiles', 'SELECT') AS portal_sel,
        has_table_privilege('turnosbahia_app', 'public.profiles', 'DELETE') AS app_del,
        has_column_privilege('turnosbahia_app', 'public.profiles', 'platform_role', 'UPDATE') AS app_upd_role,
        has_column_privilege('turnosbahia_app', 'public.profiles', 'full_name', 'UPDATE') AS app_upd_name,
        has_table_privilege('turnosbahia_app', 'private.rate_limit_buckets', 'SELECT') AS app_rl_direct,
        c.relrowsecurity AS rls_enabled,
        c.relforcerowsecurity AS rls_forced
      FROM pg_class c
      WHERE c.oid = 'public.profiles'::regclass
    `;

    expect(privs?.anon_sel).toBe(false);
    expect(privs?.auth_sel).toBe(false);
    expect(privs?.portal_sel).toBe(false);
    expect(privs?.app_del).toBe(false);
    expect(privs?.app_upd_role).toBe(false);
    expect(privs?.app_upd_name).toBe(true);
    expect(privs?.app_rl_direct).toBe(false);
    expect(privs?.rls_enabled).toBe(true);
    expect(privs?.rls_forced).toBe(true);
  });

  it("garantiza aislamiento RLS entre usuarios, idempotencia sin pisar roles (MEDIUM-03) y edición legítima de admins sin autoescalamiento (MEDIUM-01)", async () => {
    const userA = await createRealAuthUser("rls-user-a");
    const userB = await createRealAuthUser("rls-user-b");

    // 1. Creación idempotente de perfiles (role por defecto 'user')
    const profileA = await ensureProfileForUser(runtimeDb, {
      userId: userA.id,
      fullName: "Ana Bahía",
    });
    const profileB = await ensureProfileForUser(runtimeDb, {
      userId: userB.id,
      fullName: "Bruno Admin",
    });

    expect(profileA.platformRole).toBe("user");
    expect(profileB.platformRole).toBe("user");

    // 2. Promoción administrativa controlada de User B (fuera de turnosbahia_app)
    await migratorSql!`
      UPDATE public.profiles
      SET platform_role = 'platform_admin'
      WHERE id = ${userB.id}::uuid
    `;

    // 3. Re-ejecutar ensureProfileForUser NO sobrescribe platform_role ni fullName existente (MEDIUM-03)
    const profileBAgain = await ensureProfileForUser(runtimeDb, {
      userId: userB.id,
      fullName: "Intento Sobrescribir Nombre",
    });
    expect(profileBAgain.platformRole).toBe("platform_admin");
    expect(profileBAgain.fullName).toBe("Bruno Admin");

    // 4. MEDIUM-01: un platform_admin PUEDE editar sus propios datos personales manteniendo su rol
    const updatedAdmin = await updateOwnProfile(runtimeDb, {
      userId: userB.id,
      fullName: "Bruno Administrador",
      phone: "+54 291 400-1122",
    });
    expect(updatedAdmin.fullName).toBe("Bruno Administrador");
    expect(updatedAdmin.phone).toBe("+54 291 400-1122");
    expect(updatedAdmin.platformRole).toBe("platform_admin");

    // 5. Un usuario común NO puede autoescalar platform_role a platform_admin (SQLSTATE 42501)
    let escalateCode: string | undefined;
    try {
      await runWithActorContext(runtimeDb, { userId: userA.id }, async (tx) => {
        await tx.execute(sql`
          UPDATE public.profiles
          SET platform_role = 'platform_admin'
          WHERE id = ${userA.id}::uuid
        `);
      });
    } catch (err: unknown) {
      escalateCode =
        (err as { code?: string; cause?: { code?: string } }).code ??
        (err as { cause?: { code?: string } }).cause?.code;
    }
    expect(escalateCode).toBe("42501");

    // 5b. Un usuario común tampoco puede insertar directamente con platform_role = 'platform_admin' (SQLSTATE 42501)
    const userC = await createRealAuthUser("rls-user-c");
    let insertEscalateCode: string | undefined;
    try {
      await runWithActorContext(runtimeDb, { userId: userC.id }, async (tx) => {
        await tx.insert(profiles).values({
          id: userC.id,
          platformRole: "platform_admin",
          fullName: "Intento Admin Directo",
        });
      });
    } catch (err: unknown) {
      insertEscalateCode =
        (err as { code?: string; cause?: { code?: string } }).code ??
        (err as { cause?: { code?: string } }).cause?.code;
    }
    expect(insertEscalateCode).toBe("42501");

    // 6. Aislamiento RLS anti-IDOR: User A no ve ni modifica a User B
    const visibleToA = await runWithActorContext(
      runtimeDb,
      { userId: userA.id },
      async (tx) => {
        const rows = await tx.select().from(profiles);
        const crossUpdate = await tx
          .update(profiles)
          .set({ fullName: "Hackeado" })
          .where(eq(profiles.id, userB.id))
          .returning();
        return { rows, crossUpdate };
      },
    );

    expect(visibleToA.rows).toHaveLength(1);
    expect(visibleToA.rows[0]?.id).toBe(userA.id);
    expect(visibleToA.crossUpdate).toHaveLength(0);

    // 7. Sin contexto de actor (misma conexión reutilizada tras COMMIT), RLS devuelve 0 filas
    const withoutContext = await runtimeSql!`SELECT id FROM public.profiles`;
    expect(withoutContext).toHaveLength(0);

    const freshB = await getOwnProfile(runtimeDb, userB.id);
    expect(freshB?.fullName).toBe("Bruno Administrador");
    expect(freshB?.platformRole).toBe("platform_admin");
  });

  it("rate limiting PostgreSQL (MEDIUM-04): es atómico bajo concurrencia, expira la ventana y no guarda PII en claro", async () => {
    const scope = `it-concurrent-${randomUUID().slice(0, 8)}`;
    const identifier = `cliente-${randomUUID()}@bahia.test`;

    // 15 intentos simultáneos con límite 5 -> exactamente 5 permitidos y 10 bloqueados
    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        consumeRateLimit(concurrentRuntimeDb, {
          scope,
          identifier,
          maxAttempts: 5,
          windowSeconds: 60,
          secret: runtimeEnv.PORTAL_SESSION_SECRET,
        }),
      ),
    );

    const allowedCount = results.filter((r) => r.allowed).length;
    const blockedCount = results.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(5);
    expect(blockedCount).toBe(10);

    // Verificar que el email no quedó almacenado en texto claro en private.rate_limit_buckets
    const rawBuckets = await migratorSql!<{ bucket_key: string }[]>`
      SELECT bucket_key
      FROM private.rate_limit_buckets
      WHERE bucket_key LIKE ${`${scope}:%`}
    `;
    expect(rawBuckets).toHaveLength(1);
    expect(rawBuckets[0]?.bucket_key).not.toContain(identifier);
    expect(rawBuckets[0]?.bucket_key).not.toContain("@");

    // Verificar expiración real de ventana (1 segundo)
    const expScope = `it-expire-${randomUUID().slice(0, 8)}`;
    const first = await consumeRateLimit(runtimeDb, {
      scope: expScope,
      identifier: "198.51.100.10",
      maxAttempts: 2,
      windowSeconds: 1,
      secret: runtimeEnv.PORTAL_SESSION_SECRET,
    });
    const second = await consumeRateLimit(runtimeDb, {
      scope: expScope,
      identifier: "198.51.100.10",
      maxAttempts: 2,
      windowSeconds: 1,
      secret: runtimeEnv.PORTAL_SESSION_SECRET,
    });
    const third = await consumeRateLimit(runtimeDb, {
      scope: expScope,
      identifier: "198.51.100.10",
      maxAttempts: 2,
      windowSeconds: 1,
      secret: runtimeEnv.PORTAL_SESSION_SECRET,
    });

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    await new Promise((resolve) => setTimeout(resolve, 1150));

    const afterExpiry = await consumeRateLimit(runtimeDb, {
      scope: expScope,
      identifier: "198.51.100.10",
      maxAttempts: 2,
      windowSeconds: 1,
      secret: runtimeEnv.PORTAL_SESSION_SECRET,
    });
    expect(afterExpiry.allowed).toBe(true);
    expect(afterExpiry.currentAttempts).toBe(1);
  });
});
