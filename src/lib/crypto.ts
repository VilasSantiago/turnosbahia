import "server-only";
import crypto from "node:crypto";

const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const HEX_REGEX = /^[0-9a-fA-F]+$/;
const IV_BYTES = 12; // 96-bit recomendado por NIST para AES-GCM
const AUTH_TAG_BYTES = 16; // 128-bit tag autenticado

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

function parseAes256Key(keyHex: string): Buffer {
  if (!HEX_KEY_REGEX.test(keyHex)) {
    throw new Error(
      "La clave AES-256-GCM debe tener exactamente 64 caracteres hexadecimales (32 bytes)",
    );
  }
  return Buffer.from(keyHex, "hex");
}

export function encryptAes256Gcm(
  plaintext: string,
  options: { keyHex: string; keyVersion: number; aad?: string },
): EncryptedPayload {
  if (!Number.isInteger(options.keyVersion) || options.keyVersion < 1) {
    throw new Error("keyVersion debe ser un entero positivo");
  }

  const key = parseAes256Key(options.keyHex);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  if (options.aad !== undefined) {
    cipher.setAAD(Buffer.from(options.aad, "utf8"));
  }

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString("hex"),
    iv: iv.toString("hex"),
    authTag: authTag.toString("hex"),
    keyVersion: options.keyVersion,
  };
}

export function decryptAes256Gcm(
  payload: EncryptedPayload,
  options: { keyHex: string; aad?: string },
): string {
  const key = parseAes256Key(options.keyHex);
  const iv = Buffer.from(payload.iv, "hex");
  const authTag = Buffer.from(payload.authTag, "hex");
  const ciphertext = Buffer.from(payload.ciphertext, "hex");

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error("Payload cifrado inválido");
  }

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  if (options.aad !== undefined) {
    decipher.setAAD(Buffer.from(options.aad, "utf8"));
  }

  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

export function computeHmacSha256(message: string, secret: string): string {
  if (!secret) {
    throw new Error("El secreto HMAC no puede estar vacío");
  }
  return crypto.createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

export function verifyHmacSha256(
  message: string,
  secret: string,
  providedHex: string,
): boolean {
  if (
    !providedHex ||
    providedHex.length !== 64 ||
    !HEX_REGEX.test(providedHex)
  ) {
    return false;
  }

  const expected = Buffer.from(computeHmacSha256(message, secret), "hex");
  const provided = Buffer.from(providedHex, "hex");

  if (expected.length !== provided.length) {
    return false;
  }

  return crypto.timingSafeEqual(expected, provided);
}

export function generateRandomHex(bytes: number): string {
  if (!Number.isInteger(bytes) || bytes < 1) {
    throw new Error("bytes debe ser un entero positivo");
  }
  return crypto.randomBytes(bytes).toString("hex");
}

export function generateNumericOtp(digits = 6): string {
  if (!Number.isInteger(digits) || digits < 4 || digits > 10) {
    throw new Error("digits debe estar entre 4 y 10");
  }
  const max = 10 ** digits;
  return crypto.randomInt(0, max).toString().padStart(digits, "0");
}
