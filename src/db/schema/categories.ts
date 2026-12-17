import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const categories = pgTable(
  "categories",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "categories_slug_format_check",
      sql`length(${table.slug}) BETWEEN 2 AND 60 AND ${table.slug} ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'`,
    ),
    check(
      "categories_name_length_check",
      sql`length(btrim(${table.name})) BETWEEN 2 AND 80`,
    ),
    check("categories_sort_order_check", sql`${table.sortOrder} >= 0`),
    index("categories_active_sort_idx").on(
      table.active,
      table.sortOrder,
      table.name,
    ),
  ],
);

export type CategoryRow = typeof categories.$inferSelect;
