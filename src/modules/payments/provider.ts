import "server-only";
import {createHash,randomBytes} from "node:crypto";
import {z} from "zod";
import {computeHmacSha256,verifyHmacSha256} from "@/lib/crypto";
import {enabled} from "@/modules/credits/security";

export type Config={clientId:string;secret:string;webhookSecret:string;redirectUri:string};
const id=z.union([z.int().positive().transform(String),z.string().regex(/^[1-9]\d{0,18}$/)]);
const value=z.string().min(1).max(4096);
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");

export function paymentConfig():Config|null{
  if(!enabled()||process.env.LOCAL_MP_SANDBOX!=="1")return null;
  const parsed=z.object({clientId:z.string().regex(/^\d+$/),secret:value.min(16),webhookSecret:value.min(32),
    redirectUri:z.url({protocol:/^https$/})}).safeParse({
    clientId:process.env.MP_CLIENT_ID,secret:process.env.MP_CLIENT_SECRET,webhookSecret:process.env.MP_WEBHOOK_SECRET,
    redirectUri:process.env.MP_REDIRECT_URI,
  });
  if(!parsed.success)throw new Error("Configuración incompleta de pruebas de pagos");
  const url=new URL(parsed.data.redirectUri);
  if(url.pathname!=="/api/mp/callback"||url.search||url.hash||url.username||url.password||
    url.origin!==new URL(process.env.APP_URL!).origin)throw new Error("Retorno OAuth no permitido");
  return parsed.data;
}

export function signState(shop:string,session:string,key:string,now=Date.now()){
  const data=[shop,randomBytes(32).toString("hex"),now].join(".");
  return data+"."+computeHmacSha256("mp-state:"+data+":"+session,key);
}
export function verifyState(state:string,session:string,key:string,now=Date.now()){
  const [shop,nonce,time,signature,...extra]=state.split(".");
  if(!shop||!nonce||!time||!signature||!session||extra.length||!id.safeParse(shop).success||
    !/^[a-f0-9]{64}$/.test(nonce)||!/^\d{13}$/.test(time)||Number(time)>now||now-Number(time)>=600000||
    !verifyHmacSha256("mp-state:"+[shop,nonce,time].join(".")+":"+session,key,signature))return null;
  return {shop,nonce:hash(nonce)};
}

const tokenSchema=z.object({access_token:value,refresh_token:value,expires_in:z.int().positive().max(31536000),
  user_id:id,live_mode:z.literal(false)});
