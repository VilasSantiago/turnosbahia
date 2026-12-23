import "server-only";
import {randomBytes,randomUUID} from "node:crypto";
import {sql} from "drizzle-orm";
import {z} from "zod";
import type {RuntimeDb} from "@/db";
import {runWithActorContext,runWithPaymentContext} from "@/db/context";
import {getRuntimeEnv} from "@/lib/env";
import {encryptAes256Gcm,decryptAes256Gcm,type EncryptedPayload} from "@/lib/crypto";
import {assertAuthorized,type AccountIdentity} from "@/modules/identity/rbac";
import {requireEstablishmentOwner,resolveEstablishmentCommercialContext} from "@/modules/establishments/tenant-context";
import {RefreshRejected,signState,verifyState,type Gateway} from "./provider";

type Owner=AccountIdentity & {sessionId:string|null};
const shopId=z.string().regex(/^[1-9]\d{0,18}$/);
function seal(value:string,scope:string){
  const {ENCRYPTION_KEY:keyHex,ENCRYPTION_KEY_VERSION:keyVersion}=getRuntimeEnv();
  return encryptAes256Gcm(value,{keyHex,keyVersion,aad:scope+":"+keyVersion});
}
function open(value:EncryptedPayload,scope:string){
  const {ENCRYPTION_KEY:keyHex,ENCRYPTION_KEY_VERSION:keyVersion}=getRuntimeEnv();
  if(value.keyVersion!==keyVersion)throw new Error("Clave no disponible");
  return decryptAes256Gcm(value,{keyHex,aad:scope+":"+keyVersion});
}
async function link(db:RuntimeDb,account:Owner,shop:string,op:"begin"|"consume"|"finish"|"disconnect",input:object){
  if(!account.sessionId)throw new Error("Falta sesión verificada");
  const establishmentId=BigInt(shopId.parse(shop));
  const {actor}=await requireEstablishmentOwner(db,account,establishmentId);
  if(op!=="disconnect"){
    const commercialContext=await resolveEstablishmentCommercialContext(db,{...account,establishmentId});
    if(!commercialContext)throw new Error("Local no disponible");
    assertAuthorized(actor,"establishment.mp.connect",{establishmentId,commercialContext});
  }
  return runWithActorContext(db,account,async tx=>{
    const [row]=await tx.execute<{result:EncryptedPayload}>(sql`select private.mp_link(${shop}::bigint,
      ${op},${JSON.stringify(input)}::jsonb) result`);
    return row!.result;
  });
}
export async function startLink(db:RuntimeDb,owner:Owner,shop:string,gateway:Gateway){
  const key=getRuntimeEnv().PORTAL_SESSION_SECRET;
  if(!owner.sessionId)throw new Error("Sesión no disponible");
  const state=signState(shop,owner.sessionId,key);
  const {nonce}=verifyState(state,owner.sessionId,key)!;
  const verifier=randomBytes(48).toString("base64url");
  await link(db,owner,shop,"begin",{nonce,verifier:seal(verifier,"mp:pkce:"+nonce)});
  return gateway.authorize(state,verifier);
}
const scope=(shop:string,collector:string,gen:string)=>["mp",shop,collector,gen].join(":");
export async function finishLink(db:RuntimeDb,owner:Owner,state:string,code:string,gateway:Gateway){
  const parsed=verifyState(state,owner.sessionId??"",getRuntimeEnv().PORTAL_SESSION_SECRET);
  if(!parsed)throw new Error("Autorización inválida");
  const {shop,nonce}=parsed;
  const verifier=await link(db,owner,shop,"consume",{nonce});
  const token=await gateway.exchange(code,open(verifier,"mp:pkce:"+nonce));
  const generation=randomUUID(),collector=token.user_id;
  await link(db,owner,shop,"finish",{nonce,generation,collector,ttl:token.expires_in,
    tokens:seal(JSON.stringify(token),scope(shop,collector,generation))});
}
export async function disconnect(db:RuntimeDb,owner:Owner,shop:string){
  await link(db,owner,shop,"disconnect",{});
}
export async function connected(db:RuntimeDb,slug:string){
  const [row]=await db.execute<{ok:boolean}>(sql`select private.mp_connected(${slug}) ok`);
  return row?.ok??false;
}
export async function accountSummary(db:RuntimeDb,actor:AccountIdentity,shop:string){
  return runWithActorContext(db,actor,async tx=>{
    const [row]=await tx.execute<{result:{connected:boolean;conflicts:number;review:number}|null}>(
      sql`select private.mp_summary(${shop}::bigint) result`);
    return row?.result??null;
  });
}

export async function access(db:RuntimeDb,gateway:Gateway,collector:string,gen:string|null){
  const account=await runWithPaymentContext(db,async tx=>{
    type Row={tokens:EncryptedPayload;generation:string;shop:string;claim:string|null};
    const [row]=await tx.execute<{result:Row}>(
      sql`select private.mp_token(${collector},${gen}::uuid,'claim','{}') result`);
    return row!.result;
  });
  const {shop,generation,claim}=account;
  const binding=scope(shop,collector,generation);
  const current=z.object({access_token:z.string(),refresh_token:z.string(),live_mode:z.literal(false),
    user_id:z.literal(collector)}).parse(JSON.parse(open(account.tokens,binding)));
  if(!claim)return {generation,token:current.access_token};
  const updated=await gateway.refresh(current.refresh_token).catch(async error=>{
    if(error instanceof RefreshRejected){
      await runWithPaymentContext(db,tx=>tx.execute(sql`select private.mp_token(${collector},
        ${generation}::uuid,'invalidate',${JSON.stringify({claim})}::jsonb)`));
    }
    throw error;
  });
  if(updated.user_id!==collector||updated.live_mode!==false)throw new Error("Cuenta inconsistente");
  const data={claim,ttl:updated.expires_in,tokens:seal(JSON.stringify(updated),binding)};
  await runWithPaymentContext(db,tx=>tx.execute(sql`select private.mp_token(${collector},
    ${generation}::uuid,'refresh',${JSON.stringify(data)}::jsonb)`));
  return {generation,token:updated.access_token};
}
