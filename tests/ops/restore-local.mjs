// Ensayo de recuperación de la agenda sintética. No lee archivos de backup externos.
// El archivo PG y las filas viajan por memoria. Solo se escribe en tablas temporales.
import {spawnSync} from "node:child_process";
import {Readable} from "node:stream";
import {pipeline} from "node:stream/promises";
import {localMigrationUrl} from "./local-db.mjs";
import postgres from "postgres";

const tables=["establishment_clients","bookings","booking_addons"];
class DrillError extends Error {}
const assertOk=(ok,step)=>{if(!ok)throw new DrillError(step);};

function tool(name,args,env,input){
  const proc=spawnSync(name,args,{input,env,timeout:60000,maxBuffer:128*1024*1024});
  assertOk(proc.status===0 && proc.stdout?.length,name);
  return proc.stdout;
}

async function drill(){
  const url=localMigrationUrl();
  const env={PATH:process.env.PATH,PGHOST:url.hostname,PGPORT:url.port,PGUSER:url.username,
    PGPASSWORD:decodeURIComponent(url.password),PGDATABASE:"postgres",PGCONNECT_TIMEOUT:"5"};
  const db=postgres(url.href,{prepare:false,max:1,onnotice:()=>{}});
  try{
    return await db.begin("isolation level repeatable read",async tx=>{
      const [{snapshot}]=await tx`select pg_export_snapshot() as snapshot`;
      const archive=tool("pg_dump",["--no-password","--data-only","--enable-row-security","--format=custom",
        "--snapshot="+snapshot,...tables.map(t=>"--table=public."+t)],env);
      const dump=tool("pg_restore",["--file=-","--data-only","--no-owner","--no-privileges"],
        {PATH:env.PATH},archive).toString("utf8");
      const counts={};
      // Solo se aceptan los bloques COPY de las tres tablas. Nunca se evalúa el SQL del archivo.
      for(const table of tables){
        const start="COPY public."+table+" (";
        const header=dump.split("\n").find(l=>l.startsWith(start));
        assertOk(header && /^COPY public\.[a-z_]+ \([a-z_, ]+\) FROM stdin;$/.test(header),"cabecera COPY");
        const body=dump.slice(dump.indexOf(header+"\n")+header.length+1);
        const end=body.search(/^\\\.\n/m);
        assertOk(end>=0,"fin de COPY");
        await tx.unsafe("CREATE TEMP TABLE restore_"+table+" (LIKE public."+table+
          " INCLUDING GENERATED INCLUDING CONSTRAINTS) ON COMMIT DROP");
        const output=await tx.unsafe(header.replace("public."+table,"pg_temp.restore_"+table)).writable();
        await pipeline(Readable.from([Buffer.from(body.slice(0,end))]),output);
        const [{n,same}]=await tx.unsafe(`select count(*)::int n, not exists(
          (select * from public.${table} except all select * from pg_temp.restore_${table})
          union all (select * from pg_temp.restore_${table} except all select * from public.${table})
        ) same from pg_temp.restore_${table}`);
        assertOk(same,"diferencias de restauración");
        counts[table]=n;
      }
      assertOk(counts.bookings>0,"faltan reservas sintéticas");
      const [{ok}]=await tx`select not exists(select from pg_temp.restore_bookings b
        left join pg_temp.restore_establishment_clients c using(establishment_id,client_dni_hash)
        where c.id is null) and not exists(select from pg_temp.restore_booking_addons x
        left join pg_temp.restore_bookings b on (b.establishment_id,b.id)=(x.establishment_id,x.booking_id)
        where b.id is null) as ok`;
      assertOk(ok,"referencias de la agenda");
      // Reaplicar una baja sintética sobre la copia, incluidos los adicionales del mismo local.
      const [subject]=await tx`select establishment_id as shop,client_dni_hash as holder
        from pg_temp.restore_bookings where client_email='carga@example.test' limit 1`;
      assertOk(subject,"ejecutar previamente la prueba de carga");
      const {shop,holder}=subject;
      await tx`delete from pg_temp.restore_booking_addons x using pg_temp.restore_bookings b
        where x.booking_id=b.id and x.establishment_id=b.establishment_id
        and b.establishment_id=${shop} and b.client_dni_hash=${holder}`;
      const removed=await tx`delete from pg_temp.restore_bookings
        where establishment_id=${shop} and client_dni_hash=${holder}`;
      const clients=await tx`delete from pg_temp.restore_establishment_clients
        where establishment_id=${shop} and client_dni_hash=${holder}`;
      const [check]=await tx`select
        (select count(*)::int from public.bookings) as original,
        (select count(*)::int from pg_temp.restore_bookings) as remaining,
        not exists(select from pg_temp.restore_booking_addons x left join pg_temp.restore_bookings b
          on b.establishment_id=x.establishment_id and b.id=x.booking_id where b.id is null) as linked`;
      assertOk(removed.count>0 && clients.count===1 && check.linked && check.original===counts.bookings &&
        check.remaining+removed.count===counts.bookings,"baja en copia");
      return {match:true,counts,removedInCopy:removed.count};
    });
  }finally{await db.end();}
}
drill().then(r=>console.log(JSON.stringify(r))).catch(err=>{
  // Nunca serializar stderr, consultas ni filas del archivo.
  const reason=err instanceof DrillError?err.message:"entorno o consulta";
  console.error("Falló el ensayo local de restauración ("+reason+").");
  process.exitCode=1;
});
