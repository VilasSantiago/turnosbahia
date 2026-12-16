import { NextResponse } from "next/server";
import { logger, toSafeErrorMetadata } from "@/lib/logger";

export type DatabaseHealthProbe = () => Promise<{ ok: boolean }>;

export async function buildHealthResponse(
  probeDb: DatabaseHealthProbe,
): Promise<NextResponse> {
  const timestamp = new Date().toISOString();

  try {
    const result = await probeDb();
    if (!result.ok) {
      return NextResponse.json(
        {
          status: "degraded",
          checks: { database: "unavailable" },
          timestamp,
        },
        {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    return NextResponse.json(
      {
        status: "ok",
        checks: { database: "ok" },
        timestamp,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (err) {
    logger.error("health.database_probe_failed", toSafeErrorMetadata(err));

    return NextResponse.json(
      {
        status: "degraded",
        checks: { database: "unavailable" },
        timestamp,
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
