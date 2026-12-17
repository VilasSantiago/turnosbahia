import { z } from "zod";

const CONTROL_CHARS_REPLACE_REGEX = /[\u0000-\u001F\u007F]/g;
const HAS_CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;
const MULTI_SPACE_REGEX = /\s+/g;
const PHONE_REGEX = /^[+0-9()\s-]{6,30}$/;
const DANGEROUS_ENCODED_REDIRECT_REGEX = /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c|2f%2f|2e%2e)/i;

export const ALLOWED_POST_AUTH_REDIRECT_PREFIXES = [
  "/cuenta",
  "/admin",
] as const;
export const ALLOWED_ADMIN_REDIRECT_PREFIXES = ["/admin"] as const;
export const ALLOWED_AUTH_FLOW_REDIRECT_PREFIXES = [
  "/cuenta",
  "/admin",
  "/login",
  "/recuperar",
  "/recuperar/nueva-clave",
  "/mfa/enrolar",
  "/mfa/verificar",
] as const;

export function normalizeDisplayText(raw: string): string {
  return raw
    .replace(CONTROL_CHARS_REPLACE_REGEX, " ")
    .replace(MULTI_SPACE_REGEX, " ")
    .trim();
}

export const fullNameSchema = z
  .string()
  .transform(normalizeDisplayText)
  .pipe(
    z
      .string()
      .min(2, "Ingresá tu nombre y apellido (mínimo 2 caracteres).")
      .max(100, "El nombre no puede superar los 100 caracteres."),
  );

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Ingresá un correo electrónico válido.")
  .max(254, "El correo electrónico es demasiado largo.");

export const strongPasswordSchema = z
  .string()
  .min(10, "La contraseña debe tener al menos 10 caracteres.")
  .max(128, "La contraseña no puede superar los 128 caracteres.")
  .refine(
    (value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value),
    "La contraseña debe incluir al menos una letra y un número.",
  );

export const phoneSchema = z
  .string()
  .optional()
  .nullable()
  .transform((value) => {
    if (value === undefined || value === null) {
      return null;
    }
    const clean = normalizeDisplayText(value);
    return clean.length === 0 ? null : clean;
  })
  .refine(
    (value) => value === null || PHONE_REGEX.test(value),
    "Ingresá un teléfono válido (entre 6 y 30 caracteres numéricos o +()-).",
  );

export const registerSchema = z
  .object({
    fullName: fullNameSchema,
    email: emailSchema,
    password: strongPasswordSchema,
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "Las contraseñas no coinciden.",
  });

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Ingresá tu contraseña.").max(128),
  next: z.string().optional(),
});

export const requestPasswordResetSchema = z.object({
  email: emailSchema,
});

export const completePasswordRecoverySchema = z
  .object({
    password: strongPasswordSchema,
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "Las contraseñas no coinciden.",
  });

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Ingresá tu contraseña actual para confirmar el cambio.")
      .max(128),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    path: ["confirmPassword"],
    message: "Las nuevas contraseñas no coinciden.",
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    path: ["newPassword"],
    message: "La nueva contraseña debe ser diferente a la actual.",
  });

export const updateProfileSchema = z.object({
  fullName: fullNameSchema,
  phone: phoneSchema,
});

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Ingresá el código de 6 dígitos de tu aplicación autenticadora.");

export const mfaFriendlyNameSchema = z
  .string()
  .optional()
  .transform((value) => {
    if (!value) return undefined;
    const clean = normalizeDisplayText(value);
    return clean.length === 0 ? undefined : clean;
  })
  .refine(
    (value) => value === undefined || (value.length >= 2 && value.length <= 40),
    "El nombre del dispositivo debe tener entre 2 y 40 caracteres.",
  );

export const startMfaEnrollmentSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Ingresá tu contraseña actual para confirmar tu identidad.")
      .max(128),
    friendlyName: mfaFriendlyNameSchema,
    discardPendingFactorId: z
      .uuid("El identificador del enrolamiento pendiente es inválido.")
      .optional(),
    discardPendingOperationId: z
      .uuid("El identificador de la operación pendiente es inválido.")
      .optional(),
  })
  .refine(
    (data) =>
      Boolean(data.discardPendingFactorId) ===
      Boolean(data.discardPendingOperationId),
    {
      path: ["discardPendingFactorId"],
      message:
        "Para descartar un enrolamiento pendiente debés enviar conjuntamente la operación y el factor exactos.",
    },
  );

export const verifyMfaCodeSchema = z.object({
  factorId: z.uuid("Factor de autenticación inválido."),
  code: totpCodeSchema,
  next: z.string().optional(),
});

export const verifyMfaEnrollmentSchema = z.object({
  operationId: z.uuid("Operación de enrolamiento MFA inválida."),
  factorId: z.uuid("Factor de autenticación inválido."),
  code: totpCodeSchema,
  next: z.string().optional(),
});

export const reconcileMfaOperationSchema = z.object({
  operationId: z.uuid("Operación MFA inválida para reconciliar."),
});

/**
 * Extrae y re-valida `full_name` desde `user_metadata` de Supabase Auth (MEDIUM-03).
 * Nunca lee ni confía en roles o permisos almacenados en metadata editable.
 */
