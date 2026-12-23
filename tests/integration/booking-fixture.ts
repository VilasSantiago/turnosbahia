import { randomBytes, randomUUID } from "node:crypto";
import type postgres from "postgres";

// El outbox ahora exige una reserva real del mismo local, incluso con transporte simulado.
export async function fixtureBooking(pg:ReturnType<typeof postgres>, establishment:bigint, offset:number) {
  const id=String(establishment);
  const hash=randomBytes(32).toString("hex");
  const [booking]=await pg`
    with svc as (
      insert into public.services (establishment_id,name,price,duration_minutes)
      values(${id},'Servicio de prueba',100,30) returning id
    ), link as (
      insert into public.professional_services(establishment_id,professional_id,service_id)
      select ${id},pr.id,svc.id from public.professionals pr cross join svc where pr.establishment_id=${id}
      order by pr.id limit 1 returning *
    ), customer as (
      insert into public.establishment_clients(establishment_id,client_dni_hash,full_name,email,phone)
      values(${id},${hash},'Cliente de prueba','cliente@example.com','2910000000') returning *
    )
    insert into public.bookings(establishment_id,professional_id,service_id,client_dni_hash,client_name,client_email,client_phone,
      source,request_id,request_hash,starts_at,ends_at,status,quota_month,snapshot_timezone,snapshot_service_name,
      snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,snapshot_base_price,snapshot_addons_total,
      snapshot_total_price,snapshot_cancellation_window_hours)
    select ${id},l.professional_id,l.service_id,c.client_dni_hash,c.full_name,c.email,c.phone,
      'online',${randomUUID()},${hash},now()+make_interval(days=>${offset}),now()+make_interval(days=>${offset})+interval '30 minutes',
      'confirmed',date_trunc('month',now())::date,'America/Argentina/Buenos_Aires','Servicio de prueba','fixed',30,0,100,0,100,12
      from link l cross join customer c returning id`;
  return BigInt(booking!.id);
}
