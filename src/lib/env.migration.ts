import { z } from "zod";

if (typeof window !== "undefined") {
  throw new Error(
    "src/lib/env.migration.ts es exclusivo de procesos CLI/migración en servidor.",
  );
}

const migrationEnvSchema = z.object({
  DATABASE_MIGRATION_URL: z
    .string()
    .trim()
    .min(1, "DATABASE_MIGRATION_URL es obligatoria")
    .refine(
      (value) =>
        value.startsWith("postgres://") || value.startsWith("postgresql://"),
      "DATABASE_MIGRATION_URL debe usar el esquema postgres:// o postgresql://",
    ),
});

export type MigrationEnv = z.infer<typeof migrationEnvSchema>;

export class MigrationEnvValidationError extends Error {
  readonly invalidFields: readonly string[];

  constructor(invalidFields: readonly string[], details: string) {
    super(`Configuración de migración inválida (fail-fast): ${details}`);
    this.name = "MigrationEnvValidationError";
    this.invalidFields = invalidFields;
  }
}

/**
 * Valida exclusivamente credenciales del rol migrador (H-02 / HIGH-01).
 * Compatible con tsx CLI sin depender de `server-only`.
 * Prohibido importar desde src/app/ o src/components/ (reforzado por ESLint).
 */
export function parseMigrationEnv(
  rawEnv: Record<string, string | undefined>,
): MigrationEnv {
  const result = migrationEnvSchema.safeParse({
    DATABASE_MIGRATION_URL: rawEnv.DATABASE_MIGRATION_URL,
  });

  if (!result.success) {
    const invalidFields = Array.from(
      new Set(result.error.issues.map((issue) => issue.path.join(".") || "env")),
    );
    const fields = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new MigrationEnvValidationError(invalidFields, fields);
  }

  return result.data;
}

export function getMigrationEnv(): MigrationEnv {
  return parseMigrationEnv(process.env);
}
