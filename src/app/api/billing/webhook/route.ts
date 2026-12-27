import { getRuntimeDb } from "@/db";
import { billingConfig, gateway, invoiceEvent } from "@/modules/subscriptions/billing";
import { settle } from "@/modules/subscriptions/billing.repo";

export async function POST(request:Request){
  const config=billingConfig();
  if(!config)return new Response(null,{status:404});
  try{
    const invoice=await invoiceEvent(request,config);
    if(!invoice)return new Response(null,{status:401});
    const result=await gateway(config).verify(invoice);
    if(result.state!=="waiting")await settle(getRuntimeDb(),result);
    return new Response(null,{status:204});
  }catch{
    return new Response(null,{status:503});
  }
}
