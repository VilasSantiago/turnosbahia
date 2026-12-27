import { existsSync, readFileSync } from "node:fs";
import { createElement, useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ThemeChoice, ThemeProvider } from "@/components/management/theme-choice";
import { registrationSchema } from "@/modules/establishments/management";
import * as seo from "@/lib/seo";

it("el tema inicial es claro incluso antes de hidratar", () => {
  function Current() { return useContext(ThemeChoice)?.theme ?? "system"; }
  expect(renderToStaticMarkup(createElement(ThemeProvider, null, createElement(Current)))).toBe("light");
});

it("opengraph-image queda disponible como local y la tarjeta usa la ruta reservada de API", () => {
  const result = registrationSchema.parse({name:"Estudio",slug:"opengraph-image",categoryId:"1",initialProfessionalName:"Ana Ejemplo"});
  expect(result.slug).toBe("opengraph-image");
  expect(existsSync("src/app/opengraph-image.tsx")).toBe(false);
  expect(existsSync("src/app/api/og/route.ts")).toBe(true);
});

it("la tarjeta social solo usa el origen de ejecución configurado", () => {
  expect(seo.socialImages(null)).toBeUndefined();
  expect(seo.socialImages("https://piloto.example.test")?.[0]?.url).toBe("https://piloto.example.test/api/og");
});

it("el bootstrap envía desde una función restringida que verifica destino y ACL por ejecución", () => {
  const text = readFileSync("supabase/bootstrap/02-cron-jobs.sql","utf8");
  expect(text.match(/net\.http_post\(/gi)).toHaveLength(1);
  expect(text).toContain("has_column_privilege");
  expect(text).toContain("https://turnosbahia-rho.vercel.app");
  expect(text).toMatch(/SECURITY INVOKER/i);
  const jobs=text.slice(text.indexOf("PERFORM cron.schedule"));
  expect(jobs).toContain("turnosbahia_cron.dispatch");
  expect(jobs).not.toMatch(/decrypted_secret|Bearer/);
});
