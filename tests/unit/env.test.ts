import { describe, expect, it } from "vitest";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { TEST_MIGRATION_ENV, TEST_UNIT_ENV } from "../setup/unit-env";

describe("parseRuntimeEnv (fail-fast y separación H-02)", () => {
  it("normaliza el dominio de prueba de los avisos de alta", () => {
    const env = parseRuntimeEnv({ ...TEST_UNIT_ENV, ADMIN_NOTIFICATION_EMAIL: " Admin@Example.TEST " });
    expect(env.ADMIN_NOTIFICATION_EMAIL).toBe("admin@example.test");
  });

  it("valida configuración runtime completa sin requerir DATABASE_MIGRATION_URL", () => {
    const parsed = parseRuntimeEnv({ ...TEST_UNIT_ENV });

    expect(parsed.NODE_ENV).toBe("test");
    expect(parsed.APP_URL).toBe("http://localhost:3000");
    expect(parsed.DATABASE_URL).toBe(TEST_UNIT_ENV.DATABASE_URL);
    expect(parsed.ENCRYPTION_KEY_VERSION).toBe(1);
    expect("DATABASE_MIGRATION_URL" in parsed).toBe(false);
  });

  it("falla al iniciar cuando falta cualquier variable crítica", () => {
    const requiredKeys = [
      "APP_URL",
      "DATABASE_URL",
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "ENCRYPTION_KEY",
      "DNI_PEPPER",
      "OTP_PEPPER",
      "CREDIT_PEPPER",
      "PORTAL_SESSION_SECRET",
      "CRON_SECRET",
    ] as const;

    for (const key of requiredKeys) {
      const incomplete: Record<string, string | undefined> = { ...TEST_UNIT_ENV };
      delete incomplete[key];

      expect(() => parseRuntimeEnv(incomplete), `debe fallar sin ${key}`).toThrow();
    }
  });

  it("rechaza ENCRYPTION_KEY que no tenga exactamente 64 caracteres hexadecimales", () => {
    expect(() =>
      parseRuntimeEnv({ ...TEST_UNIT_ENV, ENCRYPTION_KEY: "not-valid-hex" }),
    ).toThrow();
    expect(() =>
      parseRuntimeEnv({ ...TEST_UNIT_ENV, ENCRYPTION_KEY: "ab".repeat(31) }),
    ).toThrow();
  });

  it("rechaza ENCRYPTION_KEY_VERSION menor a 1 o no entero", () => {
    expect(() =>
      parseRuntimeEnv({ ...TEST_UNIT_ENV, ENCRYPTION_KEY_VERSION: "0" }),
    ).toThrow();
    expect(() =>
      parseRuntimeEnv({ ...TEST_UNIT_ENV, ENCRYPTION_KEY_VERSION: "1.5" }),
    ).toThrow();
  });

  it("rechaza peppers y secretos de menos de 32 caracteres", () => {
    expect(() =>
      parseRuntimeEnv({ ...TEST_UNIT_ENV, DNI_PEPPER: "corto" }),
    ).toThrow();
    expect(() =>
      parseRuntimeEnv({ ...TEST_UNIT_ENV, CRON_SECRET: "1234567890" }),
    ).toThrow();
  });

  it("rechaza DATABASE_URL con esquema no PostgreSQL", () => {
    expect(() =>
      parseRuntimeEnv({ ...TEST_UNIT_ENV, DATABASE_URL: "mysql://user@localhost/db" }),
    ).toThrow();
  });

  it("acepta NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY o fallback compatible NEXT_PUBLIC_SUPABASE_ANON_KEY", () => {
    const withPublishable = parseRuntimeEnv({ ...TEST_UNIT_ENV });
    expect(withPublishable.SUPABASE_PUBLIC_KEY).toBe(
      TEST_UNIT_ENV.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    );

    const legacyOnly: Record<string, string | undefined> = {
      ...TEST_UNIT_ENV,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "legacy-anon-key-value",
    };
    delete legacyOnly.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

    const withAnon = parseRuntimeEnv(legacyOnly);
    expect(withAnon.SUPABASE_PUBLIC_KEY).toBe("legacy-anon-key-value");
  });

  it("rechaza claves privilegiadas (sb_secret_* o JWT service_role) en variables públicas (MEDIUM-04)", () => {
    const fakeServiceRoleJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
        "base64url",
      ),
      Buffer.from(
        JSON.stringify({ iss: "supabase", role: "service_role" }),
      ).toString("base64url"),
      "signature_placeholder_not_real",
    ].join(".");

    const fakeAdminJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
        "base64url",
      ),
      Buffer.from(
        JSON.stringify({ iss: "supabase", role: "supabase_admin" }),
      ).toString("base64url"),
      "signature_placeholder_not_real",
    ].join(".");

    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
          "sb_secret_prohibited_example_key_123456",
      }),
    ).toThrow(/privilegiada|pública/i);

    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: fakeServiceRoleJwt,
      }),
    ).toThrow(/privilegiada|pública/i);

    // Incluso si PUBLISHABLE_KEY es válida, no debe admitirse una clave privilegiada en ANON_KEY
    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeServiceRoleJwt,
      }),
    ).toThrow(/privilegiada|pública/i);

    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeAdminJwt,
      }),
    ).toThrow(/privilegiada|pública/i);

    // Un JWT con role: "anon" sí sigue siendo admitido por compatibilidad
    const fakeAnonJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
        "base64url",
      ),
      Buffer.from(JSON.stringify({ iss: "supabase", role: "anon" })).toString(
        "base64url",
      ),
      "signature_placeholder_not_real",
    ].join(".");
    const parsedAnon = parseRuntimeEnv({
      ...TEST_UNIT_ENV,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeAnonJwt,
    });
    expect(parsedAnon.SUPABASE_PUBLIC_KEY).toBe(fakeAnonJwt);
  });

  it("exige HTTPS en APP_URL y NEXT_PUBLIC_SUPABASE_URL para entornos no locales (MEDIUM-04)", () => {
    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        NODE_ENV: "production",
        APP_URL: "http://turnosbahia.com.ar",
        NEXT_PUBLIC_SUPABASE_URL: "https://proyecto.supabase.co",
      }),
    ).toThrow(/HTTPS/i);

    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        NODE_ENV: "production",
        APP_URL: "https://turnosbahia.com.ar",
        NEXT_PUBLIC_SUPABASE_URL: "http://proyecto.supabase.co",
      }),
    ).toThrow(/HTTPS/i);

    // Rechaza credenciales embebidas en URL
    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        APP_URL: "https://user:pass@turnosbahia.com.ar",
      }),
    ).toThrow(/credenciales/i);

    // Entorno no local SIN proxy confiable debe fallar fail-fast (MEDIUM-01)
    expect(() =>
      parseRuntimeEnv({
        ...TEST_UNIT_ENV,
        NODE_ENV: "production",
        APP_URL: "https://turnosbahia.com.ar",
        NEXT_PUBLIC_SUPABASE_URL: "https://proyecto.supabase.co",
      }),
    ).toThrow(/TRUSTED_PROXY_MODE/i);

    // Entorno no local con HTTPS + Vercel (VERCEL=1) o reverse_proxy es válido
    const prodVercel = parseRuntimeEnv({
      ...TEST_UNIT_ENV,
      NODE_ENV: "production",
      VERCEL: "1",
      APP_URL: "https://turnosbahia.com.ar",
      NEXT_PUBLIC_SUPABASE_URL: "https://proyecto.supabase.co",
    });
    expect(prodVercel.APP_URL).toBe("https://turnosbahia.com.ar");
    expect(prodVercel.TRUSTED_PROXY_MODE).toBe("vercel");

    const prodReverseProxy = parseRuntimeEnv({
      ...TEST_UNIT_ENV,
      NODE_ENV: "production",
      TRUSTED_PROXY_MODE: "reverse_proxy",
      TRUSTED_PROXY_HOPS: "2",
      APP_URL: "https://turnosbahia.com.ar",
      NEXT_PUBLIC_SUPABASE_URL: "https://proyecto.supabase.co",
    });
    expect(prodReverseProxy.TRUSTED_PROXY_MODE).toBe("reverse_proxy");
    expect(prodReverseProxy.TRUSTED_PROXY_HOPS).toBe(2);

    // Loopback local sigue permitiendo HTTP y TRUSTED_PROXY_MODE=none en local/CI standalone
    const localProd = parseRuntimeEnv({
      ...TEST_UNIT_ENV,
      NODE_ENV: "production",
      APP_URL: "http://127.0.0.1:3100",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    });
    expect(localProd.APP_URL).toBe("http://127.0.0.1:3100");
    expect(localProd.TRUSTED_PROXY_MODE).toBe("none");
  });
});

describe("parseMigrationEnv (aislamiento de credenciales migradoras H-02)", () => {
  it("valida DATABASE_MIGRATION_URL independientemente de DATABASE_URL", () => {
    const parsed = parseMigrationEnv({ ...TEST_MIGRATION_ENV });

    expect(parsed.DATABASE_MIGRATION_URL).toBe(
      TEST_MIGRATION_ENV.DATABASE_MIGRATION_URL,
    );
  });

  it("falla si falta DATABASE_MIGRATION_URL aunque exista DATABASE_URL", () => {
    expect(() =>
      parseMigrationEnv({ DATABASE_URL: TEST_UNIT_ENV.DATABASE_URL }),
    ).toThrow();
  });

  it("rechaza DATABASE_MIGRATION_URL con protocolo inválido", () => {
    expect(() =>
      parseMigrationEnv({ DATABASE_MIGRATION_URL: "http://localhost:54322" }),
    ).toThrow();
  });
});
