import { readFileSync } from "node:fs";
import postgres from "postgres";
import { expect, it } from "vitest";
import { requireSupabaseAdminDbUrl } from "./mfa-test-helpers";

it("instala dos tareas idempotentes y valida cada envío, rotación y ACL sin red", async () => {
  const url = new URL(requireSupabaseAdminDbUrl());
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.host !== "127.0.0.1:54322" ||
      url.username !== "postgres" || url.pathname !== "/postgres" || url.search || url.hash)
    throw new Error("Se requiere la base aislada de integración");
  // Dobles de las tres extensiones. La función SQL de validación se ejecuta sin cambios.
  const script = readFileSync("supabase/bootstrap/02-cron-jobs.sql","utf8")
    .replace(/^(?:BEGIN;|COMMIT;|CREATE EXTENSION .*;)$/gm,"")
    .replaceAll("turnosbahia_cron", "test_tb_cron")
    .replaceAll("test_tb_cron_secret","turnosbahia_cron_secret")
    .replace(/\b(net|cron|vault)\./g,"test_tb_$1_ext.").replaceAll("'net'","'test_tb_net_ext'");
  expect(script).not.toMatch(/\b(?:net|cron|vault)\.|CREATE EXTENSION|COMMIT;/);
  const db=postgres(url.href,{max:1,prepare:false,onnotice:()=>{}});
  const rollback=new Error("rollback local");
  try {
    await expect(db.begin(async tx=>{
      await tx.unsafe(`
        CREATE SCHEMA test_tb_net_ext;
        CREATE SCHEMA test_tb_cron_ext;
        CREATE SCHEMA test_tb_vault_ext;
        CREATE TABLE test_tb_net_ext.http_request_queue(id bigserial,url text,headers jsonb);
        REVOKE ALL ON test_tb_net_ext.http_request_queue FROM PUBLIC,anon,authenticated,service_role;
        GRANT USAGE ON SCHEMA test_tb_net_ext TO turnosbahia_app;
        CREATE TABLE test_tb_vault_ext.decrypted_secrets(name text, decrypted_secret text);
        INSERT INTO test_tb_vault_ext.decrypted_secrets VALUES
          ('turnosbahia_app_url','https://turnosbahia-rho.vercel.app'),('turnosbahia_cron_secret',repeat('x',64));
        CREATE TABLE test_tb_cron_ext.job(jobid bigserial, jobname text UNIQUE, schedule text, command text,
          active boolean DEFAULT true, username text DEFAULT current_user);
        CREATE FUNCTION test_tb_cron_ext.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
          INSERT INTO test_tb_cron_ext.job(jobname,schedule,command) VALUES ($1,$2,$3)
          ON CONFLICT(jobname) DO UPDATE SET schedule=$2,command=$3,active=true RETURNING jobid $$;
        CREATE FUNCTION test_tb_cron_ext.alter_job(bigint,active boolean) RETURNS void LANGUAGE sql AS $$
          UPDATE test_tb_cron_ext.job SET active=$2 WHERE jobid=$1 $$;
        CREATE FUNCTION test_tb_net_ext.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int)
          RETURNS bigint LANGUAGE sql AS $$
          INSERT INTO test_tb_net_ext.http_request_queue(url,headers) VALUES ($1,$2) RETURNING id $$;
      `);
      // En Supabase local hay roles internos con lectura global. Probar primero el
      // rechazo real y luego simular una instancia sin esos dos lectores globales.
      // No se cambian membresías ni permisos de los roles administrados.
      const readers = await tx`select rolname from pg_roles
        where rolname in ('supabase_etl_admin','supabase_read_only_user')
          and pg_has_role(oid,'pg_read_all_data','USAGE')`;
      if (readers.length) {
        await expect(tx.savepoint(async sp => { await sp.unsafe(script); }))
          .rejects.toThrow(/permisos efectivos/);
        expect(await tx`select jobid from test_tb_cron_ext.job`).toHaveLength(0);
      }
      await tx`create view test_tb_net_ext.roles as select * from pg_catalog.pg_roles
        where not (rolname in ('supabase_etl_admin','supabase_read_only_user')
          and pg_has_role(oid,'pg_read_all_data','USAGE'))`;
      const isolated = script.replace("FROM pg_roles r", "FROM test_tb_net_ext.roles r");
      await tx.unsafe(isolated);
      await tx.unsafe(isolated);
      const rows=await tx`select * from test_tb_cron_ext.job order by jobname`;
      expect(rows.map(r=>[r.schedule,r.active])).toEqual([["* * * * *",false],["0 3 * * *",true]]);
      await tx`update test_tb_cron_ext.job set active=not active`;
      await tx.unsafe(isolated);
      expect((await tx`select active from test_tb_cron_ext.job order by jobname`).map(r=>r.active)).toEqual([true,false]);
      for(const row of rows) {
        expect(row.command).not.toContain("x".repeat(64));
        await tx.unsafe(row.command);
      }
      const deny=async()=>{
        for(const row of rows)await expect(tx.savepoint(async sp=>{await sp.unsafe(row.command)})).rejects.toThrow(/autorizado|permisos|inválida|único/);
      };
      for(const origin of ["http://turnosbahia-rho.vercel.app","https://otro.invalid","https://turnosbahia-rho.vercel.app?otro"]) {
        await tx`update test_tb_vault_ext.decrypted_secrets set decrypted_secret=${origin} where name='turnosbahia_app_url'`;
        await deny();
      }
      await tx`update test_tb_vault_ext.decrypted_secrets set decrypted_secret='https://turnosbahia-rho.vercel.app' where name='turnosbahia_app_url'`;
      for(const bad of [null,"short","a".repeat(35)+"\n"]) {
        await tx`update test_tb_vault_ext.decrypted_secrets set decrypted_secret=${bad} where name='turnosbahia_cron_secret'`;
        await deny();
      }
      await tx`update test_tb_vault_ext.decrypted_secrets set decrypted_secret=repeat('y',64) where name='turnosbahia_cron_secret'`;
      await tx`grant select(headers) on test_tb_net_ext.http_request_queue to turnosbahia_app`;
      await deny();
      await tx`revoke select(headers) on test_tb_net_ext.http_request_queue from turnosbahia_app`;
      await tx`grant update(url) on test_tb_net_ext.http_request_queue to turnosbahia_app`;
      await deny();
      await tx`revoke update(url) on test_tb_net_ext.http_request_queue from turnosbahia_app`;
      for(const row of rows)await tx.unsafe(row.command);
      const calls=await tx`select url,headers->>'Authorization'='Bearer '||repeat(case when id<=2 then 'x' else 'y' end,64) ok
        from test_tb_net_ext.http_request_queue order by id`;
      expect(calls.map(c=>c.ok)).toEqual([true,true,true,true]);
      expect(calls.map(c=>c.url)).toEqual(["notifications","plan-reductions","notifications","plan-reductions"]
        .map(s=>"https://turnosbahia-rho.vercel.app/api/internal/cron/"+s));
      throw rollback;
    })).rejects.toBe(rollback);
  } finally { await db.end(); }
});
