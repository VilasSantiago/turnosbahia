/**
 * Procedimiento administrativo CLI aislado para promover a un usuario existente
 * a `platform_admin` por UUID verificado (Fase 2.2 — HIGH-01).
 *
 * Reglas de seguridad:
 * - Prohibido importar desde el runtime web (`eslint.config.mjs`).
 * - Promoción EXCLUSIVAMENTE por UUID (`--user-id <uuid>`); nunca por email ni metadata.
 * - Verifica que la cuenta exista y tenga correo confirmado (`email_confirmed_at IS NOT NULL`)
 *   contra una fuente autorizada aislada (`SUPABASE_ADMIN_DB_URL` solo lectura) sin otorgar
 *   ningún permiso adicional sobre `auth.users` a `turnosbahia_migrator` ni `turnosbahia_app`.
 * - Ejecuta la promoción y el asiento de auditoría (`cli.admin.promoted`) bajo `DATABASE_MIGRATION_URL`.
 */
import postgres from "postgres";
import { parseMigrationEnv } from "../lib/env.migration";
import { logger, toSafeErrorMetadata } from "../lib/logger";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifiedAuthIdentity {
  exists: boolean;
  emailConfirmed: boolean;
  isActive: boolean;
}

export type AuthIdentityVerifier = (
  userId: string,
) => Promise<VerifiedAuthIdentity>;

export type PromoteAdminErrorCode =
  | "INVALID_USER_ID"
  | "IDENTITY_NOT_FOUND"
  | "EMAIL_NOT_CONFIRMED"
  | "IDENTITY_INACTIVE"
  | "PROFILE_NOT_FOUND"
  | "COMMERCIAL_MEMBERSHIP_CONFLICT";

export class PromoteAdminError extends Error {
  readonly code: PromoteAdminErrorCode;
  readonly safeReason: string;

  constructor(code: PromoteAdminErrorCode, safeReason: string) {
    super(safeReason);
    this.name = "PromoteAdminError";
    this.code = code;
    this.safeReason = safeReason;
  }
}

export function formatPromoteAdminFailureContext(
  err: unknown,
): Record<string, unknown> {
  const safe = toSafeErrorMetadata(err);
  if (err instanceof PromoteAdminError) {
    return {
      ...safe,
      errorCode: err.code,
      reason: err.safeReason,
    };
  }
  return safe;
}

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof rec.code === "string") return rec.code;
  if (typeof rec.cause?.code === "string") return rec.cause.code;
  return undefined;
}

export interface PromoteAdminResult {
  userId: string;
  previousRole: string;
  currentRole: "platform_admin";
  changed: boolean;
  auditLogId: bigint | null;
}

/**
 * Fuente autorizada aislada en PostgreSQL administrativo (`SUPABASE_ADMIN_DB_URL`),
 * de solo lectura puntual, sin otorgar permisos permanentes sobre `auth.users`
 * a `turnosbahia_migrator` ni a roles runtime.
 */
export function createAdminDbIdentityVerifier(
  adminDbUrl: string,
): AuthIdentityVerifier {
  if (
    !adminDbUrl.startsWith("postgres://") &&
    !adminDbUrl.startsWith("postgresql://")
  ) {
    throw new Error(
      "SUPABASE_ADMIN_DB_URL inválida: debe usar esquema postgres:// o postgresql://",
    );
  }

  return async (userId: string): Promise<VerifiedAuthIdentity> => {
    const adminSql = postgres(adminDbUrl, { prepare: false, max: 1 });
    try {
      const [row] = await adminSql<
        {
          id: string;
          email_confirmed_at: Date | null;
          deleted_at: Date | null;
          banned_until: Date | null;
        }[]
      >`
        SELECT id, email_confirmed_at, deleted_at, banned_until
        FROM auth.users
        WHERE id = ${userId}::uuid
      `;

      if (!row) {
        return { exists: false, emailConfirmed: false, isActive: false };
      }

      const isBanned =
        row.banned_until !== null && row.banned_until.getTime() > Date.now();
      return {
        exists: true,
        emailConfirmed: row.email_confirmed_at !== null,
        isActive: row.deleted_at === null && !isBanned,
      };
    } finally {
      await adminSql.end({ timeout: 5 });
    }
  };
}

/**
 * Promueve un usuario a `platform_admin` únicamente tras verificar su UUID y estado
 * confirmado en la fuente autorizada. Registra el evento en `public.audit_logs`.
 */
