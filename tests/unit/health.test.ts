import { describe, expect, it } from "vitest";
import { buildHealthResponse } from "@/lib/health";

describe("GET /api/health (handler seguro sin fuga de detalles)", () => {
  it("responde 200 ok con Cache-Control no-store cuando la sonda DB pasa", async () => {
    const response = await buildHealthResponse(async () => ({ ok: true }));
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.status).toBe("ok");
    expect(body.checks).toEqual({ database: "ok" });
    expect(typeof body.timestamp).toBe("string");
  });

  it("responde 503 degraded sin filtrar errores SQL, credenciales ni stack traces", async () => {
    const response = await buildHealthResponse(async () => {
      throw new Error(
        "FATAL: password authentication failed for postgresql://secret:pwd@127.0.0.1:54322/postgres",
      );
    });
    const text = await response.text();
    const body = JSON.parse(text) as Record<string, unknown>;

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.status).toBe("degraded");
    expect(body.checks).toEqual({ database: "unavailable" });
    expect(text).not.toContain("password");
    expect(text).not.toContain("postgresql://");
    expect(text).not.toContain("FATAL");
    expect(text).not.toContain("stack");
  });
});
