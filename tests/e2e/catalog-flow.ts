import { expect, type Page } from "@playwright/test";
import {exerciseCredits} from "./credits-flow";
import { exercisePortal } from "./portal-flow";
import { waitForAuthEmailLink } from "./mailpit-helper";

/** Dos sesiones independientes. El titular nunca usa las cookies AAL2. */
export async function exerciseCatalog(admin:Page, owner:Page, uid:string) {
  const email = `e2e-catalog-${uid}@turnosbahia.test`;
  const password = `CatalogoSeg9!${uid}`;
  const shop = `Estudio Norte ${uid}`;
  await owner.goto("/registro",{waitUntil:"networkidle"});
  const afterTimestampMs=Date.now();
  await owner.getByLabel("Nombre y apellido").fill("Ana Titular");
  await owner.getByLabel("Correo electrónico").fill(email);
  await owner.getByLabel("Contraseña",{exact:true}).fill(password);
  await owner.getByLabel("Confirmar contraseña",{exact:true}).fill(password);
  await owner.getByRole("button",{name:"Crear cuenta"}).click();
  await expect(owner.getByRole("status").filter({hasText:"enlace de confirmación"})).toContainText("enlace de confirmación");
  await owner.goto(await waitForAuthEmailLink({recipientEmail:email,afterTimestampMs}),{waitUntil:"networkidle"});
  await owner.getByRole("link",{name:"Mis establecimientos"}).click();
  await owner.getByRole("link",{name:"Sumá tu negocio"}).click();
  await owner.getByLabel("Nombre comercial").fill(shop);
  await owner.getByLabel(/Nombre del primer profesional/).fill("Ana Titular");
  await owner.getByRole("combobox",{name:"Categoría"}).selectOption({label:"Barberías"});
  await owner.getByRole("button",{name:"Enviar a revisión"}).click();
  const card = owner.getByRole("article").filter({hasText:shop});
  await expect(card).toContainText("En revisión");

  await admin.goto(`/admin/establecimientos?q=${uid}`);
  const review=admin.getByRole("article").filter({hasText:shop});
  for (const [button,status] of [["Aprobar","Aprobado"],["Suspender","Suspendido"],["Reactivar","Aprobado"]] as const) {
    await review.getByRole("button",{name:button,exact:true}).click();
    await expect(review).toContainText(status);
  }
  await review.locator("summary").filter({hasText:"Cambiar plan"}).click();
  await review.getByRole("combobox",{name:"Nuevo plan",exact:true}).selectOption("unlimited");
  await review.getByRole("button",{name:"Asignar plan"}).click();
  await expect(review).toContainText("Plan Ilimitado");

  await owner.reload();
  await card.getByRole("link",{name:"Servicios y agenda"}).click();
  await expect(owner.getByRole("heading",{name:"Prepará tu agenda"})).toBeVisible();
  await expect(owner.getByRole("link",{name:"Asignar un servicio activo"})).toBeVisible();
  await expect(owner.getByRole("link",{name:"Definir días y horarios"})).toBeVisible();
  await owner.getByText("Nuevo servicio",{exact:true}).click();
  const service=owner.locator("details").filter({hasText:"Nuevo servicio"});
  await service.getByLabel("Nombre del servicio").fill("Corte de prueba");
  await service.getByLabel("Duración (min)").fill("45");
  await service.getByLabel("Precio en ARS").fill("8500,50");
  await service.getByRole("button",{name:"Crear servicio"}).click();
  await expect(owner.getByRole("heading",{name:"Corte de prueba"})).toBeVisible();

  const day=new Date(Date.now()+7*86400000);
  await owner.getByRole("link",{name:"Horarios",exact:true}).click();
  await owner.getByText("Nueva franja",{exact:true}).click();
  const hours=owner.locator("details").filter({hasText:"Nueva franja"});
  await hours.getByRole("combobox",{name:"Día",exact:true}).selectOption(String(day.getUTCDay()));
  await hours.getByLabel("Desde",{exact:true}).fill("09:00");
  await hours.getByLabel("Hasta",{exact:true}).fill("13:00");
  await hours.getByRole("button",{name:"Agregar franja"}).click();
  await expect(owner.getByText("09:00–13:00",{exact:true})).toBeVisible();
  await owner.getByRole("link",{name:"Disponibilidad",exact:true}).click();
  await owner.getByLabel("Fecha",{exact:true}).fill(day.toISOString().slice(0,10));
  await owner.getByRole("button",{name:"Ver horarios"}).click();
  await expect(owner.getByRole("listitem")).toHaveCount(7);
  await expect(owner.getByText("12:00",{exact:true})).toBeVisible();
  expect(await owner.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);

  const date=day.toISOString().slice(0,10);
  const guest=await owner.context().browser()!.newPage({baseURL:new URL(owner.url()).origin});
  try {
    await guest.goto("/?q="+encodeURIComponent(shop)+"&service=Corte&fecha="+date);
    const result=guest.getByRole("article").filter({hasText:shop});
    await result.getByRole("link",{name:"09:00",exact:true}).click();
    await expect(guest.getByRole("radio",{name:"09:00"})).toBeChecked();
    const month=guest.getByRole("region",{name:"Calendario de turnos"});
    await expect(month.locator('a[aria-current="date"]')).toHaveAttribute("data-open","true");
    await expect(month).toContainText("Atención de 09:00");
    for (const width of [360,390,430,1280]) {
      await guest.setViewportSize({width,height:820});
      expect(await guest.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    }
    await guest.getByLabel("Nombre y apellido").fill("Invitado de prueba");
    const creditUI=process.env.F5B_UI==="1";
    const contact=`visita-${uid}@example.${creditUI?"com":"test"}`;
    await guest.getByLabel("Correo electrónico").fill(contact);
    await guest.getByLabel("DNI",{exact:true}).fill("12345678");
    await guest.getByLabel("Teléfono").fill("2910000000");
    await guest.getByRole("button",{name:"Confirmar turno"}).click();
    await expect(guest.getByRole("heading",{name:"Turno registrado"})).toBeVisible();
    expect(guest.url()).not.toContain("12345678");
    const reference=await guest.getByRole("status").getByText(/^[a-f0-9-]{36}$/).innerText();
    await exercisePortal(guest,contact,reference,creditUI?
      ()=>exerciseCredits(owner,guest,shop,contact,date):undefined);
  } finally {await guest.close();}
  await owner.getByRole("link",{name:"Calendario",exact:true}).click();
  await owner.getByLabel("Desde",{exact:true}).fill(date);
  await owner.getByRole("button",{name:"Ver agenda"}).click();
  const booking=owner.getByRole("article").filter({hasText:"Invitado de prueba"});
  await expect(booking).toContainText("Confirmado");
  await booking.getByText("Cancelar turno",{exact:true}).click();
  await booking.getByRole("button",{name:"Confirmar cancelación"}).click();
  await expect(booking).toContainText("Cancelado por el local");
  await owner.getByRole("link",{name:"Clientes",exact:true}).click();
  await owner.getByRole("link",{name:/Invitado de prueba/}).click();
  await owner.getByLabel("Notas privadas").fill("Contacto de prueba");
  await owner.getByLabel(/Bloquear nuevas reservas/).check();
  await Promise.all([
    owner.waitForResponse(r=>r.request().method()==="POST" && r.url().includes("/cuenta/establecimientos/") && r.ok()),
    owner.getByRole("button",{name:"Guardar ficha"}).click(),
  ]);
  await owner.getByRole("link",{name:/Volver al listado/}).click();
  await owner.getByRole("link",{name:/Invitado de prueba.*Bloqueado/}).click();
  await expect(owner).toHaveURL(/[?&]cliente=[a-f0-9-]+/);
  await expect(owner.getByLabel("Notas privadas")).toBeVisible();
  await owner.reload();
  await expect(owner.getByLabel(/Bloquear nuevas reservas/)).toBeChecked();
  await owner.getByRole("link",{name:"Disponibilidad",exact:true}).click();

  await owner.getByText("Agregar profesional",{exact:true}).click();
  await owner.getByLabel("Nombre del profesional").fill("María Agenda");
  await owner.getByRole("button",{name:"Crear agenda"}).click();
  await expect(owner.getByRole("link",{name:"María Agenda"})).toBeVisible();
  await admin.reload();
  await review.getByText("Cambiar plan",{exact:true}).click();
  await review.getByRole("combobox",{name:"Nuevo plan",exact:true}).selectOption("free");
  await review.getByLabel(/Fin del período actual/).fill(`${day.getUTCFullYear()+1}-05-01T12:00`);
  await review.getByRole("button",{name:"Programar reducción"}).click();
  await expect(review).toContainText("Reducción pendiente a Free");
  await owner.goto("/cuenta/establecimientos");
  await card.getByLabel("Agenda que querés conservar").selectOption({label:"María Agenda"});
  await card.getByRole("button",{name:"Guardar elección"}).click();
  await expect(card).toContainText("Agenda elegida · María Agenda");
  await review.getByRole("button",{name:"Suspender",exact:true}).click();
  await expect(review).toContainText("Suspendido");
  await admin.goto("/admin",{waitUntil:"networkidle"});
}
