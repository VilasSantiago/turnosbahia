import type { Metadata } from "next";
import Link from "next/link";
import { CompleteRecoveryForm } from "@/components/auth/auth-forms";
import { AuthShell } from "@/components/auth/auth-shell";
import { buttonVariants } from "@/components/ui/button";
import { hasVerifiedRecoverySession } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Definir nueva contraseña — Turnos Bahía",
};

export default async function CompleteRecoveryPage() {
  const { valid } = await hasVerifiedRecoverySession();

  return (
    <AuthShell
      title="Definir nueva contraseña"
      description={
        valid
          ? "Elegí una contraseña nueva. Al guardarla cerraremos todas tus sesiones anteriores."
          : "Esta pantalla requiere acceder desde un enlace de recuperación vigente."
      }
      footer={
        <p>
          <Link
            href="/login"
            className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Volver a iniciar sesión
          </Link>
        </p>
      }
    >
      {valid ? (
        <CompleteRecoveryForm />
      ) : (
        <div className="space-y-4">
          <div
            role="alert"
            aria-live="polite"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            No encontramos una verificación de recuperación vigente. Si querés
            cambiar tu contraseña con tu sesión actual, hacelo desde{" "}
            <Link
              href="/cuenta"
              className="font-medium underline underline-offset-4"
            >
              tu cuenta
            </Link>{" "}
            o solicitá un nuevo enlace de recuperación.
          </div>
          <Link
            href="/recuperar"
            className={buttonVariants({ size: "lg", className: "w-full" })}
          >
            Solicitar enlace de recuperación
          </Link>
        </div>
      )}
    </AuthShell>
  );
}
