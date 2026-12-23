import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { GET } from "@/app/api/bookings/route";

// Solo para la base de integración local. Los datos de ensayo quedan suspendidos como el resto de fixtures.
export async function measureAvailability(pg:ReturnType<typeof postgres>,adminId:string) {
  for (const key of ["DATABASE_MIGRATION_URL","DATABASE_URL"]) {
    if (!["localhost","127.0.0.1"].includes(new URL(process.env[key]!).hostname)) throw new Error("Solo local");
  }
  if (process.env.TRUSTED_PROXY_MODE!=="reverse_proxy" || process.env.TRUSTED_PROXY_HOPS!=="1") {
    throw new Error("El ensayo simula un proxy local de un salto y 100 clientes sintéticos.");
  }
  const prefix="ensayo-"+randomUUID()+"-";
  const items=await pg.begin(async tx=>{
    await tx`insert into public.establishments(slug,category_id,name,moderation_status,approved_at,approved_by)
      select ${prefix}||i,(select id from public.categories where active order by id limit 1),'Ensayo '||i,'approved',now(),${adminId}
      from generate_series(1,100) i`;
    await tx`insert into public.establishment_subscriptions(establishment_id,plan_id)
      select id,(select id from public.plans where code='unlimited') from public.establishments where starts_with(slug,${prefix})`;
    await tx`insert into public.professionals(establishment_id,display_name)
      select id,'Agenda de ensayo' from public.establishments where starts_with(slug,${prefix})`;
    await tx`insert into public.services(establishment_id,name,duration_minutes,price)
      select id,'Corte de ensayo',30,1200 from public.establishments where starts_with(slug,${prefix})`;
    await tx`insert into public.professional_services(establishment_id,professional_id,service_id)
      select e.id,p.id,s.id from public.establishments e join public.professionals p on e.id=p.establishment_id
        join public.services s on s.establishment_id=e.id where starts_with(e.slug,${prefix})`;
    await tx`insert into public.working_hours(establishment_id,professional_id,day_of_week,start_time,end_time)
      select e.id,p.id,n,'08:00','20:00' from public.establishments e join public.professionals p on e.id=p.establishment_id
      cross join generate_series(0,6) n where starts_with(e.slug,${prefix})`;
    await tx`insert into public.establishment_clients(establishment_id,client_dni_hash,full_name,email,phone)
      select id,repeat('f',64),'Prueba','carga@example.test','2910000000' from public.establishments where starts_with(slug,${prefix})`;
    const bookings=await tx`insert into public.bookings(establishment_id,professional_id,service_id,client_dni_hash,client_name,client_email,
      client_phone,source,request_id,request_hash,starts_at,ends_at,status,quota_month,snapshot_timezone,snapshot_service_name,
      snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,snapshot_base_price,snapshot_addons_total,
      snapshot_total_price,snapshot_cancellation_window_hours)
      select e.id,ps.professional_id,ps.service_id,repeat('f',64),'Prueba','carga@example.test','2910000000','online',gen_random_uuid(),
        repeat('0',64),t,t+interval '30 min','confirmed',date_trunc('month',now() at time zone e.timezone)::date,e.timezone,
        'Corte de ensayo','fixed',30,0,1200,0,1200,24
      from public.establishments e join public.professional_services ps on e.id=ps.establishment_id
      cross join generate_series(0,49) n cross join lateral
        (select (((now() at time zone e.timezone)::date + 3 + n/10) + time '08:00' + make_interval(hours=>n%10)) at time zone e.timezone t) stamp
      where starts_with(e.slug,${prefix})`;
    if (bookings.count!==5000) throw new Error("Fixture incompleta");
    return tx<{slug:string;professional:string;service:string;date:string}[]>`
      select e.slug,p.public_id professional,s.public_id service,((now() at time zone e.timezone)::date+3)::text as date
      from public.establishments e join public.professionals p on p.establishment_id=e.id
      join public.services s on s.establishment_id=e.id where starts_with(e.slug,${prefix}) order by e.id`;
  });
  try {
    return await sampleAvailability(items);
  } finally {
    await pg`update public.establishments set moderation_status='suspended' where starts_with(slug,${prefix})`;
  }
}

export async function sampleAvailability(items:Record<string,string>[]) {
    const sample=async(i:number)=>{
      const url="http://localhost/api/bookings?"+new URLSearchParams(items[i%100]!);
      const request=new Request(url,{headers:{"x-forwarded-for":"192.0.2."+((i%100)+1)}});
      const start=performance.now();
      const response=await GET(request);
      const duration=performance.now()-start;
      if (response.status!==200 || (await response.json()).slots.length!==14) throw new Error("Resultado incorrecto "+response.status);
      return duration;
    };
    const batch=async(n:number)=> (await Promise.all(Array.from({length:20},async(_,k)=>{
      const values=[];
      for (let i=k;i<n;i+=20) values.push(await sample(i));
      return values;
    }))).flat().sort((a,b)=>a-b);
    const cold=await sample(0);
    await batch(100);
    const durations=await batch(1000);
    return {cold,p50:durations[499]!,p95:durations[949]!,p99:durations[989]!};
}
