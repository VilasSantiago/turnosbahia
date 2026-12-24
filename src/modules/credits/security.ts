import "server-only";
import {randomInt} from "node:crypto";
import {computeHmacSha256,decryptAes256Gcm,encryptAes256Gcm,type EncryptedPayload} from "@/lib/crypto";

export {enabled} from "./local";
type Keys={ENCRYPTION_KEY:string;ENCRYPTION_KEY_VERSION:number;CREDIT_PEPPER:string};
export type Scope={identity:string;establishment:string;credit:string};
const alphabet="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const group=()=>Array.from({length:4},()=>alphabet[randomInt(32)]).join("");
const aad=(s:Scope,version:number)=>JSON.stringify(["deposit-credit",s.identity,s.establishment,s.credit,version]);
export const hashCode=(code:string,keys:Keys)=>computeHmacSha256(code,keys.CREDIT_PEPPER);
export function issue(scope:Scope,keys:Keys){
  const code="TB-"+group()+"-"+group();
  const keyVersion=keys.ENCRYPTION_KEY_VERSION;
  const envelope=encryptAes256Gcm(code,{keyHex:keys.ENCRYPTION_KEY,keyVersion,aad:aad(scope,keyVersion)});
  return {code,hash:hashCode(code,keys),envelope};
}
export function open(envelope:EncryptedPayload,scope:Scope,keys:Keys){
  if(envelope.keyVersion!==keys.ENCRYPTION_KEY_VERSION)throw new Error("Versión de clave no disponible");
  return decryptAes256Gcm(envelope,{keyHex:keys.ENCRYPTION_KEY,aad:aad(scope,envelope.keyVersion)});
}
