import crypto from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT ?? "3100");
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`;
const useExternalServer = Boolean(process.env.PLAYWRIGHT_BASE_URL);

function ephemeralHex(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

// El worker de pruebas lee solo el OTP sintético de su propio desafío en la cola local.
if (!useExternalServer) process.env.ENCRYPTION_KEY ??= ephemeralHex(32);

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "MEDIUM-02: DATABASE_URL apuntando a PostgreSQL real es obligatoria para ejecutar npm run test:e2e.",
    );
  }
  return url;
}

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      name: "mobile-chromium",
      testIgnore: /(health-degraded|auth-security)\.spec\.ts/,
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 390, height: 844 },
      },
    },
  ],
  ...(useExternalServer
    ? {}
    : {
        webServer: {
          // MEDIUM-04: lanzador con allowlist estricto para evitar herencia de
          // DATABASE_MIGRATION_URL desde process.env del proceso padre.
          command: "node tests/e2e/start-standalone-isolated.mjs",
          url: `${baseURL}/api/health`,
          timeout: 30_000,
          reuseExistingServer: false,
          env: {
            NODE_ENV: "production",
            HOSTNAME: "127.0.0.1",
            PORT: String(port),
            APP_URL: baseURL,
            DATABASE_URL: requireDatabaseUrl(),
            NEXT_PUBLIC_SUPABASE_URL:
              process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
            NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
              process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
              process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
              "",
            ENCRYPTION_KEY: process.env.ENCRYPTION_KEY ?? ephemeralHex(32),
            ENCRYPTION_KEY_VERSION: process.env.ENCRYPTION_KEY_VERSION ?? "1",
            DNI_PEPPER: process.env.DNI_PEPPER ?? ephemeralHex(32),
            OTP_PEPPER: process.env.OTP_PEPPER ?? ephemeralHex(32),
            CREDIT_PEPPER: process.env.CREDIT_PEPPER ?? ephemeralHex(32),
            PORTAL_SESSION_SECRET:
              process.env.PORTAL_SESSION_SECRET ?? ephemeralHex(32),
            CRON_SECRET: process.env.CRON_SECRET ?? ephemeralHex(32),
            ADMIN_NOTIFICATION_EMAIL: "admin@example.test",
          },
        },
      }),
});
