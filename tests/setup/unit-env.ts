// Variables sintéticas aisladas para pruebas unitarias.
// No depende de .env.local ni utiliza credenciales reales.
export const TEST_UNIT_ENV = {
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://turnosbahia_app@127.0.0.1:54322/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key_local_only",
  ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  ENCRYPTION_KEY_VERSION: "1",
  DNI_PEPPER: "test-only-dni-pepper-minimum-32-bytes!!",
  OTP_PEPPER: "test-only-otp-pepper-minimum-32-bytes!!",
  CREDIT_PEPPER: "test-only-credit-pepper-minimum-32-b!!",
  PORTAL_SESSION_SECRET: "test-only-portal-session-secret-32b!!",
  CRON_SECRET: "test-only-cron-secret-minimum-32-byt!!",
} as const;

export const TEST_MIGRATION_ENV = {
  DATABASE_MIGRATION_URL:
    "postgresql://turnosbahia_migrator@127.0.0.1:54322/postgres",
} as const;

for (const [key, value] of Object.entries(TEST_UNIT_ENV)) {
  if (!process.env[key]) {
    process.env[key] = value;
  }
}
