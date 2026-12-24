// Instantánea operativa sintética. No se expone desde el servidor web.
import postgres from "postgres";
import {evaluateNotificationQueueAlerts} from "../../src/modules/notifications/schemas.ts";
import {localMigrationUrl} from "./local-db.mjs";

async function metrics(){
  const db=postgres(localMigrationUrl().href,{prepare:false,max:1,transform:postgres.camel,onnotice:()=>{}});
  try{
    return await db.begin("isolation level repeatable read read only",async tx=>{
      const [queue]=await tx`select pending_due_count, processing_count, abandoned_processing_count,
        dead_letter_count, manual_review_count, oldest_pending_age_seconds, sent_last_24h_count,
        sent_current_month_count, quota_rate_limited_last_hour_count
        from private.get_notification_queue_health()`;
      const [activity]=await tx`select now() as sampled_at,
        count(*) filter(where source='online')::int as online,
        count(*) filter(where source='manual_walkin')::int as manual,
        count(*) filter(where status='confirmed')::int as confirmed,
        count(*) filter(where status='expired')::int as expired,
        count(*) filter(where status='no_show')::int as no_show,
        count(*) filter(where status in ('cancelled_by_client','cancelled_by_professional'))::int as cancelled
        from public.bookings where created_at>=now()-interval '24 hours' and created_at<=now()`;
      const [backlog]=await tx`select
        (select count(*)::int from public.bookings where status='pending_payment' and hold_expires_at<=now()) as overdue_holds,
        (select count(*)::int from public.payment_incidents where status<>'resolved') as incidents,
        (select count(*)::int from public.payment_attempts where reconciliation_status='review') as attempts_in_review,
        (select count(*)::int from public.deposit_credits where status='active' and review_required) as credits_in_review,
        (select count(*)::int from public.webhook_events where status='review') as events_in_review,
        (select count(*)::int from public.webhook_events where
          (status in ('received','failed') and next_run_at<=now()) or
          (status='processing' and lease_until<=now())) as events_due`;
      const alerts=evaluateNotificationQueueAlerts(queue);
      return {createdLast24h:activity,queue,backlog,alerts,
        attention:Object.values(alerts).some(Boolean)||Object.values(backlog).some(n=>n>0)};
    });
  }finally{await db.end();}
}

metrics().then(report=>{
  console.log(JSON.stringify(report));
  if(report.attention)process.exitCode=2;
}).catch(()=>{
  console.error("Métricas locales no disponibles. Verificá el entorno y las migraciones.");
  process.exitCode=1;
});
