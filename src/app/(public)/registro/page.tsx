import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { RegisterForm } from "@/components/auth/auth-forms";
import { AuthShell } from "@/components/auth/auth-shell";
import { getServerSessionUser } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Crear cuenta — Turnos Bahía",
};

export default async function RegisterPage({searchParams}:{searchParams:Promise<{negocio?:string}>}) {
  const user = await getServerSessionUser();
  if (user) {
    redirect((await searchParams).negocio==="1"?"/cuenta/establecimientos/nuevo":"/cuenta");
  }

  return (
    <AuthShell
      title="Crear cuenta"
      description="Completá tus datos. Te enviaremos un correo de confirmación para activar tu cuenta."
      footer={
        <p>
          ¿Ya tenés cuenta?{" "}
          <Link
            href="/login"
            className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Iniciar sesión
          </Link>
        </p>
      }
    >
      <RegisterForm />
    </AuthShell>
  );
}
