import "server-only";
import {createHash} from "node:crypto";
import {z} from "zod";
import {getRuntimeEnv} from "@/lib/env";
import {computeHmacSha256} from "@/lib/crypto";
import {bookingInput} from "@/modules/bookings/input";

export const accessInput=z.strictObject({
  dni:bookingInput.shape.dni,email:bookingInput.shape.email,reference:z.uuid().optional(),
});
export const codeInput=z.string().regex(/^\d{6}$/);
export const fingerprint=(parts:string[])=>computeHmacSha256(JSON.stringify(parts),getRuntimeEnv().OTP_PEPPER);
export const proof=(id:string,scope:string,code:string)=>fingerprint(["portal:v1",id,scope,code]);
export const commitment=(value:string)=>createHash("sha256").update(value).digest("hex");
export const sessionDigest=(token:string)=>computeHmacSha256("dni_portal:"+token,getRuntimeEnv().PORTAL_SESSION_SECRET);
export const portalCookie="tb_dni_portal";
export const requestMessage="Si los datos coinciden, te llegará un código por correo. Vence en 10 minutos.";
