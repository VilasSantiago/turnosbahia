import type { MetadataRoute } from "next";
import { getRuntimeDb } from "@/db";
import { isPilotLocked, resolvePublicOrigin } from "@/lib/seo";
import { directory } from "@/modules/bookings/repo";

export const dynamic = "force-dynamic";

const MAX_SITEMAP_PAGES = 20;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (isPilotLocked()) return [];
  const origin = resolvePublicOrigin();
  if (!origin) return [];

  const entries: MetadataRoute.Sitemap = [
    { url: `${origin}/`, changeFrequency: "daily", priority: 1 },
    { url: `${origin}/privacidad`, changeFrequency: "monthly", priority: 0.3 },
    { url: `${origin}/terminos`, changeFrequency: "monthly", priority: 0.3 },
  ];

  try {
    const db = getRuntimeDb();
    const seen = new Set<string>();
    for (let page = 1; page <= MAX_SITEMAP_PAGES; page++) {
      const result = await directory(db, { page });
      for (const shop of result.shops) {
        if (seen.has(shop.slug)) continue;
        seen.add(shop.slug);
        entries.push({
          url: `${origin}/${encodeURIComponent(shop.slug)}`,
          changeFrequency: "daily",
          priority: 0.8,
        });
      }
      if (!result.more) break;
    }
  } catch {
    // Ante indisponibilidad transitoria de BD devolvemos las rutas públicas base sin romper sitemap.xml.
  }

  return entries;
}
