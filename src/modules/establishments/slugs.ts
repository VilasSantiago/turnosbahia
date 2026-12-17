/**
 * Normalización y reserva de slugs públicos de establecimientos (`L-02`,
 * `docs/REQUIREMENTS.md` §3 criterio 13).
 * Sincronizado con el `CHECK` de `public.establishments` en `0005_multitenant_core_and_rls.sql`.
 */
export const RESERVED_ESTABLISHMENT_SLUGS = new Set<string>([
  "api",
  "admin",
  "login",
  "logout",
  "registro",
  "recuperar",
  "cuenta",
  "mfa",
  "mi-turno",
  "panel",
  "dashboard",
  "auth",
  "oauth",
  "webhooks",
  "cron",
  "health",
  "buscar",
  "directorio",
  "categorias",
  "planes",
  "ayuda",
  "soporte",
  "terminos",
  "privacidad",
  "contacto",
  "nosotros",
  "static",
  "assets",
  "public",
  "private",
  "next",
  "favicon",
  "robots",
  "sitemap",
  "app",
  "www",
  "root",
  "system",
  "turnos",
  "reservas",
  "booking",
  "bookings",
  "establecimiento",
  "establecimientos",
  "profesional",
  "profesionales",
  "cliente",
  "clientes",
  "pagos",
  "mercadopago",
]);

const SLUG_FORMAT_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeEstablishmentSlug(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function isReservedEstablishmentSlug(slug: string): boolean {
  return RESERVED_ESTABLISHMENT_SLUGS.has(slug.trim().toLowerCase());
}

export type SlugValidationResult =
  | { readonly ok: true; readonly slug: string }
  | {
      readonly ok: false;
      readonly code: "TOO_SHORT" | "TOO_LONG" | "INVALID_FORMAT" | "RESERVED";
      readonly message: string;
    };

export function validateEstablishmentSlug(raw: string): SlugValidationResult {
  const normalized = normalizeEstablishmentSlug(raw);

  if (normalized.length < 3) {
    return {
      ok: false,
      code: "TOO_SHORT",
      message: "El enlace del establecimiento debe tener al menos 3 caracteres.",
    };
  }

  if (normalized.length > 60) {
    return {
      ok: false,
      code: "TOO_LONG",
      message: "El enlace del establecimiento no puede superar los 60 caracteres.",
    };
  }

  if (!SLUG_FORMAT_REGEX.test(normalized)) {
    return {
      ok: false,
      code: "INVALID_FORMAT",
      message: "Usá solo letras minúsculas, números y guiones simples.",
    };
  }

  if (isReservedEstablishmentSlug(normalized)) {
    return {
      ok: false,
      code: "RESERVED",
      message: "Ese enlace está reservado por la plataforma. Elegí otro nombre.",
    };
  }

  return { ok: true, slug: normalized };
}
