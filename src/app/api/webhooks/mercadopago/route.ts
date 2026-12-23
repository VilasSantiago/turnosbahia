import {getRuntimeDb} from "@/db";
import {AUTH_NO_STORE_HEADERS as headers} from "@/modules/identity/cache-headers";
import {paymentConfig,authenticateEvent} from "@/modules/payments/provider";
import {receive} from "@/modules/payments/processing";

export async function POST(req:Request){
  const reply=(status:number)=>new Response(null,{status,headers});
  try{
    const config=paymentConfig();
    if(!config)return reply(404);
    const event=await authenticateEvent(req,config);
    if(!event)return reply(401);
    await receive(getRuntimeDb(),event,"signed_webhook");
    return reply(200);
  }catch{return reply(503);}
}
