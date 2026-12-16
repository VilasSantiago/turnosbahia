import "server-only";
import {
  computeHmacSha256,
  generateRandomHex,
  verifyHmacSha256,
} from "@/lib/crypto";

export const RECOVERY_PROOF_COOKIE_NAME = "tb_recovery_proof";
export const RECOVERY_PROOF_TTL_SECONDS = 600; // 10 minutos
export const RECOVERY_INTENT_COOKIE_NAME = "tb_recovery_intent";
export const RECOVERY_INTENT_TTL_SECONDS = 1800; // 30 minutos

const INTENT_VERSION = "v1";
const PROOF_VERSION = "v2";
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_NONCE_REGEX = /^[0-9a-f]{32}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

function buildSigningMessage(
  userId: string,
  sessionId: string,
  expUnixSec: number,
  nonceHex: string,
): string {
  return `recovery:${PROOF_VERSION}:${userId}:${sessionId}:${expUnixSec}:${nonceHex}`;
}

function buildIntentSigningMessage(
  emailHashHex: string,
  expUnixSec: number,
  nonceHex: string,
): string {
  return `recovery-intent:${INTENT_VERSION}:${emailHashHex}:${expUnixSec}:${nonceHex}`;
}

/**
 * Calcula el digest HMAC-SHA256 (64 hex chars) que se almacena en
 * `private.recovery_authorizations.token_hash` sin guardar jamás el token en claro.
 */
export function hashRecoveryProofToken(token: string, secret: string): string {
  return computeHmacSha256(`recovery-auth-hash:${PROOF_VERSION}:${token}`, secret);
}

/**
 * Emite una cookie firmada que vincula el navegador que inició `/recuperar` con el
 * correo solicitado (impide manipular un enlace de signup cambiando `?flow=recovery`).
 */
export function createRecoveryIntentToken(params: {
  emailNormalized: string;
  secret: string;
  nowMs?: number;
  ttlSeconds?: number;
}): string {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = params.ttlSeconds ?? RECOVERY_INTENT_TTL_SECONDS;
  const expUnixSec = nowSec + ttl;
  const nonceHex = generateRandomHex(16);
  const emailHashHex = computeHmacSha256(
    params.emailNormalized.trim().toLowerCase(),
    params.secret,
  );
  const signature = computeHmacSha256(
    buildIntentSigningMessage(emailHashHex, expUnixSec, nonceHex),
    params.secret,
  );
  return `${INTENT_VERSION}.${emailHashHex}.${expUnixSec}.${nonceHex}.${signature}`;
}

export function verifyRecoveryIntentToken(
  token: string | undefined | null,
  params: {
    expectedEmailNormalized: string;
    secret: string;
    nowMs?: number;
  },
): boolean {
  if (!token || typeof token !== "string") {
    return false;
  }
  const parts = token.split(".");
  if (parts.length !== 5) {
    return false;
  }
  const [version, emailHashHex, expStr, nonceHex, providedSig] = parts;
  if (
    version !== INTENT_VERSION ||
    !emailHashHex ||
    !expStr ||
    !nonceHex ||
    !providedSig ||
    !HEX_NONCE_REGEX.test(nonceHex)
  ) {
    return false;
  }

  const expUnixSec = Number(expStr);
  if (!Number.isSafeInteger(expUnixSec)) {
    return false;
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (expUnixSec <= nowSec) {
    return false;
  }

  const expectedHash = computeHmacSha256(
    params.expectedEmailNormalized.trim().toLowerCase(),
    params.secret,
  );
  if (emailHashHex !== expectedHash) {
    return false;
  }

  return verifyHmacSha256(
    buildIntentSigningMessage(emailHashHex, expUnixSec, nonceHex),
    params.secret,
    providedSig,
  );
}

/**
 * Emite una prueba efímera firmada con HMAC-SHA256 ligada estrictamente tanto a
 * `userId` como a `sessionId` verificados de la sesión de recuperación (HIGH-01).
 */
export function createRecoveryProofToken(params: {
  userId: string;
  sessionId: string;
  secret: string;
  nowMs?: number;
  ttlSeconds?: number;
}): string {
  if (!UUID_REGEX.test(params.userId)) {
    throw new Error("userId inválido para emitir prueba de recuperación");
  }
  if (!UUID_REGEX.test(params.sessionId)) {
    throw new Error("sessionId inválido para emitir prueba de recuperación");
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = params.ttlSeconds ?? RECOVERY_PROOF_TTL_SECONDS;
  const expUnixSec = nowSec + ttl;
  const nonceHex = generateRandomHex(16);
  const signature = computeHmacSha256(
    buildSigningMessage(params.userId, params.sessionId, expUnixSec, nonceHex),
    params.secret,
  );
  return `${PROOF_VERSION}.${params.userId}.${params.sessionId}.${expUnixSec}.${nonceHex}.${signature}`;
}

/**
 * Verifica firma HMAC en tiempo constante, vigencia y correspondencia exacta con
 * `expectedUserId` y `expectedSessionId` (HIGH-01).
 */
export function verifyRecoveryProofToken(
  token: string | undefined | null,
  params: {
    expectedUserId: string;
    expectedSessionId: string;
    secret: string;
    nowMs?: number;
  },
): boolean {
  if (!token || typeof token !== "string") {
    return false;
  }

  const parts = token.split(".");
  if (parts.length !== 6) {
    return false;
  }

  const [version, userId, sessionId, expStr, nonceHex, providedSig] = parts;
  if (
    version !== PROOF_VERSION ||
    !userId ||
    !sessionId ||
    !expStr ||
    !nonceHex ||
    !providedSig
  ) {
    return false;
  }

  if (
    !UUID_REGEX.test(userId) ||
    !UUID_REGEX.test(sessionId) ||
    !HEX_NONCE_REGEX.test(nonceHex)
  ) {
    return false;
  }

  if (
    userId.toLowerCase() !== params.expectedUserId.toLowerCase() ||
    sessionId.toLowerCase() !== params.expectedSessionId.toLowerCase()
  ) {
    return false;
  }

  const expUnixSec = Number(expStr);
  if (!Number.isSafeInteger(expUnixSec)) {
    return false;
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (expUnixSec <= nowSec) {
    return false;
  }

  return verifyHmacSha256(
    buildSigningMessage(userId, sessionId, expUnixSec, nonceHex),
    params.secret,
    providedSig,
  );
}
