import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark } from "@/components/brand/logo";

interface AuthShellProps {
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthShell({
  title,
  description,
  children,
  footer,
}: AuthShellProps) {
  return (
    <div className="min-h-screen bg-background lg:grid lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <aside className="flex flex-col justify-between bg-primary px-6 py-8 text-primary-foreground lg:px-12 lg:py-12">
        <div className="flex items-center justify-between gap-4">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 text-base font-semibold tracking-tight focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-foreground"
            translate="no"
          >
            <BrandMark className="h-7 w-7 shrink-0 text-primary-foreground" />
            <span>Turnos&nbsp;Bahía</span>
          </Link>
          <span className="text-xs text-primary-foreground/80">
            Bahía Blanca
          </span>
        </div>

        <div className="mt-8 max-w-md space-y-3 lg:mt-0">
          <p className="text-xl font-medium leading-snug text-balance lg:text-2xl">
            Agenda organizada y acceso seguro para profesionales y clientes.
          </p>
          <p className="text-sm leading-relaxed text-primary-foreground/80">
            Tu sesión se gestiona únicamente en el servidor con cookies
            protegidas y validación de correo obligatoria.
          </p>
        </div>

        <p className="hidden text-xs text-primary-foreground/70 lg:block">
          Turnos&nbsp;Bahía —{" "}
          <Link href="/privacidad" className="underline underline-offset-2 hover:text-primary-foreground">
            Privacidad
          </Link>{" "}
          ·{" "}
          <Link href="/terminos" className="underline underline-offset-2 hover:text-primary-foreground">
            Términos
          </Link>
        </p>
      </aside>

      <main
        id="main-content" tabIndex={-1}
        className="flex flex-col justify-center px-5 py-10 sm:px-8 lg:px-14"
      >
        <div className="mx-auto w-full max-w-md space-y-6">
          <header className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground text-balance sm:text-3xl">
              {title}
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {description}
            </p>
          </header>

          {children}

          {footer ? (
            <div className="border-t border-border pt-5 text-sm text-muted-foreground">
              {footer}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
