import crypto from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * Decodifica una clave secreta Base32 (RFC 4648) sin dependencias externas.
 */
export function decodeBase32(encoded: string): Buffer {
  const normalized = encoded
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/[\s-]/g, "");

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of normalized) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Carácter Base32 inválido: ${ch}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Genera un código TOTP de 6 dígitos compatible con RFC 6238 (SHA-1, paso de 30s)
 * usando exclusivamente `node:crypto` (cero dependencias adicionales).
 */
export function generateTotpCode(
  base32Secret: string,
  options?: {
    timestampMs?: number;
    stepSeconds?: number;
    digits?: number;
  },
): string {
  const timestampMs = options?.timestampMs ?? Date.now();
  const stepSeconds = options?.stepSeconds ?? 30;
  const digits = options?.digits ?? 6;

  const key = decodeBase32(base32Secret);
  const counter = BigInt(Math.floor(timestampMs / 1000 / stepSeconds));
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(counter, 0);

  const hmac = crypto.createHmac("sha1", key).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binaryCode =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  const mod = 10 ** digits;
  return String(binaryCode % mod).padStart(digits, "0");
}
