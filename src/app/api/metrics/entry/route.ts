import { getRuntimeDb } from "@/db";
import { getRuntimeEnv } from "@/lib/env";
import { consumeRateLimit, extractClientIp } from "@/lib/rate-limit";
import { channels, landings, type Channel, type Landing } from "@/modules/metrics/source";
import { recordEntry } from "@/modules/metrics/traffic.repo";

const reply=(status:number)=>new Response(null,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(request:Request){
  if(process.env.SITE_METRICS_ENABLED!=="1")return reply(404);
  const h=request.headers;
  if(h.get("origin")!==new URL(getRuntimeEnv().APP_URL).origin ||
    (h.has("sec-fetch-site") && h.get("sec-fetch-site")!=="same-origin"))return reply(403);
  if(h.get("dnt")==="1" || h.get("sec-gpc")==="1" ||
    /bot|crawler|spider|preview|headless|lighthouse|facebookexternalhit/i.test(h.get("user-agent")??""))return reply(204);
  const source=h.get("x-tb-source"), page=h.get("x-tb-page");
  if(!source || !page || !Object.hasOwn(channels,source) || !Object.hasOwn(landings,page) ||
    (h.has("content-length") && h.get("content-length")!=="0") || new URL(request.url).search)return reply(400);
  try{
    const reader=request.body?.getReader();
    if(reader && !(await reader.read()).done){
      await reader.cancel();
      return reply(400);
    }
    const {allowed}=await consumeRateLimit(getRuntimeDb(),{scope:"metrics:entry",identifier:extractClientIp(h),
      windowSeconds:60,maxAttempts:60});
    if(!allowed)return reply(429);
    await recordEntry(source as Channel,page as Landing);
    return reply(204);
  }catch{return reply(503);}
}
