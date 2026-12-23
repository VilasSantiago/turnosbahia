"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { getRuntimeDb } from "@/db";
import { requireAuthenticatedActor } from "@/modules/identity/session";
import type { FormResult } from "@/modules/establishments/actions";
import { changeStatus, failure, updateClient } from "./repo";

export async function manageBooking(_:FormResult,form:FormData):Promise<FormResult> {
  const actor=await requireAuthenticatedActor("/cuenta/establecimientos");
  try {
    if (form.has("client")) {
      await updateClient(getRuntimeDb(),actor,{client:form.get("client"),version:form.get("version"),
        notes:form.get("notes"),blocked:form.get("blocked")??"no"});
    } else {
      await changeStatus(getRuntimeDb(),actor,{booking:form.get("booking"),status:form.get("to")});
    }
    revalidatePath("/cuenta/establecimientos/[local]","page");
    return {success:"Cambios guardados."};
  } catch (error) {
    if (error instanceof ZodError) return {error:"Revisá los campos antes de guardar."};
    const result=failure(error);
    return {error:result.status===409?"Los datos cambiaron. Actualizá la página y revisá el estado.":result.message};
  }
}
