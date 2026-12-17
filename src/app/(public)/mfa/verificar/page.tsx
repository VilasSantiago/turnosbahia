import { LogOut } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { TotpChallengeForm } from "@/components/auth/mfa-forms";
import { Button, buttonVariants } from "@/components/ui/button";
import { getRuntimeEnv } from "@/lib/env";
import { logoutAction } from "@/modules/identity/actions";
import {
  ALLOWED_ADMIN_REDIRECT_PREFIXES,
  sanitizeRedirectPath,
} from "@/modules/identity/schemas";
import { getAuthenticatedActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Verificación en dos pasos — Turnos Bahía",
};

export default async function MfaVerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const env = getRuntimeEnv();
  const safeNext = sanitizeRedirectPath(params.next, "/admin", {
    appUrl: env.APP_URL,
    allowedPrefixes: ALLOWED_ADMIN_REDIRECT_PREFIXES,
  });

  const actor = await getAuthenticatedActor();
  if (!actor) {
    redirect(`/login?next=${encodeURIComponent(safeNext)}`);
  }

  if (actor.platformRole !== "platform_admin") {
    redirect("/cuenta");
  }

  // MEDIUM-01 / ADR-017: ante estado MFA desconocido o inconsistente, no redirigir a enrolamiento ni entrar en bucle
  if (
    actor.mfaState === "inconsistent" ||
    actor.mfaState === "unknown" ||
    actor.mfaState === "not_applicable"
  ) {
    const isInconsistent = actor.mfaState === "inconsistent";
    return (
      <AuthShell
        title={
          isInconsistent
            ? "Estado MFA bloqueado por inconsistencia"
            : "No pudimos verificar tu segundo factor"
        }
        description={
          isInconsistent
            ? "Detectamos una inconsistencia persistente en la configuración MFA de esta cuenta administrativa."
            : "El servicio de autenticación no devolvió un estado verificable de tus factores TOTP."
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              href="/cuenta"
              className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Volver a mi cuenta
            </Link>
            <form action={logoutAction}>
              <Button
                type="submit"
                variant="ghost"
                size="sm"
                className="touch-manipulation text-muted-foreground"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Cerrar sesión</span>
              </Button>
            </form>
          </div>
        }
      >
        <div
          role="alert"
          aria-live="polite"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {isInconsistent
            ? "Por seguridad, el acceso administrativo permanece bloqueado hasta completar la resolución administrativa fuera de banda documentada en docs/SECURITY.md."
            : "Por seguridad, el acceso administrativo permanece bloqueado hasta poder confirmar tus factores activos. Reintentá en unos segundos."}
        </div>
        {!isInconsistent ? (
          <Link
            href={`/mfa/verificar?next=${encodeURIComponent(safeNext)}`}
            className={buttonVariants({ size: "lg", className: "w-full" })}
          >
            Reintentar verificación
          </Link>
        ) : null}
      </AuthShell>
    );
  }

  if (actor.mfaState === "confirmed_none") {
    redirect(`/mfa/enrolar?next=${encodeURIComponent(safeNext)}`);
  }

  if (actor.aal === "aal2") {
    redirect(safeNext);
  }

  const safeFactors = actor.verifiedTotpFactors.map((factor) => ({
    id: factor.id,
    friendlyName: factor.friendlyName,
  }));

  return (
    <AuthShell
      title="Verificación en dos pasos"
      description="Ingresá el código de 6 dígitos de tu aplicación autenticadora para habilitar tu sesión administrativa (AAL2)."
      footer={
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            ¿Perdiste acceso a todos tus autenticadores? La recuperación de MFA
            administrativo no puede realizarse por autoservicio: aplicá el
            procedimiento documentado fuera de banda en{" "}
            <span className="font-mono text-foreground">docs/SECURITY.md</span>.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              href="/cuenta"
              className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Volver a mi cuenta
            </Link>
            <form action={logoutAction}>
              <Button
                type="submit"
                variant="ghost"
                size="sm"
                className="touch-manipulation text-muted-foreground"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Cerrar sesión</span>
              </Button>
            </form>
          </div>
        </div>
      }
    >
      <TotpChallengeForm factors={safeFactors} nextPath={safeNext} />
    </AuthShell>
  );
}
