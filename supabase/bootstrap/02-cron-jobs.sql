-- Solo SQL Editor, como postgres y con autorización explícita del responsable.
-- Preparar Vault: turnosbahia_app_url (origen exacto) y turnosbahia_cron_secret.
-- Activar notificaciones por separado tras validar Resend y revisar la cola.
-- pg_net materializa el encabezado en la cola hasta procesarlo. No imprimirlo.
BEGIN;
SET LOCAL search_path = pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

DO $check$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM pg_namespace WHERE nspname = 'turnosbahia_cron'
      AND nspowner <> 'postgres'::regrole
  ) THEN
    RAISE EXCEPTION 'Se requiere postgres y un esquema de tareas bajo su propiedad.';
  END IF;
END $check$;
CREATE SCHEMA IF NOT EXISTS turnosbahia_cron AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA turnosbahia_cron FROM PUBLIC;

-- No cambiar los permisos de otras integraciones. Fallar antes de leer Vault
-- si un rol ordinario tiene acceso, incluso por herencia o por columna.
CREATE OR REPLACE FUNCTION turnosbahia_cron.dispatch(task text)
RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  origin text;
  secret text;
  request_id bigint;
BEGIN
  IF current_user <> 'postgres' OR task IS NULL OR task NOT IN
     ('check', 'notifications', 'plan-reductions') THEN
    RAISE EXCEPTION 'Tarea o rol no autorizado.';
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles r
    WHERE NOT r.rolsuper AND r.rolname NOT IN ('postgres','supabase_admin')
      AND (r.oid >= 16384 OR r.rolcanlogin)
      AND has_schema_privilege(r.oid, 'net', 'USAGE')
      AND (has_column_privilege(r.oid,'net.http_request_queue','headers','SELECT')
        OR has_column_privilege(r.oid,'net.http_request_queue','url','UPDATE'))
  ) THEN
    RAISE EXCEPTION 'Revisar permisos efectivos de la cola de pg_net. No se programó ningún envío.';
  END IF;

  SELECT decrypted_secret INTO STRICT origin FROM vault.decrypted_secrets
    WHERE name = 'turnosbahia_app_url';
  IF origin IS DISTINCT FROM 'https://turnosbahia-rho.vercel.app' THEN
    RAISE EXCEPTION 'Origen de tareas no autorizado.';
  END IF;
  SELECT decrypted_secret INTO STRICT secret FROM vault.decrypted_secrets
    WHERE name = 'turnosbahia_cron_secret';
  IF secret IS NULL OR secret COLLATE "C" !~ '^[A-Za-z0-9_-]{32,128}$' THEN
    RAISE EXCEPTION 'Credencial de tareas inválida.';
  END IF;
  IF task = 'check' THEN RETURN NULL; END IF;

  BEGIN
    SELECT net.http_post(
      url := origin || '/api/internal/cron/' || task,
      headers := jsonb_build_object('Content-Type', 'application/json',
                                    'Authorization', 'Bearer ' || secret),
      body := '{}'::jsonb,
      timeout_milliseconds := 10000
    ) INTO request_id;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'No se pudo encolar la tarea HTTP.';
  END;
  RETURN request_id;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'Falta un valor único de configuración en Vault.';
END $function$;
REVOKE ALL ON FUNCTION turnosbahia_cron.dispatch(text) FROM PUBLIC;

DO $jobs$
DECLARE
  notifications_id bigint;
  was_active boolean;
BEGIN
  PERFORM turnosbahia_cron.dispatch('check');
  SELECT active INTO was_active FROM cron.job
    WHERE jobname = 'turnosbahia_notifications_dispatch' AND username = current_user;
  -- pg_cron actualiza por nombre y rol. Conservar pausas al reinstalar.
  SELECT cron.schedule('turnosbahia_notifications_dispatch', '* * * * *',
    $command$SELECT turnosbahia_cron.dispatch('notifications');$command$)
    INTO notifications_id;
  PERFORM cron.alter_job(notifications_id, active := coalesce(was_active, false));

  SELECT active INTO was_active FROM cron.job
    WHERE jobname = 'turnosbahia_plan_reductions_daily' AND username = current_user;
  PERFORM cron.schedule('turnosbahia_plan_reductions_daily', '0 3 * * *',
    $command$SELECT turnosbahia_cron.dispatch('plan-reductions');$command$);
  IF was_active IS FALSE THEN
    PERFORM cron.alter_job(jobid, active := false) FROM cron.job
      WHERE jobname = 'turnosbahia_plan_reductions_daily' AND username = current_user;
  END IF;
END $jobs$;
COMMIT;

-- Verificar solo estados, sin mostrar contenidos ni encabezados.
-- SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname LIKE 'turnosbahia%';
-- SELECT id, status_code, timed_out, created FROM net._http_response ORDER BY id DESC LIMIT 10;
