import type { NextConfig } from "next";

const securityHeaders = [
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
      {
        source: "/",
        headers: [{key:"Permissions-Policy",value:"camera=(), microphone=(), geolocation=(self)"}],
      },
    ];
  },
};

export default nextConfig;
