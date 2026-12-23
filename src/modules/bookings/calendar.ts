import "server-only";
import { sql } from "drizzle-orm";
import type { RuntimeDb } from "@/db";
import { runWithActorContext } from "@/db/context";
import type { AccountIdentity } from "@/modules/identity/rbac";
import type { Workspace } from "@/modules/catalog/repo";
import { TenantAccessError } from "@/modules/establishments/tenant-context";
import { parseDay } from "./input";
import { z } from "zod";

type Entry={
  ref:string; name:string; email:string; phone:string; status:string; source:string; person:string;
  service:string; extras:string|null; total:string; pricing:string; duration:number; buffer:number;
  day:string; time:string; canCancel:boolean; finished:boolean;
};
const fields=sql`b.public_id ref,b.client_name as name,b.client_email as email,b.client_phone as phone,
  b.status,b.source,pr.display_name as person,b.snapshot_service_name as service,
  (select string_agg(ba.snapshot_name,', ' order by ba.id) from public.booking_addons ba
    where ba.establishment_id=b.establishment_id and ba.booking_id=b.id) extras,
  b.snapshot_total_price::text total,b.snapshot_pricing_mode pricing,b.snapshot_duration_minutes duration,
  b.snapshot_buffer_minutes buffer,to_char(b.starts_at at time zone b.snapshot_timezone,'YYYY-MM-DD') as day,
  to_char(b.starts_at at time zone b.snapshot_timezone,'HH24:MI') as time,
  b.starts_at>statement_timestamp() as "canCancel", b.ends_at<=statement_timestamp() as finished`;
const from=sql`from public.bookings b join public.professionals pr on pr.establishment_id=b.establishment_id and pr.id=b.professional_id`;

export async function calendar(db:RuntimeDb,user:AccountIdentity,view:Workspace,date:string,week:boolean) {
  if (!parseDay(date)) throw new RangeError("Fecha inválida");
  const shop=String(view.shop.id),zone=view.shop.timezone;
  return runWithActorContext(db,user,async tx=>{
    const rows=await tx.execute<Entry>(sql`select ${fields} ${from}
      where b.status<>'expired' and b.establishment_id=${shop} and b.professional_id=${String(view.selected.id)}
      and b.starts_at >= (${date}::date::timestamp at time zone ${zone})
      and b.starts_at < ((${date}::date + ${week?7:1}::integer)::timestamp at time zone ${zone})
      order by b.starts_at,b.id`);
    const [quota]=view.owner?await tx.execute<{used:number;cap:number|null}>(sql`
      select p.monthly_booking_limit cap,(select count(*)::int from public.bookings b
        where b.establishment_id=s.establishment_id and b.counts_toward_quota
          and b.quota_month=date_trunc('month',now() at time zone ${zone})::date
          and (b.status<>'pending_payment' or b.hold_expires_at>now())) used
      from public.establishment_subscriptions s join public.plans p on p.id=s.plan_id
      where s.establishment_id=${shop} and s.status='active'`):[];
    return {rows,quota};
  });
}

export async function customers(db:RuntimeDb,user:AccountIdentity,view:Workspace,client:string|undefined,page:number) {
  if (!view.owner || (client && !z.uuid().safeParse(client).success)) throw new TenantAccessError();
  const shop=String(view.shop.id);
  const offset=(page-1)*20;
  return runWithActorContext(db,user,async tx=>{
    const list=await tx.execute<{ref:string;name:string;blocked:boolean;version:string;notes:string}>(sql`
      select public_id ref,full_name as name,is_blocked blocked,xmin::text as version,
        case when public_id=${client??null}::uuid then notes else '' end as notes
      from public.establishment_clients where establishment_id=${shop}
      ${client?sql`and public_id=${client}::uuid`:sql`order by full_name,id limit 21 offset ${offset}`}`);
    const history=client && list.length?await tx.execute<Entry>(sql`select ${fields} ${from}
      join public.establishment_clients c on c.establishment_id=b.establishment_id and c.client_dni_hash=b.client_dni_hash
      where b.establishment_id=${shop} and c.public_id=${client}::uuid
      order by b.starts_at desc,b.id desc limit 21 offset ${offset}`):[];
    return {list:list.slice(0,20),history:history.slice(0,20),more:list.length>20 || history.length>20};
  });
}
