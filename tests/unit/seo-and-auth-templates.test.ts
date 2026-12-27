import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import {
  buildShopMetaDescription,
  isPilotLocked,
  PRIVATE_DISALLOW_PATHS,
  resolvePublicOrigin,
} from "@/lib/seo";

const TEMPLATES_DIR = path.resolve(process.cwd(), "supabase/templates");

describe("Plantillas HTML en español para Supabase Auth", () => {
  const cases = [
    {
      file: "confirm-signup.html",
      requiredTokens: ["{{ .ConfirmationURL }}", "Confirmá tu cuenta"],
    },
    {
      file: "reset-password.html",
      requiredTokens: ["{{ .ConfirmationURL }}", "Restablecé tu contraseña"],
    },
    {
      file: "change-email.html",
      requiredTokens: [
        "{{ .ConfirmationURL }}",
        "{{ .NewEmail }}",
        "Confirmá tu cambio de correo",
      ],
    },
  ] as const;

  for (const item of cases) {
    it(`valida estructura segura y placeholders de ${item.file}`, () => {
      const html = readFileSync(path.join(TEMPLATES_DIR, item.file), "utf8");
      expect(html).toContain('lang="es-AR"');
      expect(html).toContain("Turnos Bahía");
      for (const token of item.requiredTokens) {
        expect(html).toContain(token);
      }
      expect(html.toLowerCase()).not.toContain("<script");
      expect(html.toLowerCase()).not.toContain("javascript:");
      expect(html).not.toMatch(/https?:\/\//i);
    });
  }
});

describe("SEO y visibilidad pública consciente del piloto", () => {
  const originalPilotPassword = process.env.PILOT_PASSWORD;
  const originalAppUrl = process.env.APP_URL;
  const originalVercel = process.env.VERCEL;

  afterEach(() => {
    if (originalPilotPassword === undefined) {
      delete process.env.PILOT_PASSWORD;
    } else {
      process.env.PILOT_PASSWORD = originalPilotPassword;
    }
    if (originalAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = originalAppUrl;
    }
    if (originalVercel === undefined) {
      delete process.env.VERCEL;
    } else {
      process.env.VERCEL = originalVercel;
    }
  });

  it("isPilotLocked aplica fail-closed ante PILOT_PASSWORD o Vercel producción", () => {
    expect(isPilotLocked({ PILOT_PASSWORD: "a".repeat(64) })).toBe(true);
    expect(isPilotLocked({ PILOT_PASSWORD: "" })).toBe(true);
    expect(isPilotLocked({ VERCEL: "1", NODE_ENV: "production" })).toBe(true);
    expect(isPilotLocked({ NODE_ENV: "production" })).toBe(false);
    expect(isPilotLocked({})).toBe(false);
  });

  it("resolvePublicOrigin normaliza orígenes válidos y rechaza URLs inseguras", () => {
    expect(
      resolvePublicOrigin({ APP_URL: "https://turnosbahia.com.ar/ruta?a=1" }),
    ).toBe("https://turnosbahia.com.ar");
    expect(resolvePublicOrigin({ APP_URL: "javascript:alert(1)" })).toBeNull();
    expect(
      resolvePublicOrigin({ APP_URL: "https://user:pass@turnosbahia.com.ar" }),
    ).toBeNull();
    expect(resolvePublicOrigin({})).toBeNull();
  });

  it("buildShopMetaDescription genera descripciones claras y acotadas a 160 caracteres", () => {
    expect(
      buildShopMetaDescription({
        name: "Barbería Sur",
        category: "Barbería",
        city: "Bahía Blanca",
        area: "Centro",
        description: null,
      }),
    ).toBe(
      "Reservá tu turno online en Barbería Sur (Barbería) en Centro, Bahía Blanca.",
    );

    const longDesc = buildShopMetaDescription({
      name: "Estudio Norte",
      category: "Peluquería",
      city: "Bahía Blanca",
      area: "Palihue",
      description: "A".repeat(200),
    });
    expect(longDesc.length).toBeLessThanOrEqual(160);
    expect(longDesc.endsWith("…")).toBe(true);
  });

  it("robots() bloquea indexación completa durante piloto y habilita rutas públicas al abrir", () => {
    process.env.PILOT_PASSWORD = "a".repeat(64);
    process.env.APP_URL = "https://turnosbahia.com.ar";
    expect(robots()).toEqual({
      rules: { userAgent: "*", disallow: "/" },
    });

    delete process.env.PILOT_PASSWORD;
    delete process.env.VERCEL;
    expect(robots()).toEqual({
      rules: {
        userAgent: "*",
        allow: "/",
        disallow: [...PRIVATE_DISALLOW_PATHS],
      },
      sitemap: "https://turnosbahia.com.ar/sitemap.xml",
    });
  });

  it("sitemap() devuelve vacío sin consultar BD durante el piloto o sin APP_URL", async () => {
    process.env.PILOT_PASSWORD = "a".repeat(64);
    process.env.APP_URL = "https://turnosbahia.com.ar";
    await expect(sitemap()).resolves.toEqual([]);

    delete process.env.PILOT_PASSWORD;
    delete process.env.VERCEL;
    delete process.env.APP_URL;
    await expect(sitemap()).resolves.toEqual([]);
  });
});
