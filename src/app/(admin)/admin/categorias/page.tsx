import { BackLink, Shell } from "@/components/management/bahia";
import { MutationForm, Submit } from "@/components/management/forms";
import { getRuntimeDb } from "@/db";
import { saveCategory } from "@/modules/establishments/actions";
import { adminCategories } from "@/modules/establishments/management.repo";
import { requireAdminPageActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Categorías — Turnos Bahía" };

type Category = Awaited<ReturnType<typeof adminCategories>>[number];

function CategoryFields({ entry }: { entry?: Category }) {
  return <MutationForm action={saveCategory}>
    {entry && <>
      <input type="hidden" name="categoryId" value={String(entry.id)}/>
      <input type="hidden" name="version" value={entry.version}/>
    </>}
    <label>Nombre<input name="name" minLength={2} maxLength={80} defaultValue={entry?.name} required/></label>
    <label>Enlace corto<input name="slug" minLength={2} maxLength={60} defaultValue={entry?.slug}
      pattern="[a-z0-9]+(-[a-z0-9]+)*" title="Minúsculas sin acentos, números y guiones" placeholder="ejemplo-de-rubro"
      autoCapitalize="none" spellCheck={false} required/></label>
    <label>Orden<input name="sortOrder" type="number" min={0} max={2147483647} defaultValue={entry?.sortOrder ?? 0} required/></label>
    <label>Estado<select name="active" defaultValue={String(entry?.active ?? true)}>
      <option value="true">Activa</option>
      <option value="false">Inactiva</option>
    </select></label>
    <Submit>{entry ? "Guardar cambios" : "Crear categoría"}</Submit>
  </MutationForm>;
}

export default async function CategoriesPage() {
  const account = await requireAdminPageActor("/admin/categorias");
  const categories = await adminCategories(getRuntimeDb(), account);
  return <Shell admin>
    <BackLink href="/admin/establecimientos">Establecimientos</BackLink>
    <h1>Categorías</h1>
    <p className="bh-lead">Las categorías inactivas se ocultan en las altas y se conservan en las fichas existentes.</p>
    <div className="bh-stack">
      <section className="bh-card bh-stack">
        <h2>Nueva categoría</h2>
        <CategoryFields/>
      </section>
      {categories.map(entry => <details key={String(entry.id)} className="bh-card">
        <summary>{entry.name} <span>{entry.active ? "Activa" : "Inactiva"} · Orden {entry.sortOrder}</span></summary>
        <CategoryFields entry={entry}/>
      </details>)}
    </div>
  </Shell>;
}
