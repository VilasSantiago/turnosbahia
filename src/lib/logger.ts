const REDACTED = "[REDACTED]";
const MAX_NESTING_DEPTH = 6;
const MAX_AGGREGATE_ERRORS = 10;
const MAX_REDACTED_MESSAGE_LENGTH = 1000;

const SAFE_KEY_ALLOWLIST = new Set([
  "keyversion",
  "encryptionkeyversion",
  "idempotencykey",
  "cachekey",
  "sortkey",
  "foreignkey",
  "primarykey",
]);

const SENSITIVE_KEY_SUBSTRINGS = [
  "dni",
  "email",
  "phone",
  "telefono",
  "otp",
  "totp",
  "qrcode",
  "otpauth",
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "verifier",
  "pepper",
  "authorization",
  "cookie",
  "apikey",
  "rolekey",
  "anonkey",
  "privatekey",
  "signingkey",
  "masterkey",
  "encryptionkey",
  "encryption",
  "creditcode",
  "connectionstring",
  "migrationurl",
  "databaseurl",
  "dburl",
  "credential",
  "signature",
  "authtag",
  "ciphertext",
  "jwt",
] as const;

const EXACT_SENSITIVE_KEYS = new Set(["code", "key", "iv", "salt", "hash"]);
const SAFE_SQLSTATE_REGEX = /^[0-9A-Z]{5}$/;
const SAFE_NODE_CODE_REGEX = /^(?:E[A-Z0-9_]{2,31}|ERR_[A-Z0-9_]{2,40})$/;
const SAFE_FIELD_NAME_REGEX = /^[A-Za-z0-9_.-]{1,64}$/;

function isSafeTechnicalErrorCode(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  return SAFE_SQLSTATE_REGEX.test(value) || SAFE_NODE_CODE_REGEX.test(value);
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SAFE_KEY_ALLOWLIST.has(normalized)) {
    return false;
  }
  if (EXACT_SENSITIVE_KEYS.has(normalized)) {
    return true;
  }
  if (
    (normalized.includes("database") || normalized.includes("db")) &&
    normalized.includes("url")
  ) {
    return true;
  }
  if (normalized.endsWith("key")) {
    return true;
  }
  return SENSITIVE_KEY_SUBSTRINGS.some((pattern) =>
    normalized.includes(pattern),
  );
}

function findMatchingJsonEnd(input: string, startIndex: number): number {
  const openChar = input[startIndex];
  const closeChar = openChar === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIndex; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function redactEmbeddedJsonSegments(
  input: string,
  seen: WeakSet<object>,
  depth: number,
): string {
  if (depth >= MAX_NESTING_DEPTH || (!input.includes("{") && !input.includes("["))) {
    return input;
  }

  let output = "";
  let cursor = 0;

  while (cursor < input.length) {
    const nextBrace = input.indexOf("{", cursor);
    const nextBracket = input.indexOf("[", cursor);
    let start = -1;
    if (nextBrace !== -1 && nextBracket !== -1) {
      start = Math.min(nextBrace, nextBracket);
    } else {
      start = nextBrace !== -1 ? nextBrace : nextBracket;
    }

    if (start === -1) {
      output += input.slice(cursor);
      break;
    }

    output += input.slice(cursor, start);
    const end = findMatchingJsonEnd(input, start);
    if (end === -1) {
      output += input.slice(start);
      break;
    }

    const candidate = input.slice(start, end + 1);
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object") {
        const sanitized = redactValue(parsed, seen, depth + 1);
        output += JSON.stringify(sanitized);
        cursor = end + 1;
        continue;
      }
    } catch {
      // No es JSON válido: continuar escaneo para cubrir segmentos internos o parciales
    }

    output += input[start];
    cursor = start + 1;
  }

  return output;
}

