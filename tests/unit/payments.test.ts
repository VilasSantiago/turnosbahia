import {createHmac} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import {paymentConfig,authenticateEvent,preference,provider,parsePayment,signState,verifyState} from "@/modules/payments/provider";

const now=Date.parse("2026-12-23T12:00:00Z");
const config={clientId:"12345",secret:"a".repeat(40),webhookSecret:"b".repeat(40),redirectUri:"https://test.example.org/api/mp/callback"};
const data={id:45,type:"payment",user_id:999,live_mode:false,data:{id:"123"}};
const event=(ts=String(now),body:unknown=data,query="data.id=123&type=payment",suffix="")=>{
  const mac=createHmac("sha256",config.webhookSecret).update("id:123;request-id:req-1;ts:"+ts+";").digest("hex");
  return authenticateEvent(new Request("https://test.example.org/?"+query,{method:"POST",body:JSON.stringify(body),
    headers:{"x-request-id":"req-1","x-signature":"ts="+ts+",v1="+mac+suffix}}),config,now);
};
describe("Fase 6 · contratos de Mercado Pago",()=>{
  it("queda apagado por defecto, en producción, con correo o con retorno ajeno",()=>{
    try{
      vi.stubEnv("LOCAL_MP_SANDBOX","0");
      expect(paymentConfig()).toBeNull();
      for(const [key,val] of Object.entries({LOCAL_MP_SANDBOX:"1",LOCAL_CREDIT_SANDBOX:"1",NODE_ENV:"test",
        APP_URL:"https://localhost:3000",NEXT_PUBLIC_SUPABASE_URL:"http://localhost",DATABASE_URL:"postgres://localhost/db",
        MP_REDIRECT_URI:"https://localhost:3000/api/mp/callback",MP_CLIENT_SECRET:config.secret,
        MP_WEBHOOK_SECRET:config.webhookSecret,MP_CLIENT_ID:config.clientId,RESEND_API_KEY:"",EMAIL_TRANSPORT_MODE:"disabled"}))
        vi.stubEnv(key,val);
      expect(paymentConfig()?.clientId).toBe(config.clientId);
      vi.stubEnv("MP_REDIRECT_URI",config.redirectUri);
      expect(()=>paymentConfig()).toThrow();
      vi.stubEnv("EMAIL_TRANSPORT_MODE","resend");
      expect(paymentConfig()).toBeNull();
      vi.stubEnv("EMAIL_TRANSPORT_MODE","disabled");
      vi.stubEnv("NODE_ENV","production");
      expect(paymentConfig()).toBeNull();
    }finally{vi.unstubAllEnvs();}
  });
  it("valida la firma sobre el identificador de la URL y conserva la marca de tiempo original",async()=>{
    for(const ts of [String(now),String(now/1000)])expect(await event(ts)).toMatchObject({resource:"123",collector:"999"});
    for(const invalid of [event(String(now-300001)),event(String(now+300001)),event(undefined,data,"data.id=124"),
      event(undefined,data,"data.id=123&data.id=123"),event(undefined,{...data,data:{id:"321"}}),
      event(undefined,{...data,live_mode:true}),event(undefined,data,undefined,",v1=aa")])
      expect(await invalid).toBeNull();
  });
  it("rechaza estado OAuth modificado, vencido o de otra sesión",()=>{
    const state=signState("12","session","key".repeat(16),now);
    expect(verifyState(state,"session","key".repeat(16),now)?.shop).toBe("12");
    for(const [s,session,t] of [[state+"x","session",now],[state,"other",now],[state,"session",now+600001]] as const)
      expect(verifyState(s,session,"key".repeat(16),t)).toBeNull();
  });
  it("excluye pagos offline y vence con la reserva sin enviar datos personales",()=>{
    const request=preference({reference:"ref",amount:12345,expires:new Date(now+900000).toISOString(),created:new Date(now).toISOString()});
    expect(request).toMatchObject({external_reference:"ref",expires:true,expiration_date_to:"2026-12-23T12:15:00.000Z",
      items:[{currency_id:"ARS",unit_price:123.45}],payment_methods:{excluded_payment_types:[{id:"ticket"}]}});
    expect(request).not.toHaveProperty("payer");
  });
  it("rechaza importes de fracciones de centavo y eventos de otro pago",()=>{
    const p={id:123,collector_id:999,live_mode:false,status:"approved",external_reference:"ref",currency_id:"ARS",transaction_amount:12.34};
    expect(parsePayment(p,"123").cents).toBe(1234);
    expect(()=>parsePayment({...p,transaction_amount:12.341},"123")).toThrow();
    expect(()=>parsePayment(p,"124")).toThrow();
  });
  it("acepta referencias y reintegros nulos sin aceptar importes corruptos",()=>{
    const p={id:123,collector_id:999,live_mode:false,status:"approved",currency_id:"ARS",transaction_amount:12.34};
    expect(parsePayment({...p,external_reference:null,transaction_amount_refunded:null},"123"))
      .toMatchObject({reference:"",refunded:0,cents:1234});
    expect(parsePayment(p,"123")).toMatchObject({reference:"",refunded:0});
    expect(()=>parsePayment({...p,transaction_amount_refunded:"0"},"123")).toThrow();
  });
  it("distingue invalid_grant al renovar de fallos de configuración y del proveedor",async()=>{
    const reply=(status:number,error:string)=>provider(config,async()=>Response.json({error},{status}));
    await expect(reply(400,"invalid_grant").refresh("test")).rejects.toMatchObject({name:"RefreshRejected"});
    for(const gateway of [reply(400,"invalid_client"),reply(503,"invalid_grant")])
      await expect(gateway.refresh("test")).rejects.not.toMatchObject({name:"RefreshRejected"});
    await expect(reply(400,"invalid_grant").exchange("code","verifier")).rejects.not.toMatchObject({name:"RefreshRejected"});
  });
  it("impide redirecciones HTTP y destinos de checkout ajenos",async()=>{
    const send=vi.fn(async()=>Response.json({id:"pref",sandbox_init_point:"https://example.com/pay"}));
    await expect(provider(config,send).create("synthetic",{reference:"ref",amount:3000,
      created:new Date(now).toISOString(),expires:new Date(now+900000).toISOString()})).rejects.toThrow();
    expect(send).toHaveBeenCalledWith("https://api.mercadopago.com/checkout/preferences",expect.objectContaining({redirect:"error"}));
  });
});
