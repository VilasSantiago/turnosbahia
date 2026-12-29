import { randomUUID } from "node:crypto";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithActorContext, runWithPortalContext } from "@/db/context";
import { parseMigrationEnv } from "@/lib/env.migration";
import { parseRuntimeEnv } from "@/lib/env";

// MEDIUM-01: suite obligatoria sin describe.runIf; si falta PostgreSQL configurado
// debe fallar explícitamente en beforeAll (cero omisiones silenciosas).
describe("Infraestructura PostgreSQL / Supabase local (H-01, H-02, MEDIUM-01)", () => {
  let runtimeSql: ReturnType<typeof postgres> | undefined;
  let migratorSql: ReturnType<typeof postgres> | undefined;
  let runtimeDb: ReturnType<typeof drizzle>;
  let migratorDb: ReturnType<typeof drizzle>;

  beforeAll(() => {
    const runtimeEnv = parseRuntimeEnv(process.env);
    const migrationEnv = parseMigrationEnv(process.env);

    // Pool max: 1 para forzar reutilización de la MISMA conexión física (pg_backend_pid)
    runtimeSql = postgres(runtimeEnv.DATABASE_URL, {
      prepare: false,
      max: 1,
    });
    migratorSql = postgres(migrationEnv.DATABASE_MIGRATION_URL, {
      prepare: false,
      max: 1,
    });
    runtimeDb = drizzle(runtimeSql);
    migratorDb = drizzle(migratorSql);
  });

  afterAll(async () => {
    await runtimeSql?.end({ timeout: 5 });
    await migratorSql?.end({ timeout: 5 });
  });

  it("inicializa el contexto del actor en un viaje y conserva los límites de la transacción", async () => {
    const queries: string[] = [];
    const db = drizzle(runtimeSql!, { logger: { logQuery(query) { queries.push(query); } } });
    const userId = randomUUID();
    await runWithActorContext(db, { userId, aal: "aal2" }, async tx => {
      expect(queries.filter(q => /set_config|SET LOCAL/i.test(q))).toHaveLength(1);
      const [ctx] = await tx.execute(sql`select current_setting('statement_timeout') as timeout,
        current_setting('request.jwt.claim.sub') as uid, current_setting('request.jwt.claim.role') as role,
        current_setting('app.actor_aal') as aal, current_setting('app.portal_identity_id') as portal,
        current_setting('app.worker_scope') as worker`);
      expect(ctx).toMatchObject({ timeout: "5s", uid: userId, role: "authenticated", aal: "aal2", portal: "", worker: "" });
    }, true);
  });

  it("verifica separación de roles: turnosbahia_app sin BYPASSRLS, sin SUPERUSER, sin CREATE en public y sin propiedad de objetos del migrador", async () => {
    const [appRole] = await runtimeSql!<
      {
        rolname: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
        can_create_public: boolean;
        can_read_auth_users: boolean;
        auth_inherits_app: boolean;
        portal_inherits_auth: boolean;
      }[]
    >`
      SELECT
        rolname,
        rolsuper,
        rolbypassrls,
        has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public,
        has_table_privilege(current_user, 'auth.users', 'SELECT') AS can_read_auth_users,
        pg_has_role('authenticated', 'turnosbahia_app', 'MEMBER') AS auth_inherits_app,
        pg_has_role('turnosbahia_portal', 'authenticated', 'MEMBER') AS portal_inherits_auth
      FROM pg_roles
      WHERE rolname = current_user
    `;

    const [migratorRole] = await migratorSql!<
      { rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]
    >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

    const [privateSchema] = await migratorSql!<
      { owner: string; auth_can_use_private: boolean }[]
    >`
      SELECT
        pg_get_userbyid(nspowner) AS owner,
        has_schema_privilege('authenticated', 'private', 'USAGE') AS auth_can_use_private
      FROM pg_namespace
      WHERE nspname = 'private'
    `;

    expect(appRole?.rolname).toBe("turnosbahia_app");
    expect(appRole?.rolsuper).toBe(false);
    expect(appRole?.rolbypassrls).toBe(false);
    expect(appRole?.can_create_public).toBe(false);
    expect(appRole?.can_read_auth_users).toBe(false);
    expect(appRole?.auth_inherits_app).toBe(false);
    expect(appRole?.portal_inherits_auth).toBe(false);
    expect(migratorRole?.rolname).toBe("turnosbahia_migrator");
    expect(migratorRole?.rolsuper).toBe(false);
    expect(migratorRole?.rolbypassrls).toBe(false);
    expect(migratorRole?.rolname).not.toBe(appRole?.rolname);
    expect(privateSchema?.owner).toBe("turnosbahia_migrator");
    expect(privateSchema?.auth_can_use_private).toBe(false);
  });

  it("verifica soporte real de Supabase auth.users y auth.uid()", async () => {
    const [authTable] = await migratorSql!<{ reg: string | null }[]>`
      SELECT to_regclass('auth.users')::text AS reg
    `;
    const [uidFn] = await runtimeSql!<{ uid: string | null }[]>`
      SELECT auth.uid()::text AS uid
    `;

    expect(authTable?.reg).toBe("auth.users");
    expect(uidFn?.uid).toBeNull();
  });

  it("verifica idempotencia de migraciones Drizzle (re-ejecución sin error)", async () => {
    const migrationsFolder = path.resolve(process.cwd(), "src/db/migrations");
    await expect(
      migrate(migratorDb, { migrationsFolder }),
    ).resolves.toBeUndefined();
    await expect(
      migrate(migratorDb, { migrationsFolder }),
    ).resolves.toBeUndefined();
  });

  it("verifica btree_gist: bloquea solapamiento (23P01) y permite rangos contiguos", async () => {
    await migratorDb.transaction(async (tx) => {
      await tx.execute(sql`
        CREATE TEMP TABLE tmp_gist_slots (
          resource_id bigint NOT NULL,
          time_range tstzrange NOT NULL,
          EXCLUDE USING gist (resource_id WITH =, time_range WITH &&)
        ) ON COMMIT DROP
      `);

      await tx.execute(sql`
        INSERT INTO tmp_gist_slots (resource_id, time_range)
        VALUES (1, tstzrange('2026-12-15T12:00:00Z', '2026-12-15T12:30:00Z', '[)'))
      `);

      // Contiguo exacto [12:30, 13:00): DEBE permitirse
      await tx.execute(sql`
        INSERT INTO tmp_gist_slots (resource_id, time_range)
        VALUES (1, tstzrange('2026-12-15T12:30:00Z', '2026-12-15T13:00:00Z', '[)'))
      `);

      // Solapado [12:15, 12:45): DEBE fallar con SQLSTATE 23P01 dentro de un savepoint nativo
      let pgCode: string | undefined;
      try {
        await tx.transaction(async (savepointTx) => {
          await savepointTx.execute(sql`
            INSERT INTO tmp_gist_slots (resource_id, time_range)
            VALUES (1, tstzrange('2026-12-15T12:15:00Z', '2026-12-15T12:45:00Z', '[)'))
          `);
        });
      } catch (err: unknown) {
        pgCode =
          (err as { code?: string; cause?: { code?: string } }).code ??
          (err as { cause?: { code?: string } }).cause?.code;
      }

      expect(pgCode).toBe("23P01");

      const countRows = await tx.execute(
        sql`SELECT count(*)::int AS total FROM tmp_gist_slots`,
      );
      expect(Number((countRows[0] as { total: number }).total)).toBe(2);
    });
  });

  it("limpia identidad residual tras COMMIT y ROLLBACK reutilizando la misma conexión física (NULL y cadena vacía)", async () => {
    const actorId = randomUUID();
    let pidInsideCommit = 0;

    // 1. Transacción con COMMIT
    const seenInside = await runWithActorContext(
      runtimeDb,
      { userId: actorId },
      async (tx) => {
        const rows = await tx.execute(sql`
          SELECT
            pg_backend_pid() AS pid,
            private.current_actor_uid()::text AS actor_uid,
            auth.uid()::text AS supa_uid
        `);
        const row = rows[0] as {
          pid: number;
          actor_uid: string | null;
          supa_uid: string | null;
        };
        pidInsideCommit = Number(row.pid);
        return row;
      },
    );

    expect(seenInside.actor_uid).toBe(actorId);
    expect(seenInside.supa_uid).toBe(actorId);

    // 2. Reutilización de la MISMA conexión física tras COMMIT
    const [afterCommit] = await runtimeSql!<
      {
        pid: number;
        raw_sub: string | null;
        actor_uid: string | null;
        supa_uid: string | null;
        portal_id: string | null;
      }[]
    >`
      SELECT
        pg_backend_pid() AS pid,
        current_setting('request.jwt.claim.sub', true) AS raw_sub,
        private.current_actor_uid()::text AS actor_uid,
        auth.uid()::text AS supa_uid,
        private.current_portal_identity_id()::text AS portal_id
    `;

    expect(Number(afterCommit?.pid)).toBe(pidInsideCommit);
    expect(afterCommit?.raw_sub === null || afterCommit?.raw_sub === "").toBe(
      true,
    );
    expect(afterCommit?.actor_uid).toBeNull();
    expect(afterCommit?.supa_uid).toBeNull();
    expect(afterCommit?.portal_id).toBeNull();

    // 3. Transacción con ROLLBACK (portal)
    let pidInsideRollback = 0;
    await expect(
      runWithPortalContext(runtimeDb, { portalIdentityId: 999n }, async (tx) => {
        const rows = await tx.execute(sql`
          SELECT
            pg_backend_pid() AS pid,
            private.current_portal_identity_id()::text AS portal_id
        `);
        const row = rows[0] as { pid: number; portal_id: string | null };
        pidInsideRollback = Number(row.pid);
        expect(row.portal_id).toBe("999");
        throw new Error("force rollback");
      }),
    ).rejects.toThrow("force rollback");

    expect(pidInsideRollback).toBe(pidInsideCommit);

    // 4. Reutilización de la MISMA conexión física tras ROLLBACK + prueba explícita de cadena vacía ''
    const [afterRollback] = await runtimeSql!<
      {
        pid: number;
        raw_portal: string | null;
        portal_id: string | null;
        empty_sub_result: string | null;
        empty_portal_result: string | null;
      }[]
    >`
      SELECT
        pg_backend_pid() AS pid,
        current_setting('app.portal_identity_id', true) AS raw_portal,
        private.current_portal_identity_id()::text AS portal_id,
        (
          SELECT private.current_actor_uid()::text
          FROM (SELECT set_config('request.jwt.claim.sub', '', true)) AS _s1
        ) AS empty_sub_result,
        (
          SELECT private.current_portal_identity_id()::text
          FROM (SELECT set_config('app.portal_identity_id', '', true)) AS _s2
        ) AS empty_portal_result
    `;

    expect(Number(afterRollback?.pid)).toBe(pidInsideCommit);
    expect(
      afterRollback?.raw_portal === null || afterRollback?.raw_portal === "",
    ).toBe(true);
    expect(afterRollback?.portal_id).toBeNull();
    expect(afterRollback?.empty_sub_result).toBeNull();
    expect(afterRollback?.empty_portal_result).toBeNull();
  });

  it("impide herencia automática de turnosbahia_portal en turnosbahia_app (INHERIT FALSE, SET TRUE) y verifica privilegios efectivos antes, durante y después de SET LOCAL ROLE (COMMIT y ROLLBACK)", async () => {
    const [membership] = await migratorSql!<
      {
        inherit_option: boolean;
        set_option: boolean;
        admin_option: boolean;
        is_member: boolean;
        can_set: boolean;
        inherits_usage: boolean;
      }[]
    >`
      SELECT
        m.inherit_option,
        m.set_option,
        m.admin_option,
        pg_has_role('turnosbahia_app', 'turnosbahia_portal', 'MEMBER') AS is_member,
        pg_has_role('turnosbahia_app', 'turnosbahia_portal', 'SET') AS can_set,
        pg_has_role('turnosbahia_app', 'turnosbahia_portal', 'USAGE') AS inherits_usage
      FROM pg_auth_members m
      JOIN pg_roles r ON r.oid = m.roleid
      JOIN pg_roles mem ON mem.oid = m.member
      WHERE r.rolname = 'turnosbahia_portal'
        AND mem.rolname = 'turnosbahia_app'
    `;

    expect(membership?.inherit_option).toBe(false);
    expect(membership?.set_option).toBe(true);
    expect(membership?.admin_option).toBe(false);
    expect(membership?.is_member).toBe(true);
    expect(membership?.can_set).toBe(true);
    expect(membership?.inherits_usage).toBe(false);

    // Crear función exclusiva de turnosbahia_portal para comprobar privilegios efectivos en tiempo real
    await migratorSql!`
      CREATE OR REPLACE FUNCTION private._it_portal_only_probe()
      RETURNS text
      LANGUAGE sql
      STABLE
      SET search_path = ''
      AS $$ SELECT 'portal-ok'::text; $$
    `;
    await migratorSql!`REVOKE ALL ON FUNCTION private._it_portal_only_probe() FROM PUBLIC, turnosbahia_app`;
    await migratorSql!`GRANT EXECUTE ON FUNCTION private._it_portal_only_probe() TO turnosbahia_portal`;

    const assertPortalProbeDenied = async (): Promise<number> => {
      const [status] = await runtimeSql!<
        { pid: number; role: string; can_exec: boolean }[]
      >`
        SELECT
          pg_backend_pid() AS pid,
          current_user::text AS role,
          has_function_privilege(current_user, 'private._it_portal_only_probe()', 'EXECUTE') AS can_exec
      `;
      expect(status?.role).toBe("turnosbahia_app");
      expect(status?.can_exec).toBe(false);

      let pgCode: string | undefined;
      try {
        await runtimeSql!`SELECT private._it_portal_only_probe()`;
      } catch (err: unknown) {
        pgCode =
          (err as { code?: string; cause?: { code?: string } }).code ??
          (err as { cause?: { code?: string } }).cause?.code;
      }
      expect(pgCode).toBe("42501");
      return Number(status?.pid);
    };

    try {
      // 1. ANTES de SET LOCAL ROLE: turnosbahia_app NO hereda privilegios de turnosbahia_portal
      const pidBefore = await assertPortalProbeDenied();

      // 2. DURANTE SET LOCAL ROLE turnosbahia_portal (transacción con COMMIT)
      const duringCommit = await runWithPortalContext(
        runtimeDb,
        { portalIdentityId: 42n },
        async (tx) => {
          const rows = await tx.execute(sql`
            SELECT
              pg_backend_pid() AS pid,
              current_user::text AS role,
              private._it_portal_only_probe() AS probe,
              has_function_privilege(current_user, 'private._it_portal_only_probe()', 'EXECUTE') AS can_portal_probe,
              has_function_privilege(current_user, 'private.current_actor_uid()', 'EXECUTE') AS can_actor_helper
          `);
          return rows[0] as {
            pid: number;
            role: string;
            probe: string;
            can_portal_probe: boolean;
            can_actor_helper: boolean;
          };
        },
      );

      expect(Number(duringCommit.pid)).toBe(pidBefore);
      expect(duringCommit.role).toBe("turnosbahia_portal");
      expect(duringCommit.probe).toBe("portal-ok");
      expect(duringCommit.can_portal_probe).toBe(true);
      expect(duringCommit.can_actor_helper).toBe(false);

      // 3. DESPUÉS de COMMIT reutilizando la misma conexión física: vuelve a turnosbahia_app sin privilegio portal
      const pidAfterCommit = await assertPortalProbeDenied();
      expect(pidAfterCommit).toBe(pidBefore);

      // 4. DURANTE SET LOCAL ROLE turnosbahia_portal (transacción con ROLLBACK forzado)
      let pidInsideRollback = 0;
      await expect(
        runWithPortalContext(
          runtimeDb,
          { portalIdentityId: 43n },
          async (tx) => {
            const rows = await tx.execute(sql`
              SELECT
                pg_backend_pid() AS pid,
                current_user::text AS role,
                private._it_portal_only_probe() AS probe
            `);
            const row = rows[0] as { pid: number; role: string; probe: string };
            pidInsideRollback = Number(row.pid);
            expect(row.role).toBe("turnosbahia_portal");
            expect(row.probe).toBe("portal-ok");
            throw new Error("force portal role rollback");
          },
        ),
      ).rejects.toThrow("force portal role rollback");
      expect(pidInsideRollback).toBe(pidBefore);

      // 5. DESPUÉS de ROLLBACK reutilizando la misma conexión física: sigue en turnosbahia_app sin privilegio portal
      const pidAfterRollback = await assertPortalProbeDenied();
      expect(pidAfterRollback).toBe(pidBefore);
    } finally {
      await migratorSql!`DROP FUNCTION IF EXISTS private._it_portal_only_probe()`;
    }
  });
});
