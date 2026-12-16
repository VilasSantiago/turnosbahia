"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { consumeRateLimit, extractClientIp } from "@/lib/rate-limit";
import {
  ensureProfileForUser,
  updateOwnProfile,
} from "@/modules/identity/profiles.repo";
import { consumeRecoveryAuthorization } from "@/modules/identity/recovery-authorizations.repo";
import {
  createRecoveryIntentToken,
  RECOVERY_INTENT_COOKIE_NAME,
  RECOVERY_INTENT_TTL_SECONDS,
  RECOVERY_PROOF_COOKIE_NAME,
} from "@/modules/identity/recovery-proof";
import {
  changePasswordSchema,
  completePasswordRecoverySchema,
  extractSafeFullNameFromMetadata,
  loginSchema,
  registerSchema,
  requestPasswordResetSchema,
  sanitizeRedirectPath,
  updateProfileSchema,
} from "@/modules/identity/schemas";
import {
  getServerSessionUser,
  getVerifiedRecoveryContext,
} from "@/modules/identity/session";
import {
  buildHardenedCookieOptions,
  createSupabaseServerClient,
  verifyCurrentPasswordCredential,
} from "@/modules/identity/supabase-server";

export interface AuthActionState {
  status: "idle" | "error" | "warning" | "success";
  message?: string;
  fieldErrors?: Record<string, string>;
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

    const supabase = await createSupabaseServerClient();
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
