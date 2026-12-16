import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildMigratorErrorMetadata } from "@/db/migrator";

describe("migrador CLI compatible con tsx fuera de Next.js (HIGH-01, HIGH-03)", () => {
  it("importa src/lib/env.migration.ts y src/db/migrator.ts vía tsx sin error de server-only", () => {
    const tsxBin = path.resolve(process.cwd(), "node_modules/.bin/tsx");
    const out = execFileSync(
      tsxBin,
      [
        "-e",
        [
          'import { parseMigrationEnv } from "./src/lib/env.migration";',
          'import { createMigratorClient } from "./src/db/migrator";',
          'const env = parseMigrationEnv({ DATABASE_MIGRATION_URL: "postgresql://migrator@127.0.0.1:54322/postgres" });',
          'if (!env.DATABASE_MIGRATION_URL || typeof createMigratorClient !== "function") process.exit(1);',
          'console.log("MIGRATOR_CLI_OK");',
        ].join(" "),
      ],
      {
        cwd: process.cwd(),
        env: {
          NODE_ENV: "test",
          PATH: `/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}`,
        },
        encoding: "utf8",
      },
    );

    expect(out.trim()).toBe("MIGRATOR_CLI_OK");
  });

  it("buildMigratorErrorMetadata emite metadatos controlados y no expone credenciales, JSON ni Error.cause crudo", () => {
    const cause = Object.assign(
      new Error(
        'connection failed for postgresql://turnosbahia_migrator:MigSecret987@127.0.0.1:54322/postgres {"password":"raw-mig-password"}',
      ),
      { code: "ECONNREFUSED" },
    );
    const err = new Error(
      'Migration error {"DATABASE_MIGRATION_URL":"postgresql://u:TopSecret@host/db"}',
      { cause },
    );

    const meta = buildMigratorErrorMetadata(err);
    const serialized = JSON.stringify(meta);

    expect(meta.errorName).toBe("Error");
    expect(meta.causeErrorCode).toBe("ECONNREFUSED");
    expect(serialized).not.toContain("MigSecret987");
    expect(serialized).not.toContain("raw-mig-password");
    expect(serialized).not.toContain("TopSecret");
    expect(serialized).not.toContain("postgresql://");
  });

  it("src/db/migrate.ts falla con evento estructurado seguro sin filtrar contraseña ni URI en stderr", () => {
    const tsxBin = path.resolve(process.cwd(), "node_modules/.bin/tsx");
    const secretPwd = "MigSuperSecretPassword987654321";
    const result = spawnSync(tsxBin, ["src/db/migrate.ts"], {
      cwd: process.cwd(),
      env: {
        NODE_ENV: "test",
        PATH: `/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}`,
        DATABASE_MIGRATION_URL: `postgresql://turnosbahia_migrator:${secretPwd}@127.0.0.1:1/postgres`,
      },
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    expect(combined).toContain("db.migrate_failed");
    expect(combined).not.toContain(secretPwd);
    expect(combined).not.toContain("postgresql://");
    expect(combined).not.toContain("at ");
  });

  it("src/db/migrate.ts reporta invalidFields controlado cuando falta DATABASE_MIGRATION_URL", () => {
    const tsxBin = path.resolve(process.cwd(), "node_modules/.bin/tsx");
    const result = spawnSync(tsxBin, ["src/db/migrate.ts"], {
      cwd: process.cwd(),
      env: {
        NODE_ENV: "test",
        PATH: `/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}`,
      },
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    expect(combined).toContain("db.migrate_failed");
    expect(combined).toContain("MigrationEnvValidationError");
    expect(combined).toContain("DATABASE_MIGRATION_URL");
  });
});
