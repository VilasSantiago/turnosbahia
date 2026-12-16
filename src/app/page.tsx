import { CalendarCheck2 } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export default function HomePage() {
  return (
    <main
      id="main-content"
      className="mx-auto flex min-h-screen w-full max-w-3xl flex-col justify-center px-6 py-16"
    >
      <div className="space-y-6">
        <div className="inline-flex items-center gap-2 text-sm font-medium text-primary">
          <CalendarCheck2 className="h-5 w-5" aria-hidden="true" />
          <span>Bahía Blanca, Argentina</span>
        </div>
        <div className="space-y-3">
          <h1
            className="text-3xl font-semibold tracking-tight text-foreground text-balance sm:text-4xl"
            translate="no"
          >
            Turnos&nbsp;Bahía
          </h1>
          <p className="max-w-prose text-base leading-relaxed text-muted-foreground">
            Plataforma de gestión y reserva online de turnos para profesionales
            y clientes. Creá tu cuenta o iniciá sesión para gestionar tu perfil.
          </p>
        </div>
        <nav
          aria-label="Accesos de cuenta"
          className="flex flex-wrap items-center gap-3"
        >
          <Link href="/login" className={buttonVariants({ size: "lg" })}>
            Iniciar sesión
          </Link>
          <Link
            href="/registro"
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            Crear cuenta
          </Link>
          <Link
            href="/cuenta"
            className={buttonVariants({ variant: "ghost", size: "lg" })}
          >
            Mi cuenta
          </Link>
        </nav>
      </div>
    </main>
  );
}
