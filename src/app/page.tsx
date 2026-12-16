import { CalendarCheck2 } from "lucide-react";

export default function HomePage() {
  return (
    <main
      id="main-content"
      className="mx-auto flex min-h-screen w-full max-w-3xl flex-col justify-center px-6 py-16"
    >
      <div className="space-y-4">
        <div className="inline-flex items-center gap-2 text-sm font-medium text-primary">
          <CalendarCheck2 className="h-5 w-5" aria-hidden="true" />
          <span>Bahía Blanca, Argentina</span>
        </div>
        <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
          Turnos Bahía
        </h1>
        <p className="max-w-prose text-base leading-relaxed text-muted-foreground">
          Infraestructura base preparada. Las funcionalidades del directorio,
          reservas y panel profesional se incorporarán en las próximas etapas.
        </p>
      </div>
    </main>
  );
}
