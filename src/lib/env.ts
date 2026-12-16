import "server-only";
import { z } from "zod";

const postgresUrlSchema = z
  .string()
  .trim()
  .min(1, "La URL de PostgreSQL es obligatoria")
  .refine(
    (value) =>
      value.startsWith("postgres://") || value.startsWith("postgresql://"),
    "La URL debe utilizar el esquema postgres:// o postgresql://",
  );

const runtimeEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  APP_URL: z.url("APP_URL debe ser una URL válida"),
  DATABASE_URL: postgresUrlSchema,
  ENCRYPTION_KEY: z
    .string()
    .regex(
      /^[0-9a-fA-F]{64}$/,
      "ENCRYPTION_KEY debe contener exactamente 64 caracteres hexadecimales (32 bytes)",
    ),
  ENCRYPTION_KEY_VERSION: z.coerce
    .number()
    .int("ENCRYPTION_KEY_VERSION debe ser un entero")
    .min(1, "ENCRYPTION_KEY_VERSION debe ser >= 1"),
  DNI_PEPPER: z
    .string()
    .min(32, "DNI_PEPPER debe tener al menos 32 caracteres"),
  OTP_PEPPER: z
    .string()
    .min(32, "OTP_PEPPER debe tener al menos 32 caracteres"),
  CREDIT_PEPPER: z
    .string()
    .min(32, "CREDIT_PEPPER debe tener al menos 32 caracteres"),
  PORTAL_SESSION_SECRET: z
    .string()
    .min(32, "PORTAL_SESSION_SECRET debe tener al menos 32 caracteres"),
  CRON_SECRET: z
    .string()
    .min(32, "CRON_SECRET debe tener al menos 32 caracteres"),
});

export type RuntimeEnv = z.infer<typeof runtimeEnvSchema>;

export class RuntimeEnvValidationError extends Error {
  readonly invalidFields: readonly string[];

  constructor(invalidFields: readonly string[], details: string) {
    super(`Configuración runtime inválida (fail-fast): ${details}`);
    this.name = "RuntimeEnvValidationError";
    this.invalidFields = invalidFields;
  }
}

/**
 * Valida las variables de entorno del runtime web en modo fail-fast.
 * Nunca requiere ni expone DATABASE_MIGRATION_URL (separación H-02).
 */
export function parseRuntimeEnv(
  rawEnv: Record<string, string | undefined>,
): RuntimeEnv {
  const result = runtimeEnvSchema.safeParse({
    NODE_ENV: rawEnv.NODE_ENV,
    APP_URL: rawEnv.APP_URL,
    DATABASE_URL: rawEnv.DATABASE_URL,
    ENCRYPTION_KEY: rawEnv.ENCRYPTION_KEY,
    ENCRYPTION_KEY_VERSION: rawEnv.ENCRYPTION_KEY_VERSION,
    DNI_PEPPER: rawEnv.DNI_PEPPER,
    OTP_PEPPER: rawEnv.OTP_PEPPER,
    CREDIT_PEPPER: rawEnv.CREDIT_PEPPER,
    PORTAL_SESSION_SECRET: rawEnv.PORTAL_SESSION_SECRET,
    CRON_SECRET: rawEnv.CRON_SECRET,
  });

  if (!result.success) {
    const invalidFields = Array.from(
      new Set(result.error.issues.map((issue) => issue.path.join(".") || "env")),
    );
    const fields = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new RuntimeEnvValidationError(invalidFields, fields);
  }

  return result.data;
}

let cachedRuntimeEnv: RuntimeEnv | null = null;

export function getRuntimeEnv(): RuntimeEnv {
  if (!cachedRuntimeEnv) {
    cachedRuntimeEnv = parseRuntimeEnv(process.env);
  }
  return cachedRuntimeEnv;
}
