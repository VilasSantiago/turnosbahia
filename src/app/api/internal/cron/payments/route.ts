import {getRuntimeDb} from "@/db";
import {getRuntimeEnv} from "@/lib/env";
import {AUTH_NO_STORE_HEADERS as headers} from "@/modules/identity/cache-headers";
import {verifyCronAuthorizationHeader} from "@/modules/notifications/cron-auth";
import {paymentConfig,provider} from "@/modules/payments/provider";
import {reconcile} from "@/modules/payments/processing";

export async function POST(req:Request){
  try{
    const config=paymentConfig();
    if(!config)return new Response(null,{status:404,headers});
    if(!verifyCronAuthorizationHeader(req.headers.get("authorization"),getRuntimeEnv().CRON_SECRET))
      return new Response(null,{status:401,headers});
    return Response.json(await reconcile(getRuntimeDb(),provider(config)),{headers});
  }catch{return new Response(null,{status:503,headers});}
}
