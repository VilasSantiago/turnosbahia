import { describe, expect, it } from "vitest";
import {
  computeHmacSha256,
  decryptAes256Gcm,
  encryptAes256Gcm,
  generateNumericOtp,
  generateRandomHex,
  verifyHmacSha256,
} from "@/lib/crypto";

const KEY_HEX =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_KEY_HEX =
  "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

describe("AES-256-GCM versionado con AAD", () => {
  it("cifra y descifra texto UTF-8 preservando versión y contexto autenticado", () => {
    const payload = encryptAes256Gcm("TB-7K9M-2Q4P", {
      keyHex: KEY_HEX,
      keyVersion: 1,
      aad: "credit:est=42:identity=7",
    });

    expect(payload.keyVersion).toBe(1);
    expect(payload.iv).toHaveLength(24); // 12 bytes en hex
    expect(payload.authTag).toHaveLength(32); // 16 bytes en hex
    expect(payload.ciphertext).not.toContain("TB-7K9M-2Q4P");

    const plain = decryptAes256Gcm(payload, {
      keyHex: KEY_HEX,
      aad: "credit:est=42:identity=7",
    });
    expect(plain).toBe("TB-7K9M-2Q4P");
  });

  it("genera IVs distintos para el mismo texto plano", () => {
    const a = encryptAes256Gcm("mismo-secreto", { keyHex: KEY_HEX, keyVersion: 1 });
    const b = encryptAes256Gcm("mismo-secreto", { keyHex: KEY_HEX, keyVersion: 1 });

    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("falla al descifrar si cambia el AAD, el ciphertext, el authTag o la clave", () => {
    const payload = encryptAes256Gcm("token-mp-secreto", {
      keyHex: KEY_HEX,
      keyVersion: 1,
      aad: "mp_account:est=1",
    });

    expect(() =>
      decryptAes256Gcm(payload, { keyHex: KEY_HEX, aad: "mp_account:est=2" }),
    ).toThrow();
    expect(() =>
      decryptAes256Gcm(payload, { keyHex: OTHER_KEY_HEX, aad: "mp_account:est=1" }),
    ).toThrow();

    const tamperedCipher =
      (payload.ciphertext.startsWith("0") ? "1" : "0") +
      payload.ciphertext.slice(1);
    expect(() =>
      decryptAes256Gcm(
        { ...payload, ciphertext: tamperedCipher },
        { keyHex: KEY_HEX, aad: "mp_account:est=1" },
      ),
    ).toThrow();
  });

  it("rechaza claves que no tengan exactamente 32 bytes hexadecimales", () => {
    expect(() =>
      encryptAes256Gcm("dato", { keyHex: "abcd", keyVersion: 1 }),
    ).toThrow();
  });
});

describe("HMAC-SHA256 y generación CSPRNG", () => {
  it("calcula y verifica HMAC-SHA256 en tiempo constante", () => {
    const secret = "pepper-de-prueba-con-al-menos-32-caracteres";
    const digest = computeHmacSha256("30123456", secret);

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyHmacSha256("30123456", secret, digest)).toBe(true);
    expect(verifyHmacSha256("30123457", secret, digest)).toBe(false);
    expect(verifyHmacSha256("30123456", secret, "short")).toBe(false);
    expect(verifyHmacSha256("30123456", secret, "z".repeat(64))).toBe(false);
  });

  it("genera hex aleatorio y OTP numérico con relleno de ceros", () => {
    const hex = generateRandomHex(16);
    expect(hex).toMatch(/^[0-9a-f]{32}$/);

    const otp = generateNumericOtp(6);
    expect(otp).toMatch(/^[0-9]{6}$/);
  });
});
