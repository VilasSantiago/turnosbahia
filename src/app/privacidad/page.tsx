import type { Metadata } from "next";
import Link from "next/link";
import { BackLink, Shell } from "@/components/management/bahia";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Política de privacidad — Turnos Bahía",
  description:
    "Cómo protegemos tus datos personales al reservar o gestionar turnos en Turnos Bahía conforme a la Ley 25.326.",
};

export default function PrivacyPage() {
  return (
    <Shell publicNav>
      <BackLink href="/">Volver al directorio</BackLink>
      <article className="bh-card bh-stack bh-legal">
        <header className="bh-stack">
          <h1>Política de privacidad</h1>
          <small>Última actualización: diciembre de 2026 · República Argentina (Ley 25.326)</small>
        </header>

        <section className="bh-stack">
          <h2>1. Qué datos recolectamos y para qué</h2>
          <p>
            <strong>Clientes que reservan turnos:</strong> solicitamos nombre y apellido, DNI, correo electrónico y
            teléfono exclusivamente para registrar tu turno ante el establecimiento elegido, enviarte avisos
            transaccionales y permitirte consultar, reprogramar o cancelar desde <Link href="/mi-turno">Mis turnos</Link>.
          </p>
          <p>
            <strong>Establecimientos y profesionales:</strong> recolectamos correo electrónico, nombre, datos
            comerciales del local (dirección, barrio, categoría, servicios, precios, horarios y enlace opcional de
            WhatsApp) para publicar el perfil y administrar la agenda.
          </p>
        </section>

        <section className="bh-stack">
          <h2>2. Cómo protegemos tu información</h2>
          <p>
            Nunca mostramos el historial de reservas ingresando únicamente un DNI. El acceso en{" "}
            <Link href="/mi-turno">Mis turnos</Link> exige verificar tu correo mediante un código temporal de un solo uso
            (OTP) y opera sobre sesiones protegidas con cookies <code>HttpOnly</code>.
          </p>
          <p>
            Cuando la medición está habilitada, contamos entradas al directorio, a perfiles públicos y al registro.
            El navegador clasifica el origen por sitio de referencia o etiqueta del enlace. Estos contadores solo
            guardan día, canal y tipo de página. No incluyen la URL, búsquedas, IP ni identificadores personales.
            No usamos cookies de analítica. Respetamos las señales de privacidad DNT y GPC.
          </p>
          <p>
            Los datos sensibles de identificación y las notificaciones en cola se resguardan mediante controles de
            aislamiento por establecimiento y cifrado en servidor. Las contraseñas de cuentas profesionales y
            administrativas son gestionadas por el proveedor de autenticación y nunca se almacenan en texto plano.
          </p>
        </section>

        <section className="bh-stack">
          <h2>3. Uso de ubicación («Cerca de mí»)</h2>
          <p>
            La sugerencia de barrio en el directorio es opcional. Si autorizás el permiso de ubicación, tu navegador
            determina el barrio localmente usando el mapa público de barrios de Bahía Blanca. Turnos Bahía{" "}
            <strong>no recibe ni guarda tus coordenadas GPS</strong>; solo utiliza el nombre del barrio que confirmes al
            buscar.
          </p>
        </section>

        <section className="bh-stack">
          <h2>4. Con quién se comparten los datos</h2>
          <p>
            Los datos de tu reserva se comparten únicamente con el establecimiento donde solicitaste el turno para que
            pueda brindarte el servicio y contactarte ante cambios. No vendemos ni cedemos bases de datos personales a
            terceros con fines publicitarios. Para el envío de correos transaccionales y alojamiento utilizamos
            proveedores de infraestructura bajo acuerdos de confidencialidad y seguridad.
          </p>
        </section>

        <section className="bh-stack">
          <h2>5. Tus derechos (Ley 25.326)</h2>
          <p>
            Como titular de los datos personales tenés derecho a solicitar el acceso, rectificación, actualización o
            supresión de tu información, así como la revocación de tu acceso en el portal. Podés gestionar tus reservas
            y tu correo desde <Link href="/mi-turno">Mis turnos</Link> o solicitar asistencia al establecimiento
            correspondiente.
          </p>
          <p>
            La Agencia de Acceso a la Información Pública (AAIP), en su carácter de Órgano de Control de la Ley N.º
            25.326, tiene la atribución de atender las denuncias y reclamos que interpongan quienes resulten afectados
            en sus derechos por incumplimiento de las normas vigentes en materia de protección de datos personales.
          </p>
        </section>

        <footer className="bh-between bh-legal-foot">
          <Link href="/terminos" className="bh-back">Ver Términos y condiciones</Link>
          <Link href="/" className="bh-back">Ir al directorio</Link>
        </footer>
      </article>
    </Shell>
  );
}
