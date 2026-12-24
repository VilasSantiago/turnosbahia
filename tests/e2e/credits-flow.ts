import {expect,type Page} from "@playwright/test";
import postgres from "postgres";

// Solo se ejecuta en Next dev aislado, con el dueño y el titular OTP del fixture de catálogo.
export async function exerciseCredits(owner:Page,guest:Page,shop:string,contact:string,date:string){
  const url=process.env.DATABASE_MIGRATION_URL;
  const local=(value:string)=>["127.0.0.1","localhost","[::1]"].includes(new URL(value).hostname);
  if(!url||!local(url)||!local(guest.url())||!local(owner.url())||!contact.endsWith("@example.com"))
    throw new Error("Se requiere un entorno sintético local.");
  const db=postgres(url,{prepare:false});
  try{
    const [fixture]=await db`select id,slug from public.establishments where name=${shop}
      and public_id=${new URL(owner.url()).pathname.split("/").at(-1)!}::uuid`;
    if(!fixture)throw new Error("No se encontró el local de la prueba.");
    await db`insert into private.credit_sandbox(establishment_id) values(${fixture.id})`;
    await owner.getByRole("link",{name:"Servicios",exact:true}).click();
    await owner.getByText("Nuevo servicio",{exact:true}).click();
    const editor=owner.locator("details").filter({hasText:"Nuevo servicio"});
    await editor.getByLabel("Nombre del servicio").fill("Servicio con crédito");
    await editor.getByLabel("Duración (min)").fill("30");
    await editor.getByLabel("Precio en ARS").fill("12000");
    await editor.locator('select[name="depositType"]').selectOption("fixed");
    await editor.locator('input[name="deposit"]').fill("1000");
    await editor.locator('input[name="consent"]').check();
    await editor.getByRole("button",{name:"Crear servicio"}).click();
    await expect(owner.getByRole("heading",{name:"Servicio con crédito"})).toBeVisible();
    async function reserve(code?:string){
      await guest.goto("/"+fixture!.slug+"?fecha="+date);
      await guest.getByRole("link",{name:/Servicio con crédito/}).click();
      await guest.getByRole("radio",{name:"11:00"}).check();
      await guest.getByLabel("Nombre y apellido").fill("Titular del crédito");
      await guest.getByLabel("Correo electrónico",{exact:true}).fill(contact);
      await guest.getByLabel("DNI",{exact:true}).fill("12345678");
      await guest.getByLabel("Teléfono").fill("2910000000");
      const method=guest.getByLabel("Cómo cubrir la seña");
      await expect(method).toHaveValue("simulate");
      if(code){
        await method.selectOption("credit");
        const field=guest.getByLabel("Código de crédito");
        await field.fill(" "+code+" ");
        expect((await field.inputValue()).trim()===code).toBe(true);
      }
      await guest.locator('input[name="consent"]').check();
      await guest.getByRole("button",{name:"Confirmar turno"}).click();
      await guest.getByRole("link",{name:"Ver mis turnos",exact:true}).click();
      const visit=guest.getByRole("article").filter({hasText:"Servicio con crédito"})
        .filter({hasText:code?"Cubierta con crédito":"Pago simulado"});
      await visit.getByText("Cancelar turno",{exact:true}).click();
      const confirm=visit.getByRole("button",{name:"Confirmar cancelación"});
      if(code){
        await confirm.click();
        const loss=visit.getByLabel(/Entiendo que estoy fuera de plazo/);
        await expect(loss).toBeVisible();
        await loss.check();
      }
      await confirm.click();
      await expect(visit).toContainText("Cancelado por vos");
    }
    await reserve();
    const reveal=guest.getByRole("button",{name:"Ver código",exact:true});
    await expect(reveal).toBeEnabled();
    const [response]=await Promise.all([
      guest.waitForResponse(r=>r.request().method()==="POST" && new URL(r.url()).pathname==="/api/portal"),
      reveal.click(),
    ]);
    expect(response.status()).toBe(200);
    const shown=guest.locator('output strong[translate="no"]');
    const code=await shown.innerText();
    expect(/^TB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(code)).toBe(true);
    expect(guest.url().includes(code)).toBe(false);
    await guest.getByRole("button",{name:"Ocultar código"}).click();
    await expect(shown).toHaveCount(0);
    await db`update public.establishments set cancellation_window_hours=720 where id=${fixture.id}`;
    await reserve(code);
    await expect(guest.getByText("No tenés créditos disponibles.")).toBeVisible();
  }finally{await db.end();}
}
