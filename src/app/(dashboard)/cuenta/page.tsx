import { CalendarCheck2, LogOut, ShieldCheck, UserRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import {
  ChangePasswordForm,
  ProfileForm,
} from "@/components/auth/account-forms";
import { Button } from "@/components/ui/button";
import { logoutAction } from "@/modules/identity/actions";
import { requireAuthenticatedActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Mi cuenta — Turnos Bahía",
};

const ROLE_LABELS: Record<string, string> = {
  user: "Usuario",
  platform_admin: "Administrador de plataforma",
};

export default async function AccountPage() {
  const actor = await requireAuthenticatedActor("/cuenta");

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-base font-semibold tracking-tight text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            translate="no"
          >
            <CalendarCheck2
              className="h-5 w-5 text-primary"
              aria-hidden="true"
            />
            <span>Turnos&nbsp;Bahía</span>
          </Link>

          <form action={logoutAction}>
            <Button
              type="submit"
              variant="outline"
              size="sm"
              className="touch-manipulation"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Cerrar sesión</span>
            </Button>
          </form>
        </div>
      </header>

      <main
        id="main-content"
        className="mx-auto w-full max-w-4xl space-y-10 px-5 py-8 sm:px-8 sm:py-12"
      >
        <section className="space-y-2 border-b border-border pb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground text-balance sm:text-3xl">
            Mi cuenta
          </h1>
          <p className="text-sm text-muted-foreground break-words">
            Sesión iniciada como{" "}
            <span className="font-medium text-foreground">{actor.email}</span> ·
            Rol:{" "}
            <span className="font-medium text-foreground">
              {ROLE_LABELS[actor.platformRole] ?? "Usuario"}
            </span>
          </p>
        </section>

        <div className="grid gap-10 lg:grid-cols-2">
          <section
            aria-labelledby="profile-section-heading"
            className="space-y-5"
          >
            <div className="flex items-start gap-3">
              <UserRound
                className="mt-0.5 h-5 w-5 shrink-0 text-primary"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h2
                  id="profile-section-heading"
                  className="text-lg font-semibold text-foreground"
                >
                  Datos personales
                </h2>
                <p className="text-sm text-muted-foreground">
                  Actualizá tu nombre y teléfono de contacto.
                </p>
              </div>
            </div>

            <ProfileForm
              initialFullName={actor.fullName}
              initialPhone={actor.phone}
            />
          </section>

          <section
            aria-labelledby="security-section-heading"
            className="space-y-5 border-t border-border pt-8 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-10"
          >
            <div className="flex items-start gap-3">
              <ShieldCheck
                className="mt-0.5 h-5 w-5 shrink-0 text-primary"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h2
                  id="security-section-heading"
                  className="text-lg font-semibold text-foreground"
                >
                  Cambiar contraseña
                </h2>
                <p className="text-sm text-muted-foreground">
                  Por seguridad, confirmá tu contraseña actual. Al guardar
                  cerraremos tus sesiones abiertas en otros dispositivos.
                </p>
              </div>
            </div>

            <ChangePasswordForm />
          </section>
        </div>
      </main>
    </div>
  );
}
