import { NextResponse } from "next/server";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { applyDueReductions } from "@/modules/establishments/management.repo";
import { applyAuthNoCacheHeaders } from "@/modules/identity/cache-headers";
import { verifyCronAuthorizationHeader } from "@/modules/notifications/cron-auth";

export async function POST(request: Request) {
  const headers = new Headers();
  applyAuthNoCacheHeaders(headers);
  if (!verifyCronAuthorizationHeader(request.headers.get("authorization"), getRuntimeEnv().CRON_SECRET)) {
    return NextResponse.json({ ok: false }, { headers, status: 401 });
  }
  try {
    const applied = await applyDueReductions(getRuntimeDb());
    return NextResponse.json({ ok: true, applied }, { headers });
  } catch (error) {
    logger.error("cron.plan_reductions_failed", toSafeErrorMetadata(error));
    return NextResponse.json({ ok: false }, { headers, status: 503 });
  }
}
