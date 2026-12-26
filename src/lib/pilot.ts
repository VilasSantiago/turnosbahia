import "server-only";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

const machineRoutes = new Set([
  "/api/health",
  "/api/internal/cron/notifications",
  "/api/internal/cron/plan-reductions",
]);

export function manualPilotReview(transport: string) {
  return transport === "disabled" && /^[a-zA-Z0-9_-]{32,128}$/.test(process.env.PILOT_PASSWORD ?? "");
}

// Solo el sondeo de salud y los workers con su propio Bearer quedan fuera del piloto.
// Esta barrera temporal se suma a las sesiones, MFA y permisos de cada operación.
export function pilotGate(path: string, authorization: string | null,
  env: Record<string, string | undefined> = process.env) {
  const password = env.PILOT_PASSWORD;
  if (password === undefined && !(env.VERCEL === "1" && env.NODE_ENV === "production")) return null;
  if (machineRoutes.has(path)) return null;
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow",
  });
  if (!password || !/^[a-zA-Z0-9_-]{32,128}$/.test(password)) {
    return new NextResponse("Piloto en configuración.", {status: 503, headers});
  }
  const expected = Buffer.from("Basic " + Buffer.from("piloto:" + password).toString("base64"));
  const supplied = Buffer.from(authorization ?? "");
  if (expected.length === supplied.length && timingSafeEqual(expected, supplied)) return null;
  headers.set("WWW-Authenticate", 'Basic realm="Turnos Bahia - Piloto", charset="UTF-8"');
  return new NextResponse("Acceso exclusivo para participantes del piloto.", {status: 401, headers});
}
