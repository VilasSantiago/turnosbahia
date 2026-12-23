import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Lista blanca estricta de variables de entorno permitidas para el servidor web
 * standalone iniciado por Playwright (MEDIUM-04 / MEDIUM-06 / H-02).
 * Impide la herencia de DATABASE_MIGRATION_URL, SUPABASE_ADMIN_DB_URL,
 * SUPABASE_SERVICE_ROLE_KEY u otras credenciales presentes en el proceso padre
 * (Playwright mezcla `...process.env`).
 */
export const STANDALONE_RUNTIME_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TZ",
  "LANG",
  "LC_ALL",
  "NODE_ENV",
  "HOSTNAME",
  "PORT",
  "APP_URL",
  "DATABASE_URL",
  "ENCRYPTION_KEY",
  "ENCRYPTION_KEY_VERSION",
  "DNI_PEPPER",
  "OTP_PEPPER",
  "CREDIT_PEPPER",
  "PORTAL_SESSION_SECRET",
  "CRON_SECRET",
  "ADMIN_NOTIFICATION_EMAIL",
  "NEXT_TELEMETRY_DISABLED",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
];

/**
 * Construye un entorno aislado exclusivamente con variables de la lista blanca.
 */
export function buildIsolatedStandaloneEnv(parentEnv) {
  const isolated = {};
  for (const key of STANDALONE_RUNTIME_ENV_ALLOWLIST) {
    const value = parentEnv[key];
    if (typeof value === "string") {
      isolated[key] = value;
    }
  }
  isolated.NODE_ENV = "production";
  return isolated;
}

function runLauncher() {
  const standaloneDir = path.resolve(process.cwd(), ".next/standalone");
  const serverEntry = path.join(standaloneDir, "server.js");
  const childEnv = buildIsolatedStandaloneEnv(process.env);

  const child = spawn(process.execPath, [serverEntry], {
    cwd: standaloneDir,
    env: childEnv,
    stdio: "inherit",
  });

  const forwardSignal = (signal) => {
    if (!child.killed) {
      child.kill(signal);
    }
  };

  process.on("SIGTERM", () => forwardSignal("SIGTERM"));
  process.on("SIGINT", () => forwardSignal("SIGINT"));

  child.on("exit", (code, signal) => {
    if (signal) {
      process.exit(1);
    }
    process.exit(code ?? 0);
  });
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  runLauncher();
}
