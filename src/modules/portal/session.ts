import "server-only";
import {sql} from "drizzle-orm";
import {z} from "zod";
import type {RuntimeDb} from "@/db";
import {runWithPortalContext} from "@/db/context";
import {assertAuthorized} from "@/modules/identity/rbac";
import {sessionDigest} from "./security";

type Tx=Parameters<Parameters<RuntimeDb["transaction"]>[0]>[0];
const tokenInput=z.string().regex(/^[a-f0-9]{64}$/);
export async function verifiedIdentity(db:RuntimeDb,token:string){
  if(!tokenInput.safeParse(token).success)return null;
  const [session]=await db.execute<{id:string|null}>(sql`select private.portal_identity(${sessionDigest(token)})::text id`);
  return session?.id??null;
}

export async function withSession<T>(db:RuntimeDb,token:string,access:boolean|"portal.credits.read"|"portal.credits.redeem",work:(tx:Tx,digest:string)=>Promise<T>) {
  const identity=await verifiedIdentity(db,token);
  if(!identity)return null;
  const digest=sessionDigest(token);
  const id=BigInt(identity);
  assertAuthorized({account:null,membership:null,clientIdentity:{clientIdentityId:id,verifiedVia:"dni_otp_session"}},
    typeof access==="string"?access:access?"portal.bookings.manage":"portal.bookings.read",{clientIdentityId:id});
  return runWithPortalContext(db,{portalIdentityId:id},tx=>work(tx,digest));
}
