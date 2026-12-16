import "server-only";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { runWithActorContext } from "@/db/context";
import { profiles, type PlatformRole, type ProfileRow } from "@/db/schema/profiles";

export interface ProfileRecord {
  id: string;
  platformRole: PlatformRole;
  fullName: string;
  phone: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function mapProfileRow(row: ProfileRow): ProfileRecord {
  return {
    id: row.id,
    platformRole: row.platformRole,
    fullName: row.fullName,
    phone: row.phone,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Obtiene o crea el perfil del usuario de forma idempotente (MEDIUM-03, LOW-01).
 * Consulta primero con `SELECT` para evitar `INSERT` innecesarios cuando el perfil
 * ya existe; solo ejecuta `INSERT ... ON CONFLICT DO NOTHING` si el perfil falta,
 * sin sobrescribir jamás perfiles existentes ni `platform_role`. Opera bajo RLS.
 */
export async function ensureProfileForUser<
  TSchema extends Record<string, unknown>,
>(
  db: PostgresJsDatabase<TSchema>,
  params: { userId: string; fullName: string; phone?: string | null },
): Promise<ProfileRecord> {
  return runWithActorContext(db, { userId: params.userId }, async (tx) => {
    const [existing] = await tx
      .select()
      .from(profiles)
      .where(eq(profiles.id, params.userId))
      .limit(1);

    if (existing) {
      return mapProfileRow(existing);
    }

    const [inserted] = await tx
      .insert(profiles)
      .values({
        id: params.userId,
        fullName: params.fullName,
        phone: params.phone ?? null,
      })
      .onConflictDoNothing({ target: profiles.id })
      .returning();

    if (inserted) {
      return mapProfileRow(inserted);
    }

    const [row] = await tx
      .select()
      .from(profiles)
      .where(eq(profiles.id, params.userId))
      .limit(1);

    if (!row) {
      throw new Error("No se pudo leer el perfil propio tras crearlo");
    }

    return mapProfileRow(row);
  });
}

/**
 * Lee el perfil del actor autenticado desde PostgreSQL bajo RLS.
 * La autorización siempre usa `platformRole` de esta tabla (nunca metadata de Auth).
 */
export async function getOwnProfile<TSchema extends Record<string, unknown>>(
  db: PostgresJsDatabase<TSchema>,
  userId: string,
): Promise<ProfileRecord | null> {
  return runWithActorContext(db, { userId }, async (tx) => {
    const [row] = await tx
      .select()
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    return row ? mapProfileRow(row) : null;
  });
}

/**
 * Actualiza exclusivamente los datos personales permitidos (`fullName`, `phone`)
 * del actor autenticado. Válido tanto para `user` como para `platform_admin` (MEDIUM-01);
 * nunca modifica `platform_role`.
 */
export async function updateOwnProfile<TSchema extends Record<string, unknown>>(
  db: PostgresJsDatabase<TSchema>,
  params: { userId: string; fullName: string; phone: string | null },
): Promise<ProfileRecord> {
  return runWithActorContext(db, { userId: params.userId }, async (tx) => {
    const [row] = await tx
      .update(profiles)
      .set({
        fullName: params.fullName,
        phone: params.phone,
      })
      .where(eq(profiles.id, params.userId))
      .returning();

    if (!row) {
      throw new Error("No se encontró el perfil propio para actualizar");
    }

    return mapProfileRow(row);
  });
}