export async function promoteUserToPlatformAdmin(params: {
  userId: string;
  migrationDbUrl: string;
  verifyIdentity: AuthIdentityVerifier;
}): Promise<PromoteAdminResult> {
  if (!UUID_REGEX.test(params.userId)) {
    throw new PromoteAdminError(
      "INVALID_USER_ID",
      "El identificador de usuario debe ser un UUID válido.",
    );
  }

  // 1. Verificar identidad confirmada contra fuente autorizada (fuera de TX migradora)
  const identity = await params.verifyIdentity(params.userId);
  if (!identity.exists) {
    throw new PromoteAdminError(
      "IDENTITY_NOT_FOUND",
      "El UUID indicado no existe en la fuente de identidad autorizada.",
    );
  }
  if (!identity.emailConfirmed) {
    throw new PromoteAdminError(
      "EMAIL_NOT_CONFIRMED",
      "No se puede promover una cuenta cuyo correo electrónico aún no está confirmado.",
    );
  }
  if (!identity.isActive) {
    throw new PromoteAdminError(
      "IDENTITY_INACTIVE",
      "No se puede promover una cuenta eliminada o suspendida en autenticación.",
    );
  }

  // 2. Promover perfil y registrar auditoría bajo turnosbahia_migrator
  const migratorSql = postgres(params.migrationDbUrl, {
    prepare: false,
    max: 1,
  });

  try {
    return await migratorSql.begin(async (tx) => {
      const [existing] = await tx<
        { id: string; platform_role: string }[]
      >`
        SELECT id, platform_role
        FROM public.profiles
        WHERE id = ${params.userId}::uuid
        FOR UPDATE
      `;

      if (!existing) {
        throw new PromoteAdminError(
          "PROFILE_NOT_FOUND",
          "El usuario no posee un perfil en public.profiles. Debe completar su confirmación de registro primero.",
        );
      }

      if (existing.platform_role === "platform_admin") {
        return {
          userId: existing.id,
          previousRole: existing.platform_role,
          currentRole: "platform_admin" as const,
          changed: false,
          auditLogId: null,
        };
      }

      // 2.3-H02: con el bloqueo FOR UPDATE sobre profiles activo, rechazar cuentas con membresía comercial
      const memberships = await tx<{ role: string; is_active: boolean }[]>`
        SELECT role, is_active
        FROM public.establishment_members
        WHERE user_id = ${params.userId}::uuid
      `;

      if (memberships.length > 0) {
        throw new PromoteAdminError(
          "COMMERCIAL_MEMBERSHIP_CONFLICT",
          "No se puede promover a platform_admin una cuenta con membresía comercial en establecimientos.",
        );
      }

      try {
        await tx`
          UPDATE public.profiles
          SET platform_role = 'platform_admin',
              updated_at = now()
          WHERE id = ${params.userId}::uuid
        `;
      } catch (err) {
        if (getPgErrorCode(err) === "42501") {
          throw new PromoteAdminError(
            "COMMERCIAL_MEMBERSHIP_CONFLICT",
            "No se puede promover a platform_admin una cuenta con membresía comercial en establecimientos.",
          );
        }
        throw err;
      }

      const [auditRow] = await tx<{ id: string }[]>`
        INSERT INTO public.audit_logs (
          actor_user_id,
          actor_role,
          establishment_id,
          action,
          target_type,
          target_id,
          metadata_json
        )
        VALUES (
          NULL,
          'cli_bootstrap',
          NULL,
          'cli.admin.promoted',
          'profile',
          ${params.userId},
          ${migratorSql.json({
            previousRole: existing.platform_role,
            newRole: "platform_admin",
            verifiedEmailConfirmed: true,
          })}
        )
        RETURNING id
      `;

      return {
        userId: existing.id,
        previousRole: existing.platform_role,
        currentRole: "platform_admin" as const,
        changed: true,
        auditLogId: auditRow ? BigInt(auditRow.id) : null,
      };
    });
  } finally {
    await migratorSql.end({ timeout: 5 });
  }
}

function parseCliUserId(argv: string[]): string {
  const idx = argv.indexOf("--user-id");
  const candidate = idx !== -1 ? argv[idx + 1] : undefined;
  if (!candidate || !UUID_REGEX.test(candidate)) {
    throw new Error(
      "Uso obligatorio: tsx src/db/promote-admin.ts --user-id <uuid>",
    );
  }
  return candidate;
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("promote-admin.ts");

if (isDirectExecution) {
  (async () => {
    const userId = parseCliUserId(process.argv.slice(2));
    const migrationEnv = parseMigrationEnv(process.env);
    const adminDbUrl = process.env.SUPABASE_ADMIN_DB_URL?.trim();
    if (!adminDbUrl) {
      throw new Error(
        "SUPABASE_ADMIN_DB_URL es obligatoria en esta subshell administrativa para verificar la identidad confirmada en auth.users.",
      );
    }

    const result = await promoteUserToPlatformAdmin({
      userId,
      migrationDbUrl: migrationEnv.DATABASE_MIGRATION_URL,
      verifyIdentity: createAdminDbIdentityVerifier(adminDbUrl),
    });

    logger.info("cli.admin_promoted", {
      targetUserId: result.userId,
      changed: result.changed,
      auditLogId: result.auditLogId?.toString() ?? null,
    });
  })().catch((err) => {
    logger.error("cli.admin_promote_failed", formatPromoteAdminFailureContext(err));
    process.exit(1);
  });
}
