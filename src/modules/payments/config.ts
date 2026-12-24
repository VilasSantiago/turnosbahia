import "server-only";
import {z} from "zod";
import {enabled} from "@/modules/credits/local";

export type Config={clientId:string;secret:string;webhookSecret:string;redirectUri:string};
const value=z.string().min(1).max(4096);

export function paymentConfig():Config|null{
  if(!enabled()||process.env.LOCAL_MP_SANDBOX!=="1")return null;
  const parsed=z.object({clientId:z.string().regex(/^\d+$/),secret:value.min(16),webhookSecret:value.min(32),
    redirectUri:z.url({protocol:/^https$/})}).safeParse({
    clientId:process.env.MP_CLIENT_ID,secret:process.env.MP_CLIENT_SECRET,webhookSecret:process.env.MP_WEBHOOK_SECRET,
    redirectUri:process.env.MP_REDIRECT_URI,
  });
  if(!parsed.success)throw new Error("Configuración incompleta de pruebas de pagos");
  const url=new URL(parsed.data.redirectUri);
  if(url.pathname!=="/api/mp/callback"||url.search||url.hash||url.username||url.password||
    url.origin!==new URL(process.env.APP_URL!).origin)throw new Error("Retorno OAuth no permitido");
  return parsed.data;
}
