import "server-only";
import { computeHmacSha256 } from "@/lib/crypto";
import { z } from "zod";
import { parsePayment, signedEvent } from "@/modules/payments/provider";

export const paidPlan = z.enum(["pro", "unlimited"]);
export const pesos = z.string().regex(/^[1-9]\d{0,7}$/).transform(Number);
export const shopId = z.string().regex(/^[1-9]\d{0,18}$/);
export const consent = z.object({
  shop: shopId, plan: paidPlan, revision: z.uuid(), ars: pesos, accept: z.literal("yes"),
});

type Config = {webhookSecret:string};
export function billingConfig(env:Record<string,string|undefined>=process.env):Config|null {
  const secret=env.BILLING_TEST_SECRET;
  if (env.LOCAL_BILLING_SANDBOX!=="1" || !["development","test"].includes(env.NODE_ENV??"") ||
      env.VERCEL || env.PILOT_PASSWORD || env.RESEND_API_KEY || env.EMAIL_TRANSPORT_MODE==="resend" ||
      !secret || !/^[a-f0-9]{64}$/.test(secret) ||
      [env.CRON_SECRET,env.MP_WEBHOOK_SECRET,env.ENCRYPTION_KEY].includes(secret)) return null;
  try {
    for(const url of [env.APP_URL,env.DATABASE_URL,env.NEXT_PUBLIC_SUPABASE_URL]){
      if(!url || !["localhost","127.0.0.1","[::1]"].includes(new URL(url).hostname)) return null;
    }
    return {webhookSecret:secret};
  } catch {return null;}
}

// Emulador aislado. No admite credenciales, destinos ni modos de cobro productivos.
const endpoint="http://127.0.0.1:41982";
const collector="1";
const numeric=z.union([z.int().positive().transform(String),shopId]);
const agreementId=z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const amount=z.union([z.int().positive(),z.string().regex(/^[1-9]\d{0,7}(?:\.00)?$/).transform(Number)]);
const agreementSchema=z.object({
  id:agreementId,external_reference:z.uuid(),collector_id:numeric,status:z.string(),
  cancelled_at:z.iso.datetime({offset:true}).nullish(),
  auto_recurring:z.object({frequency:z.literal(1),frequency_type:z.literal("months"),
    transaction_amount:amount,currency_id:z.literal("ARS")}),
});
const invoiceSchema=z.object({
  id:numeric,preapproval_id:agreementId,external_reference:z.uuid(),currency_id:z.literal("ARS"),
  transaction_amount:amount,debit_date:z.iso.datetime({offset:true}),status:z.string(),
  payment:z.object({id:numeric,status:z.string()}).nullish(),
});

export async function invoiceEvent(request:Request,config:Config,now=Date.now()){
  const event=await signedEvent(request,config.webhookSecret,"subscription_authorized_payment",now);
  return event?.collector===collector ? event.resource : null;
}

function check(ok:boolean):asserts ok{
  if(!ok) throw new Error("La operación no coincide con la suscripción");
}

export function gateway(config:Config,send:typeof fetch=fetch){
  async function api(path:string, method="GET", body?:unknown){
    const response=await send(endpoint+path,{method,cache:"no-store",redirect:"error",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+computeHmacSha256("billing-simulator",config.webhookSecret)},
      body:body ? JSON.stringify(body) : undefined,signal:AbortSignal.timeout(5000)});
    if(!response.ok) throw new Error("Operación sin confirmar");
    return response.json() as Promise<unknown>;
  }
  return {
    async ready(){
      z.object({ready:z.literal(true)}).parse(await api("/health"));
    },
    async create(reference:string,plan:z.infer<typeof paidPlan>,ars:number,email:string){
      const result=agreementSchema.extend({init_point:z.url()}).parse(await api("/preapproval","POST",{
        reason:"Turnos Bahía · "+(plan==="pro"?"Pro":"Ilimitado"),
        payer_email:email,external_reference:reference,status:"pending",
        back_url:new URL("/cuenta/establecimientos",process.env.APP_URL??"http://localhost:3000").href,
        auto_recurring:{frequency:1,frequency_type:"months",currency_id:"ARS",transaction_amount:ars},
      }));
      check((result.status==="pending" || result.status==="authorized") &&
        result.external_reference===reference && result.collector_id===collector &&
        result.auto_recurring.transaction_amount===ars && result.init_point===endpoint+"/checkout/"+result.id);
      return {id:result.id,url:result.init_point};
    },
    async cancel(id:string,reference:string){
      const result=agreementSchema.parse(await api("/preapproval/"+agreementId.parse(id),"PUT",{status:"cancelled"}));
      check(result.id===id && result.external_reference===reference && result.collector_id===collector && result.status==="cancelled");
    },
    async verify(id:string){
      const bill=invoiceSchema.parse(await api("/authorized_payments/"+shopId.parse(id)));
      check(bill.id===id);
      if(!bill.payment)return {state:"waiting" as const};
      const [rawAgreement,rawPayment]=await Promise.all([
        api("/preapproval/"+bill.preapproval_id), api("/v1/payments/"+bill.payment.id),
      ]);
      const sub=agreementSchema.parse(rawAgreement);
      const pay=parsePayment(rawPayment,bill.payment.id);
      const ars=bill.transaction_amount;
      check(sub.id===bill.preapproval_id && sub.collector_id===collector && sub.external_reference===bill.external_reference &&
        sub.auto_recurring.transaction_amount===ars && pay.reference===sub.external_reference && pay.collector===collector &&
        pay.currency==="ARS" && pay.cents===ars*100 && !pay.live);
      const approvedAt=z.object({date_approved:z.iso.datetime({offset:true}).nullish()})
        .parse(rawPayment).date_approved??null;
      const cancelledAt=sub.status==="cancelled"?sub.cancelled_at??null:null;
      const details={reference:sub.external_reference,agreement:sub.id,payment:pay.payment,ars,
        invoice:id,debit:bill.debit_date,approvedAt,cancelledAt};
      if(pay.refunded>0 || ["refunded","charged_back","in_mediation"].includes(pay.status))
        return {...details,state:"review" as const};
      if(bill.status!=="processed" || bill.payment.status!=="approved" || pay.status!=="approved")
        return {state:"waiting" as const};
      // La fecha del pago verificado decide el orden, nunca la llegada del webhook.
      if(!approvedAt || (sub.status!=="authorized" &&
          (!cancelledAt || Date.parse(approvedAt)>=Date.parse(cancelledAt))))
        return {...details,state:"review" as const};
      return {...details,state:"paid" as const};
    },
  };
}
export type Settlement=Exclude<Awaited<ReturnType<ReturnType<typeof gateway>["verify"]>>,{state:"waiting"}>;
