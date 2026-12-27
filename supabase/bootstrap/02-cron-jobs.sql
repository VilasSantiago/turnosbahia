-- ============================================================================
-- Programación automática de tareas en Supabase Cloud (pg_cron + pg_net + Vault)
-- Costo: $0 (disponible en Supabase Free y Pro).
--
-- Ejecutar EXCLUSIVAMENTE en Supabase SQL Editor (rol postgres) una vez cargados
-- en Supabase Dashboard -> Integrations -> Vault los dos secretos:
--   1. turnosbahia_app_url      -> https://turnosbahia-rho.vercel.app (sin barra final)
--   2. turnosbahia_cron_secret  -> valor exacto de CRON_SECRET configurado en Vercel
--
-- Garantías:
--   - Sin secretos hardcodeados en SQL ni en URLs.
--   - 100 % idempotente (reemplaza jobs previos con el mismo nombre).
--   - Usa Authorization: Bearer <CRON_SECRET> sobre HTTPS.
--   - Ambos endpoints ya están exceptuados de HTTP Basic Auth del piloto en src/lib/pilot.ts
--     conservando autenticación Bearer obligatoria en tiempo constante.
--   - Mientras EMAIL_TRANSPORT_MODE=disabled en Vercel, /api/internal/cron/notifications
--     responderá 503 fail-closed sin enviar correos.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

DO $$
DECLARE
  v_app_url text;
  v_cron_secret text;
BEGIN
  SELECT decrypted_secret INTO v_app_url
  FROM vault.decrypted_secrets
  WHERE name = 'turnosbahia_app_url'
  LIMIT 1;

  SELECT decrypted_secret INTO v_cron_secret
  FROM vault.decrypted_secrets
  WHERE name = 'turnosbahia_cron_secret'
  LIMIT 1;

  IF v_app_url IS NULL OR v_app_url !~ '^https://[^/]+$' THEN
    RAISE EXCEPTION 'Falta el secreto Vault turnosbahia_app_url con formato https://<dominio> (sin barra final).';
  END IF;

  IF v_cron_secret IS NULL OR length(trim(v_cron_secret)) < 32 THEN
    RAISE EXCEPTION 'Falta el secreto Vault turnosbahia_cron_secret (>= 32 caracteres).';
  END IF;

  -- Reemplazo idempotente de tareas previas con el mismo nombre.
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'turnosbahia_notifications_dispatch') THEN
    PERFORM cron.unschedule('turnosbahia_notifications_dispatch');
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'turnosbahia_plan_reductions_daily') THEN
    PERFORM cron.unschedule('turnosbahia_plan_reductions_daily');
  END IF;

  -- 1. Despacho de notification_outbox cada 1 minuto (precisión para OTP y recordatorios).
  PERFORM cron.schedule(
    'turnosbahia_notifications_dispatch',
    '* * * * *',
    $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'turnosbahia_app_url' LIMIT 1)
             || '/api/internal/cron/notifications',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'turnosbahia_cron_secret' LIMIT 1)
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 10000
    );
    $job$
  );

  -- 2. Aplicación diaria de reducciones de plan P2 (03:00 UTC = 00:00 ART).
  PERFORM cron.schedule(
    'turnosbahia_plan_reductions_daily',
    '0 3 * * *',
    $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'turnosbahia_app_url' LIMIT 1)
             || '/api/internal/cron/plan-reductions',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'turnosbahia_cron_secret' LIMIT 1)
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 10000
    );
    $job$
  );
END $$;

-- Verificación rápida (sin exponer secretos):
-- SELECT jobid, jobname, schedule, active FROM cron.job ORDER BY jobname;
-- SELECT status_code, content, created FROM net._http_response ORDER BY id DESC LIMIT 10;
