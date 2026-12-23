import {createDecipheriv} from "node:crypto";
import {expect,type Page} from "@playwright/test";
import postgres from "postgres";
import {buildNotificationEnvelopeAad} from "@/modules/notifications/schemas";

async function syntheticCode(page:Page,contact:string) {
  const url=process.env.DATABASE_MIGRATION_URL;
  if(!url || !["127.0.0.1","localhost","[::1]"].includes(new URL(url).hostname))
    throw new Error("La verificación del portal necesita la base de pruebas local.");
  const id=(await page.context().cookies()).find(c=>c.name==="tb_dni_challenge")?.value;
  if(!id)throw new Error("Falta el desafío del navegador.");
  const key="portal:"+id+":current";
  const db=postgres(url,{prepare:false});
  try{
    const [row]=await db`select encrypted_envelope from public.notification_outbox
      where idempotency_key=${key} and type='client_dni_otp' and status='pending'`;
    const encrypted=row?.encrypted_envelope;
    if(!encrypted)throw new Error("Falta el aviso de prueba.");
    const fromHex=(s:string)=>Buffer.from(s,"hex");
    const decipher=createDecipheriv("aes-256-gcm",fromHex(process.env.ENCRYPTION_KEY!),fromHex(encrypted.iv));
    decipher.setAAD(Buffer.from(buildNotificationEnvelopeAad(key,"client_dni_otp")));
    decipher.setAuthTag(fromHex(encrypted.authTag));
    const msg=JSON.parse(Buffer.concat([decipher.update(fromHex(encrypted.ciphertext)),decipher.final()]).toString("utf8"));
    if(msg.recipient!==contact)throw new Error("El correo de destino no coincide.");
    await db`update public.notification_outbox set status='cancelled',cancelled_at=now(),encrypted_envelope=null
      where idempotency_key=${key} and status='pending'`;
    return msg.payload.otpCode as string;
  }finally{await db.end();}
}

export async function exercisePortal(page:Page,contact:string,reference:string,afterMove?:()=>Promise<void>) {
  await page.getByRole("link",{name:"Vincular a mis turnos"}).click();
  await page.getByLabel("DNI",{exact:true}).fill("12345678");
  await page.getByLabel("Correo electrónico",{exact:true}).fill(contact);
  await page.getByLabel(/Código de reserva/).fill(reference);
  await page.getByRole("button",{name:"Enviar código"}).click();
  await expect(page.getByLabel("Código de 6 dígitos")).toBeVisible();
  await page.getByLabel("Código de 6 dígitos").fill(await syntheticCode(page,contact));
  await page.getByRole("button",{name:"Verificar código"}).click();
  await page.getByRole("link",{name:"Reprogramar",exact:true}).click();
  await page.getByLabel("Nuevo horario").selectOption({label:"10:00 h"});
  await page.getByRole("button",{name:"Confirmar nuevo horario"}).click();
  await expect(page.getByRole("article")).toContainText("10:00");
  await afterMove?.();
  await page.getByRole("button",{name:"Cerrar sesión"}).click();
  await expect(page.getByRole("heading",{name:"Acceso por correo"})).toBeVisible();
}
