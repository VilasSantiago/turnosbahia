import type { Metadata } from "next";
import Link from "next/link";
import { RequestRecoveryForm } from "@/components/auth/auth-forms";
import { AuthShell } from "@/components/auth/auth-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Recuperar contraseña — Turnos Bahía",
};

const RECOVERY_ERROR_MESSAGES: Record<string, string> = {
  invalid_or_expired_link:
    "El enlace de recuperación venció, ya fue utilizado o fue alterado. Solicitá uno nuevo.",
  pkce_cross_device:
    "El enlace de recuperación se abrió en otro navegador o dispositivo y no se pudo validar el código de seguridad. Abrilo en el mismo navegador donde lo pediste o solicitá uno nuevo.",
};

export default async function RecoverPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const errorBanner = params.error
    ? RECOVERY_ERROR_MESSAGES[params.error]
    : undefined;

  return (
    <AuthShell
      title="Recuperar contraseña"
      description="Ingresá el correo con el que te registraste para recibir un enlace de restablecimiento."
      footer={
        <p>
          ¿Recordaste tu clave?{" "}
          <Link
            href="/login"
            className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Volver a iniciar sesión
          </Link>
        </p>
      }
    >
      {errorBanner ? (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {errorBanner}
        </div>
      ) : null}

      <RequestRecoveryForm />
    </AuthShell>
  );
}
