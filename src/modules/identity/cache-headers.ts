/**
 * Encabezados obligatorios para impedir caché compartida (CDN / reverse proxy / navegador)
 * en respuestas autenticadas o que escriben cookies de sesión (HIGH-03).
 */
export const AUTH_NO_STORE_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
  "CDN-Cache-Control": "no-store",
  Pragma: "no-cache",
  Expires: "0",
  Vary: "Cookie",
};

/**
 * Propaga los encabezados de caché entregados por `@supabase/ssr` en `setAll(cookies, headers)`
 * y refuerza siempre directivas no-store (`Cache-Control`, `CDN-Cache-Control`, `Pragma`, `Expires`)
 * más `Vary: Cookie` (preservado en redirects y Route Handlers; en páginas RSC Next.js 16.5
 * sobrescribe `Vary` en `app-page-runtime`, pero conserva intactos `Cache-Control`, `CDN-Cache-Control`,
 * `Pragma` y `Expires`, impidiendo categóricamente caché compartida conforme a RFC 9111/9213 — HIGH-03).
 */
export function applyAuthNoCacheHeaders(
  targetHeaders: Headers,
  supabaseSsrHeaders?: Record<string, string>,
): void {
  if (supabaseSsrHeaders) {
    for (const [key, value] of Object.entries(supabaseSsrHeaders)) {
      if (value) {
        targetHeaders.set(key, value);
      }
    }
  }

  targetHeaders.set("Cache-Control", AUTH_NO_STORE_HEADERS["Cache-Control"]!);
  targetHeaders.set(
    "CDN-Cache-Control",
    AUTH_NO_STORE_HEADERS["CDN-Cache-Control"]!,
  );
  targetHeaders.set("Pragma", AUTH_NO_STORE_HEADERS.Pragma!);
  targetHeaders.set("Expires", AUTH_NO_STORE_HEADERS.Expires!);

  const existingVary = targetHeaders.get("Vary");
  if (!existingVary) {
    targetHeaders.set("Vary", "Cookie");
  } else if (
    !existingVary
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .includes("cookie")
  ) {
    targetHeaders.set("Vary", `${existingVary}, Cookie`);
  }
}
