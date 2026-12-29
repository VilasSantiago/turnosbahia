import {
  LogOut,
  ShieldAlert,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import type { Metadata } from "next";
import { PanelLink } from "@/components/management/panel-link";
import { BrandMark } from "@/components/brand/logo";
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

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const actor = await requireAuthenticatedActor("/cuenta");
  const showMfaInconsistentBanner =
    params.error === "mfa_inconsistent" ||
    (actor.platformRole === "platform_admin" && actor.mfaState === "inconsistent");
  const showMfaUnavailableBanner =
    !showMfaInconsistentBanner &&
    (params.error === "mfa_unavailable" ||
      (actor.platformRole === "platform_admin" && actor.mfaState === "unknown"));

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <PanelLink
            href="/"
            className="inline-flex items-center gap-2 text-base font-semibold tracking-tight text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            translate="no"
          >
            <BrandMark className="h-7 w-7 shrink-0 text-primary" />
            <span>Turnos&nbsp;Bahía</span>
          </PanelLink>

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
        id="main-content" tabIndex={-1}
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

          {actor.platformRole === "user" && (
            <PanelLink href="/cuenta/establecimientos" prefetch="auto" className="inline-flex min-h-11 items-center rounded-xl bg-[#2454EE] px-5 font-semibold text-white hover:underline">
              Mis establecimientos
            </PanelLink>
          )}

          {showMfaInconsistentBanner ? (
            <div
              role="alert"
              aria-live="polite"
              className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              Detectamos una inconsistencia persistente en la verificación en dos
              pasos de tu cuenta administrativa. Por seguridad, el panel admin y
              los cambios de MFA permanecen bloqueados hasta resolución
              administrativa fuera de banda (docs/SECURITY.md).
            </div>
          ) : null}

          {showMfaUnavailableBanner ? (
            <div
              role="alert"
              aria-live="polite"
              className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              No pudimos verificar el estado de tu segundo factor en este
              momento. Por seguridad, el acceso al panel de administración y los
              cambios de MFA permanecen bloqueados hasta restablecer la
              verificación.
            </div>
          ) : null}

          {actor.platformRole === "platform_admin" ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-secondary px-4 py-3">
              <div className="flex items-start gap-2.5 text-sm">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                  aria-hidden="true"
                />
                <p className="text-foreground">
                  {actor.mfaState === "inconsistent"
                    ? "Estado MFA bloqueado por inconsistencia (requiere resolución administrativa)."
                    : actor.mfaState === "unknown"
                      ? "Estado de verificación en dos pasos temporalmente no disponible."
                      : actor.aal === "aal2"
                        ? "Tenés sesión administrativa verificada (AAL2)."
                        : actor.mfaState === "confirmed_enrolled"
                          ? "Verificá tu código TOTP (AAL2) para ingresar al panel de administración."
                          : "Configurá tu autenticador TOTP obligatorio para habilitar el panel de administración."}
                </p>
              </div>
              <PanelLink
                href="/admin"
                className="inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Ir al panel admin
              </PanelLink>
            </div>
          ) : null}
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