function redactKeyValuePatterns(input: string): string {
  return (
    input
      // JSON con comillas escapadas: \"secret\":\"valor\" o \"otp\":123456
      .replace(
        /\\"([A-Za-z0-9_.-]+)\\"\s*:\s*(?:\\"(?:\\\\.|[^"\\])*\\"|[^\s,}\]]+)/g,
        (match, key: string) =>
          isSensitiveKey(key) ? `\\"${key}\\":\\"${REDACTED}\\"` : match,
      )
      // Pares estilo JSON parcial o truncado: "apiKey": "valor con espacios" o "dni": 30123456
      .replace(
        /"([A-Za-z0-9_.-]+)"\s*:\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}\]]+)/g,
        (match, key: string) =>
          isSensitiveKey(key) ? `"${key}":"${REDACTED}"` : match,
      )
      // Asignaciones clave=valor o clave: valor (con valor entrecomillado o simple)
      .replace(
        /\b([A-Za-z0-9_.-]+)\s*([=:])\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|[^\s,;'"`}\]]+)/g,
        (match, key: string, sep: string) =>
          isSensitiveKey(key) ? `${key}${sep}${REDACTED}` : match,
      )
  );
}

function redactStringInternal(
  input: string,
  seen: WeakSet<object>,
  depth: number,
): string {
  const jsonSanitized = redactEmbeddedJsonSegments(input, seen, depth);
  const scrubbed = redactKeyValuePatterns(
    jsonSanitized
      // URIs con credenciales (postgres://user:pass@host, https://user:pass@host, etc.)
      .replace(
        /\b(postgres(?:ql)?|mysql|redis|amqps?|https?):\/\/[^\s"'`\\]+@[^\s"'`\\]+/gi,
        "$1://[REDACTED]",
      )
      // URIs otpauth:// (secretos TOTP) y data URIs SVG de códigos QR MFA
      .replace(/\botpauth:\/\/[^\s"'`\\]+/gi, "[REDACTED_OTPAUTH]")
      .replace(/data:image\/svg\+xml[^"'`\s]*/gi, "[REDACTED_QR_DATA_URI]")
      // Cabeceras Bearer / Basic
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
      // Tokens JWT (3 segmentos base64url iniciando con eyJ)
      .replace(
        /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
        "[REDACTED_JWT]",
      )
      // Códigos de crédito de seña Turnos Bahía (TB-XXXX-XXXX)
      .replace(/\bTB-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi, "[REDACTED_CREDIT_CODE]")
      // Correos electrónicos en mensajes
      .replace(
        /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
        "[REDACTED_EMAIL]",
      )
      // Claves o digests hexadecimales de 64 caracteres (32 bytes AES-256 / SHA-256)
      .replace(/\b[0-9a-fA-F]{64}\b/g, "[REDACTED_HEX64]"),
  );

  if (scrubbed.length > MAX_REDACTED_MESSAGE_LENGTH) {
    return `${scrubbed.slice(0, MAX_REDACTED_MESSAGE_LENGTH)}…[TRUNCATED]`;
  }
  return scrubbed;
}

/**
 * Sanitiza secretos y PII embebidos en cadenas libres (incluyendo JSON serializado y Error.message).
 */
export function redactStringSecrets(input: string): string {
  return redactStringInternal(input, new WeakSet<object>(), 0);
}

function redactError(
  err: Error,
  seen: WeakSet<object>,
  depth: number,
): Record<string, unknown> {
  // Emite únicamente metadatos controlados: nunca `stack` ni propiedades arbitrarias del Error.
  const result: Record<string, unknown> = {
    name: err.name,
    message: redactStringInternal(err.message, seen, depth + 1),
  };

  const maybeCode = (err as { code?: unknown }).code;
  if (isSafeTechnicalErrorCode(maybeCode)) {
    result.code = maybeCode;
  }

  if ("cause" in err && err.cause !== undefined) {
    result.cause =
      depth >= MAX_NESTING_DEPTH
        ? "[MaxDepth]"
        : redactValue(err.cause, seen, depth + 1);
  }

  const maybeErrors = (err as { errors?: unknown }).errors;
  if (Array.isArray(maybeErrors)) {
    result.errors =
      depth >= MAX_NESTING_DEPTH
        ? "[MaxDepth]"
        : maybeErrors
            .slice(0, MAX_AGGREGATE_ERRORS)
            .map((nested) => redactValue(nested, seen, depth + 1));
  }

  return result;
}

function redactValue(
  value: unknown,
  seen: WeakSet<object>,
  depth = 0,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return redactStringInternal(value, seen, depth);
  }

  if (value instanceof Error) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    if (depth > MAX_NESTING_DEPTH) {
      return { name: value.name, message: "[MaxDepth]" };
    }
    seen.add(value);
    return redactError(value, seen, depth);
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value !== "object") {
    return value;
  }

  if (seen.has(value)) {
    return "[Circular]";
  }
  if (depth > MAX_NESTING_DEPTH) {
    return "[MaxDepth]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen, depth + 1));
  }

  const output: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveKey(k)) {
      output[k] = REDACTED;
    } else {
      output[k] = redactValue(v, seen, depth + 1);
    }
  }
  return output;
}

export interface SafeErrorMetadata extends Record<string, unknown> {
  errorName: string;
  errorCode?: string;
  causeErrorName?: string;
  causeErrorCode?: string;
  invalidFields?: string[];
  forbiddenFields?: string[];
}

function extractSafeFieldList(candidate: unknown): string[] | undefined {
  if (!Array.isArray(candidate)) {
    return undefined;
  }
  const safe = candidate.filter(
    (item): item is string =>
      typeof item === "string" && SAFE_FIELD_NAME_REGEX.test(item),
  );
  return safe.length > 0 ? safe : undefined;
}

/**
 * Extrae únicamente metadatos técnicos controlados de un error, sin incluir
 * `Error.message`, `Error.stack` ni `Error.cause` crudos (HIGH-03).
 */
export function toSafeErrorMetadata(err: unknown): SafeErrorMetadata {
  if (!(err instanceof Error)) {
    return { errorName: "UnknownError" };
  }

  const metadata: SafeErrorMetadata = {
    errorName: err.name || "Error",
  };

  const maybeCode = (err as { code?: unknown }).code;
  if (isSafeTechnicalErrorCode(maybeCode)) {
    metadata.errorCode = maybeCode;
  }

  const invalidFields = extractSafeFieldList(
    (err as { invalidFields?: unknown }).invalidFields,
  );
  if (invalidFields) {
    metadata.invalidFields = invalidFields;
  }

  const forbiddenFields = extractSafeFieldList(
    (err as { forbiddenFields?: unknown }).forbiddenFields,
  );
  if (forbiddenFields) {
    metadata.forbiddenFields = forbiddenFields;
  }

  let currentCause: unknown = "cause" in err ? err.cause : undefined;
  const visited = new Set<unknown>([err]);
  for (let hop = 0; hop < MAX_NESTING_DEPTH && currentCause !== undefined; hop++) {
    if (visited.has(currentCause)) {
      break;
    }
    visited.add(currentCause);

    if (currentCause instanceof Error) {
      if (!metadata.causeErrorName) {
        metadata.causeErrorName = currentCause.name || "Error";
      }
      const causeCode = (currentCause as { code?: unknown }).code;
      if (!metadata.causeErrorCode && isSafeTechnicalErrorCode(causeCode)) {
        metadata.causeErrorCode = causeCode;
      }
      currentCause = "cause" in currentCause ? currentCause.cause : undefined;
    } else if (typeof currentCause === "object" && currentCause !== null) {
      const causeCode = (currentCause as { code?: unknown }).code;
      if (!metadata.causeErrorCode && isSafeTechnicalErrorCode(causeCode)) {
        metadata.causeErrorCode = causeCode;
      }
      break;
    } else {
      break;
    }
  }

  return metadata;
}

export function redactSensitiveData(value: unknown): unknown {
  return redactValue(value, new WeakSet<object>(), 0);
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export function createLogger(options?: {
  write?: (line: string, level: LogLevel) => void;
}): Logger {
  const writer =
    options?.write ??
    ((line: string, level: LogLevel) => {
      if (level === "error" || level === "warn") {
        process.stderr.write(`${line}\n`);
      } else {
        process.stdout.write(`${line}\n`);
      }
    });

  function log(
    level: LogLevel,
    message: string,
    context?: Record<string, unknown>,
  ): void {
    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      message: redactStringSecrets(message),
    };
    if (context !== undefined) {
      entry.context = redactSensitiveData(context);
    }
    writer(JSON.stringify(entry), level);
  }

  return {
    debug: (message, context) => log("debug", message, context),
    info: (message, context) => log("info", message, context),
    warn: (message, context) => log("warn", message, context),
    error: (message, context) => log("error", message, context),
  };
}

export const logger = createLogger();
