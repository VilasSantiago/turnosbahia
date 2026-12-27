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
  )
  .refine((value) => {
    try {
      const url = new URL(value);
      // El pooler puede agregar el identificador del proyecto al usuario.
      const user = decodeURIComponent(url.username);
      return !!url.hostname && /^turnosbahia_app(?:\.[a-z0-9-]+)?$/.test(user) &&
        !Array.from(url.searchParams.keys()).some(key => /^(?:user|username|role|options)$/i.test(key));
    } catch {
      return false;
    }
  }, "DATABASE_URL requiere el rol web turnosbahia_app sin sustituciones de rol")
  .refine(value => {
    try {
      const {hostname,searchParams} = new URL(value);
      if (isLoopbackHostname(hostname)) return true;
      const modes = searchParams.getAll("sslmode");
      return modes.length === 1 && ["require","verify-ca","verify-full"].includes(modes[0]!) &&
        ![...searchParams.keys()].some(key => /^ssl$/i.test(key));
    } catch {
      return false;
    }
  }, "DATABASE_URL remota requiere un único sslmode seguro");

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Detecta claves privilegiadas de Supabase (`sb_secret_*` o JWT cuyo claim `role`
 * no sea `anon`, como `service_role` o `supabase_admin`) para bloquear su uso en
 * variables públicas (MEDIUM-04).
 */
export function isPrivilegedSupabaseKey(key: string): boolean {
  const trimmed = key.trim();
  if (/^sb_secret_/i.test(trimmed)) {
    return true;
  }

  const parts = trimmed.split(".");
  if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
    try {
      const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
      const payload = JSON.parse(payloadJson) as Record<string, unknown>;
      if (typeof payload.role === "string") {
        const normalizedRole = payload.role.trim().toLowerCase();
        if (
          normalizedRole === "service_role" ||
          normalizedRole === "supabase_admin" ||
          normalizedRole === "postgres" ||
          normalizedRole !== "anon"
        ) {
          return true;
        }
      }
    } catch {
      // No es un JWT JSON válido; continuar con otras validaciones.
    }
  }

  return false;
}

function createSafeHttpUrlSchema(fieldName: string) {
  return z
    .url(`${fieldName} debe ser una URL válida`)
    .superRefine((value, ctx) => {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        ctx.addIssue({
          code: "custom",
          message: `${fieldName} debe ser una URL válida`,
        });
        return;
      }

      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        ctx.addIssue({
          code: "custom",
          message: `${fieldName} debe usar protocolo http:// o https://`,
        });
        return;
      }

      if (parsed.username !== "" || parsed.password !== "") {
        ctx.addIssue({
          code: "custom",
          message: `${fieldName} no puede contener credenciales embebidas`,
        });
        return;
      }

      if (
        !isLoopbackHostname(parsed.hostname) &&
        parsed.protocol !== "https:"
      ) {
        ctx.addIssue({
          code: "custom",
          message: `${fieldName} exige HTTPS en entornos no locales`,
        });
      }
    });
}

export type TrustedProxyMode = "none" | "vercel" | "reverse_proxy";
export type EmailTransportMode = "disabled" | "resend";

const DEFAULT_RESEND_API_BASE_URL = "https://api.resend.com";

const runtimeEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  APP_URL: createSafeHttpUrlSchema("APP_URL"),
  DATABASE_URL: postgresUrlSchema,
  DATABASE_CA_BASE64: z.base64().max(16384).transform(value => Buffer.from(value, "base64").toString("utf8").trim())
    .refine(pem => /^-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem),
      "DATABASE_CA_BASE64 requiere un certificado raíz PEM en base64").optional(),
  NEXT_PUBLIC_SUPABASE_URL: createSafeHttpUrlSchema("NEXT_PUBLIC_SUPABASE_URL"),
  SUPABASE_PUBLIC_KEY: z
    .string()
    .trim()
    .min(
      16,
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (o NEXT_PUBLIC_SUPABASE_ANON_KEY) es obligatoria",
    )
    .refine(
      (value) => !isPrivilegedSupabaseKey(value),
      "No se permite configurar una clave privilegiada de Supabase en variables públicas",
    ),
  TRUSTED_PROXY_MODE: z.enum(["none", "vercel", "reverse_proxy"]),
  TRUSTED_PROXY_HOPS: z.coerce
    .number()
    .int("TRUSTED_PROXY_HOPS debe ser un entero")
    .min(1, "TRUSTED_PROXY_HOPS debe ser >= 1")
    .max(5, "TRUSTED_PROXY_HOPS debe ser <= 5"),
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
  EMAIL_TRANSPORT_MODE: z.enum(["disabled", "resend"]),
  RESEND_API_KEY: z.string().trim().optional(),
  RESEND_FROM_EMAIL: z
    .email("RESEND_FROM_EMAIL debe ser un correo electrónico válido")
    .optional(),
  RESEND_API_BASE_URL: createSafeHttpUrlSchema("RESEND_API_BASE_URL"),
  ADMIN_NOTIFICATION_EMAIL: z
    .email("ADMIN_NOTIFICATION_EMAIL debe ser un correo electrónico válido")
    .optional(),
}).superRefine((data, ctx) => {
  const seen = new Set<string>();
  for (const field of ["ENCRYPTION_KEY", "DNI_PEPPER", "OTP_PEPPER", "CREDIT_PEPPER",
    "PORTAL_SESSION_SECRET", "CRON_SECRET"] as const) {
    const value = data[field].trim();
    if (value.length < 32 || seen.has(value)) {
      ctx.addIssue({code:"custom",path:[field],message:"Se requiere una clave independiente de al menos 32 caracteres."});
    }
    seen.add(value);
  }

  // MEDIUM-01: impedir despliegue público con TRUSTED_PROXY_MODE=none (evita bucket compartido)
  let appIsLoopback = false;
  try {
    const appHost = new URL(data.APP_URL).hostname;
    appIsLoopback = isLoopbackHostname(appHost);
    if (!appIsLoopback && data.TRUSTED_PROXY_MODE === "none") {
      ctx.addIssue({
        path: ["TRUSTED_PROXY_MODE"],
        code: "custom",
        message:
          "En despliegues públicos (APP_URL no local) debés configurar TRUSTED_PROXY_MODE=vercel o reverse_proxy para obtener una IP cliente confiable",
      });
    }
  } catch {
    // APP_URL ya fue validado por createSafeHttpUrlSchema
  }

  // Fase 2.4 (fail-secure): modo resend exige API key válida y remitente explícito
  if (data.EMAIL_TRANSPORT_MODE === "resend") {
    if (!data.RESEND_API_KEY || !/^re_[A-Za-z0-9_]{12,}$/.test(data.RESEND_API_KEY)) {
      ctx.addIssue({
        path: ["RESEND_API_KEY"],
        code: "custom",
        message:
          "EMAIL_TRANSPORT_MODE=resend exige RESEND_API_KEY con formato válido (re_...)",
      });
    }
    if (!data.RESEND_FROM_EMAIL) {
      ctx.addIssue({
        path: ["RESEND_FROM_EMAIL"],
        code: "custom",
        message:
          "EMAIL_TRANSPORT_MODE=resend exige RESEND_FROM_EMAIL configurado",
      });
    }
  }

  // Evitar exfiltración de RESEND_API_KEY a endpoints arbitrarios fuera de pruebas locales
  try {
    const resendUrl = new URL(data.RESEND_API_BASE_URL);
    const isOfficialResend = resendUrl.origin === DEFAULT_RESEND_API_BASE_URL;
    const isLocalOverride =
      data.NODE_ENV !== "production" &&
      appIsLoopback &&
      isLoopbackHostname(resendUrl.hostname);

    if (!isOfficialResend && !isLocalOverride) {
      ctx.addIssue({
        path: ["RESEND_API_BASE_URL"],
        code: "custom",
        message:
          "RESEND_API_BASE_URL debe ser https://api.resend.com (solo se permite loopback en desarrollo/pruebas locales)",
      });
    }
  } catch {
    // RESEND_API_BASE_URL ya fue validado por createSafeHttpUrlSchema
  }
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
 * Acepta preferentemente NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (`sb_publishable_*`)
 * con compatibilidad controlada con NEXT_PUBLIC_SUPABASE_ANON_KEY, rechazando
 * cualquier clave privilegiada (`sb_secret_*`, JWT `service_role`) y exigiendo
 * HTTPS en hosts no locales (MEDIUM-04).
 */
export function parseRuntimeEnv(
  rawEnv: Record<string, string | undefined>,
): RuntimeEnv {
  if (rawEnv.LOCAL_BILLING_SANDBOX==="1" && (rawEnv.NODE_ENV==="production" || rawEnv.VERCEL || rawEnv.PILOT_PASSWORD)) {
    throw new RuntimeEnvValidationError(["LOCAL_BILLING_SANDBOX"],"Las suscripciones de prueba solo se permiten en local.");
  }
  const publishableRaw = rawEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  const anonRaw = rawEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  // Validar ambas variables públicas si están presentes para no dejar claves privilegiadas latentes
  if (publishableRaw && isPrivilegedSupabaseKey(publishableRaw)) {
    throw new RuntimeEnvValidationError(
      ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"],
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: No se permite configurar una clave privilegiada en variables públicas",
    );
  }
  if (anonRaw && isPrivilegedSupabaseKey(anonRaw)) {
    throw new RuntimeEnvValidationError(
      ["NEXT_PUBLIC_SUPABASE_ANON_KEY"],
      "NEXT_PUBLIC_SUPABASE_ANON_KEY: No se permite configurar una clave privilegiada en variables públicas",
    );
  }

  const supabasePublicKey = publishableRaw || anonRaw;
  const inferredProxyMode =
    rawEnv.TRUSTED_PROXY_MODE?.trim() ||
    (rawEnv.VERCEL === "1" ? "vercel" : "none");
  const proxyHops = rawEnv.TRUSTED_PROXY_HOPS?.trim() || "1";
  const emailTransportMode = rawEnv.EMAIL_TRANSPORT_MODE?.trim() || "disabled";
  const resendApiKey = rawEnv.RESEND_API_KEY?.trim() || undefined;
  const resendFromEmail = rawEnv.RESEND_FROM_EMAIL?.trim() || undefined;
  const resendApiBaseUrl =
    rawEnv.RESEND_API_BASE_URL?.trim() || DEFAULT_RESEND_API_BASE_URL;
  const adminNotificationEmail =
    rawEnv.ADMIN_NOTIFICATION_EMAIL?.trim().toLowerCase() || undefined;

  const result = runtimeEnvSchema.safeParse({
    NODE_ENV: rawEnv.NODE_ENV,
    APP_URL: rawEnv.APP_URL,
    DATABASE_URL: rawEnv.DATABASE_URL,
    DATABASE_CA_BASE64: rawEnv.DATABASE_CA_BASE64?.trim() || undefined,
    NEXT_PUBLIC_SUPABASE_URL: rawEnv.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_PUBLIC_KEY: supabasePublicKey,
    TRUSTED_PROXY_MODE: inferredProxyMode,
    TRUSTED_PROXY_HOPS: proxyHops,
    ENCRYPTION_KEY: rawEnv.ENCRYPTION_KEY,
    ENCRYPTION_KEY_VERSION: rawEnv.ENCRYPTION_KEY_VERSION,
    DNI_PEPPER: rawEnv.DNI_PEPPER,
    OTP_PEPPER: rawEnv.OTP_PEPPER,
    CREDIT_PEPPER: rawEnv.CREDIT_PEPPER,
    PORTAL_SESSION_SECRET: rawEnv.PORTAL_SESSION_SECRET,
    CRON_SECRET: rawEnv.CRON_SECRET,
    EMAIL_TRANSPORT_MODE: emailTransportMode,
    RESEND_API_KEY: resendApiKey,
    RESEND_FROM_EMAIL: resendFromEmail,
    RESEND_API_BASE_URL: resendApiBaseUrl,
    ADMIN_NOTIFICATION_EMAIL: adminNotificationEmail,
  });

  if (!result.success) {
    const invalidFields = Array.from(
      new Set(
        result.error.issues.map((issue) => {
          const field = issue.path.join(".") || "env";
          return field === "SUPABASE_PUBLIC_KEY"
            ? "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"
            : field;
        }),
      ),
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
