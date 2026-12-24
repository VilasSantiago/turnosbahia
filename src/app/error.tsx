"use client";

import Link from "next/link";

export default function PageError({retry}:{retry:()=>void}) {
  return <main id="main-content" tabIndex={-1} className="mx-auto grid max-w-xl gap-5 px-5 py-16">
    <h1 className="text-2xl font-semibold">No pudimos cargar la página</h1>
    <p role="alert">Si estabas reservando, consultá tus turnos antes de hacer otra solicitud.</p>
    <div className="flex flex-wrap items-center gap-5">
      <button type="button" className="min-h-11 rounded-md bg-primary px-4 text-primary-foreground" onClick={retry}>
        Volver a intentar
      </button>
      <Link href="/mi-turno" className="underline">Mis turnos</Link>
      <Link href="/" className="underline">Directorio</Link>
    </div>
  </main>;
}
