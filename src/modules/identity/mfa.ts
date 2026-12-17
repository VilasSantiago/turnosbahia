import "server-only";
import type { AMREntry, Factor } from "@supabase/supabase-js";
import { logger, toSafeErrorMetadata } from "@/lib/logger";

/** Ventana máxima de frescura de verificación MFA para gestionar factores (15 min — HIGH-02). */
export const MFA_RECENT_VERIFICATION_MAX_AGE_SECONDS = 900;

/** Límite prudente de factores TOTP verificados por administrador (principal + respaldo — HIGH-01/HIGH-03). */
export const MAX_VERIFIED_ADMIN_TOTP_FACTORS = 2;

export interface SafeTotpFactorSummary {
  readonly id: string;
  readonly friendlyName: string;
  readonly createdAt: string;
  readonly status: "verified" | "unverified";
}

export type TotpFactorsInspectionResult =
  | {
      readonly ok: true;
      readonly verified: SafeTotpFactorSummary[];
      readonly unverified: SafeTotpFactorSummary[];
    }
  | {
      readonly ok: false;
    };

/**
 * Extrae el timestamp Unix (en segundos) de la última verificación TOTP/MFA
 * presente en el claim `amr` verificado criptográficamente (MEDIUM-03).
 */
export function extractLatestMfaTimestampUnixSec(
  amr: AMREntry[] | string[] | undefined,
): number | null {
  if (!Array.isArray(amr) || amr.length === 0) {
    return null;
  }

  let latest: number | null = null;
  for (const entry of amr) {
    if (typeof entry === "object" && entry !== null) {
      const method = String(entry.method ?? "").toLowerCase();
      if (method === "totp" || method === "mfa/totp") {
        const ts = Number(entry.timestamp);
        if (Number.isFinite(ts) && ts > 0 && (latest === null || ts > latest)) {
          latest = Math.floor(ts);
        }
      }
    }
  }
  return latest;
}

/**
 * Comprueba que el segundo factor haya sido verificado dentro de la ventana reciente
 * requerida para operaciones sensibles de gestión de factores (HIGH-02).
 */
export function isMfaVerificationRecent(
  mfaVerifiedAtUnixSec: number | null,
  nowMs = Date.now(),
  maxAgeSeconds = MFA_RECENT_VERIFICATION_MAX_AGE_SECONDS,
): boolean {
  if (mfaVerifiedAtUnixSec === null || !Number.isFinite(mfaVerifiedAtUnixSec)) {
    return false;
  }
  const nowSec = Math.floor(nowMs / 1000);
  const ageSec = nowSec - mfaVerifiedAtUnixSec;
  return ageSec >= -30 && ageSec <= maxAgeSeconds;
}

/**
 * Normaliza factores TOTP devueltos por Supabase Auth excluyendo cualquier dato sensible.
 * Clasifica estrictamente `status === "verified"` y `status === "unverified"`.
 */
