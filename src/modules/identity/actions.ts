"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { consumeRateLimit, extractClientIp } from "@/lib/rate-limit";
import { recordAuditLog } from "@/modules/identity/audit.repo";
import {
  inspectTotpFactors,
  isMfaVerificationRecent,
  MAX_VERIFIED_ADMIN_TOTP_FACTORS,
} from "@/modules/identity/mfa";
import {
  reconcileCoordinatedMfaOperation,
  startCoordinatedTotpEnrollment,
  verifyCoordinatedTotpEnrollment,
  type TrackedPendingOperationSummary,
} from "@/modules/identity/mfa-coordinator";
import {
  ensureProfileForUser,
  updateOwnProfile,
} from "@/modules/identity/profiles.repo";
import { evaluateAuthorization } from "@/modules/identity/rbac";
import {
  consumeRecoveryAuthorization,
  verifyRecoveryAuthorization,
} from "@/modules/identity/recovery-authorizations.repo";
import {
  createRecoveryIntentToken,
  RECOVERY_INTENT_COOKIE_NAME,
  RECOVERY_INTENT_TTL_SECONDS,
  RECOVERY_PROOF_COOKIE_NAME,
} from "@/modules/identity/recovery-proof";
import {
  ALLOWED_ADMIN_REDIRECT_PREFIXES,
  changePasswordSchema,
  completePasswordRecoverySchema,
  extractSafeFullNameFromMetadata,
  loginSchema,
  reconcileMfaOperationSchema,
  registerSchema,
  requestPasswordResetSchema,
  sanitizeRedirectPath,
  startMfaEnrollmentSchema,
  updateProfileSchema,
  verifyMfaCodeSchema,
  verifyMfaEnrollmentSchema,
} from "@/modules/identity/schemas";
import {
  getAuthenticatedActor,
  getServerSessionUser,
  getVerifiedRecoveryContext,
  toAuthorizationActor,
} from "@/modules/identity/session";
import {
  buildHardenedCookieOptions,
  createSupabaseServerClient,
  discardUnverifiedTotpFactorViaAal1,
  verifyCurrentPasswordCredential,
} from "@/modules/identity/supabase-server";

export interface AuthActionState {
  status: "idle" | "error" | "warning" | "success";
  message?: string;
  fieldErrors?: Record<string, string>;
}

export interface MfaEnrollmentActionState {
  status: "idle" | "error" | "enrolled" | "success";
  message?: string;
  fieldErrors?: Record<string, string>;
  enrollment?: {
    operationId: string;
    factorId: string;
    qrCode: string;
    secret: string;
    friendlyName: string;
  };
  pendingOperation?: TrackedPendingOperationSummary;
}

async function safeRecordAuditLog(
  input: Parameters<typeof recordAuditLog>[1],
): Promise<void> {
  try {
    await recordAuditLog(getRuntimeDb(), input);
  } catch (err) {
    logger.warn("audit.record_failed", {
      action: input.action,
      targetType: input.targetType,
      ...toSafeErrorMetadata(err),
    });
  }
}

function toFieldErrors(
  issues: { path: PropertyKey[]; message: string }[],
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? "form");
    if (!map[key]) {
      map[key] = issue.message;
    }
  }
  return map;
}

async function checkDualRateLimit(params: {
  scope: string;
  secondaryKey: string;
  maxByIp: number;
  maxBySecondary: number;
  windowSeconds: number;
}): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const reqHeaders = await headers();
  const ip = extractClientIp(reqHeaders);
  const db = getRuntimeDb();

  const [ipCheck, keyCheck] = await Promise.all([
    consumeRateLimit(db, {
      scope: `${params.scope}:ip`,
      identifier: ip,
      maxAttempts: params.maxByIp,
      windowSeconds: params.windowSeconds,
    }),
    consumeRateLimit(db, {
      scope: `${params.scope}:key`,
      identifier: params.secondaryKey,
      maxAttempts: params.maxBySecondary,
      windowSeconds: params.windowSeconds,
    }),
  ]);

  if (!ipCheck.allowed || !keyCheck.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        ipCheck.retryAfterSeconds,
        keyCheck.retryAfterSeconds,
      ),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function getStringField(formData: FormData, key: string): string {
  const val = formData.get(key);
  return typeof val === "string" ? val : "";
}

