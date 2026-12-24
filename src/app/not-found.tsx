import {BackLink, Shell} from "@/components/management/bahia";

export default function NotFound() {
  return <Shell publicNav>
    <section className="bh-card bh-stack">
      <h1>No encontramos esta página</h1>
      <p>Revisá el enlace o buscá el establecimiento en el directorio.</p>
      <BackLink href="/">Volver al directorio</BackLink>
    </section>
  </Shell>;
}
