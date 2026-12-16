import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/auth-forms";
import { AuthShell } from "@/components/auth/auth-shell";
import { getRuntimeEnv } from "@/lib/env";
import { sanitizeRedirectPath } from "@/modules/identity/schemas";
import { getServerSessionUser } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Iniciar sesión — Turnos Bahía",
};

const QUERY_STATUS_MESSAGES: Record<
  string,
  { tone: "info" | "warning"; text: string }
> = {
  logged_out: {
    tone: "info",
    text: "Cerraste tu sesión correctamente.",
  },
  password_recovered: {
    tone: "info",
    text: "Actualizamos tu contraseña y cerramos tus sesiones anteriores. Iniciá sesión con tu nueva clave.",
  },
  password_recovered_signout_incomplete: {
    tone: "warning",
    text: "Actualizamos tu contraseña, pero no pudimos confirmar el cierre automático de tus sesiones anteriores en otros dispositivos. Iniciá sesión con tu nueva clave y verificá tus dispositivos.",
  },
};

const QUERY_ERROR_MESSAGES: Record<string, string> = {
  invalid_or_expired_link:
    "El enlace venció, ya fue utilizado o no es válido. Iniciá sesión o solicitá un nuevo enlace.",
  pkce_cross_device:
    "El enlace se abrió en otro navegador o dispositivo y no se pudo iniciar sesión automáticamente. Si ya confirmaste tu correo, iniciá sesión acá.",
  logout_remote_incomplete:
    "Cerramos tu sesión en este navegador, pero no pudimos confirmar la revocación remota en el servidor. Si usás un dispositivo compartido, cerrá el navegador.",
  logout_incomplete:
    "Cerramos tu sesión en este navegador, pero no pudimos confirmar la revocación remota en el servidor. Si usás un dispositivo compartido, cerrá el navegador.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; status?: string; error?: string }>;
}) {
  const params = await searchParams;
  const env = getRuntimeEnv();
  const safeNext = sanitizeRedirectPath(params.next, "/cuenta", {
    appUrl: env.APP_URL,
  });

  const user = await getServerSessionUser();
  if (user) {
    redirect(safeNext);
  }

  const statusBanner = params.status
    ? QUERY_STATUS_MESSAGES[params.status]
    : undefined;
  const errorBanner = params.error
    ? QUERY_ERROR_MESSAGES[params.error]
    : undefined;

  return (
    <AuthShell
      title="Iniciar sesión"
      description="Ingresá con tu correo y contraseña para administrar tu cuenta."
      footer={
        <p>
          ¿Todavía no tenés cuenta?{" "}
          <Link
            href="/registro"
            className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Crear una cuenta
          </Link>
        </p>
      }
    >
      {statusBanner ? (
        <div
          role={statusBanner.tone === "warning" ? "alert" : "status"}
          aria-live="polite"
          className={
            statusBanner.tone === "warning"
              ? "rounded-md border border-amber-500/50 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
              : "rounded-md border border-primary/30 bg-secondary px-4 py-3 text-sm text-foreground"
          }
        >
          {statusBanner.text}
        </div>
      ) : null}

      {errorBanner ? (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {errorBanner}
        </div>
      ) : null}

      <LoginForm nextPath={safeNext} />
    </AuthShell>
  );
}
