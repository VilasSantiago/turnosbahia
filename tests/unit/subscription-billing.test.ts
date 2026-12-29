import { randomUUID, randomBytes, createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import { billingConfig, gateway, consent, invoiceEvent } from "@/modules/subscriptions/billing";

const env = {NODE_ENV:"test",LOCAL_BILLING_SANDBOX:"1", APP_URL:"http://localhost:3000",
  DATABASE_URL:"postgresql://localhost/db", NEXT_PUBLIC_SUPABASE_URL:"http://localhost:54321",
  BILLING_TEST_SECRET:randomBytes(32).toString("hex")};
const config=billingConfig(env)!;
const ref=randomUUID();
const subscription={id:"abc123",external_reference:ref,collector_id:1,status:"authorized",
  auto_recurring:{frequency:1,frequency_type:"months",currency_id:"ARS",transaction_amount:12500}};
const invoice={id:42,external_reference:ref,preapproval_id:"abc123",debit_date:new Date().toISOString(),
  currency_id:"ARS",transaction_amount:"12500.00",status:"processed",payment:{id:67,status:"approved"}};
const payment={date_approved:invoice.debit_date,id:67,external_reference:ref,collector_id:1,currency_id:"ARS",status:"approved",
  transaction_amount:12500,live_mode:false,transaction_amount_refunded:0};

it("solo permite pruebas locales con secreto propio",()=>{
  expect(config).toBeTruthy();
  for(const bad of [{NODE_ENV:"production"},{VERCEL:"1"},{BILLING_TEST_SECRET:""},
    {DATABASE_URL:"postgresql://otro.test/db"},{EMAIL_TRANSPORT_MODE:"resend"},{APP_URL:"https://localhost.example"}])
    expect(billingConfig({...env,...bad})).toBeNull();
});
it("exige consentimiento, precio y revisión publicados",()=>{
  const input={shop:"3",plan:"pro",revision:ref,ars:"12500",accept:"yes"};
  expect(consent.parse(input).ars).toBe(12500);
  for(const bad of [{plan:"free"},{plan:"otro"},{accept:undefined},{ars:"-1"},{revision:""},{ars:"1e5"}])
    expect(consent.safeParse({...input,...bad}).success).toBe(false);
});
it("crea solo una autorización mensual en pesos y restringe el destino",async()=>{
  const send=vi.fn<typeof fetch>().mockImplementation(async()=>Response.json({...subscription,status:"pending",
    init_point:"https://otro.test/checkout"}));
  await expect(gateway(config,send).create(ref,"pro",12500,"owner@example.test")).rejects.toThrow();
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({status:"pending",external_reference:ref,
    auto_recurring:subscription.auto_recurring});
});
it("verifica factura, acuerdo y cobro independiente sin confiar en el retorno",async()=>{
  const api=(a={},b={},c={})=>gateway(config,async url=>{
    if(String(url).includes("authorized_payments"))return Response.json({...invoice,...a});
    if(String(url).includes("preapproval"))return Response.json({...subscription,...b});
    return Response.json({...payment,...c});
  });
  expect(await api().verify("42")).toMatchObject({reference:ref,agreement:"abc123",payment:"67",ars:12500,invoice:"42",state:"paid"});
  for(const [a,b,c] of [[{id:55}],[{external_reference:randomUUID()}],[{transaction_amount:"11000"}],
    [{},{collector_id:2}],[{},{id:"other"}],[{},{auto_recurring:{...subscription.auto_recurring,frequency:2}}],
    [{},{},{external_reference:"unknown"}],[{},{},{transaction_amount:1}],[{},{},{currency_id:"USD"}],
    [{},{},{live_mode:true}],[{},{},{collector_id:2}],[{},{},{id:9}]])
    await expect(api(a,b,c).verify("42")).rejects.toThrow();
  expect((await api({},{},{status:"pending"}).verify("42")).state).toBe("waiting");
  expect((await api({},{},{transaction_amount_refunded:1}).verify("42")).state).toBe("review");
});
it("acepta únicamente eventos firmados recientes de la factura indicada",async()=>{
  const ts=String(Date.now());
  const mac=createHmac("sha256",env.BILLING_TEST_SECRET).update('id:42;request-id:req;ts:'+ts+';').digest("hex");
  const req=(id="42",type="subscription_authorized_payment")=>new Request("http://localhost/webhook?data.id=42",{
    method:"POST",headers:{"x-request-id":"req","x-signature":"ts="+ts+",v1="+mac},
    body:JSON.stringify({id:2,type,data:{id},live_mode:false,user_id:1})});
  expect(await invoiceEvent(req(),config)).toBe("42");
  expect(await invoiceEvent(req("43"),config)).toBeNull();
  expect(await invoiceEvent(req("42","payment"),config)).toBeNull();
  expect(await invoiceEvent(req(),config,Date.now()+310000)).toBeNull();
  expect(await invoiceEvent(req(),{...config,webhookSecret:"different"})).toBeNull();
});

it("rechaza abrir el simulador desde un despliegue o el piloto privado",async()=>{
  const {parseRuntimeEnv}=await import("@/lib/env");
  for(const mode of [{VERCEL:"1"},{NODE_ENV:"production"},{PILOT_PASSWORD:randomUUID()}])
    expect(()=>parseRuntimeEnv({...env,...mode})).toThrow(/suscripciones de prueba/);
});

it("la cancelación debe coincidir con el acuerdo, titular de cobro y referencia",async()=>{
  for(const change of [{status:"authorized"},{collector_id:7},{external_reference:randomUUID()},{id:"incorrect"}]){
    const api=gateway(config,async()=>Response.json({...subscription,status:"cancelled",...change}));
    await expect(api.cancel(subscription.id,ref)).rejects.toThrow();
  }
  const api=gateway(config,async()=>Response.json({...subscription,status:"cancelled"}));
  await expect(api.cancel(subscription.id,ref)).resolves.toBeUndefined();
});
