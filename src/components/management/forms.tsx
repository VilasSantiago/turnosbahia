"use client";

import { ArrowRight, CalendarDays, Check, Clock3, Link2, MapPin, Store, UserRound } from "lucide-react";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { registerShop, type FormResult } from "@/modules/establishments/actions";
import { normalizeEstablishmentSlug } from "@/modules/establishments/slugs";

export function Submit({ children, secondary = false, value }: {
  children: ReactNode; secondary?: boolean; value?: string;
}) {
  const { pending } = useFormStatus();
  return <button className={secondary ? "bh-button bh-secondary" : "bh-button"}
    type="submit" name={value ? "to" : undefined} value={value} disabled={pending}>
    {pending ? "Guardando…" : children}
  </button>;
}

export function MutationForm({ children, action }: {
  children: ReactNode; action: (state: FormResult, form: FormData) => Promise<FormResult>;
}) {
  const [state, submit] = useActionState(action, {});
  return <form action={submit}>
    <div className="bh-row">{children}</div>
    {state.error && <p className="bh-error" role="alert">{state.error}</p>}
    {state.success && <p role="status" className="bh-ok">{state.success}</p>}
  </form>;
}

export function Registration({ categories, owner, host }: {
  categories: { id: string; name: string }[]; owner: string; host: string;
}) {
  const [state, submit] = useActionState(registerShop, {});
  const [values, setValues] = useState({
    name: "", slug: "", categoryId: "", initialProfessionalName: owner,
    description: "", neighborhood: "", addressLine: "", whatsappContact: "",
  });
  const [customSlug, setCustomSlug] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.error && state.field) {
      const field = form.current?.elements.namedItem(state.field);
      if (field instanceof HTMLElement) {
        const details = field.closest("details");
        if (details) details.open = true;
        field.focus();
      }
    }
  }, [state]);

  function bind(name: keyof typeof values) {
    const invalid = state.field === name;
    return {
      name, value: values[name], "aria-invalid": invalid,
      "aria-describedby": invalid ? "bh-error" : undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        const value = event.target.value;
        if (name === "slug") setCustomSlug(value.length > 0);
        const slug = name === "name" && !customSlug
          ? normalizeEstablishmentSlug(value).slice(0, 60).replace(/-+$/, "")
          : values.slug;
        setValues({ ...values, slug, [name]: value });
      },
    };
  }

  const category = categories.find(item => item.id === values.categoryId);
  return <form ref={form} action={submit} className="bh-grid">
    <div className="bh-card bh-fields">
      <h2><Store size={22} aria-hidden="true"/>Datos del establecimiento</h2>
      <label>Nombre comercial
        <input {...bind("name")} required minLength={2} maxLength={100} autoComplete="organization" placeholder="Ej. Estudio Sur"/>
      </label>
      <label>Categoría
        <select {...bind("categoryId")} required>
          <option value="">Elegí una categoría</option>
          {categories.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label>Enlace del establecimiento
        <span className="bh-address"><span>{host}/</span><input {...bind("slug")} required minLength={3}
          maxLength={60} autoComplete="off" spellCheck={false} autoCapitalize="none" placeholder="estudio-sur"/></span>
        <small>Usá letras, números y guiones. Una vez aprobado, el enlace queda fijo.</small>
      </label>
      <label>Nombre del primer profesional
        <input {...bind("initialProfessionalName")} required minLength={2} maxLength={100} autoComplete="name"/>
        <small>Es el nombre que aparecerá en la primera agenda.</small>
      </label>
      <details>
        <summary>Ubicación y contacto <span>Opcional</span></summary>
        <div className="bh-fields">
          <label>Barrio en Bahía Blanca<input {...bind("neighborhood")} minLength={2} maxLength={80} placeholder="Ej. Centro"/></label>
          <label>Dirección<input {...bind("addressLine")} minLength={3} maxLength={160} autoComplete="street-address"/></label>
          <label>WhatsApp con código de país<input {...bind("whatsappContact")} type="tel" autoComplete="tel" maxLength={30} placeholder="+54 9 291…"/></label>
          <label>Descripción<textarea {...bind("description")} rows={3} maxLength={1000}/></label>
        </div>
      </details>
      {state.error && <p role="alert" id="bh-error" className="bh-error">{state.error}</p>}
      <Submit>Enviar a revisión <ArrowRight size={18} aria-hidden="true"/></Submit>
    </div>
    <aside className="bh-stack">
      <section className="bh-card bh-preview">
        <div className="bh-between"><strong>Vista previa</strong><span className="bh-tag">Plan Free</span></div>
        <div className="bh-avatar" aria-hidden="true">{values.name.trim().slice(0, 1).toUpperCase() || <Store/>}</div>
        <h2>{values.name.trim() || "Tu establecimiento"}</h2>
        <p>{category?.name ?? "Sin categoría"}</p>
        <hr/>
        <p><MapPin/>{[values.neighborhood.trim(), "Bahía Blanca"].filter(Boolean).join(", ")}</p>
        <p><UserRound/>{values.initialProfessionalName.trim() || "Primer profesional"}</p>
        <p><Link2/>/{normalizeEstablishmentSlug(values.slug) || "tu-enlace"}</p>
      </section>
      <section className="bh-explain">
        <h2>¿Qué pasa después?</h2>
        <p><Clock3/>Vamos a revisar tu solicitud antes de aprobar el establecimiento.</p>
        <p><CalendarDays/>Tu plan inicial incluye una agenda. Podés consultar el estado en Mis establecimientos.</p>
      </section>
    </aside>
  </form>;
}

export function PlanControl({ plan, period, options, expired }: {
  plan: string; expired: boolean; period: string | null; options: { code: string; name: string }[];
}) {
  const [next, setNext] = useState("");
  const reduction = !!next && (plan === "unlimited" || next === "free");
  return <>
    <label>Nuevo plan
      <select required name="to" value={next} onChange={event => setNext(event.target.value)}>
        <option value="">Elegí un plan</option>
        {options.map(option => <option key={option.code} value={option.code}>{option.name}</option>)}
      </select>
    </label>
    {reduction && expired && <p className="bh-note">El período anterior venció el {period}. Indicá el cierre del período vigente.</p>}
    {reduction && period && !expired ? <p>Se aplicará al cierre del {period} (hora argentina).</p> :
      <label>{reduction ? "Fin del período actual" : "Fin del nuevo período (opcional)"} · hora argentina
        <input name="periodEnd" type="datetime-local" required={reduction}/>
      </label>}
    <Submit><Check size={17} aria-hidden="true"/>{reduction ? "Programar reducción" : "Asignar plan"}</Submit>
    {reduction && <p className="bh-note">Se conserva el plan hasta el cierre. Si hay varias agendas activas, el dueño deberá elegir una. Se mantienen el historial y los compromisos existentes.</p>}
  </>;
}