export async function registerAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = registerSchema.safeParse({
    fullName: getStringField(formData, "fullName"),
    email: getStringField(formData, "email"),
    password: getStringField(formData, "password"),
    confirmPassword: getStringField(formData, "confirmPassword"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Revisá los campos marcados antes de continuar.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:register",
    secondaryKey: parsed.data.email,
    maxByIp: 15,
    maxBySecondary: 5,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos recientes. Volvé a intentarlo en ${rl.retryAfterSeconds} segundos.`,
    };
  }

  const env = getRuntimeEnv();
  const emailRedirectTo = new URL(
    "/api/auth/callback?flow=signup&next=/cuenta",
    env.APP_URL,
  ).toString();

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email: parsed.data.email,
      password: parsed.data.password,
      options: {
        // MEDIUM-03: full_name validado viaja en user_metadata solo para poblar profiles
        // tras la confirmación; nunca se almacena ni lee platform_role desde metadata.
        data: { full_name: parsed.data.fullName },
        emailRedirectTo,
      },
    });

    if (error) {
      logger.warn("auth.register_failed", toSafeErrorMetadata(error));
    } else if (data.user && data.session) {
      await ensureProfileForUser(getRuntimeDb(), {
        userId: data.user.id,
        fullName: parsed.data.fullName,
      });
    }
  } catch (err) {
    logger.error("auth.register_unexpected_error", toSafeErrorMetadata(err));
    return {
      status: "error",
      message: "No pudimos procesar el registro en este momento. Intentá nuevamente.",
    };
  }

  // Respuesta anti-enumeración uniforme (no revela si el correo ya estaba registrado)
  return {
    status: "success",
    message:
      "Si el correo es válido, te enviamos un enlace de confirmación. Abrilo en este mismo navegador para activar tu cuenta.",
  };
}

export async function loginAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = loginSchema.safeParse({
    email: getStringField(formData, "email"),
    password: getStringField(formData, "password"),
    next: getStringField(formData, "next") || undefined,
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Ingresá tu correo electrónico y contraseña.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:login",
    secondaryKey: parsed.data.email,
    maxByIp: 25,
    maxBySecondary: 10,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos de inicio de sesión. Esperá ${rl.retryAfterSeconds} segundos e intentá nuevamente.`,
    };
  }

  let destination: string | null = null;

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: parsed.data.email,
      password: parsed.data.password,
    });

    if (error || !data.user || !data.session) {
      logger.warn("auth.login_failed", toSafeErrorMetadata(error));
      return {
        status: "error",
        message:
          "Correo o contraseña incorrectos, o todavía falta confirmar tu correo.",
      };
    }

    // Garantizar perfil idempotente sin sobrescribir roles ni datos existentes (MEDIUM-03)
    await ensureProfileForUser(getRuntimeDb(), {
      userId: data.user.id,
      fullName: extractSafeFullNameFromMetadata(data.user.user_metadata),
    });

    const env = getRuntimeEnv();
    destination = sanitizeRedirectPath(parsed.data.next, "/cuenta", {
      appUrl: env.APP_URL,
    });
  } catch (err) {
    logger.error("auth.login_unexpected_error", toSafeErrorMetadata(err));
    return {
      status: "error",
      message: "No pudimos iniciar sesión en este momento. Intentá nuevamente.",
    };
  }

  redirect(destination);
}

export async function logoutAction(): Promise<void> {
  const env = getRuntimeEnv();
  const isHttps = env.APP_URL.startsWith("https://");
  let remoteSignOutFailed = false;

  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) {
      remoteSignOutFailed = true;
      logger.warn("auth.logout_signout_failed", toSafeErrorMetadata(error));
    }
  } catch (err) {
    remoteSignOutFailed = true;
    logger.warn("auth.logout_failed", toSafeErrorMetadata(err));
  }

  // MEDIUM-02: garantizar siempre la eliminación de cookies locales de sesión,
  // incluso si falló la revocación remota en Supabase Auth.
  const cookieStore = await cookies();
  for (const cookie of cookieStore.getAll()) {
    if (cookie.name.startsWith("sb-")) {
      cookieStore.set(
        cookie.name,
        "",
        buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
      );
    }
  }
  cookieStore.set(
    RECOVERY_PROOF_COOKIE_NAME,
    "",
    buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
  );
  cookieStore.set(
    RECOVERY_INTENT_COOKIE_NAME,
    "",
    buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
  );

  if (remoteSignOutFailed) {
    redirect("/login?error=logout_remote_incomplete");
  }

  redirect("/login?status=logged_out");
}

