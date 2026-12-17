import "server-only";
import crypto from "node:crypto";

function sha256Buffer(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/**
 * Verifica el encabezado `Authorization: Bearer <CRON_SECRET>` en tiempo constante
 * comparando digests SHA-256 mediante `crypto.timingSafeEqual` (evita fugas por longitud).
 */
export function verifyCronAuthorizationHeader(
  authorizationHeader: string | null,
  expectedSecret: string,
): boolean {
  if (!authorizationHeader || !expectedSecret || expectedSecret.length < 32) {
    return false;
  }

  const match = /^Bearer\s+(\S+)$/.exec(authorizationHeader.trim());
  if (!match || !match[1]) {
    return false;
  }

  const providedToken = match[1];
  const expectedDigest = sha256Buffer(expectedSecret);
  const providedDigest = sha256Buffer(providedToken);

  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}
