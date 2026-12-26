import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ThemeProvider } from "@/components/management/theme-choice";
import "./globals.css";

export const metadata: Metadata = {
  title: "Turnos Bahía",
  description:
    "Plataforma de gestión y reserva de turnos en Bahía Blanca, Argentina.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es-AR" data-scroll-behavior="smooth">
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
