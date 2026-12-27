import "server-only";
import { sql } from "drizzle-orm";
import type { RuntimeDb } from "@/db";
import { runWithActorContext } from "@/db/context";
import type { AccountIdentity } from "@/modules/identity/rbac";
import { authorizeMetrics } from "./businesses.repo";
import type { Cost } from "./aggregate";

export async function saveCost(db:RuntimeDb,account:AccountIdentity,input:Cost){
  return runWithActorContext(db,authorizeMetrics(account),async tx=>{
    await tx.execute(sql`select private.add_operating_expense(${input.id}::uuid,${input.day}::date,
      ${input.category},${input.currency},${input.cents}::bigint,${input.rate}::int)`);
  });
}

export async function voidCost(db:RuntimeDb,account:AccountIdentity,id:string){
  return runWithActorContext(db,authorizeMetrics(account),async tx=>{
    await tx.execute(sql`select private.void_operating_expense(${id}::uuid)`);
  });
}
