import { randomBytes, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import {
  consumeRecoveryAuthorization,
  issueRecoveryAuthorization,
  verifyRecoveryAuthorization,
} from "@/modules/identity/recovery-authorizations.repo";
import {
  createRecoveryProofToken,
  hashRecoveryProofToken,
} from "@/modules/identity/recovery-proof";

describe("HIGH-01 — Autorizaciones de recuperación en PostgreSQL (consumo único atómico, concurrencia y privilegios)", () => {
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
      max: 10,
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

  function makeTokenHash(userId: string, sessionId: string): string {
    const token = createRecoveryProofToken({
      userId,
      sessionId,
      secret: runtimeEnv.PORTAL_SESSION_SECRET,
    });
    return hashRecoveryProofToken(token, runtimeEnv.PORTAL_SESSION_SECRET);
  }

  it("verifica esquema mínimo exacto, propiedad de turnosbahia_migrator, ausencia de funciones de liberación y privilegios efectivos", async () => {
    // 1. Exactamente las 6 columnas aprobadas (sin claimed_at ni status)
    const columns = await migratorSql!<
      { column_name: string }[]
    >`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'private'
        AND table_name = 'recovery_authorizations'
      ORDER BY ordinal_position
    `;
    expect(columns.map((c) => c.column_name)).toEqual([
      "token_hash",
      "user_id",
      "session_id",
      "expires_at",
      "consumed_at",
      "created_at",
    ]);

    // 2. Propietaria de la tabla = turnosbahia_migrator y sin acceso directo para roles runtime/Data API
    const [tableMeta] = await migratorSql!<
      {
        table_owner: string;
        public_sel: boolean;
        anon_sel: boolean;
        auth_sel: boolean;
        app_sel: boolean;
        app_ins: boolean;
        app_upd: boolean;
        app_del: boolean;
        portal_sel: boolean;
      }[]
    >`
      SELECT
        pg_get_userbyid(c.relowner) AS table_owner,
        has_table_privilege('public', 'private.recovery_authorizations', 'SELECT') AS public_sel,
        has_table_privilege('anon', 'private.recovery_authorizations', 'SELECT') AS anon_sel,
        has_table_privilege('authenticated', 'private.recovery_authorizations', 'SELECT') AS auth_sel,
        has_table_privilege('turnosbahia_app', 'private.recovery_authorizations', 'SELECT') AS app_sel,
        has_table_privilege('turnosbahia_app', 'private.recovery_authorizations', 'INSERT') AS app_ins,
        has_table_privilege('turnosbahia_app', 'private.recovery_authorizations', 'UPDATE') AS app_upd,
        has_table_privilege('turnosbahia_app', 'private.recovery_authorizations', 'DELETE') AS app_del,
        has_table_privilege('turnosbahia_portal', 'private.recovery_authorizations', 'SELECT') AS portal_sel
      FROM pg_class c
      WHERE c.oid = 'private.recovery_authorizations'::regclass
    `;
    expect(tableMeta).toEqual({
      table_owner: "turnosbahia_migrator",
      public_sel: false,
      anon_sel: false,
      auth_sel: false,
      app_sel: false,
      app_ins: false,
      app_upd: false,
      app_del: false,
      portal_sel: false,
    });

    // Intento directo de SELECT como turnosbahia_app debe fallar con 42501
    let directErrorCode: string | undefined;
    try {
      await runtimeSql!`SELECT * FROM private.recovery_authorizations LIMIT 1`;
    } catch (err) {
      directErrorCode = (err as { code?: string }).code;
    }
    expect(directErrorCode).toBe("42501");

    // 3. Exactamente las 3 funciones autorizadas (sin claim/release/complete separadas),
    //    todas SECURITY DEFINER con search_path='', propietaria turnosbahia_migrator y EXECUTE solo para turnosbahia_app
    const funcs = await migratorSql!<
      {
        proname: string;
        owner: string;
        prosecdef: boolean;
        proconfig: string[] | null;
        public_exec: boolean;
        anon_exec: boolean;
        auth_exec: boolean;
        portal_exec: boolean;
        app_exec: boolean;
      }[]
    >`
      SELECT
        p.proname,
        pg_get_userbyid(p.proowner) AS owner,
        p.prosecdef,
        p.proconfig,
        has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
        has_function_privilege('turnosbahia_portal', p.oid, 'EXECUTE') AS portal_exec,
        has_function_privilege('turnosbahia_app', p.oid, 'EXECUTE') AS app_exec
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'private'
        AND p.proname LIKE '%recovery_authorization%'
      ORDER BY p.proname
    `;

    expect(funcs.map((f) => f.proname)).toEqual([
      "consume_recovery_authorization",
      "issue_recovery_authorization",
      "verify_recovery_authorization",
    ]);

    for (const fn of funcs) {
      expect(fn.owner).toBe("turnosbahia_migrator");
      expect(fn.prosecdef).toBe(true);
      expect(fn.proconfig).toContain('search_path=""');
      expect(fn.public_exec).toBe(false);
      expect(fn.anon_exec).toBe(false);
      expect(fn.auth_exec).toBe(false);
      expect(fn.portal_exec).toBe(false);
      expect(fn.app_exec).toBe(true);
    }
  });

  it("consumo concurrente de una misma autorización: solo 1 de 8 solicitudes gana, rechaza reutilización y no deja transacción abierta", async () => {
    const userId = randomUUID();
    const sessionId = randomUUID();
    const tokenHash = makeTokenHash(userId, sessionId);

    await issueRecoveryAuthorization(runtimeDb, {
      tokenHash,
      userId,
      sessionId,
      ttlSeconds: 600,
    });

    // Verificar solo lectura antes de consumir
    expect(
      await verifyRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId,
        sessionId,
      }),
    ).toBe(true);

    // 8 solicitudes concurrentes intentando consumir exactamente el mismo token
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        consumeRecoveryAuthorization(concurrentRuntimeDb, {
          tokenHash,
          userId,
          sessionId,
        }),
      ),
    );

    const winners = results.filter(Boolean).length;
    const losers = results.filter((r) => !r).length;
    expect(winners).toBe(1);
    expect(losers).toBe(7);

    // Verificar ausencia de transacciones abiertas ('idle in transaction') en la conexión runtime
    const openTxRows = await migratorSql!<
      { state: string; usename: string }[]
    >`
      SELECT state, usename
      FROM pg_stat_activity
      WHERE usename = 'turnosbahia_app'
        AND state = 'idle in transaction'
    `;
    expect(openTxRows).toHaveLength(0);

    // Reutilización posterior al consumo debe fallar siempre (verify y consume)
    expect(
      await verifyRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId,
        sessionId,
      }),
    ).toBe(false);
    expect(
      await consumeRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId,
        sessionId,
      }),
    ).toBe(false);

    // Confirmar consumed_at poblado en servidor
    const [row] = await migratorSql!<
      { consumed_at: Date | null }[]
    >`
      SELECT consumed_at
      FROM private.recovery_authorizations
      WHERE token_hash = ${tokenHash}
    `;
    expect(row?.consumed_at).toBeInstanceOf(Date);
  });

  it("emisión concurrente para un mismo usuario: serializa sin error y deja exactamente 1 autorización pendiente", async () => {
    const userId = randomUUID();
    const entries = Array.from({ length: 6 }, () => {
      const sessionId = randomUUID();
      return {
        sessionId,
        tokenHash: makeTokenHash(userId, sessionId),
      };
    });

    await Promise.all(
      entries.map((entry) =>
        issueRecoveryAuthorization(concurrentRuntimeDb, {
          tokenHash: entry.tokenHash,
          userId,
          sessionId: entry.sessionId,
          ttlSeconds: 600,
        }),
      ),
    );

    const activeRows = await migratorSql!<
      { token_hash: string; session_id: string }[]
    >`
      SELECT token_hash, session_id
      FROM private.recovery_authorizations
      WHERE user_id = ${userId}::uuid
        AND consumed_at IS NULL
    `;
    expect(activeRows).toHaveLength(1);

    // Exactamente 1 de las 6 entradas emitidas debe poder consumirse
    const consumeResults = await Promise.all(
      entries.map((entry) =>
        consumeRecoveryAuthorization(concurrentRuntimeDb, {
          tokenHash: entry.tokenHash,
          userId,
          sessionId: entry.sessionId,
        }),
      ),
    );
    expect(consumeResults.filter(Boolean)).toHaveLength(1);
  });

  it("rechaza sesión diferente del mismo usuario, usuario diferente, autorización vencida y purga vencidos antiguos", async () => {
    const userId = randomUUID();
    const otherUserId = randomUUID();
    const sessionId = randomUUID();
    const otherSessionId = randomUUID();
    const tokenHash = makeTokenHash(userId, sessionId);

    await issueRecoveryAuthorization(runtimeDb, {
      tokenHash,
      userId,
      sessionId,
      ttlSeconds: 600,
    });

    // Sesión diferente del mismo usuario -> rechazado sin consumir el original
    expect(
      await verifyRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId,
        sessionId: otherSessionId,
      }),
    ).toBe(false);
    expect(
      await consumeRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId,
        sessionId: otherSessionId,
      }),
    ).toBe(false);

    // Usuario diferente -> rechazado sin consumir el original
    expect(
      await verifyRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId: otherUserId,
        sessionId,
      }),
    ).toBe(false);
    expect(
      await consumeRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId: otherUserId,
        sessionId,
      }),
    ).toBe(false);

    // El par original sigue intacto y se consume una sola vez
    expect(
      await consumeRecoveryAuthorization(runtimeDb, {
        tokenHash,
        userId,
        sessionId,
      }),
    ).toBe(true);

    // Autorización vencida (TTL=1s) -> rechazada por verify y consume
    const expiringUser = randomUUID();
    const expiringSession = randomUUID();
    const expiringHash = makeTokenHash(expiringUser, expiringSession);
    await issueRecoveryAuthorization(runtimeDb, {
      tokenHash: expiringHash,
      userId: expiringUser,
      sessionId: expiringSession,
      ttlSeconds: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 1150));

    expect(
      await verifyRecoveryAuthorization(runtimeDb, {
        tokenHash: expiringHash,
        userId: expiringUser,
        sessionId: expiringSession,
      }),
    ).toBe(false);
    expect(
      await consumeRecoveryAuthorization(runtimeDb, {
        tokenHash: expiringHash,
        userId: expiringUser,
        sessionId: expiringSession,
      }),
    ).toBe(false);

    // Purga acotada: insertar registro vencido hace >10 min y verificar que una nueva emisión lo purga
    const staleHash = randomBytes(32).toString("hex");
    await migratorSql!`
      INSERT INTO private.recovery_authorizations (
        token_hash, user_id, session_id, expires_at, consumed_at, created_at
      )
      VALUES (
        ${staleHash},
        ${randomUUID()}::uuid,
        ${randomUUID()}::uuid,
        now() - interval '15 minutes',
        now() - interval '16 minutes',
        now() - interval '25 minutes'
      )
    `;

    const freshUser = randomUUID();
    const freshSession = randomUUID();
    await issueRecoveryAuthorization(runtimeDb, {
      tokenHash: makeTokenHash(freshUser, freshSession),
      userId: freshUser,
      sessionId: freshSession,
      ttlSeconds: 600,
    });

    const remainingStale = await migratorSql!`
      SELECT token_hash
      FROM private.recovery_authorizations
      WHERE token_hash = ${staleHash}
    `;
    expect(remainingStale).toHaveLength(0);
  });
});
