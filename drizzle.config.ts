import { defineConfig } from "drizzle-kit";

const migrationUrl = process.env.DATABASE_MIGRATION_URL;

if (!migrationUrl) {
  throw new Error(
    "DATABASE_MIGRATION_URL es obligatoria para ejecutar drizzle-kit (separada de DATABASE_URL).",
  );
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./src/db/migrations",
  dbCredentials: {
    url: migrationUrl,
  },
  strict: true,
  verbose: true,
});
