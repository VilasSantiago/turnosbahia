import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  RuntimeEnvIsolationError,
  validateRuntimeOnStartup,
} from "@/instrumentation";
import { toSafeErrorMetadata } from "@/lib/logger";
import { TEST_UNIT_ENV } from "../setup/unit-env";

describe("instrumentation fail-fast al arrancar servidor (HIGH-02)", () => {
  it("impide iniciar producción con créditos locales aunque no se configuren pagos", () => {
    expect(() => validateRuntimeOnStartup({...TEST_UNIT_ENV,NODE_ENV:"production",LOCAL_CREDIT_SANDBOX:"1"}))
      .toThrow(/LOCAL_CREDIT_SANDBOX/);
  });
  it("falla inmediatamente en runtime nodejs si falta configuración crítica", () => {
    const brokenEnv: Record<string, string | undefined> = {
      ...TEST_UNIT_ENV,
      NEXT_RUNTIME: "nodejs",
    };
    delete brokenEnv.ENCRYPTION_KEY;

    expect(() => validateRuntimeOnStartup(brokenEnv)).toThrow(
      /Configuración runtime inválida/,
    );
  });

  it("valida exitosamente en runtime nodejs sin requerir DATABASE_MIGRATION_URL", () => {
    const validEnv: Record<string, string | undefined> = {
      ...TEST_UNIT_ENV,
      NEXT_RUNTIME: "nodejs",
    };
    delete validEnv.DATABASE_MIGRATION_URL;

    expect(validateRuntimeOnStartup(validEnv)).toEqual({ validated: true });
  });

  it("omite validación durante phase-production-build para permitir compilar sin credenciales productivas", () => {
    const buildEnv: Record<string, string | undefined> = {
      NODE_ENV: "production",
      NEXT_RUNTIME: "nodejs",
      NEXT_PHASE: "phase-production-build",
    };

    expect(validateRuntimeOnStartup(buildEnv)).toEqual({
      validated: false,
      reason: "build-phase",
    });
  });

  it("falla inmediatamente en standalone Node.js aunque NEXT_RUNTIME no esté definido (fail-secure)", () => {
    const brokenEnv: Record<string, string | undefined> = {
      ...TEST_UNIT_ENV,
    };
    delete brokenEnv.NEXT_RUNTIME;
    delete brokenEnv.ENCRYPTION_KEY;

    expect(() => validateRuntimeOnStartup(brokenEnv)).toThrow(
      /Configuración runtime inválida/,
    );
  });

  it("no ejecuta validación Node.js en Edge Runtime", () => {
    expect(
      validateRuntimeOnStartup({ NEXT_RUNTIME: "edge" }),
    ).toEqual({
      validated: false,
      reason: "edge-runtime",
    });
  });

  it("rechaza el arranque del runtime web si DATABASE_MIGRATION_URL está presente (MEDIUM-04)", () => {
    const leakedSecret = "SuperSecretMigratorPass987";
    const pollutedEnv: Record<string, string | undefined> = {
      ...TEST_UNIT_ENV,
      DATABASE_MIGRATION_URL: `postgresql://turnosbahia_migrator:${leakedSecret}@127.0.0.1:54322/postgres`,
    };

    let caught: unknown;
    try {
      validateRuntimeOnStartup(pollutedEnv);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    const meta = toSafeErrorMetadata(caught);
    expect(meta.forbiddenFields).toContain("DATABASE_MIGRATION_URL");
    expect(JSON.stringify(meta)).not.toContain(leakedSecret);
    expect((caught as Error).message).not.toContain(leakedSecret);
  });

  it("el lanzador aislado de Playwright excluye DATABASE_MIGRATION_URL y variables no permitidas del proceso padre (MEDIUM-04)", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          'import { buildIsolatedStandaloneEnv } from "./tests/e2e/start-standalone-isolated.mjs";',
          "const clean = buildIsolatedStandaloneEnv(process.env);",
          "process.stdout.write(JSON.stringify(clean));",
        ].join(" "),
      ],
      {
        cwd: process.cwd(),
        env: {
          ...TEST_UNIT_ENV,
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          PORT: "3100",
          HOSTNAME: "127.0.0.1",
          DATABASE_MIGRATION_URL:
            "postgresql://turnosbahia_migrator:ParentLeakPwd@127.0.0.1:54322/postgres",
          SUPABASE_ADMIN_DB_URL:
            "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
          UNRELATED_PARENT_SECRET: "must-not-be-inherited",
        },
        encoding: "utf8",
      },
    );

    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as Record<string, string>;
    expect(parsed.DATABASE_URL).toBe(TEST_UNIT_ENV.DATABASE_URL);
    expect(parsed.PORT).toBe("3100");
    expect("DATABASE_MIGRATION_URL" in parsed).toBe(false);
    expect("SUPABASE_ADMIN_DB_URL" in parsed).toBe(false);
    expect("UNRELATED_PARENT_SECRET" in parsed).toBe(false);
  });

  it("el lanzador aislado de Playwright excluye SUPABASE_SERVICE_ROLE_KEY mientras no exista necesidad aprobada (MEDIUM-06)", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          'import { STANDALONE_RUNTIME_ENV_ALLOWLIST, buildIsolatedStandaloneEnv } from "./tests/e2e/start-standalone-isolated.mjs";',
          "const clean = buildIsolatedStandaloneEnv(process.env);",
          "process.stdout.write(JSON.stringify({ allowlist: STANDALONE_RUNTIME_ENV_ALLOWLIST, clean }));",
        ].join(" "),
      ],
      {
        cwd: process.cwd(),
        env: {
          ...TEST_UNIT_ENV,
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          PORT: "3100",
          HOSTNAME: "127.0.0.1",
          SUPABASE_SERVICE_ROLE_KEY: "service-role-key-must-not-be-inherited",
        },
        encoding: "utf8",
      },
    );

    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      allowlist: string[];
      clean: Record<string, string>;
    };
    expect(parsed.allowlist).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect("SUPABASE_SERVICE_ROLE_KEY" in parsed.clean).toBe(false);
  });

  it("rechaza iniciar el servidor web si recibe SUPABASE_SERVICE_ROLE_KEY o SUPABASE_SECRET_KEY (MEDIUM-04)", () => {
    expect(() =>
      validateRuntimeOnStartup({
        ...TEST_UNIT_ENV,
        SUPABASE_SERVICE_ROLE_KEY: "service-role-key-forbidden",
      }),
    ).toThrow(RuntimeEnvIsolationError);

    expect(() =>
      validateRuntimeOnStartup({
        ...TEST_UNIT_ENV,
        SUPABASE_SECRET_KEY: "sb_secret_forbidden",
      }),
    ).toThrow(RuntimeEnvIsolationError);
  });
});
