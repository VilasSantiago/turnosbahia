import { describe, expect, it } from "vitest";
import { parseRuntimeEnv } from "@/lib/env";
import { parseMigrationEnv } from "@/lib/env.migration";
import { TEST_MIGRATION_ENV, TEST_UNIT_ENV } from "../setup/unit-env";

describe("parseRuntimeEnv (fail-fast y separación H-02)", () => {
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
