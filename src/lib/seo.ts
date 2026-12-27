/**
 * Utilidades puras de metadatos y visibilidad pública (SEO / Open Graph).
 * Nunca leen secretos privados ni fallan durante `next build` sin credenciales.
 */

export const PRIVATE_DISALLOW_PATHS = [
  "/admin",
  "/cuenta",
  "/mfa",
  "/mi-turno",
  "/api/",
  "/login",
  "/registro",
  "/recuperar",
] as const;

export function isPilotLocked(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    env.PILOT_PASSWORD !== undefined ||
    (env.VERCEL === "1" && env.NODE_ENV === "production")
  );
}

export function resolvePublicOrigin(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env.APP_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export const socialSize = { width: 1200, height: 630 };

export function socialImages(origin: string | null) {
  if (!origin) return undefined;
  return [{
    url: new URL("/api/og", origin).href,
    ...socialSize,
    alt: "Turnos Bahía — Reservá tu turno online en Bahía Blanca",
  }];
}

export function buildShopMetaDescription(shop: {
  name: string;
  category: string;
  city: string;
  area: string | null;
  description: string | null;
}): string {
  const location = [shop.area, shop.city].filter(Boolean).join(", ");
  const fallback = `Reservá tu turno online en ${shop.name} (${shop.category}) en ${location}.`;
  const clean = shop.description?.replace(/\s+/g, " ").trim();
  const combined = clean ? `${clean} · ${location}.` : fallback;
  return combined.length <= 160 ? combined : `${combined.slice(0, 157).trimEnd()}…`;
}