export function summarizeTotpFactors(
  factors: readonly Factor[] | undefined,
): {
  verified: SafeTotpFactorSummary[];
  unverified: SafeTotpFactorSummary[];
} {
  const verified: SafeTotpFactorSummary[] = [];
  const unverified: SafeTotpFactorSummary[] = [];

  for (const factor of factors ?? []) {
    if (factor.factor_type !== "totp") {
      continue;
    }
    if (factor.status !== "verified" && factor.status !== "unverified") {
      continue;
    }
    const summary: SafeTotpFactorSummary = {
      id: factor.id,
      friendlyName: factor.friendly_name?.trim() || "Autenticador TOTP",
      createdAt: factor.created_at,
      status: factor.status,
    };
    if (summary.status === "verified") {
      verified.push(summary);
    } else {
      unverified.push(summary);
    }
  }

  return { verified, unverified };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidFactorRecord(value: unknown): value is Factor {
  if (!isRecord(value)) {
    return false;
  }
  if (
    !isNonEmptyString(value.id) ||
    !isNonEmptyString(value.factor_type) ||
    !isNonEmptyString(value.created_at)
  ) {
    return false;
  }
  if (value.status !== "verified" && value.status !== "unverified") {
    return false;
  }
  if (
    value.friendly_name !== undefined &&
    value.friendly_name !== null &&
    typeof value.friendly_name !== "string"
  ) {
    return false;
  }
  return true;
}

/**
 * Inspecciona en vivo los factores TOTP (`all` y `totp`, incluyendo `verified` y `unverified`)
 * desde Supabase Auth (`/auth/v1/user`), diferenciando explícitamente errores o respuestas
 * estructuralmente incompletas/inválidas del proveedor (`ok: false`, MEDIUM-01 / MEDIUM-03)
 * de una ausencia confirmada (`ok: true`, arrays vacíos).
 *
 * Nota HIGH-01: se eliminó cualquier limpieza automática indiscriminada de factores
 * `unverified`; el descarte de un enrolamiento abandonado exige confirmación explícita
 * de `factorId` ejecutada vía sesión efímera `AAL1` (`discardUnverifiedTotpFactorViaAal1`).
 */
export async function inspectTotpFactors(supabase: {
  auth: {
    mfa: {
      listFactors: () => Promise<{
        data: { all?: Factor[]; totp?: Factor[] } | null;
        error: unknown;
      }>;
    };
  };
}): Promise<TotpFactorsInspectionResult> {
  try {
    const res = await supabase.auth.mfa.listFactors();
    if (!isRecord(res)) {
      logger.warn("mfa.list_factors_invalid_envelope");
      return { ok: false };
    }

    const { data, error } = res;
    if (error || !isRecord(data)) {
      logger.warn("mfa.list_factors_failed", toSafeErrorMetadata(error));
      return { ok: false };
    }

    // MEDIUM-03: exigir estructura completa (`all` y `totp` como arrays válidos);
    // jamás degradar respuestas incompletas o malformadas a ausencia confirmada.
    if (!Array.isArray(data.all) || !Array.isArray(data.totp)) {
      logger.warn("mfa.list_factors_incomplete_payload", {
        hasAllArray: Array.isArray(data.all),
        hasTotpArray: Array.isArray(data.totp),
      });
      return { ok: false };
    }

    const seenAllIds = new Set<string>();
    const validatedAll: Factor[] = [];
    for (const item of data.all) {
      if (!isValidFactorRecord(item) || seenAllIds.has(item.id)) {
        logger.warn("mfa.list_factors_malformed_entry");
        return { ok: false };
      }
      seenAllIds.add(item.id);
      validatedAll.push(item);
    }

    const summary = summarizeTotpFactors(validatedAll);

    // Verificar consistencia estricta entre `data.totp` y los factores TOTP `verified` de `data.all`
    const verifiedIds = new Set(summary.verified.map((f) => f.id));
    const seenTotpIds = new Set<string>();
    for (const item of data.totp) {
      if (
        !isValidFactorRecord(item) ||
        item.factor_type !== "totp" ||
        item.status !== "verified" ||
        seenTotpIds.has(item.id) ||
        !verifiedIds.has(item.id)
      ) {
        logger.warn("mfa.list_factors_inconsistent_totp_payload");
        return { ok: false };
      }
      seenTotpIds.add(item.id);
    }

    if (seenTotpIds.size !== verifiedIds.size) {
      logger.warn("mfa.list_factors_totp_count_mismatch");
      return { ok: false };
    }

    return {
      ok: true,
      verified: summary.verified,
      unverified: summary.unverified,
    };
  } catch (err) {
    logger.warn("mfa.list_factors_unexpected_error", toSafeErrorMetadata(err));
    return { ok: false };
  }
}

const SVG_DATA_URI_PREFIX_REGEX = /^data:image\/svg\+xml(?:;[^,]*)?,/i;
const FORBIDDEN_SVG_CONTENT_REGEX =
  /<script\b|<foreignObject\b|\bon[a-z]+\s*=|javascript:/i;
/** GoTrue (SVGo) emite QR SVG de ~360 KB; 512 KB acota memoria sin rechazar QRs legítimos. */
const MAX_SAFE_QR_SVG_CHARS = 512_000;

/**
 * Valida el SVG QR devuelto por Supabase Auth y lo recodifica en base64 seguro
 * para `<img src="data:image/svg+xml;base64,...">`:
 * - Evita truncamientos en navegadores cuando el SVG contiene `#` sin codificar.
 * - Bloquea contenido SVG potencialmente peligroso (`<script>`, `onload=`, `javascript:`).
 * - Cumple estrictamente CSP (`img-src 'self' data: blob:`) sin `dangerouslySetInnerHTML`.
 */
export function toSafeSvgDataUri(
  rawQrCode: string | null | undefined,
): string | null {
  if (!rawQrCode || typeof rawQrCode !== "string") {
    return null;
  }

  const trimmed = rawQrCode.trim();
  let svgMarkup: string;

  if (SVG_DATA_URI_PREFIX_REGEX.test(trimmed)) {
    const commaIdx = trimmed.indexOf(",");
    const header = trimmed.slice(0, commaIdx).toLowerCase();
    const payload = trimmed.slice(commaIdx + 1);
    if (header.includes(";base64")) {
      svgMarkup = Buffer.from(payload, "base64").toString("utf8");
    } else {
      try {
        svgMarkup =
          payload.includes("%3C") || payload.includes("%3c")
            ? decodeURIComponent(payload)
            : payload;
      } catch {
        return null;
      }
    }
  } else if (trimmed.startsWith("<svg") || trimmed.startsWith("<?xml")) {
    svgMarkup = trimmed;
  } else {
    return null;
  }

  // GoTrue suele anteponer `<?xml version="1.0" ...?>` y/o comentarios XML antes de `<svg ...>`
  const normalizedSvg = svgMarkup
    .trim()
    .replace(/^<\?xml\b[^?]*\?>\s*/i, "")
    .replace(/^(?:<!--[\s\S]*?-->\s*)+/, "")
    .trim();
  if (
    !normalizedSvg.startsWith("<svg") ||
    !normalizedSvg.includes("</svg>") ||
    normalizedSvg.length > MAX_SAFE_QR_SVG_CHARS ||
    FORBIDDEN_SVG_CONTENT_REGEX.test(normalizedSvg)
  ) {
    return null;
  }

  return `data:image/svg+xml;base64,${Buffer.from(normalizedSvg, "utf8").toString("base64")}`;
}