export type Credentials=z.infer<typeof tokenSchema>;
type Order={reference:string;amount:number;expires:string;created:string};
export function preference(order:Order){
  if(!Number.isSafeInteger(order.amount)||order.amount<=0||
    Date.parse(order.expires)-Date.parse(order.created)!==900000)throw new Error("Reserva inválida");
  return {external_reference:order.reference,expires:true,expiration_date_from:new Date(order.created).toISOString(),
    expiration_date_to:new Date(order.expires).toISOString(),payment_methods:{excluded_payment_types:[{id:"ticket"}]},
    items:[{title:"Seña de turno",quantity:1,currency_id:"ARS",unit_price:order.amount/100}]};
}
function cents(amount:number){
  const integer=Math.round(amount*100);
  if(!Number.isSafeInteger(integer)||integer/100!==amount||integer<0)throw new Error("Importe inválido");
  return integer;
}
export function parsePayment(raw:unknown,expected:string){
  const p=z.object({id,collector_id:id,live_mode:z.boolean(),external_reference:value.max(256).nullish().transform(v=>v??""),currency_id:z.string().length(3),
    status:value.max(64),transaction_amount:z.number(),transaction_amount_refunded:z.number().nullish().transform(v=>v??0)}).parse(raw);
  if(p.id!==expected)throw new Error("Recurso distinto al solicitado");
  return {payment:p.id,collector:p.collector_id,live:p.live_mode,reference:p.external_reference,currency:p.currency_id,
    status:p.status,cents:cents(p.transaction_amount),refunded:cents(p.transaction_amount_refunded)};
}
export class PreferenceRejected extends Error{}
export class RefreshRejected extends Error{
  override name="RefreshRejected";
}
export function provider(config:Config,send:typeof fetch=fetch){
  async function call(path:string,token?:string,body?:object){
    const response=await send("https://api.mercadopago.com"+path,{method:body?"POST":"GET",cache:"no-store",
      redirect:"error",signal:AbortSignal.timeout(6000),
      headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},
      body:body?JSON.stringify(body):undefined});
    if(!response.ok){
      if(path==="/oauth/token" && response.status===400 && body &&
         "grant_type" in body && body.grant_type==="refresh_token"){
        const failure=await response.json().catch(()=>null);
        if(failure?.error==="invalid_grant")throw new RefreshRejected();
      }
      if(path==="/checkout/preferences" && [400,401,403,422].includes(response.status))throw new PreferenceRejected();
      throw new Error("Proveedor no disponible");
    }
    return await response.json() as unknown;
  }
  const exchange=async(params:object)=>tokenSchema.parse(await call("/oauth/token",undefined,
    {client_id:config.clientId,client_secret:config.secret,test_token:"true",...params}));
  return {
    authorize(state:string,verifier:string){
      return "https://auth.mercadopago.com/authorization?"+new URLSearchParams({client_id:config.clientId,
        redirect_uri:config.redirectUri,response_type:"code",platform_id:"mp",state,code_challenge_method:"S256",
        code_challenge:createHash("sha256").update(verifier).digest("base64url")});
    },
    exchange:(code:string,verifier:string)=>exchange({grant_type:"authorization_code",code:value.parse(code),
      code_verifier:verifier,redirect_uri:config.redirectUri}),
    refresh:(token:string)=>exchange({grant_type:"refresh_token",refresh_token:token}),
    async create(token:string,order:Order){
      const result=z.object({id:value.max(256),sandbox_init_point:z.url()}).parse(
        await call("/checkout/preferences",token,preference(order)));
      const url=new URL(result.sandbox_init_point);
      if(url.origin!=="https://sandbox.mercadopago.com.ar"||url.username||url.password||url.pathname!=="/checkout/v1/redirect"||
         url.searchParams.get("pref_id")!==result.id)throw new Error("Destino no permitido");
      return {id:result.id,checkout:url.href};
    },
    async payment(token:string,resource:string){
      return parsePayment(await call("/v1/payments/"+id.parse(resource),token),resource);
    },
    async search(token:string,reference:string){
      const params=new URLSearchParams({external_reference:reference,limit:"50"});
      const result=z.object({results:z.array(z.object({id})).max(50),paging:z.object({total:z.int().nonnegative()})})
        .parse(await call("/v1/payments/search?"+params,token));
      if(result.paging.total>result.results.length)throw new Error("Requiere revisión manual");
      return result.results.map(row=>row.id);
    },
  };
}
export type Gateway=ReturnType<typeof provider>;

export async function authenticateEvent(request:Request,config:Config,now=Date.now()){
  const signature=request.headers.get("x-signature")??"";
  const rid=request.headers.get("x-request-id")??"";
  const resources=new URL(request.url).searchParams.getAll("data.id");
  const resource=id.safeParse(resources[0]).data;
  if(resources.length!==1||!resource||!/^[\w-]{1,128}$/.test(rid)||signature.length>128)return null;
  const parts=signature.split(",").map(v=>v.trim());
  const ts=parts.find(v=>/^ts=(?:\d{10}|\d{13})$/.test(v))?.slice(3);
  const mac=parts.find(v=>/^v1=[0-9a-f]{64}$/i.test(v))?.slice(3);
  if(parts.length!==2||!ts||!mac||Math.abs(now-Number(ts)*(ts.length===10?1000:1))>300000||
    !verifyHmacSha256(`id:${resource};request-id:${rid};ts:${ts};`,config.webhookSecret,mac))return null;
  const reader=request.body?.getReader();
  if(!reader)return null;
  const chunks:Uint8Array[]=[];
  let size=0;
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>16384){await reader.cancel();return null;}
    chunks.push(value);
  }
  const raw=Buffer.concat(chunks).toString();
  const body=z.object({id,type:z.literal("payment"),live_mode:z.literal(false),user_id:id,data:z.object({id})})
    .safeParse(await Promise.resolve().then(()=>JSON.parse(raw)).catch(()=>null)).data;
  if(!body||body.data.id!==resource)return null;
  // El cuerpo solo orienta la consulta. El pago se verifica siempre contra la API.
  return {resource,collector:body.user_id,event:[body.user_id,resource,body.id].join(":"),digest:hash(raw)};
}
