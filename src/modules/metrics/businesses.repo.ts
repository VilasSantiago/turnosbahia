import "server-only";
import { sql } from "drizzle-orm";
import type { RuntimeDb } from "@/db";
import { runWithActorContext } from "@/db/context";
import { assertAuthorized, type AccountIdentity } from "@/modules/identity/rbac";
import type { Metrics } from "./aggregate";
import type { Activity, Counts, Range } from "./summary";

export function authorizeMetrics(account:AccountIdentity){
  assertAuthorized({account,membership:null,clientIdentity:null},"admin.panel.access");
  return {userId:account.userId,aal:account.aal};
}

export type Network=Counts & {
  approved:number; pending:number; suspended:number; rejected:number;
  unpaid:number; due:number;
};
export async function businesses(db:RuntimeDb,account:AccountIdentity,period:Range,page=1){
  return runWithActorContext(db,authorizeMetrics(account),async tx=>{
    const [network]=await tx.execute<Network>(sql`
      select count(*) filter(where e.moderation_status='approved')::int approved,
        count(*) filter(where e.moderation_status='pending_review')::int pending,
        count(*) filter(where e.moderation_status='suspended')::int suspended,
        count(*) filter(where e.moderation_status='rejected')::int rejected,
        count(*) filter(where e.moderation_status='approved' and s.status='active' and p.code='free')::int free,
        count(*) filter(where e.moderation_status='approved' and s.status='active' and p.code='pro')::int pro,
        count(*) filter(where e.moderation_status='approved' and s.status='active' and p.code='unlimited')::int unlimited,
        count(*) filter(where e.moderation_status='approved' and s.status is distinct from 'active')::int unpaid,
        count(*) filter(where e.moderation_status='approved' and s.status='active' and s.pending_plan_id is not null
          and s.current_period_end<=now())::int due
      from public.establishments e
      left join public.establishment_subscriptions s on s.establishment_id=e.id
      left join public.plans p on p.id=s.plan_id
    `);
    if(!network)throw new Error("No se pudo obtener el resumen de negocios");
    const categories=await tx.execute<{name:string;count:number}>(sql`
      select c.name,count(*)::int as count from public.establishments e
      join public.categories c on e.category_id=c.id where e.moderation_status='approved'
      group by c.id,c.name order by count(*) desc,c.name limit 5
    `);
    const registrations=await tx.execute<{day:string;count:number}>(sql`
      select (created_at at time zone 'America/Argentina/Buenos_Aires')::date::text as day,count(*)::int as count
      from public.establishments where created_at >= (${period.previous}::date::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and created_at < ((${period.end}::date+1)::timestamp at time zone 'America/Argentina/Buenos_Aires')
      group by 1 order by 1
    `);
    // El día de la acción no necesariamente coincide con el día de prestación del servicio.
    const events=await tx.execute<Activity>(sql`
      select (created_at at time zone 'America/Argentina/Buenos_Aires')::date::text as day,
        count(*) filter(where action='booking.created' and metadata_json->>'source'='online')::int online,
        count(*) filter(where action='booking.created' and metadata_json->>'source'='manual_walkin')::int manual,
        count(*) filter(where action='booking.completed')::int completed,
        count(*) filter(where action='booking.cancelled_by_client')::int as "clientCancelled",
        count(*) filter(where action='booking.cancelled_by_professional')::int as "shopCancelled",
        count(*) filter(where action='booking.no_show')::int absent,
        count(*) filter(where action='booking.rescheduled')::int rescheduled,
        count(*) filter(where action='billing.paid' and actor_role='system')::int as "testPayments",
        coalesce(sum((metadata_json->>'ars')::numeric) filter(where action='billing.paid' and actor_role='system'
          and metadata_json->>'ars' ~ '^[1-9][0-9]{0,7}$'),0)::float8 as "testRevenue"
      from public.audit_logs where action in ('booking.created','booking.completed','booking.cancelled_by_client',
          'booking.cancelled_by_professional','booking.no_show','booking.rescheduled','billing.paid')
        and created_at >= (${period.previous}::date::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and created_at < ((${period.end}::date+1)::timestamp at time zone 'America/Argentina/Buenos_Aires')
      group by 1 order by 1
    `);
    const [available]=await tx.execute<{ready:boolean}>(sql`
      select to_regprocedure('private.platform_metrics(date,integer,integer)') is not null as ready`);
    const [extra]=available?.ready?await tx.execute<{metrics:Metrics}>(sql`
      select private.platform_metrics(${period.end}::date,${period.days}::integer,${(page-1)*10}::integer) as metrics`):[];
    return {network,metrics:extra?.metrics??null,page,categories:Array.from(categories),registrations:Array.from(registrations),events:Array.from(events)};
  },true);
}
export type Businesses=Awaited<ReturnType<typeof businesses>>;