export function extractSafeFullNameFromMetadata(
  metadata: unknown,
  fallback = "Usuario",
): string {
  if (!metadata || typeof metadata !== "object") {
    return fallback;
  }
  const raw = (metadata as Record<string, unknown>).full_name;
  if (typeof raw !== "string") {
    return fallback;
  }
  const parsed = fullNameSchema.safeParse(raw);
  return parsed.success ? parsed.data : fallback;
}

function matchesAllowedRedirectPrefix(
  pathname: string,
  allowedPrefixes: readonly string[],
): boolean {
  return allowedPrefixes.some((rawPrefix) => {
    const prefix = rawPrefix.endsWith("/") && rawPrefix !== "/"
      ? rawPrefix.slice(0, -1)
      : rawPrefix;
    if (prefix === "/") {
      return pathname === "/";
    }
    return pathname === prefix || pathname.startsWith(`${prefix}/`);
  });
}

function resolveAuthorizedOrigin(appUrl?: string): string {
  if (!appUrl) {
    return "http://internal.local";
  }
  try {
    const parsed = new URL(appUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "http://internal.local";
    }
    return parsed.origin;
  } catch {
    return "http://internal.local";
  }
}

export interface SanitizeRedirectOptions {
  allowedPrefixes?: readonly string[];
  appUrl?: string;
}

/**
 * Restringe redirecciones post-autenticación a rutas internas normalizadas y
 * explícitamente permitidas para impedir Open Redirect, traversal, doble barra
 * post-normalización y bucles hacia `/api/` o `/login` (HIGH-03).
 */
export function sanitizeRedirectPath(
  candidate: string | null | undefined,
  fallback = "/cuenta",
  options?: SanitizeRedirectOptions,
): string {
  const allowedPrefixes =
    options?.allowedPrefixes ?? ALLOWED_POST_AUTH_REDIRECT_PREFIXES;
  const safeFallback = matchesAllowedRedirectPrefix(fallback, allowedPrefixes)
    ? fallback
    : (allowedPrefixes[0] ?? "/cuenta");

  if (!candidate || typeof candidate !== "string") {
    return safeFallback;
  }

  const trimmed = candidate.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 2048 ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    HAS_CONTROL_CHARS_REGEX.test(trimmed) ||
    DANGEROUS_ENCODED_REDIRECT_REGEX.test(trimmed)
  ) {
    return safeFallback;
  }

  const expectedOrigin = resolveAuthorizedOrigin(options?.appUrl);

  try {
    const parsed = new URL(trimmed, expectedOrigin);
    if (
      parsed.origin !== expectedOrigin ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return safeFallback;
    }

    const normalizedPathname = parsed.pathname;
    if (
      !normalizedPathname.startsWith("/") ||
      normalizedPathname.startsWith("//") ||
      normalizedPathname.includes("\\") ||
      normalizedPathname.includes("..") ||
      normalizedPathname.toLowerCase() === "/api" ||
      normalizedPathname.toLowerCase().startsWith("/api/") ||
      !matchesAllowedRedirectPrefix(normalizedPathname, allowedPrefixes)
    ) {
      return safeFallback;
    }

    const finalPath = `${normalizedPathname}${parsed.search}`;
    if (
      HAS_CONTROL_CHARS_REGEX.test(finalPath) ||
      finalPath.startsWith("//")
    ) {
      return safeFallback;
    }

    // Re-verificación final sobre la URL normalizada resuelta contra el origen autorizado
    const rechecked = new URL(finalPath, expectedOrigin);
    if (
      rechecked.origin !== expectedOrigin ||
      rechecked.pathname !== normalizedPathname ||
      rechecked.pathname.startsWith("//")
    ) {
      return safeFallback;
    }

    return finalPath;
  } catch {
    return safeFallback;
  }
}

/**
 * Construye una URL de redirección absoluta verificando estrictamente origen autorizado
 * y ruta permitida sobre la representación final normalizada (HIGH-03).
 */
export function buildAuthorizedRedirectUrl(
  targetPath: string,
  appUrl: string,
  options?: {
    allowedPrefixes?: readonly string[];
    fallback?: string;
  },
): URL {
  const baseOrigin = new URL(appUrl).origin;
  const allowedPrefixes =
    options?.allowedPrefixes ?? ALLOWED_AUTH_FLOW_REDIRECT_PREFIXES;
  const fallback = options?.fallback ?? "/cuenta";
  const safePath = sanitizeRedirectPath(targetPath, fallback, {
    allowedPrefixes,
    appUrl: baseOrigin,
  });
  const finalUrl = new URL(safePath, baseOrigin);
  if (finalUrl.origin !== baseOrigin || finalUrl.pathname.startsWith("//")) {
    return new URL(fallback, baseOrigin);
  }
  return finalUrl;
}

/**
 * Verifica protección CSRF básica por Origin/Referer exacto contra `APP_URL`
 * en Route Handlers mutantes (`POST /api/auth/logout`).
 */
export function validateCsrfOrigin(
  headers: Pick<Headers, "get">,
  appUrl: string,
): boolean {
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(appUrl).origin;
  } catch {
    return false;
  }

  const origin = headers.get("origin");
  if (origin) {
    return origin === expectedOrigin;
  }

  const referer = headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  return false;
}
