import { spawn } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";

const STANDALONE_DIR = path.resolve(process.cwd(), ".next/standalone");
const SERVER_JS = path.join(STANDALONE_DIR, "server.js");
const ISOLATED_LAUNCHER = path.resolve(
  process.cwd(),
  "tests/e2e/start-standalone-isolated.mjs",
);

function ephemeralHex(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

function buildRuntimeTestEnv(
  port: number,
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const base: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
    APP_URL: `http://127.0.0.1:${port}`,
    DATABASE_URL: "postgresql://turnosbahia_app@127.0.0.1:1/postgres",
    NEXT_PUBLIC_SUPABASE_URL:
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      "sb_publishable_test_placeholder_key",
    ENCRYPTION_KEY: ephemeralHex(32),
    ENCRYPTION_KEY_VERSION: "1",
    DNI_PEPPER: ephemeralHex(32),
    OTP_PEPPER: ephemeralHex(32),
    CREDIT_PEPPER: ephemeralHex(32),
    PORTAL_SESSION_SECRET: ephemeralHex(32),
    CRON_SECRET: ephemeralHex(32),
    ...overrides,
  };

  // Garantizar que DATABASE_MIGRATION_URL nunca esté presente en el runtime
  delete base.DATABASE_MIGRATION_URL;

  const clean: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && k !== "NODE_ENV") {
      clean[k] = v;
    }
  }
  return clean;
}

async function waitForHttp(url: string, timeoutMs = 10_000): Promise<Response> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      return await fetch(url);
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error(`El servidor no respondió en ${url} dentro de ${timeoutMs}ms`);
}

test.describe("Comportamiento degradado y arranque fail-fast sobre standalone", () => {
  test("el mismo standalone aplica HTTPS según APP_URL al arrancar",async()=>{
    for(const https of [true,false]){
      const port=https?3191:3192;
      const child=spawn(process.execPath,[SERVER_JS],{cwd:STANDALONE_DIR,
        env:buildRuntimeTestEnv(port,https?{APP_URL:"https://turnos.example.test",TRUSTED_PROXY_MODE:"vercel"}:{}),
        stdio:"ignore"});
      try{
        for(const route of ["/api/health","/login"]){
          const r=await waitForHttp(`http://127.0.0.1:${port}${route}`);
          expect(r.status).toBe(route==="/login"?200:503);
          expect(r.headers.get("strict-transport-security")).toBe(https?"max-age=63072000; includeSubDomains; preload":null);
          const policy=r.headers.get("content-security-policy");
          expect(policy).toContain("frame-ancestors 'none'");
          expect(policy!.includes("upgrade-insecure-requests")).toBe(https);
        }
      }finally{child.kill("SIGTERM");}
    }
  });
  test("GET /api/health con PostgreSQL deliberadamente indisponible exige HTTP 503 y degraded (MEDIUM-02)", async () => {
    const port = 3181;
    const child = spawn(process.execPath, [SERVER_JS], {
      cwd: STANDALONE_DIR,
      env: buildRuntimeTestEnv(port, {
        DATABASE_URL: "postgresql://turnosbahia_app@127.0.0.1:1/postgres",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const response = await waitForHttp(`http://127.0.0.1:${port}/api/health`);
      const text = await response.text();
      const body = JSON.parse(text) as {
        status: string;
        checks: { database: string };
        timestamp: string;
      };

      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(body.status).toBe("degraded");
      expect(body.checks.database).toBe("unavailable");
      expect(typeof body.timestamp).toBe("string");
      expect(text).not.toContain("postgresql://");
      expect(text).not.toContain("ECONNREFUSED");
      expect(text).not.toContain("stack");
    } finally {
      child.kill("SIGTERM");
    }
  });

  test("el servidor standalone falla inmediatamente al arrancar con configuración sensible incompleta (HIGH-02)", async () => {
    const port = 3182;
    const testEnv = buildRuntimeTestEnv(port, {
      ENCRYPTION_KEY: undefined,
    });
    const child = spawn(process.execPath, [SERVER_JS], {
      cwd: STANDALONE_DIR,
      env: testEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    let stdout = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(
          new Error(
            "El servidor standalone no abortó el arranque pese a faltar ENCRYPTION_KEY",
          ),
        );
      }, 10_000);

      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    const output = `${stdout}\n${stderr}`;
    expect(exitCode).toBe(1);
    expect(output).toContain("startup.runtime_env_invalid");
    expect(output).toContain("ENCRYPTION_KEY");
    // Ningún otro secreto configurado debe aparecer en la salida del error de arranque
    expect(output).not.toContain(testEnv.DNI_PEPPER!);
    expect(output).not.toContain(testEnv.OTP_PEPPER!);
    expect(output).not.toContain(testEnv.CREDIT_PEPPER!);
    expect(output).not.toContain(testEnv.PORTAL_SESSION_SECRET!);
    expect(output).not.toContain(testEnv.CRON_SECRET!);
  });

  test("el servidor standalone rechaza arrancar si recibe DATABASE_MIGRATION_URL directamente (MEDIUM-04)", async () => {
    const port = 3183;
    const leakedMigSecret = "DirectLeakMigratorSecret999";
    const testEnv: NodeJS.ProcessEnv = {
      ...buildRuntimeTestEnv(port),
      DATABASE_MIGRATION_URL: `postgresql://turnosbahia_migrator:${leakedMigSecret}@127.0.0.1:54322/postgres`,
    };
    const child = spawn(process.execPath, [SERVER_JS], {
      cwd: STANDALONE_DIR,
      env: testEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    let stdout = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(
          new Error(
            "El servidor standalone no abortó el arranque pese a recibir DATABASE_MIGRATION_URL",
          ),
        );
      }, 10_000);

      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    const output = `${stdout}\n${stderr}`;
    expect(exitCode).toBe(1);
    expect(output).toContain("startup.runtime_env_invalid");
    expect(output).toContain("DATABASE_MIGRATION_URL");
    expect(output).not.toContain(leakedMigSecret);
    expect(output).not.toContain("postgresql://");
  });

  test("el lanzador aislado de Playwright impide que el servidor web herede DATABASE_MIGRATION_URL del proceso padre (MEDIUM-04)", async () => {
    const port = 3184;
    const realDatabaseUrl = process.env.DATABASE_URL;
    expect(realDatabaseUrl).toBeTruthy();

    const parentEnv: NodeJS.ProcessEnv = {
      ...buildRuntimeTestEnv(port, {
        DATABASE_URL: realDatabaseUrl,
      }),
      // Simulamos un proceso padre contaminado con DATABASE_MIGRATION_URL y SUPABASE_ADMIN_DB_URL
      DATABASE_MIGRATION_URL:
        "postgresql://turnosbahia_migrator:ParentSentinelSecret999@127.0.0.1:54322/postgres",
      SUPABASE_ADMIN_DB_URL:
        "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    };

    const child = spawn(process.execPath, [ISOLATED_LAUNCHER], {
      cwd: process.cwd(),
      env: parentEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const response = await waitForHttp(`http://127.0.0.1:${port}/api/health`);
      const body = (await response.json()) as {
        status: string;
        checks: { database: string };
      };
      // Si el servidor hubiera heredado DATABASE_MIGRATION_URL habría abortado en instrumentation.ts (exit 1).
      expect(response.status).toBe(200);
      expect(body.status).toBe("ok");
      expect(body.checks.database).toBe("ok");
    } finally {
      child.kill("SIGTERM");
    }
  });
});
