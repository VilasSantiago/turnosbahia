"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { getRuntimeDb } from "@/db";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { AuthorizationError } from "@/modules/identity/rbac";
import { requireAuthenticatedActor } from "@/modules/identity/session";
import type { FormResult } from "@/modules/establishments/actions";
import { TenantAccessError } from "@/modules/establishments/tenant-context";
import { CatalogError, mutateCatalog } from "./repo";

export async function saveCatalog(_:FormResult, form:FormData):Promise<FormResult> {
  const base = "/cuenta/establecimientos";
  const actor = await requireAuthenticatedActor(base);
  try {
    const {publicId} = await mutateCatalog(getRuntimeDb(),actor,form);
    revalidatePath(base + "/" + publicId);
    return {success:"Cambios guardados."};
  } catch (error) {
    if (error instanceof CatalogError) return {error:error.message};
    if (error instanceof ZodError) {
      const issue = error.issues.find(i=>i.code==="custom");
      return { error:issue?.message ?? "Revisá los datos. Usá importes con hasta dos decimales y duraciones en minutos enteros." };
    }
    if (error instanceof RangeError) return {error:"Revisá la fecha y las franjas. Usá horas válidas y sin ambigüedades."};
    const pg = error as {code?:string;cause?:{code?:string}};
    const code = pg.cause?.code ?? pg.code;
    if (code==="TB409") return {error:"El cambio afecta un turno vigente. Resolvé primero ese compromiso."};
    if (code==="23P01") return { error:"La franja se superpone con otra. Elegí otro horario." };
    if (code==="23505") return { error:"Ya existe esa configuración. Actualizá la página para editarla." };
    if (code==="23514") return { error:"Revisá la duración, el margen y la seña, incluidos los valores por profesional." };
    if (error instanceof AuthorizationError || error instanceof TenantAccessError || code==="42501" || code==="23503") {
      return {error:"Acción no disponible. Revisá la agenda seleccionada, los permisos y el límite del plan."};
    }
    logger.error("catalog.save_failed", toSafeErrorMetadata(error));
    return {error:"No se pudo guardar. Actualizá la página y volvé a intentarlo."};
  }
}
