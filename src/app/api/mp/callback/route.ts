import {getRuntimeDb} from "@/db";
import {AUTH_NO_STORE_HEADERS as headers} from "@/modules/identity/cache-headers";
import {getAuthenticatedActor} from "@/modules/identity/session";
import {paymentConfig,provider} from "@/modules/payments/provider";
import {finishLink} from "@/modules/payments/accounts";

export async function GET(req:Request){
  const response=(ok:boolean)=>new Response(null,{status:303,headers:{...headers,
    "Referrer-Policy":"no-referrer",Location:"/cuenta/establecimientos?mp="+(ok?"ok":"error")}});
  try{
    const config=paymentConfig();
    if(!config)return new Response(null,{status:404,headers});
    const actor=await getAuthenticatedActor();
    const params=new URL(req.url).searchParams;
    if(!actor?.sessionId||params.has("error")||params.getAll("state").length!==1||params.getAll("code").length!==1)
      return response(false);
    await finishLink(getRuntimeDb(),actor,params.get("state")!,params.get("code")!,provider(config));
    return response(true);
  }catch{return response(false);}
}
