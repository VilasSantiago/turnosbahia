import { describe, expect, it } from "vitest";
import { extractClientIp, normalizeIpAddress } from "@/lib/rate-limit";

describe("MEDIUM-01 — Frontera de confianza de proxies y normalización de IP", () => {
  it("normaliza IPv4, IPv4:puerto, IPv6 canónico e IPv4-mapped IPv6 y rechaza cadenas inválidas", () => {
    expect(normalizeIpAddress(" 192.0.2.15 ")).toBe("192.0.2.15");
    expect(normalizeIpAddress("192.0.2.15:54321")).toBe("192.0.2.15");
    expect(normalizeIpAddress("2001:0DB8:0000:0000::0001")).toBe("2001:db8::1");
    expect(normalizeIpAddress("[2001:0db8::0001]:443")).toBe("2001:db8::1");
    expect(normalizeIpAddress("::ffff:192.0.2.15")).toBe("192.0.2.15");
    expect(normalizeIpAddress("0:0:0:0:0:ffff:192.0.2.15")).toBe("192.0.2.15");

    expect(normalizeIpAddress("not-an-ip")).toBeNull();
    expect(normalizeIpAddress("192.0.2.1, 10.0.0.1")).toBeNull();
    expect(normalizeIpAddress("999.999.999.999")).toBeNull();
    expect(normalizeIpAddress("evil.example")).toBeNull();
    expect(normalizeIpAddress("")).toBeNull();
    expect(normalizeIpAddress(null)).toBeNull();
  });

  it("en modo 'none' (exclusivo loopback local) ignora X-Forwarded-For / X-Real-IP falsificados por el cliente", () => {
    const spoofedHeaders = new Headers({
      "x-forwarded-for": "203.0.113.10, 198.51.100.20",
      "x-real-ip": "203.0.113.10",
      "x-vercel-forwarded-for": "203.0.113.10",
    });

    expect(
      extractClientIp(spoofedHeaders, { trustedProxyMode: "none" }),
    ).toBe("127.0.0.1");

    expect(
      extractClientIp(spoofedHeaders, {
        trustedProxyMode: "none",
        directSocketIp: "::ffff:198.51.100.44",
      }),
    ).toBe("198.51.100.44");
  });

  it("en modo 'vercel' prioriza x-vercel-forwarded-for y no confía en el primer elemento inyectado de x-forwarded-for", () => {
    const headers = new Headers({
      "x-forwarded-for": "1.2.3.4, 198.51.100.77",
      "x-vercel-forwarded-for": "198.51.100.77",
    });

    expect(
      extractClientIp(headers, { trustedProxyMode: "vercel" }),
    ).toBe("198.51.100.77");

    // Si x-vercel-forwarded-for está ausente, usa x-real-ip o el último hop confiable (derecha)
    const fallbackHeaders = new Headers({
      "x-forwarded-for": "1.2.3.4, 203.0.113.55",
    });
    expect(
      extractClientIp(fallbackHeaders, { trustedProxyMode: "vercel" }),
    ).toBe("203.0.113.55");
  });

  it("en modo 'reverse_proxy' selecciona el hop desde la derecha según trustedProxyHops y bloquea spoofing por la izquierda", () => {
    const headers = new Headers({
      // Cliente falsificó "1.1.1.1"; proxy confiable agregó "198.51.100.88"
      "x-forwarded-for": "1.1.1.1, 198.51.100.88",
    });

    expect(
      extractClientIp(headers, {
        trustedProxyMode: "reverse_proxy",
        trustedProxyHops: 1,
      }),
    ).toBe("198.51.100.88");

    // Dos proxies confiables en cadena: cliente falsificó "9.9.9.9", edge agregó IP real "203.0.113.99", proxy interno agregó "10.0.0.5"
    const twoHops = new Headers({
      "x-forwarded-for": "9.9.9.9, 203.0.113.99, 10.0.0.5",
    });
    expect(
      extractClientIp(twoHops, {
        trustedProxyMode: "reverse_proxy",
        trustedProxyHops: 2,
      }),
    ).toBe("203.0.113.99");

    // Si el valor seleccionado es inválido, cae en 'untrusted' (fail-closed)
    const corrupt = new Headers({
      "x-forwarded-for": "198.51.100.1, basura-no-ip",
    });
    expect(
      extractClientIp(corrupt, {
        trustedProxyMode: "reverse_proxy",
        trustedProxyHops: 1,
      }),
    ).toBe("untrusted");
  });
});
