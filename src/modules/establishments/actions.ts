"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { manualPilotReview, pilotGate } from "@/lib/pilot";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { getRuntimeDb } from "@/db";
import { getRuntimeEnv, isLoopbackHostname } from "@/lib/env";
import { logger, toSafeErrorMetadata } from "@/lib/logger";
import { consumeRateLimit } from "@/lib/rate-limit";
import { requireAdminActor, requireAuthenticatedActor } from "@/modules/identity/session";
import { dispatchOutboxNotificationBestEffort } from "@/modules/notifications/dispatcher";
import { createResendHttpTransport } from "@/modules/notifications/resend-transport";
import { createEstablishmentWithOwner } from "./establishments.repo";
import { registrationSchema } from "./management";
import { applyReduction, chooseAgenda, manageCategory, moderate, setPlan, StaleFormError } from "./management.repo";

const adminPath = "/admin/establecimientos";
const ownerPath = "/cuenta/establecimientos";

export type FormResult = { error?: string; field?: string; success?: string };

function fields(form: FormData, names: string[]) {
  return Object.fromEntries(names.filter(name => form.has(name)).map(name => [name, form.get(name)]));
}

function errorCode(error: unknown) {
  const detail = error as { code?: string; cause?: { code?: string } } | null;
  return detail?.cause?.code ?? detail?.code;
}

function failure(error: unknown): FormResult {
  const code = errorCode(error);
  if (code === "23505") return { error: "Ese enlace ya está en uso. Elegí otro.", field: "slug" };
  if (code === "P0002" || error instanceof StaleFormError) {
    return { error: "La información cambió. Actualizá la página y revisá la selección." };
  }
  if (code === "22023" || code === "23514" || error instanceof ZodError) {
    return { error: "Revisá los datos. Si programás una reducción, indicá un cierre futuro del período vigente." };
  }
  logger.error("establishment.action_failed", toSafeErrorMetadata(error));
  return { error: "No pudimos guardar los cambios. Actualizá la página e intentá de nuevo." };
}

export async function registerShop(_: FormResult, form: FormData): Promise<FormResult> {
  const actor = await requireAuthenticatedActor(ownerPath + "/nuevo");
  if (actor.platformRole !== "user" || !actor.emailConfirmedAt) {
    return { error: "Necesitás una cuenta personal con correo confirmado." };
  }
  const parsed = registrationSchema.safeParse(fields(form, [
    "name", "slug", "categoryId", "initialProfessionalName", "description",
    "whatsappContact", "neighborhood", "addressLine",
  ]));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path[0]);
    return { field, error: field === "categoryId" ? "Elegí una categoría disponible." :
      issue?.message ?? "Revisá los datos ingresados." };
  }
  const env = getRuntimeEnv();
  const db = getRuntimeDb();
  const local = isLoopbackHostname(new URL(env.APP_URL).hostname);
  const manual = !local && manualPilotReview(env.EMAIL_TRANSPORT_MODE) &&
    pilotGate(ownerPath + "/nuevo", (await headers()).get("authorization")) === null;
  const recipient = env.ADMIN_NOTIFICATION_EMAIL;
  if (!manual && (!recipient || (!local && (env.EMAIL_TRANSPORT_MODE !== "resend"
      || recipient.endsWith(".test"))))) {
    return { error: "El alta está temporalmente fuera de servicio. Intentá más tarde." };
  }
  const encryption = { keyHex: env.ENCRYPTION_KEY, keyVersion: env.ENCRYPTION_KEY_VERSION };
  try {
    const limit = await consumeRateLimit(db, {
      identifier: actor.userId, scope: "establishment:create", maxAttempts: 10, windowSeconds: 3600,
    });
    if (!limit.allowed) return { error: "Llegaste al límite de solicitudes. Volvé a intentarlo en una hora." };
    const created = await createEstablishmentWithOwner(db, {
      actor, input: parsed.data,
      ...(!manual && recipient ? {
        notice: { recipientEmail: recipient, ownerDisplayName: actor.fullName, encryption },
      } : {}),
    });
    if (created.notificationId && env.EMAIL_TRANSPORT_MODE === "resend" && env.RESEND_API_KEY && env.RESEND_FROM_EMAIL) {
      await dispatchOutboxNotificationBestEffort(db, {
        notificationId: created.notificationId, appUrl: env.APP_URL, encryption,
        transport: createResendHttpTransport({
          apiKey: env.RESEND_API_KEY, fromEmail: env.RESEND_FROM_EMAIL, apiBaseUrl: env.RESEND_API_BASE_URL,
        }),
      });
    }
  } catch (error) {
    if (errorCode(error) === "22023") {
      return { field: "categoryId", error: "Esa categoría ya no está disponible. Elegí otra." };
    }
    return failure(error);
  }
  revalidatePath(adminPath);
  revalidatePath(ownerPath);
  redirect(ownerPath);
}

export async function decide(_: FormResult, form: FormData): Promise<FormResult> {
  const actor = await requireAdminActor(adminPath);
  try {
    await moderate(getRuntimeDb(), actor, fields(form, ["establishmentId", "from", "to", "version"]));
  } catch (error) { return failure(error); }
  revalidatePath(adminPath);
  revalidatePath(ownerPath);
  return { success: "Se guardó la decisión." };
}

export async function saveCategory(_: FormResult, form: FormData): Promise<FormResult> {
  const actor = await requireAdminActor("/admin/categorias");
  try {
    await manageCategory(getRuntimeDb(), actor, fields(form, ["categoryId", "version", "name", "slug", "sortOrder", "active"]));
  } catch (error) {
    if (error instanceof ZodError) return { error: "Revisá el nombre, el enlace y el orden de la categoría." };
    return failure(error);
  }
  revalidatePath("/admin/categorias");
  revalidatePath(adminPath);
  revalidatePath(ownerPath + "/nuevo");
  return { success: "Categoría guardada." };
}

export async function changePlan(_: FormResult, form: FormData): Promise<FormResult> {
  const actor = await requireAdminActor(adminPath);
  let outcome;
  try {
    outcome = await setPlan(getRuntimeDb(), actor, fields(form, ["establishmentId", "from", "to", "version", "periodEnd"]));
  } catch (error) { return failure(error); }
  revalidatePath(adminPath);
  revalidatePath(ownerPath);
  return { success: outcome === "scheduled" ? "Reducción programada." : "Plan actualizado." };
}

export async function retainAgenda(_: FormResult, form: FormData): Promise<FormResult> {
  const actor = await requireAuthenticatedActor(ownerPath);
  try {
    await chooseAgenda(getRuntimeDb(), actor, fields(form, ["establishmentId", "professionalId", "requestId"]));
  } catch {
    return { error: "No pudimos confirmar la agenda. Actualizá la página y volvé a elegir." };
  }
  revalidatePath(adminPath);
  revalidatePath(ownerPath);
  return { success: "Guardamos tu elección." };
}

export async function finishReduction(_: FormResult, form: FormData): Promise<FormResult> {
  const actor = await requireAdminActor(adminPath);
  try {
    const applied = await applyReduction(getRuntimeDb(), actor, fields(form, ["establishmentId", "requestId"]));
    if (!applied) return { error: "Revisá la fecha de cierre y la elección de agenda. Si están confirmadas, intentá nuevamente." };
  } catch (error) { return failure(error); }
  revalidatePath(adminPath);
  revalidatePath(ownerPath);
  return { success: "Se aplicó la reducción." };
}
