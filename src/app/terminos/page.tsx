import type { Metadata } from "next";
import Link from "next/link";
import { BackLink, Shell } from "@/components/management/bahia";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Términos y condiciones — Turnos Bahía",
  description:
    "Condiciones de uso de Turnos Bahía para clientes y establecimientos adheridos.",
};

export default function TermsPage() {
  return (
    <Shell publicNav>
      <BackLink href="/">Volver al directorio</BackLink>
      <article className="bh-card bh-stack bh-legal">
        <header className="bh-stack">
          <h1>Términos y condiciones</h1>
          <small>Última actualización: diciembre de 2026 · Bahía Blanca, República Argentina</small>
        </header>

        <section className="bh-stack">
          <h2>1. Alcance de la plataforma</h2>
          <p>
            Turnos Bahía es una plataforma tecnológica que conecta a clientes con establecimientos y profesionales
            independientes para consultar disponibilidad y reservar turnos online. Cada establecimiento es el único
            responsable por los servicios ofrecidos, sus precios, horarios, atención presencial y facturación.
          </p>
        </section>

        <section className="bh-stack">
          <h2>2. Reservas, reprogramaciones y cancelaciones</h2>
          <p>
            Reservar como cliente en Turnos Bahía es gratuito. Al confirmar una reserva asumís el compromiso de asistir
            o avisar dentro del plazo configurado por el establecimiento.
          </p>
          <p>
            Podés consultar, reprogramar o cancelar tus turnos antes de la hora de inicio desde{" "}
            <Link href="/mi-turno">Mis turnos</Link>, respetando la ventana de anticipación publicada en el perfil de
            cada negocio.
          </p>
        </section>

        <section className="bh-stack">
          <h2>3. Alta de establecimientos y planes comerciales</h2>
          <p>
            Todo establecimiento nuevo requiere revisión y aprobación previa antes de figurar en el directorio público.
            Los negocios aprobados inician en el plan Free y pueden consultar los planes Pro e Ilimitado
            conforme a los <Link href="/#aranceles">aranceles vigentes</Link>.
          </p>
          <p>
            Durante el piloto no se realizan cobros. Los precios en dólares son de referencia.
            Al habilitarse la contratación, el titular deberá aceptar el importe en pesos argentinos y la renovación
            automática mensual. Cada período se habilitará al confirmarse el pago. Cancelar la renovación desde
            Mis establecimientos detendrá los débitos futuros y conservará el período abonado.
          </p>
        </section>

        <section className="bh-stack">
          <h2>4. Señas y créditos de seña</h2>
          <p>
            Cuando el cobro de señas con Mercado Pago se encuentre habilitado para establecimientos en planes
            elegibles, la transacción será directa entre el cliente y el establecimiento. Turnos Bahía no intermedia
            fondos ni cobra comisiones sobre las señas.
          </p>
          <p>
            En reservas con seña, las cancelaciones realizadas dentro del plazo configurado por el local o iniciadas por
            el profesional no generan reembolso monetario automático, sino un código de crédito válido por 30 días
            corridos exclusivamente para el mismo establecimiento, que cubre el 100 % de la próxima seña sujeto a
            aceptación expresa de ambas partes al momento de activar y utilizar la modalidad.
          </p>
        </section>

        <section className="bh-stack">
          <h2>5. Uso aceptable y disponibilidad</h2>
          <p>
            Está prohibido utilizar la plataforma para realizar reservas falsas, automatizar consultas abusivas,
            suplantar identidades o publicar información engañosa. Turnos Bahía podrá suspender cuentas o
            establecimientos ante incumplimientos o riesgos de seguridad.
          </p>
          <p>
            Estos términos se rigen por las leyes de la República Argentina. Ante cualquier controversia será competente
            la jurisdicción ordinaria correspondiente conforme a la normativa aplicable al consumidor y al comercio.
          </p>
        </section>

        <footer className="bh-between bh-legal-foot">
          <Link href="/privacidad" className="bh-back">Ver Política de privacidad</Link>
          <Link href="/" className="bh-back">Ir al directorio</Link>
        </footer>
      </article>
    </Shell>
  );
}
