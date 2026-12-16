import "server-only";
import net from "node:net";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { computeHmacSha256 } from "@/lib/crypto";
import { getRuntimeEnv, type TrustedProxyMode } from "@/lib/env";

export interface RateLimitInput {
  scope: string;
  identifier: string;
  maxAttempts: number;
  windowSeconds: number;
  secret?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  currentAttempts: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: Date;
}

export interface ExtractClientIpOptions {
  trustedProxyMode?: TrustedProxyMode;
  trustedProxyHops?: number;
  directSocketIp?: string | null;
}

/**
 * Valida y normaliza una dirección IPv4/IPv6 (incluyendo puerto opcional e
 * IPv4-mapped IPv6 `::ffff:a.b.c.d` -> IPv4 canónico, y compresión RFC 5952
 * en minúsculas para IPv6). Rechaza cualquier valor no válido (MEDIUM-01).
 */
export function normalizeIpAddress(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }

  let candidate = raw.trim();
  if (!candidate || candidate.length > 64 || candidate.includes("%")) {
    return null;
  }

  // Formato [IPv6] o [IPv6]:puerto
  if (candidate.startsWith("[")) {
    const closeIdx = candidate.indexOf("]");
    if (closeIdx === -1) {
      return null;
    }
    const rest = candidate.slice(closeIdx + 1);
    if (rest.length > 0) {
      if (!/^:\d{1,5}$/.test(rest)) {
        return null;
      }
      const port = Number(rest.slice(1));
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        return null;
      }
    }
    candidate = candidate.slice(1, closeIdx);
  } else {
    // Formato IPv4:puerto (exactamente un ':')
    const firstColon = candidate.indexOf(":");
    const lastColon = candidate.lastIndexOf(":");
    if (firstColon !== -1 && firstColon === lastColon) {
      const portPart = candidate.slice(firstColon + 1);
      if (!/^\d{1,5}$/.test(portPart)) {
        return null;
      }
      const port = Number(portPart);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        return null;
      }
      candidate = candidate.slice(0, firstColon);
    }
  }

  const version = net.isIP(candidate);
  if (version === 4) {
    return candidate;
  }

  if (version === 6) {
    try {
      const canonical = new URL(`http://[${candidate}]`).hostname
        .slice(1, -1)
        .toLowerCase();

      // WHATWG URL convierte ::ffff:a.b.c.d en ::ffff:xxxx:yyyy
      const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(
        canonical,
      );
      if (mappedHex && mappedHex[1] && mappedHex[2]) {
        const hi = Number.parseInt(mappedHex[1], 16);
        const lo = Number.parseInt(mappedHex[2], 16);
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }

      return canonical;
    } catch {
      return null;
    }
  }

  return null;
}

function extractRightmostForwardedIp(
  forwardedForHeader: string | null,
  hops: number,
): string | null {
  if (!forwardedForHeader) {
    return null;
  }
  const entries = forwardedForHeader
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    return null;
  }
  const safeHops = Math.max(1, Math.min(5, Math.trunc(hops)));
  const targetIndex = Math.max(0, entries.length - safeHops);
  return normalizeIpAddress(entries[targetIndex]);
}

/**
 * Genera una clave de bucket determinista sin almacenar IP ni email en texto claro.
 */
export function buildRateLimitBucketKey(
  scope: string,
  identifier: string,
  secret: string,
): string {
  const cleanScope = scope.trim().toLowerCase().replace(/[^a-z0-9:_-]/g, "");
  if (!cleanScope || cleanScope.length > 40) {
    throw new Error("scope de rate limit inválido");
  }
  const normalizedId = identifier.trim().toLowerCase();
  const digest = computeHmacSha256(
    `${cleanScope}:${normalizedId}`,
    secret,
  ).slice(0, 48);
  return `${cleanScope}:${digest}`;
}

/**
 * Extrae y normaliza la IP del cliente respetando estrictamente la frontera de
 * confianza configurada (`TRUSTED_PROXY_MODE`: `none` | `vercel` | `reverse_proxy`).
 * Nunca confía indiscriminadamente en headers suministrados por el cliente (MEDIUM-01).
 */
export function extractClientIp(
  headers: Pick<Headers, "get">,
  options?: ExtractClientIpOptions,
): string {
  let mode: TrustedProxyMode;
  let hops: number;

  if (options?.trustedProxyMode) {
    mode = options.trustedProxyMode;
    hops = options.trustedProxyHops ?? 1;
  } else {
    const env = getRuntimeEnv();
    mode = env.TRUSTED_PROXY_MODE;
    hops = options?.trustedProxyHops ?? env.TRUSTED_PROXY_HOPS;
  }

  if (mode === "none") {
    // MEDIUM-01: permitido únicamente en loopback local (en despliegues públicos
    // parseRuntimeEnv exige TRUSTED_PROXY_MODE=vercel o reverse_proxy fail-fast).
    // Nunca confía en headers X-Forwarded-For / X-Real-IP suministrados por el cliente.
    const socketIp = normalizeIpAddress(options?.directSocketIp);
    return socketIp ?? "127.0.0.1";
  }

  if (mode === "vercel") {
    const vercelIp = extractRightmostForwardedIp(
      headers.get("x-vercel-forwarded-for"),
      1,
    );
    if (vercelIp) {
      return vercelIp;
    }
    const realIp = normalizeIpAddress(headers.get("x-real-ip"));
    if (realIp) {
      return realIp;
    }
    const forwardedIp = extractRightmostForwardedIp(
      headers.get("x-forwarded-for"),
      1,
    );
    return forwardedIp ?? "untrusted";
  }

  // mode === "reverse_proxy": tomar el hop agregado por el proxy confiable desde la derecha
  const proxiedIp = extractRightmostForwardedIp(
    headers.get("x-forwarded-for"),
    hops,
  );
  return proxiedIp ?? "untrusted";
}

/**
 * Consume un intento de rate limiting de forma atómica en PostgreSQL (`private.consume_rate_limit`)
 * con expiración exacta de ventana y soporte multi-instancia (MEDIUM-04).
 */
export async function consumeRateLimit<TSchema extends Record<string, unknown>>(
  db: PostgresJsDatabase<TSchema>,
  input: RateLimitInput,
): Promise<RateLimitResult> {
  const secret = input.secret ?? getRuntimeEnv().PORTAL_SESSION_SECRET;
  const bucketKey = buildRateLimitBucketKey(
    input.scope,
    input.identifier,
    secret,
  );

  const rows = await db.execute(sql`
    SELECT
      allowed,
      current_attempts,
      remaining,
      retry_after_seconds,
      reset_at
    FROM private.consume_rate_limit(
      ${bucketKey},
      ${input.maxAttempts},
      ${input.windowSeconds}
    )
  `);

  const row = rows[0] as
    | {
        allowed: boolean;
        current_attempts: number;
        remaining: number;
        retry_after_seconds: number;
        reset_at: string | Date;
      }
    | undefined;

  if (!row) {
    throw new Error("No se obtuvo respuesta de private.consume_rate_limit");
  }

  return {
    allowed: Boolean(row.allowed),
    currentAttempts: Number(row.current_attempts),
    remaining: Number(row.remaining),
    retryAfterSeconds: Number(row.retry_after_seconds),
    resetAt: row.reset_at instanceof Date ? row.reset_at : new Date(row.reset_at),
  };
}