export async function requestPasswordResetAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = requestPasswordResetSchema.safeParse({
    email: getStringField(formData, "email"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Ingresá un correo electrónico válido.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:recovery",
    secondaryKey: parsed.data.email,
    maxByIp: 15,
    maxBySecondary: 5,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiadas solicitudes recientes. Volvé a intentarlo en ${rl.retryAfterSeconds} segundos.`,
    };
  }

  const env = getRuntimeEnv();
  const isHttps = env.APP_URL.startsWith("https://");
  const redirectTo = new URL(
    "/api/auth/callback?flow=recovery&next=/recuperar/nueva-clave",
    env.APP_URL,
  ).toString();

  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resetPasswordForEmail(
      parsed.data.email,
      { redirectTo },
    );
    if (error) {
      logger.warn("auth.recovery_request_failed", toSafeErrorMetadata(error));
    }

    // Vincular intención firmada al navegador solicitante (sin revelar existencia de cuenta)
    const intentToken = createRecoveryIntentToken({
      emailNormalized: parsed.data.email,
      secret: env.PORTAL_SESSION_SECRET,
      ttlSeconds: RECOVERY_INTENT_TTL_SECONDS,
    });
    const cookieStore = await cookies();
    cookieStore.set(
      RECOVERY_INTENT_COOKIE_NAME,
      intentToken,
      buildHardenedCookieOptions(
        { maxAge: RECOVERY_INTENT_TTL_SECONDS },
        isHttps,
      ),
    );
  } catch (err) {
    logger.error(
      "auth.recovery_request_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message: "No pudimos procesar la solicitud. Intentá nuevamente.",
    };
  }

  // Respuesta uniforme anti-enumeración
  return {
    status: "success",
    message:
      "Si el correo corresponde a una cuenta activa, te enviamos un enlace para restablecer tu contraseña. Abrilo en este mismo navegador.",
  };
}

/**
 * Completa el restablecimiento de contraseña olvidada (HIGH-01 / HIGH-02).
 * 1. Verifica identidad viva (`getUser()`), `session_id` (`getClaims()`) y cookie HMAC.
 * 2. Consume de forma ATÓMICA E IRREVERSIBLE la autorización en PostgreSQL
 *    (`private.consume_recovery_authorization`) ANTES de llamar a `updateUser()`,
 *    cerrando la transacción SQL antes de cualquier llamada HTTP externa.
 * 3. Ante fallo/timeout/resultado incierto tras el consumo, nunca reactiva la
 *    autorización ni afirma que la contraseña cambió o quedó intacta sin confirmación.
 */
export async function completePasswordRecoveryAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const parsed = completePasswordRecoverySchema.safeParse({
    password: getStringField(formData, "password"),
    confirmPassword: getStringField(formData, "confirmPassword"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Revisá los requisitos de la nueva contraseña.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const ctx = await getVerifiedRecoveryContext();
  if (!ctx.valid || !ctx.user || !ctx.sessionId || !ctx.tokenHash) {
    return {
      status: "error",
      message:
        "Tu autorización de recuperación venció o no es válida. Solicitá un nuevo enlace desde la pantalla de recuperación.",
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:recovery-complete",
    secondaryKey: ctx.user.id,
    maxByIp: 15,
    maxBySecondary: 5,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  // MEDIUM-01 / MEDIUM-02: si la cuenta posee MFA TOTP activo, GoTrue exige AAL2
  // para `updateUser({ password })`. Verificar estado MFA ANTES de consumir
  // `private.recovery_authorizations` (preserva íntegramente ADR-015 sin quemar el enlace).
  try {
    const supabaseCheck = await createSupabaseServerClient();
    const [claimsCheck, factorsCheck] = await Promise.all([
      supabaseCheck.auth.getClaims(),
      inspectTotpFactors(supabaseCheck),
    ]);
    if (
      !factorsCheck.ok ||
      claimsCheck.error ||
      !claimsCheck.data?.claims
    ) {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado de tu segundo factor en este momento. Intentá nuevamente en unos segundos.",
      };
    }
    if (
      factorsCheck.verified.length > 0 &&
      claimsCheck.data.claims.aal !== "aal2"
    ) {
      return {
        status: "error",
        message:
          "Tu cuenta tiene verificación en dos pasos activa. Completá primero el código de 6 dígitos de tu autenticador antes de guardar la nueva contraseña.",
      };
    }
  } catch (mfaCheckErr) {
    logger.warn(
      "auth.recovery_mfa_precheck_failed",
      toSafeErrorMetadata(mfaCheckErr),
    );
    return {
      status: "error",
      message:
        "No pudimos verificar el estado de tu segundo factor en este momento. Intentá nuevamente.",
    };
  }

  const env = getRuntimeEnv();
  const isHttps = env.APP_URL.startsWith("https://");

  // HIGH-01: consumo único, atómico e irreversible en PostgreSQL ANTES de la llamada HTTP a Supabase Auth.
  // La transacción SQL finaliza completamente antes de invocar `updateUser()`.
  let consumed = false;
  try {
    consumed = await consumeRecoveryAuthorization(getRuntimeDb(), {
      tokenHash: ctx.tokenHash,
      userId: ctx.user.id,
      sessionId: ctx.sessionId,
    });
  } catch (dbErr) {
    logger.error(
      "auth.recovery_consume_db_error",
      toSafeErrorMetadata(dbErr),
    );
    return {
      status: "error",
      message:
        "No pudimos verificar tu autorización de recuperación en este momento. Solicitá un nuevo enlace o intentá más tarde.",
    };
  }

  // Borrar siempre la cookie local (defensa en profundidad; la invalidación definitiva ya está en servidor)
  const cookieStore = await cookies();
  cookieStore.set(
    RECOVERY_PROOF_COOKIE_NAME,
    "",
    buildHardenedCookieOptions({ maxAge: 0 }, isHttps),
  );

  if (!consumed) {
    return {
      status: "error",
      message:
        "Tu autorización de recuperación ya fue utilizada o venció. Solicitá un nuevo enlace desde la pantalla de recuperación.",
    };
  }

  // Llamada HTTP externa a Supabase Auth SIN ninguna transacción SQL abierta
  let globalSignOutFailed = false;
  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({
      password: parsed.data.password,
    });
    if (error) {
      logger.warn(
        "auth.recovery_update_failed_after_consume",
        toSafeErrorMetadata(error),
      );
      return {
        status: "error",
        message:
          "No pudimos confirmar el cambio de tu contraseña debido a un problema con el servicio de autenticación. Por seguridad, este enlace quedó invalidado. Intentá iniciar sesión o solicitá un nuevo enlace de recuperación.",
      };
    }

    // HIGH-02: revocar TODAS las sesiones anteriores y comprobar explícitamente el error del SDK
    try {
      const { error: signOutError } = await supabase.auth.signOut({
        scope: "global",
      });
      if (signOutError) {
        globalSignOutFailed = true;
        logger.warn(
          "auth.recovery_global_signout_failed",
          toSafeErrorMetadata(signOutError),
        );
      }
    } catch (signOutErr) {
      globalSignOutFailed = true;
      logger.warn(
        "auth.recovery_global_signout_error",
        toSafeErrorMetadata(signOutErr),
      );
    }

    // Si falló la revocación global, intentar al menos cerrar la sesión efímera local
    if (globalSignOutFailed) {
      try {
        const { error: localErr } = await supabase.auth.signOut({
          scope: "local",
        });
        if (localErr) {
          logger.warn(
            "auth.recovery_local_fallback_signout_failed",
            toSafeErrorMetadata(localErr),
          );
        }
      } catch (localCatchErr) {
        logger.warn(
          "auth.recovery_local_fallback_signout_error",
          toSafeErrorMetadata(localCatchErr),
        );
      }
    }
  } catch (err) {
    logger.error(
      "auth.recovery_update_uncertain_after_consume",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message:
        "No pudimos confirmar si tu nueva contraseña se guardó debido a un inconveniente de comunicación con el servicio de autenticación. Por seguridad, este enlace quedó invalidado. Intentá iniciar sesión o solicitá un nuevo enlace de recuperación.",
    };
  }

  if (globalSignOutFailed) {
    redirect("/login?status=password_recovered_signout_incomplete");
  }

  redirect("/login?status=password_recovered");
}

/**
 * Eleva una sesión de recuperación verificada de `AAL1` a `AAL2` mediante desafío TOTP
 * ANTES de consumir `private.recovery_authorizations` (MEDIUM-02, preservando ADR-015).
 * Comprueba explícitamente que `session_id` no haya cambiado durante `challengeAndVerify`
 * (nunca reemite ni revincula autorizaciones de recuperación automáticamente).
 */
export async function verifyRecoveryTotpChallengeAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const ctx = await getVerifiedRecoveryContext();
  if (!ctx.valid || !ctx.user || !ctx.sessionId || !ctx.tokenHash) {
    return {
      status: "error",
      message:
        "Tu autorización de recuperación venció o no es válida. Solicitá un nuevo enlace desde la pantalla de recuperación.",
    };
  }

  const parsed = verifyMfaCodeSchema.safeParse({
    factorId: getStringField(formData, "factorId"),
    code: getStringField(formData, "code"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Ingresá el código de 6 dígitos de tu aplicación autenticadora.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:mfa-verify",
    secondaryKey: ctx.user.id,
    maxByIp: 25,
    maxBySecondary: 10,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos de verificación. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  try {
    // Confirmar en solo lectura que la autorización de recuperación sigue vigente y sin consumir
    const stillValid = await verifyRecoveryAuthorization(getRuntimeDb(), {
      tokenHash: ctx.tokenHash,
      userId: ctx.user.id,
      sessionId: ctx.sessionId,
    });
    if (!stillValid) {
      return {
        status: "error",
        message:
          "Tu autorización de recuperación ya fue utilizada o venció. Solicitá un nuevo enlace.",
      };
    }

    const supabase = await createSupabaseServerClient();
    const factorsInspection = await inspectTotpFactors(supabase);
    if (!factorsInspection.ok) {
      return {
        status: "error",
        message:
          "No pudimos consultar tus autenticadores en este momento. Intentá nuevamente.",
      };
    }

    const matchingFactor = factorsInspection.verified.find(
      (f) => f.id === parsed.data.factorId,
    );
    if (!matchingFactor) {
      return {
        status: "error",
        message: "El autenticador seleccionado no está activo en tu cuenta.",
        fieldErrors: {
          factorId: "Seleccioná un autenticador activo.",
        },
      };
    }

    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId: matchingFactor.id,
      code: parsed.data.code,
    });

    if (error) {
      await safeRecordAuditLog({
        actorUserId: ctx.user.id,
        actorAal: "aal1",
        action: "auth.recovery_mfa.failed",
        targetType: "mfa_factor",
        targetId: matchingFactor.id,
      });
      return {
        status: "error",
        message: "Código incorrecto o vencido. Intentá nuevamente.",
        fieldErrors: {
          code: "Código incorrecto o vencido.",
        },
      };
    }

    // ADR-015 / MEDIUM-02: verificar AAL2 Y que `session_id` permanezca intacto (nunca reemitir)
    const { data: claimsData, error: claimsError } =
      await supabase.auth.getClaims();
    const claims = claimsData?.claims;
    if (
      claimsError ||
      !claims ||
      claims.sub !== ctx.user.id ||
      claims.aal !== "aal2"
    ) {
      logger.warn("auth.recovery_mfa_aal2_not_confirmed", {
        factorId: matchingFactor.id,
      });
      return {
        status: "error",
        message:
          "No pudimos confirmar el nivel AAL2 en tu sesión de recuperación. Intentá nuevamente.",
      };
    }

    if (claims.session_id !== ctx.sessionId) {
      logger.error("auth.recovery_mfa_session_id_changed", {
        factorId: matchingFactor.id,
      });
      return {
        status: "error",
        message:
          "Tu sesión cambió durante la verificación en dos pasos y la autorización anterior ya no coincide. Solicitá un nuevo enlace de recuperación.",
      };
    }

    await safeRecordAuditLog({
      actorUserId: ctx.user.id,
      actorAal: "aal2",
      action: "auth.recovery_mfa.verified",
      targetType: "mfa_factor",
      targetId: matchingFactor.id,
    });
  } catch (err) {
    logger.error(
      "auth.recovery_mfa_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message: "No pudimos verificar tu código en este momento.",
    };
  }

  revalidatePath("/recuperar/nueva-clave");
  return {
    status: "success",
    message:
      "Verificación en dos pasos confirmada. Ahora podés definir tu nueva contraseña.",
  };
}

/**
 * Cambio voluntario de contraseña desde `/cuenta` (HIGH-02).
 * Diferenciado estrictamente de la recuperación: exige reautenticación verificada
 * con la contraseña actual y revoca sesiones anteriores en otros dispositivos (`scope: "others"`).
 */
export async function changePasswordAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const user = await getServerSessionUser();
  if (!user || !user.email) {
    redirect("/login?next=/cuenta");
  }

  const parsed = changePasswordSchema.safeParse({
    currentPassword: getStringField(formData, "currentPassword"),
    newPassword: getStringField(formData, "newPassword"),
    confirmPassword: getStringField(formData, "confirmPassword"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Revisá los campos del cambio de contraseña.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:change-password",
    secondaryKey: user.id,
    maxByIp: 15,
    maxBySecondary: 6,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos de cambio de contraseña. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  try {
    const supabase = await createSupabaseServerClient();

    // MEDIUM-01 / MEDIUM-02: si la cuenta tiene MFA TOTP activo, exigir sesión AAL2 verificada
    // antes de intentar `updateUser({ password })` (GoTrue rechaza AAL1 con insufficient_aal).
    const [claimsCheck, factorsCheck] = await Promise.all([
      supabase.auth.getClaims(),
      inspectTotpFactors(supabase),
    ]);
    if (!factorsCheck.ok || claimsCheck.error || !claimsCheck.data?.claims) {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado de tu segundo factor en este momento. Intentá nuevamente.",
      };
    }
    if (
      factorsCheck.verified.length > 0 &&
      claimsCheck.data.claims.aal !== "aal2"
    ) {
      return {
        status: "error",
        message:
          "Tu cuenta tiene verificación en dos pasos activa. Verificá tu código TOTP (AAL2) antes de cambiar tu contraseña.",
      };
    }

    const validCurrent = await verifyCurrentPasswordCredential(
      user.email,
      parsed.data.currentPassword,
    );
    if (!validCurrent) {
      return {
        status: "error",
        message: "La contraseña actual no es correcta.",
        fieldErrors: {
          currentPassword: "La contraseña actual no es correcta.",
        },
      };
    }

    const { error } = await supabase.auth.updateUser({
      password: parsed.data.newPassword,
    });
    if (error) {
      logger.warn("auth.change_password_failed", toSafeErrorMetadata(error));
      return {
        status: "error",
        message: "No pudimos actualizar tu contraseña en este momento.",
      };
    }

    // HIGH-02: revocar sesiones anteriores en otros dispositivos y comprobar explícitamente el error
    let othersSignOutFailed = false;
    try {
      const { error: signOutError } = await supabase.auth.signOut({
        scope: "others",
      });
      if (signOutError) {
        othersSignOutFailed = true;
        logger.warn(
          "auth.change_password_others_signout_failed",
          toSafeErrorMetadata(signOutError),
        );
      }
    } catch (signOutErr) {
      othersSignOutFailed = true;
      logger.warn(
        "auth.change_password_others_signout_error",
        toSafeErrorMetadata(signOutErr),
      );
    }

    if (othersSignOutFailed) {
      return {
        status: "warning",
        message:
          "Actualizamos tu contraseña, pero no pudimos cerrar automáticamente tus sesiones en otros dispositivos. Por seguridad, cerrá sesión y volvé a ingresar.",
      };
    }
  } catch (err) {
    logger.error(
      "auth.change_password_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message: "Ocurrió un error al cambiar la contraseña.",
    };
  }

  return {
    status: "success",
    message:
      "Contraseña actualizada. Cerramos tus sesiones anteriores en otros dispositivos.",
  };
}

/**
 * Edición de datos personales propios (`fullName`, `phone`) en `/cuenta` (MEDIUM-01).
 * Nunca lee ni muta `platform_role`.
 */
export async function updateOwnProfileAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const user = await getServerSessionUser();
  if (!user) {
    redirect("/login?next=/cuenta");
  }

  const parsed = updateProfileSchema.safeParse({
    fullName: getStringField(formData, "fullName"),
    phone: getStringField(formData, "phone"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Revisá los datos de tu perfil antes de guardar.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "profile:update",
    secondaryKey: user.id,
    maxByIp: 30,
    maxBySecondary: 15,
    windowSeconds: 300,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiadas actualizaciones seguidas. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  try {
    await updateOwnProfile(getRuntimeDb(), {
      userId: user.id,
      fullName: parsed.data.fullName,
      phone: parsed.data.phone,
    });
  } catch (err) {
    logger.error("profile.update_failed", toSafeErrorMetadata(err));
    return {
      status: "error",
      message: "No pudimos guardar los cambios de tu perfil.",
    };
  }

  revalidatePath("/cuenta");
  return {
    status: "success",
    message: "Datos de tu perfil actualizados.",
  };
}

/**
 * Valida la cardinalidad exacta de factores TOTP verificados según el modo de enrolamiento (MEDIUM-01):
 * - Enrolamiento inicial: exactamente `0` factores verificados.
 * - Enrolamiento de respaldo: exactamente `1` factor verificado (`0` y `>= 2` quedan bloqueados).
 */
function validateVerifiedFactorCountForMode(
  mode: "initial" | "backup",
  verifiedCount: number,
): string | null {
  if (mode === "initial") {
    if (verifiedCount !== 0) {
      return "Tu cuenta ya tiene un autenticador TOTP activo. Verificá tu código para ingresar al panel.";
    }
    return null;
  }

  if (verifiedCount === 0) {
    return "Tu cuenta no tiene un autenticador principal activo. Completá primero el enrolamiento inicial.";
  }

  if (verifiedCount >= MAX_VERIFIED_ADMIN_TOTP_FACTORS || verifiedCount !== 1) {
    return "Ya alcanzaste el máximo de 2 autenticadores TOTP activos (principal y respaldo). Para rotar o revocar un factor, seguí el procedimiento administrativo documentado.";
  }

  return null;
}

async function buildMfaCoordinatorDeps() {
  const supabase = await createSupabaseServerClient();
  return {
    db: getRuntimeDb(),
    supabase,
    recordAudit: safeRecordAuditLog,
    verifyCurrentPassword: verifyCurrentPasswordCredential,
    discardViaAal1: discardUnverifiedTotpFactorViaAal1,
  };
}

/**
 * Inicia el enrolamiento inicial de MFA TOTP para un `platform_admin` con ausencia
 * confirmada de factores (`mfaState === "confirmed_none"`, ADR-017, HIGH-01..03, MEDIUM-01).
 */
export async function startInitialTotpEnrollmentAction(
  _prevState: MfaEnrollmentActionState,
  formData: FormData,
): Promise<MfaEnrollmentActionState> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    redirect("/login?next=/admin");
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.mfa.enroll_initial",
  );
  if (!decision.allowed) {
    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: actor.aal,
      action: "mfa.enroll_initial.denied",
      targetType: "mfa_factor",
      targetId: actor.userId,
      metadata: { reason: decision.reason },
    });

    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return {
        status: "error",
        message:
          "Detectamos una inconsistencia persistente en el estado MFA de tu cuenta. El acceso y los cambios MFA permanecen bloqueados hasta resolución administrativa fuera de banda.",
      };
    }

    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado de tu segundo factor en este momento. Por seguridad, no se permiten cambios MFA hasta restablecer la verificación.",
      };
    }

    if (decision.reason === "MFA_ALREADY_ENROLLED") {
      return {
        status: "error",
        message:
          "Tu cuenta ya cuenta con un autenticador TOTP activo. Verificá tu código para ingresar al panel.",
      };
    }

    return {
      status: "error",
      message: "No tenés permisos para configurar el segundo factor administrativo.",
    };
  }

  if (!actor.sessionId) {
    return {
      status: "error",
      message:
        "No pudimos verificar el identificador de tu sesión actual. Cerrá sesión e ingresá nuevamente.",
    };
  }

  const parsed = startMfaEnrollmentSchema.safeParse({
    currentPassword: getStringField(formData, "currentPassword"),
    friendlyName: getStringField(formData, "friendlyName") || undefined,
    discardPendingFactorId:
      getStringField(formData, "discardPendingFactorId") || undefined,
    discardPendingOperationId:
      getStringField(formData, "discardPendingOperationId") || undefined,
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Revisá los datos antes de generar el código QR.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:mfa-enroll",
    secondaryKey: actor.userId,
    maxByIp: 15,
    maxBySecondary: 6,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos recientes. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  try {
    const deps = await buildMfaCoordinatorDeps();
    const res = await startCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: {
        userId: actor.userId,
        sessionId: actor.sessionId,
        email: actor.email,
        aal: actor.aal,
      },
      currentPassword: parsed.data.currentPassword,
      friendlyName: parsed.data.friendlyName ?? "Autenticador principal",
      discardPendingFactorId: parsed.data.discardPendingFactorId,
      discardPendingOperationId: parsed.data.discardPendingOperationId,
    });

    if (res.status === "enrolled") {
      return {
        status: "enrolled",
        message: res.message,
        enrollment: res.enrollment,
      };
    }
    return {
      status: "error",
      message: res.message,
      fieldErrors: res.fieldErrors,
      pendingOperation: res.pendingOperation,
    };
  } catch (err) {
    logger.error(
      "mfa.enroll_initial_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message:
        "Ocurrió un error al configurar la autenticación en dos pasos.",
    };
  }
}

/**
 * Completa el enrolamiento inicial TOTP verificando el código de 6 dígitos y
 * elevando la sesión verificada a `AAL2` (ADR-017, HIGH-01..03, MEDIUM-01).
 */
export async function verifyInitialTotpEnrollmentAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    redirect("/login?next=/admin");
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.mfa.enroll_initial",
  );
  if (!decision.allowed) {
    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: actor.aal,
      action: "mfa.enroll_initial.verify_denied",
      targetType: "mfa_factor",
      targetId: actor.userId,
      metadata: { reason: decision.reason },
    });
    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return {
        status: "error",
        message:
          "Detectamos una inconsistencia MFA bloqueada en tu cuenta. Se requiere resolución administrativa fuera de banda.",
      };
    }
    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado de tu segundo factor en este momento. Intentá nuevamente.",
      };
    }
    return {
      status: "error",
      message:
        "No es posible completar el enrolamiento inicial en el estado actual de tu cuenta.",
    };
  }

  if (!actor.sessionId) {
    return {
      status: "error",
      message:
        "No pudimos verificar tu sesión actual. Cerrá sesión e ingresá nuevamente.",
    };
  }

  const parsed = verifyMfaEnrollmentSchema.safeParse({
    operationId: getStringField(formData, "operationId"),
    factorId: getStringField(formData, "factorId"),
    code: getStringField(formData, "code"),
    next: getStringField(formData, "next") || undefined,
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Ingresá el código de 6 dígitos generado por tu aplicación.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:mfa-verify",
    secondaryKey: actor.userId,
    maxByIp: 25,
    maxBySecondary: 10,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos de verificación. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  let destination: string;
  try {
    const deps = await buildMfaCoordinatorDeps();
    const res = await verifyCoordinatedTotpEnrollment(deps, {
      mode: "initial",
      actor: {
        userId: actor.userId,
        sessionId: actor.sessionId,
        email: actor.email,
        aal: actor.aal,
      },
      operationId: parsed.data.operationId,
      factorId: parsed.data.factorId,
      code: parsed.data.code,
    });

    if (res.status !== "success") {
      return {
        status: "error",
        message: res.message,
        fieldErrors: res.fieldErrors,
      };
    }

    const env = getRuntimeEnv();
    destination = sanitizeRedirectPath(parsed.data.next, "/admin", {
      appUrl: env.APP_URL,
      allowedPrefixes: ALLOWED_ADMIN_REDIRECT_PREFIXES,
    });
  } catch (err) {
    logger.error(
      "mfa.enroll_initial_verify_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message: "No pudimos confirmar tu segundo factor en este momento.",
    };
  }

  revalidatePath("/admin");
  revalidatePath("/cuenta");
  redirect(destination);
}

/**
 * Verifica el desafío TOTP de un `platform_admin` ya enrolado para ascender de `AAL1` a `AAL2`.
 */
export async function verifyTotpChallengeAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    redirect("/login?next=/admin");
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.mfa.verify_challenge",
  );
  if (!decision.allowed) {
    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: actor.aal,
      action: "mfa.challenge.denied",
      targetType: "mfa_factor",
      targetId: actor.userId,
      metadata: { reason: decision.reason },
    });
    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return {
        status: "error",
        message:
          "Detectamos una inconsistencia MFA bloqueada en tu cuenta. Se requiere resolución administrativa fuera de banda.",
      };
    }
    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado de tu segundo factor en este momento. Intentá nuevamente.",
      };
    }
    return {
      status: "error",
      message: "No tenés un autenticador activo habilitado para esta verificación.",
    };
  }

  const parsed = verifyMfaCodeSchema.safeParse({
    factorId: getStringField(formData, "factorId"),
    code: getStringField(formData, "code"),
    next: getStringField(formData, "next") || undefined,
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Ingresá el código de 6 dígitos de tu aplicación autenticadora.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const matchingFactor = actor.verifiedTotpFactors.find(
    (f) => f.id === parsed.data.factorId,
  );
  if (!matchingFactor) {
    return {
      status: "error",
      message: "El autenticador seleccionado no está activo en tu cuenta.",
      fieldErrors: {
        factorId: "Seleccioná un autenticador activo.",
      },
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:mfa-verify",
    secondaryKey: actor.userId,
    maxByIp: 25,
    maxBySecondary: 10,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos fallidos. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  let destination: string;
  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId: matchingFactor.id,
      code: parsed.data.code,
    });

    if (error) {
      await safeRecordAuditLog({
        actorUserId: actor.userId,
        actorAal: actor.aal,
        action: "mfa.challenge.failed",
        targetType: "mfa_factor",
        targetId: matchingFactor.id,
      });
      return {
        status: "error",
        message: "Código incorrecto o vencido. Intentá nuevamente.",
        fieldErrors: {
          code: "Código incorrecto o vencido.",
        },
      };
    }

    // MEDIUM-02 / MEDIUM-03: verificar claims firmados actualizados tras challengeAndVerify
    const claimsRes = await supabase.auth.getClaims();
    if (
      claimsRes.error ||
      claimsRes.data?.claims?.sub !== actor.userId ||
      claimsRes.data?.claims?.aal !== "aal2"
    ) {
      logger.warn("mfa.challenge_aal2_not_confirmed", {
        factorId: matchingFactor.id,
      });
      return {
        status: "error",
        message:
          "No pudimos confirmar el nivel AAL2 en tu sesión. Intentá nuevamente.",
      };
    }

    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: "aal2",
      action: "mfa.challenge.verified",
      targetType: "mfa_factor",
      targetId: matchingFactor.id,
    });

    const env = getRuntimeEnv();
    destination = sanitizeRedirectPath(parsed.data.next, "/admin", {
      appUrl: env.APP_URL,
      allowedPrefixes: ALLOWED_ADMIN_REDIRECT_PREFIXES,
    });
  } catch (err) {
    logger.error("mfa.challenge_unexpected_error", toSafeErrorMetadata(err));
    return {
      status: "error",
      message: "No pudimos verificar tu código en este momento.",
    };
  }

  revalidatePath("/admin");
  revalidatePath("/cuenta");
  redirect(destination);
}

/**
 * Inicia el registro de un segundo autenticador TOTP independiente de respaldo (HIGH-01, HIGH-02, HIGH-03).
 * Exige simultáneamente:
 * - `platform_admin` con sesión `AAL2` verificada y `mfaState === "confirmed_enrolled"`.
 * - Verificación MFA reciente (<= 15 minutos).
 * - Reautenticación con contraseña actual.
 * - Menos de `MAX_VERIFIED_ADMIN_TOTP_FACTORS` (2) factores verificados.
 * Nota HIGH-01 / HIGH-03: cero limpieza automática indiscriminada y cero `unenroll` desde `AAL2`.
 */
export async function startBackupTotpEnrollmentAction(
  _prevState: MfaEnrollmentActionState,
  formData: FormData,
): Promise<MfaEnrollmentActionState> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    redirect("/login?next=/admin");
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.mfa.enroll_backup",
  );
  if (!decision.allowed) {
    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: actor.aal,
      action: "mfa.enroll_backup.denied",
      targetType: "mfa_factor",
      targetId: actor.userId,
      metadata: { reason: decision.reason },
    });
    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return {
        status: "error",
        message:
          "Detectamos una inconsistencia MFA bloqueada en tu cuenta. Se requiere resolución administrativa fuera de banda.",
      };
    }
    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado de tu segundo factor en este momento. Por seguridad, no se permiten cambios MFA hasta restablecer la verificación.",
      };
    }
    return {
      status: "error",
      message:
        "Necesitás una sesión administrativa con verificación en dos pasos activa (AAL2) para registrar un factor de respaldo.",
    };
  }

  if (!actor.sessionId) {
    return {
      status: "error",
      message:
        "No pudimos verificar el identificador de tu sesión actual. Cerrá sesión e ingresá nuevamente.",
    };
  }

  if (!isMfaVerificationRecent(actor.mfaVerifiedAtUnixSec)) {
    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: actor.aal,
      action: "mfa.enroll_backup.stale_mfa",
      targetType: "mfa_factor",
      targetId: actor.userId,
    });
    return {
      status: "error",
      message:
        "Tu verificación en dos pasos superó los 15 minutos de vigencia para gestionar factores. Cerrá sesión e ingresá nuevamente.",
    };
  }

  const backupEntryCountError = validateVerifiedFactorCountForMode(
    "backup",
    actor.verifiedTotpFactors.length,
  );
  if (backupEntryCountError) {
    return {
      status: "error",
      message: backupEntryCountError,
    };
  }

  const parsed = startMfaEnrollmentSchema.safeParse({
    currentPassword: getStringField(formData, "currentPassword"),
    friendlyName: getStringField(formData, "friendlyName") || undefined,
    discardPendingFactorId:
      getStringField(formData, "discardPendingFactorId") || undefined,
    discardPendingOperationId:
      getStringField(formData, "discardPendingOperationId") || undefined,
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Revisá los datos antes de generar el factor de respaldo.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:mfa-enroll",
    secondaryKey: actor.userId,
    maxByIp: 15,
    maxBySecondary: 6,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos recientes. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  try {
    const deps = await buildMfaCoordinatorDeps();
    const res = await startCoordinatedTotpEnrollment(deps, {
      mode: "backup",
      actor: {
        userId: actor.userId,
        sessionId: actor.sessionId,
        email: actor.email,
        aal: actor.aal,
      },
      currentPassword: parsed.data.currentPassword,
      friendlyName: parsed.data.friendlyName ?? "Autenticador de respaldo",
      discardPendingFactorId: parsed.data.discardPendingFactorId,
      discardPendingOperationId: parsed.data.discardPendingOperationId,
    });

    if (res.status === "enrolled") {
      return {
        status: "enrolled",
        message: res.message,
        enrollment: res.enrollment,
      };
    }
    return {
      status: "error",
      message: res.message,
      fieldErrors: res.fieldErrors,
      pendingOperation: res.pendingOperation,
    };
  } catch (err) {
    logger.error(
      "mfa.enroll_backup_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message: "Ocurrió un error al iniciar el factor de respaldo.",
    };
  }
}

/**
 * Confirma y activa el segundo autenticador TOTP de respaldo desde `/admin`
 * (ADR-017, HIGH-01..03, MEDIUM-01).
 */
export async function verifyBackupTotpEnrollmentAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    redirect("/login?next=/admin");
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.mfa.enroll_backup",
  );
  if (!decision.allowed) {
    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: actor.aal,
      action: "mfa.enroll_backup.verify_denied",
      targetType: "mfa_factor",
      targetId: actor.userId,
      metadata: { reason: decision.reason },
    });
    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return {
        status: "error",
        message:
          "Detectamos una inconsistencia MFA bloqueada en tu cuenta. Se requiere resolución administrativa fuera de banda.",
      };
    }
    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado de tu segundo factor en este momento. Intentá nuevamente.",
      };
    }
    return {
      status: "error",
      message:
        "No tenés autorización AAL2 para confirmar un autenticador de respaldo.",
    };
  }

  if (!actor.sessionId) {
    return {
      status: "error",
      message:
        "No pudimos verificar el identificador de tu sesión actual. Cerrá sesión e ingresá nuevamente.",
    };
  }

  if (!isMfaVerificationRecent(actor.mfaVerifiedAtUnixSec)) {
    return {
      status: "error",
      message:
        "Tu verificación en dos pasos superó los 15 minutos de vigencia. Cerrá sesión e ingresá nuevamente.",
    };
  }

  const verifyBackupEntryCountError = validateVerifiedFactorCountForMode(
    "backup",
    actor.verifiedTotpFactors.length,
  );
  if (verifyBackupEntryCountError) {
    return {
      status: "error",
      message: verifyBackupEntryCountError,
    };
  }

  const parsed = verifyMfaEnrollmentSchema.safeParse({
    operationId: getStringField(formData, "operationId"),
    factorId: getStringField(formData, "factorId"),
    code: getStringField(formData, "code"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message:
        "Ingresá el código de 6 dígitos generado por tu dispositivo de respaldo.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:mfa-verify",
    secondaryKey: actor.userId,
    maxByIp: 25,
    maxBySecondary: 10,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos de verificación. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  try {
    const deps = await buildMfaCoordinatorDeps();
    const res = await verifyCoordinatedTotpEnrollment(deps, {
      mode: "backup",
      actor: {
        userId: actor.userId,
        sessionId: actor.sessionId,
        email: actor.email,
        aal: actor.aal,
      },
      operationId: parsed.data.operationId,
      factorId: parsed.data.factorId,
      code: parsed.data.code,
    });

    if (res.status !== "success") {
      return {
        status: "error",
        message: res.message,
        fieldErrors: res.fieldErrors,
      };
    }
  } catch (err) {
    logger.error(
      "mfa.enroll_backup_verify_unexpected_error",
      toSafeErrorMetadata(err),
    );
    return {
      status: "error",
      message: "No pudimos activar el autenticador de respaldo en este momento.",
    };
  }

  revalidatePath("/admin");
  return {
    status: "success",
    message: "Autenticador TOTP de respaldo activado correctamente.",
  };
}

/**
 * Reconciliación explícita y acotada (solo lectura contra GoTrue) para operaciones
 * MFA en estado `uncertain_remote`, in-flight vencidas o expiradas (ADR-017, HIGH-01).
 */
export async function reconcileMfaOperationAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    redirect("/login?next=/admin");
  }

  const decision = evaluateAuthorization(
    toAuthorizationActor(actor),
    "admin.mfa.reconcile",
  );
  if (!decision.allowed) {
    await safeRecordAuditLog({
      actorUserId: actor.userId,
      actorAal: actor.aal,
      action: "mfa.reconcile.denied",
      targetType: "mfa_operation",
      targetId: actor.userId,
      metadata: { reason: decision.reason },
    });
    if (decision.reason === "MFA_STATE_INCONSISTENT") {
      return {
        status: "error",
        message:
          "La cuenta tiene una inconsistencia MFA bloqueada que requiere resolución administrativa fuera de banda.",
      };
    }
    if (decision.reason === "MFA_STATE_UNKNOWN") {
      return {
        status: "error",
        message:
          "No pudimos verificar el estado actual de tu proveedor MFA. Intentá nuevamente.",
      };
    }
    if (decision.reason === "MFA_AAL2_REQUIRED") {
      return {
        status: "error",
        message:
          "Verificá primero tu código TOTP (AAL2) antes de reconciliar una operación MFA desde el panel.",
      };
    }
    return {
      status: "error",
      message: "No tenés permisos para reconciliar operaciones MFA.",
    };
  }

  if (!actor.sessionId) {
    return {
      status: "error",
      message:
        "No pudimos verificar el identificador de tu sesión actual. Cerrá sesión e ingresá nuevamente.",
    };
  }

  const parsed = reconcileMfaOperationSchema.safeParse({
    operationId: getStringField(formData, "operationId"),
  });
  if (!parsed.success) {
    return {
      status: "error",
      message: "Operación MFA inválida para reconciliar.",
    };
  }

  const rl = await checkDualRateLimit({
    scope: "auth:mfa-reconcile",
    secondaryKey: actor.userId,
    maxByIp: 20,
    maxBySecondary: 10,
    windowSeconds: 900,
  });

  if (!rl.allowed) {
    return {
      status: "error",
      message: `Demasiados intentos recientes. Esperá ${rl.retryAfterSeconds} segundos.`,
    };
  }

  try {
    const deps = await buildMfaCoordinatorDeps();
    const res = await reconcileCoordinatedMfaOperation(deps, {
      actor: {
        userId: actor.userId,
        sessionId: actor.sessionId,
        email: actor.email,
        aal: actor.aal,
      },
      operationId: parsed.data.operationId,
    });

    revalidatePath("/mfa/enrolar");
    revalidatePath("/admin");
    return {
      status: res.status === "success" ? "success" : "error",
      message: res.message,
    };
  } catch (err) {
    logger.error("mfa.reconcile_unexpected_error", toSafeErrorMetadata(err));
    return {
      status: "error",
      message: "No pudimos reconciliar el estado MFA en este momento.",
    };
  }
}
