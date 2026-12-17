import { LogOut } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { InitialTotpEnrollmentForm } from "@/components/auth/mfa-forms";
import { Button, buttonVariants } from "@/components/ui/button";
import { getRuntimeEnv } from "@/lib/env";
import { logoutAction } from "@/modules/identity/actions";
import { buildTrackedPendingOperationSummary } from "@/modules/identity/mfa-coordinator";
import {
  ALLOWED_ADMIN_REDIRECT_PREFIXES,
  sanitizeRedirectPath,
} from "@/modules/identity/schemas";
import { getAuthenticatedActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Configurar verificación en dos pasos — Turnos Bahía",
};

export default async function MfaEnrollPage({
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

  // MEDIUM-01 / ADR-017: ante estado MFA desconocido o inconsistente, bloquear sin redirigir en bucle ni ofrecer enrolamiento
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
            ? "Por seguridad, el enrolamiento y el acceso administrativo permanecen bloqueados hasta completar la resolución administrativa fuera de banda documentada en docs/SECURITY.md."
            : "Por seguridad, bloqueamos temporalmente la configuración MFA hasta confirmar tus factores actuales. Reintentá en unos segundos."}
        </div>
        {!isInconsistent ? (
          <Link
            href={`/mfa/enrolar?next=${encodeURIComponent(safeNext)}`}
            className={buttonVariants({ size: "lg", className: "w-full" })}
          >
            Reintentar verificación
          </Link>
        ) : null}
      </AuthShell>
    );
  }

  // HIGH-02 / MEDIUM-01: un admin ya enrolado nunca puede reiniciar MFA desde AAL1;
  // si ya está en AAL2 va directo al panel sin bucles.
  if (actor.mfaState === "confirmed_enrolled") {
    if (actor.aal === "aal2") {
      redirect(safeNext);
    }
    redirect(`/mfa/verificar?next=${encodeURIComponent(safeNext)}`);
  }

  const initialPendingOperation = actor.activeMfaOperation
    ? buildTrackedPendingOperationSummary(
        actor.activeMfaOperation,
        actor.sessionId,
        actor.unverifiedTotpFactors,
      )
    : null;
  const externalOrphanCount = actor.unverifiedTotpFactors.filter(
    (f) => f.id !== actor.activeMfaOperation?.factorId,
  ).length;

  return (
    <AuthShell
      title="Configurá la verificación en dos pasos"
      description="Las cuentas de administración requieren un autenticador TOTP activo (AAL2) antes de acceder al panel de plataforma."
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
      <div className="rounded-md border border-border bg-secondary/50 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        Cuenta administrativa:{" "}
        <span className="font-medium text-foreground">{actor.email}</span>. Por
        seguridad, confirmá tu contraseña actual para generar tu clave TOTP.
      </div>

      <InitialTotpEnrollmentForm
        nextPath={safeNext}
        initialPendingOperation={initialPendingOperation}
        externalOrphanCount={externalOrphanCount}
      />
    </AuthShell>
  );
}
