import { parseRuntimeEnv } from "@/lib/env";

const FORBIDDEN_WEB_RUNTIME_ENV_KEYS = [
  "DATABASE_MIGRATION_URL",
  "SUPABASE_ADMIN_DB_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_JWT_SECRET",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "POSTGRES_URL_NON_POOLING",
  "POSTGRES_PASSWORD",
] as const;

export class RuntimeEnvIsolationError extends Error {
  readonly forbiddenFields: readonly string[];

  constructor(forbiddenFields: readonly string[]) {
    super(
      `Aislamiento runtime violado (fail-fast): variables prohibidas en el servidor web (${forbiddenFields.join(", ")})`,
    );
    this.name = "RuntimeEnvIsolationError";
    this.forbiddenFields = forbiddenFields;
  }
}

export type StartupValidationResult =
  | { validated: true }
  | { validated: false; reason: "build-phase" | "edge-runtime" };

/**
 * Ejecuta validación fail-fast de variables críticas al iniciar el servidor Node.js (HIGH-02 / MEDIUM-04).
 * Durante `next build` (`NEXT_PHASE=phase-production-build`) omite la validación para
 * permitir construir el artefacto portable sin credenciales productivas.
 * En Next.js 16 standalone (`server.js`), `NEXT_RUNTIME` no se inyecta en `process.env`
 * para el runtime Node.js (solo se marca `"edge"` en Edge Runtime), por lo que la
 * validación corre por defecto (fail-secure) salvo en `edge` o `phase-production-build`.
 * Además rechaza explícitamente credenciales del migrador o admin en el entorno web.
 */
export function validateRuntimeOnStartup(
  rawEnv: Record<string, string | undefined>,
): StartupValidationResult {
  if (rawEnv.NEXT_RUNTIME === "edge") {
    return { validated: false, reason: "edge-runtime" };
  }

  if (rawEnv.NEXT_PHASE === "phase-production-build") {
    return { validated: false, reason: "build-phase" };
  }

  const forbiddenPresent = FORBIDDEN_WEB_RUNTIME_ENV_KEYS.filter((key) => {
    const value = rawEnv[key];
    return typeof value === "string" && value.trim().length > 0;
  });
  if (forbiddenPresent.length > 0) {
    throw new RuntimeEnvIsolationError(forbiddenPresent);
  }

  if (rawEnv.NODE_ENV === "production" && rawEnv.LOCAL_CREDIT_SANDBOX === "1") {
    throw new RuntimeEnvIsolationError(["LOCAL_CREDIT_SANDBOX"]);
  }
  parseRuntimeEnv(rawEnv);
  return { validated: true };
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "edge") {
    return;
  }

  try {
    const startup=validateRuntimeOnStartup(process.env);
    if(startup.validated && process.env.LOCAL_MP_SANDBOX==="1"){
      const {paymentConfig}=await import("@/modules/payments/config");
      if(!paymentConfig())throw new Error("Entorno local de pagos no permitido");
    }
  } catch (error) {
    const { logger, toSafeErrorMetadata } = await import("@/lib/logger");
    logger.error("startup.runtime_env_invalid", toSafeErrorMetadata(error));
    // Next.js 16 standalone captura errores de `prepare()` / `register()` sin abortar
    // el proceso HTTP (`next-server.js` usa `.catch(console.error)`). Para garantizar
    // arranque fail-fast real en Node.js, abortamos el proceso con código de salida 1.
    if (process.env.VITEST !== "true" && typeof process.exit === "function") {
      process.exit(1);
    }
    throw error;
  }
}
