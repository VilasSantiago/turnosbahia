import { describe, expect, it } from "vitest";
import {
  createLogger,
  redactSensitiveData,
  redactStringSecrets,
  toSafeErrorMetadata,
} from "@/lib/logger";

describe("logger estructurado y redacción integral de PII/secretos (HIGH-03)", () => {
  it("redacta todas las claves sensibles del proyecto y sus variantes anidadas", () => {
    const redacted = redactSensitiveData({
      requestId: "req-123",
      keyVersion: 1,
      idempotencyKey: "idem-001",
      ENCRYPTION_KEY:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      encryptionKey: "alt-encryption-key-value",
      "encryption-key": "kebab-encryption-key",
      DATABASE_MIGRATION_URL:
        "postgresql://turnosbahia_migrator:migpass@127.0.0.1:54322/postgres",
      databaseMigrationUrl: "postgresql://mig:secret2@host/db",
      DATABASE_URL:
        "postgresql://turnosbahia_app:apppass@127.0.0.1:54322/postgres",
      SUPABASE_ADMIN_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      CREDIT_PEPPER: "credit-pepper-super-secreto-32chars!",
      DNI_PEPPER: "dni-pepper-super-secreto-32chars!!!",
      OTP_PEPPER: "otp-pepper-super-secreto-32chars!!!",
      PORTAL_SESSION_SECRET: "portal-session-secret-32chars!!!!!!",
      CRON_SECRET: "cron-secret-value-32chars!!!!!!!!!!",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key-secret",
      RESEND_API_KEY: "re_test_123456789",
      MP_CLIENT_SECRET: "mp-client-secret-xyz",
      codeVerifier: "secret-verifier-test",
      MP_WEBHOOK_SECRET: "mp-webhook-secret-xyz",
      user: {
        dni: "30123456",
        dniHash: "abcd1234",
        email: "cliente@example.com",
        phone: "+5492914000000",
        displayName: "Ana",
      },
      headers: {
        Authorization: "Bearer secreto-token",
        Cookie: "session=xyz",
        "x-signature": "ts=123,v1=deadbeef",
      },
      tokens: [
        {
          access_token: "mp-access",
          refresh_token: "mp-refresh",
          otp: "123456",
          authTag: "aabbccdd",
          ciphertext: "eeff0011",
        },
      ],
      creditCode: "TB-1234-5678",
      status: "confirmed",
    }) as Record<string, unknown>;

    const serialized = JSON.stringify(redacted);
    const mustNotAppear = [
      "0123456789abcdef0123456789abcdef",
      "alt-encryption-key-value",
      "kebab-encryption-key",
      "migpass",
      "secret2",
      "apppass",
      "postgres:postgres",
      "credit-pepper-super-secreto",
      "dni-pepper-super-secreto",
      "otp-pepper-super-secreto",
      "portal-session-secret",
      "cron-secret-value",
      "service-role-key-secret",
      "re_test_123456789",
      "mp-client-secret-xyz",
      "mp-webhook-secret-xyz",
      "secret-verifier-test",
      "30123456",
      "abcd1234",
      "cliente@example.com",
      "+5492914000000",
      "Bearer secreto-token",
      "session=xyz",
      "deadbeef",
      "mp-access",
      "mp-refresh",
      "123456",
      "aabbccdd",
      "eeff0011",
      "TB-1234-5678",
    ];

    for (const leaked of mustNotAppear) {
      expect(serialized).not.toContain(leaked);
    }

    // Campos seguros y útiles de observabilidad se conservan
    expect(redacted.requestId).toBe("req-123");
    expect(redacted.keyVersion).toBe(1);
    expect(redacted.idempotencyKey).toBe("idem-001");
    expect(redacted.status).toBe("confirmed");
  });

  it("sanitiza secretos y PII embebidos dentro de Error.message y Error.cause", () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => lines.push(line) });

    const rootCause = new Error(
      "connect failed for postgresql://turnosbahia_migrator:TopSecret99@127.0.0.1:54322/postgres with ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    const outer = new Error(
      "Auth failed for cliente@bahia.example.com Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig98765 CREDIT_PEPPER=my-credit-pepper-secret credit TB-9X4K-2M7P",
      { cause: rootCause },
    );

    logger.error("operation.failed", { err: outer });

    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).not.toContain("TopSecret99");
    expect(line).not.toContain("turnosbahia_migrator:TopSecret99");
    expect(line).not.toContain(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    expect(line).not.toContain("cliente@bahia.example.com");
    expect(line).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(line).not.toContain("my-credit-pepper-secret");
    expect(line).not.toContain("TB-9X4K-2M7P");
    expect(line).not.toContain("stack");
  });

  it("sanitiza cadenas libres con credenciales, JWTs o asignaciones clave=valor", () => {
    const clean = redactStringSecrets(
      "DATABASE_MIGRATION_URL=postgresql://u:p@host:5432/db token=abc123456",
    );
    expect(clean).not.toContain("u:p@host");
    expect(clean).not.toContain("abc123456");
  });

  it("emite JSON de una línea con timestamp, level y message redactado", () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => lines.push(line) });

    logger.info("booking.created", {
      bookingPublicId: "pub-1",
      password: "super-secret-password",
      DATABASE_MIGRATION_URL: "postgresql://user:pass@host/db",
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.level).toBe("info");
    expect(parsed.message).toBe("booking.created");
    expect(typeof parsed.timestamp).toBe("string");
    expect(lines[0]).not.toContain("super-secret-password");
    expect(lines[0]).not.toContain("postgresql://user:pass@host/db");
  });

  it("redacta secretos y PII dentro de JSON serializado embebido en Error.message y cadenas libres", () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => lines.push(line) });

    const serializedPayload = JSON.stringify({
      requestId: "req-json-1",
      keyVersion: 1,
      ENCRYPTION_KEY: "raw-enc-key-not-hex",
      DATABASE_MIGRATION_URL:
        "postgresql://turnosbahia_migrator:JsonSecret99@127.0.0.1:54322/postgres",
      CREDIT_PEPPER: "json-credit-pepper-value",
      nested: {
        dni: "30999888",
        phone: "+5492915551111",
        access_token: "mp_access_json_secret",
        creditCode: "TB-4K7M-9P2Q",
        password: "pass with spaces!",
      },
    });
    const escapedSnippet =
      'escaped {\\"secret\\":\\"escaped-secret-val\\",\\"otp\\":\\"654321\\"}';
    const truncatedJson =
      'partial {"DATABASE_URL":"postgresql://app:TruncPwd@localhost/db","apiKey":"sk_trunc_999","dni":"31222333"';

    const err = new Error(
      `Upstream failed: ${serializedPayload} | ${escapedSnippet} | ${truncatedJson}`,
    );

    logger.error("upstream.failed", { err });

    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    const forbidden = [
      "raw-enc-key-not-hex",
      "JsonSecret99",
      "json-credit-pepper-value",
      "30999888",
      "+5492915551111",
      "mp_access_json_secret",
      "TB-4K7M-9P2Q",
      "pass with spaces!",
      "escaped-secret-val",
      "654321",
      "TruncPwd",
      "sk_trunc_999",
      "31222333",
    ];
    for (const secret of forbidden) {
      expect(line, `no debe filtrar ${secret}`).not.toContain(secret);
    }
    expect(line).toContain("req-json-1");
  });

  it("redacta errores anidados (AggregateError, Error.cause multinivel) y descarta propiedades arbitrarias sensibles de Error", () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => lines.push(line) });

    const level3 = new Error(
      'Driver detail: {"password":"lvl3-password","CREDIT_PEPPER":"lvl3-pepper"}',
    );
    const level2 = new Error("Mid failure", {
      cause: {
        ENCRYPTION_KEY: "lvl2-enc-key",
        inner: level3,
      },
    });
    const aggregate = new AggregateError(
      [
        level2,
        new Error('Child JSON {"refresh_token":"agg-refresh-tok","dni":"28111222"}'),
      ],
      'Outer failure {"authorization":"Bearer agg-bearer-tok"}',
    );
    Object.assign(aggregate, {
      code: "23P01",
      detail: "Key (dni)=(28111222) already exists",
      parameters: ["secret-param-value"],
      config: { DATABASE_MIGRATION_URL: "postgresql://mig:AttachedPwd@host/db" },
    });

    logger.error("nested.failure", { error: aggregate });

    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    for (const leaked of [
      "lvl3-password",
      "lvl3-pepper",
      "lvl2-enc-key",
      "agg-refresh-tok",
      "28111222",
      "agg-bearer-tok",
      "secret-param-value",
      "AttachedPwd",
      "stack",
    ]) {
      expect(line, `no debe filtrar ${leaked}`).not.toContain(leaked);
    }
    expect(line).toContain("23P01");
  });

  it("toSafeErrorMetadata prioriza metadatos controlados sin exponer Error.message ni Error.cause crudos", () => {
    const cause = Object.assign(
      new Error('{"ENCRYPTION_KEY":"never-emit-me","dni":"30111222"}'),
      { code: "ECONNREFUSED" },
    );
    const err = Object.assign(
      new Error("Raw secret message with arbitrary unstructured text secret123"),
      { code: "TB-9A8B-7C6D", cause },
    );

    const meta = toSafeErrorMetadata(err);
    const serialized = JSON.stringify(meta);

    expect(meta.errorName).toBe("Error");
    // Un code con formato no técnico (como código de crédito) NO debe pasar el filtro de errorCode seguro
    expect(meta.errorCode).toBeUndefined();
    expect(meta.causeErrorCode).toBe("ECONNREFUSED");
    expect(serialized).not.toContain("never-emit-me");
    expect(serialized).not.toContain("30111222");
    expect(serialized).not.toContain("secret123");
    expect(serialized).not.toContain("TB-9A8B-7C6D");
  });

  it("redacta secretos TOTP, códigos QR data:image/svg+xml y URIs otpauth:// (Fase 2.2)", () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => lines.push(line) });

    const fakeTotpSecret = "JBSWY3DPEHPK3PXPSECRET";
    const fakeOtpAuthUri = `otpauth://totp/Turnos%20Bahia:admin@bahia.test?secret=${fakeTotpSecret}&issuer=Turnos%20Bahia`;
    const fakeQrSvg =
      "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==";

    logger.warn("mfa.debug_attempt", {
      totp: fakeTotpSecret,
      qr_code: fakeQrSvg,
      qrCode: fakeQrSvg,
      otpauthUri: fakeOtpAuthUri,
      nested: {
        message: `Enroll URI ${fakeOtpAuthUri} QR ${fakeQrSvg}`,
      },
      err: new Error(`MFA fail: ${fakeOtpAuthUri} | ${fakeQrSvg}`),
      factorId: "factor-safe-id-1",
    });

    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).not.toContain(fakeTotpSecret);
    expect(line).not.toContain("otpauth://");
    expect(line).not.toContain("data:image/svg+xml");
    expect(line).not.toContain("PHN2Zy");
    expect(line).toContain("factor-safe-id-1");
  });
});
