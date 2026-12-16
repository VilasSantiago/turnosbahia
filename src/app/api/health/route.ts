import { checkDatabaseHealth } from "@/db";
import { buildHealthResponse } from "@/lib/health";

export const dynamic = "force-dynamic";

export async function GET() {
  return buildHealthResponse(checkDatabaseHealth);
}
