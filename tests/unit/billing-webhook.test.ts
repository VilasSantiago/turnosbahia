import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/billing/webhook/route";
import { settle } from "@/modules/subscriptions/billing.repo";

vi.mock("@/db",()=>({getRuntimeDb:()=>({})}));
vi.mock("@/modules/subscriptions/billing.repo",()=>({settle:vi.fn()}));

const secret=randomBytes(32).toString("hex");
const ref=randomUUID();
function event(key=secret){
  const ts=Date.now();
  const mac=createHmac("sha256",key).update(`id:18;request-id:abc;ts:${ts};`).digest("hex");
  return new Request("http://localhost/api/billing/webhook?data.id=18",{
    method:"POST",headers:{"x-signature":`ts=${ts},v1=${mac}`,"x-request-id":"abc"},
    body:JSON.stringify({id:99,user_id:1,type:"subscription_authorized_payment",live_mode:false,
      data:{id:"18"},plan:"unlimited",shop:"12345",status:"approved"}),
  });
}
const approvedAt="2026-12-27T12:00:00.000Z";
const cutoff="2026-12-27T12:00:01.000Z";
function setup(status:string,contract="authorized",date:string|null=approvedAt){
  for(const [k,v] of Object.entries({LOCAL_BILLING_SANDBOX:"1",BILLING_TEST_SECRET:secret,
    APP_URL:"http://localhost:3000",DATABASE_URL:"postgresql://localhost/db",
    NEXT_PUBLIC_SUPABASE_URL:"http://localhost:54321",EMAIL_TRANSPORT_MODE:"disabled",
    RESEND_API_KEY:undefined,VERCEL:undefined,PILOT_PASSWORD:undefined}))vi.stubEnv(k,v);
  const price={transaction_amount:18000,currency_id:"ARS"};
  const fields={...price,external_reference:ref,collector_id:1};
  const send=vi.fn<typeof fetch>().mockImplementation(async url=>{
    const path=new URL(String(url)).pathname;
    if(path==="/authorized_payments/18")return Response.json({...fields,id:18,preapproval_id:"sub1",
      debit_date:new Date().toISOString(),payment:{id:78,status:"approved"},status:"processed"});
    if(path==="/preapproval/sub1")return Response.json({...fields,id:"sub1",status:contract,cancelled_at:contract==="cancelled"?cutoff:null,
      auto_recurring:{...price,frequency:1,frequency_type:"months"}});
    if(path==="/v1/payments/78")return Response.json({...fields,id:78,status,date_approved:date,live_mode:false,transaction_amount_refunded:0});
    throw new Error("Ruta inesperada");
  });
  vi.stubGlobal("fetch",send);
  return send;
}
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.resetAllMocks();});

it("bloquea en piloto antes de procesar y descarta firmas inválidas antes de hacer consultas",async()=>{
  const send=setup("approved");
  expect((await POST(event("otro"))).status).toBe(401);
  vi.stubEnv("PILOT_PASSWORD",randomUUID());
  expect((await POST(event())).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
  expect(settle).not.toHaveBeenCalled();
});
it("un cuerpo que dice aprobado no activa una cuota pendiente",async()=>{
  const send=setup("pending");
  expect((await POST(event())).status).toBe(204);
  expect(send).toHaveBeenCalledTimes(3);
  expect(settle).not.toHaveBeenCalled();
});
it("aplica solo los datos verificados y permite reenvíos ante error transaccional",async()=>{
  setup("approved");
  vi.mocked(settle).mockRejectedValueOnce(new Error("transacción fallida")).mockResolvedValueOnce("paid");
  expect((await POST(event())).status).toBe(503);
  expect((await POST(event())).status).toBe(204);
  expect(settle).toHaveBeenLastCalledWith({},{
    state:"paid",approvedAt,cancelledAt:null,reference:ref,agreement:"sub1",payment:"78",invoice:"18",ars:18000,debit:expect.any(String),
  });
});

it.each([[approvedAt,"paid"],[cutoff,"review"],["2026-12-27T12:00:02.000Z","review"],[null,"review"]] as const)(
  "conserva el aviso tardío y clasifica la aprobación %s como %s",async(date,state)=>{
    setup("approved","cancelled",date);
    vi.mocked(settle).mockResolvedValueOnce(state);
    expect((await POST(event())).status).toBe(204);
    expect(settle).toHaveBeenCalledWith({},expect.objectContaining({state,approvedAt:date,cancelledAt:cutoff,invoice:"18"}));
  });
