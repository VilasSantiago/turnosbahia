import type { MetadataRoute } from "next";
import {
  isPilotLocked,
  PRIVATE_DISALLOW_PATHS,
  resolvePublicOrigin,
} from "@/lib/seo";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  if (isPilotLocked()) {
    return {
      rules: {
        userAgent: "*",
        disallow: "/",
      },
    };
  }

  const origin = resolvePublicOrigin();
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [...PRIVATE_DISALLOW_PATHS],
    },
    ...(origin ? { sitemap: `${origin}/sitemap.xml` } : {}),
  };
}
