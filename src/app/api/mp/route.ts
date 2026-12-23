import {z} from "zod";
import {getRuntimeDb} from "@/db";
import {getRuntimeEnv} from "@/lib/env";
import {AUTH_NO_STORE_HEADERS as headers} from "@/modules/identity/cache-headers";
import {validateCsrfOrigin} from "@/modules/identity/schemas";
import {getAuthenticatedActor} from "@/modules/identity/session";
import {paymentConfig,provider} from "@/modules/payments/provider";
import {startLink,disconnect} from "@/modules/payments/accounts";

export async function POST(req:Request){
  try{
    const config=paymentConfig();
    if(!config)return new Response(null,{status:404,headers});
    if(!validateCsrfOrigin(req.headers,getRuntimeEnv().APP_URL))return new Response(null,{status:403,headers});
    const actor=await getAuthenticatedActor();
    if(!actor?.sessionId)return new Response(null,{status:401,headers});
    const params=new URL(req.url).searchParams;
    const shop=z.string().regex(/^[1-9]\d{0,18}$/).parse(params.get("shop"));
    const action=z.enum(["connect","disconnect"]).parse(params.get("action"));
    if(action==="connect"){
      const url=await startLink(getRuntimeDb(),actor,shop,provider(config));
      return Response.json({url},{headers});
    }
    await disconnect(getRuntimeDb(),actor,shop);
    return Response.json({ok:true},{headers});
  }catch{return new Response(null,{status:403,headers});}
}
