import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ThemeProvider } from "@/components/management/theme-choice";
import { resolvePublicOrigin, socialImages } from "@/lib/seo";
import "./globals.css";

const defaultOrigin = resolvePublicOrigin();
const images = socialImages(defaultOrigin);

export const metadata: Metadata = {
  ...(defaultOrigin ? { metadataBase: new URL(defaultOrigin) } : {}),
  title: "Turnos Bahía",
  description:
    "Plataforma de gestión y reserva de turnos en Bahía Blanca, Argentina.",
  openGraph: {
    images,
    type: "website",
    locale: "es_AR",
    siteName: "Turnos Bahía",
    title: "Turnos Bahía",
    description:
      "Reservá tu turno online con peluquerías, barberías, centros de estética y profesionales en Bahía Blanca.",
  },
  twitter: {
    images,
    card: "summary_large_image",
    title: "Turnos Bahía",
    description:
      "Reservá tu turno online con peluquerías, barberías, centros de estética y profesionales en Bahía Blanca.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es-AR" data-theme="light" data-scroll-behavior="smooth">
      <body className="min-h-screen antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Ir al contenido principal
        </a>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
