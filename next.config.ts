import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";
const isHttpsAppUrl = (process.env.APP_URL ?? "").startsWith("https://");

function buildContentSecurityPolicy(): string {
  // Producción: estrictamente SIN 'unsafe-eval'.
  // Desarrollo: permite 'unsafe-eval' y WebSockets locales requeridos por Fast Refresh / HMR.
  // Nota CSP: 'unsafe-inline' en script-src permite los scripts bootstrap RSC de Next.js App Router
  // mientras se prepara middleware con nonces por solicitud en Fase 2; prohibido inyectar scripts
  // inline propios (dangerouslySetInnerHTML) según AGENTS.md.
  const scriptSrc = isProduction
    ? "script-src 'self' 'unsafe-inline'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";

  const connectSrc = isProduction
    ? "connect-src 'self'"
    : "connect-src 'self' ws: wss: http://127.0.0.1:* http://localhost:*";

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    scriptSrc,
    connectSrc,
  ];

  if (isProduction && isHttpsAppUrl) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: buildContentSecurityPolicy(),
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  ...(isProduction && isHttpsAppUrl
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains; preload",
        },
      ]
    : []),
];

const nextConfig: NextConfig = {
  output: "standalone",
  // Evitar registrar la query de autorización del callback durante las pruebas locales.
  ...(process.env.LOCAL_MP_SANDBOX==="1"?{logging:{incomingRequests:{ignore:[/^\/api\/mp\/callback/]}}}:{}),
  // Solo para entornos locales que no permiten iniciar el monitor nativo de archivos.
  ...(process.env.NODE_ENV === "development" && process.env.WATCHPACK_POLLING === "true"
    ? { watchOptions: { pollIntervalMs: 1500 } }
    : {}),
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
