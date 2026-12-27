import { Entry } from "@/components/metrics/entry";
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

const PLAN_LABELS: Record<string, string> = {
  free: "Plan Free (Gratis · 15 turnos/mes)",
  pro: "Plan Pro (USD 10/mes · 300 turnos/mes)",
  unlimited: "Plan Ilimitado (USD 35/mes · turnos ilimitados y hasta 5 agendas)",
};

export default async function RegisterPage({searchParams}:{searchParams:Promise<{negocio?:string;plan?:string}>}) {
  const params = await searchParams;
  const plan = params.plan && Object.hasOwn(PLAN_LABELS, params.plan) ? params.plan : undefined;
  const user = await getServerSessionUser();
  if (user) {
    if (params.negocio === "1") {
      redirect(plan ? `/cuenta/establecimientos/nuevo?plan=${plan}` : "/cuenta/establecimientos/nuevo");
    }
    redirect("/cuenta");
  }

  return (
    <AuthShell
      title="Crear cuenta"
      description={
        plan
          ? `Plan de interés: ${PLAN_LABELS[plan]}. Completá tus datos para crear tu cuenta y registrar tu negocio.`
          : "Completá tus datos. Te enviaremos un correo de confirmación para activar tu cuenta."
      }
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
      {plan && (
        <p className="rounded-md border border-primary/30 bg-secondary px-4 py-3 text-sm text-foreground">
          Elegiste <strong>{PLAN_LABELS[plan]}</strong>. Al aprobarse tu negocio empezás gratis. Elegir un plan acá no inicia una suscripción.
        </p>
      )}
      <RegisterForm />
      {process.env.SITE_METRICS_ENABLED==="1" && <Entry page="registration"/>}
    </AuthShell>
  );
}
