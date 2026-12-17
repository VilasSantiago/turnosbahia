import "server-only";
import { asc, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { categories, type CategoryRow } from "@/db/schema/categories";

export async function listActiveCategories<
  TSchema extends Record<string, unknown>,
>(db: PostgresJsDatabase<TSchema>): Promise<CategoryRow[]> {
  return db
    .select()
    .from(categories)
    .where(eq(categories.active, true))
    .orderBy(asc(categories.sortOrder), asc(categories.name));
}
