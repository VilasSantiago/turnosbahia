-- ============================================================================
-- Migración 0001: Perfiles de usuario (RLS + protección de rol) y Rate Limiting
-- atómico en esquema `private` (Fase 2.1: ADR-014, MEDIUM-01, MEDIUM-03, MEDIUM-04).
-- 100% idempotente. Ejecutada exclusivamente por turnosbahia_migrator.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY,
  platform_role text NOT NULL DEFAULT 'user',
  full_name text NOT NULL,
  phone text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_platform_role_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_platform_role_check
      CHECK (platform_role IN ('user', 'platform_admin'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_full_name_length_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_full_name_length_check
      CHECK (length(btrim(full_name)) BETWEEN 2 AND 100);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_phone_length_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_phone_length_check
      CHECK (phone IS NULL OR length(btrim(phone)) BETWEEN 6 AND 30);
  END IF;
END $$;

-- Trigger en esquema `private`: impide insertar roles privilegiados o modificar id/platform_role
-- desde roles runtime, permitiendo a usuarios y platform_admin editar legítimamente su full_name y phone (MEDIUM-01).
CREATE OR REPLACE FUNCTION private.prevent_profile_role_self_escalation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.platform_role IS DISTINCT FROM 'user'
       AND current_user IN ('turnosbahia_app', 'turnosbahia_portal') THEN
      RAISE EXCEPTION 'No se permite asignar platform_role privilegiado desde el rol runtime' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'No se permite modificar profiles.id' USING ERRCODE = '42501';
  END IF;

  IF NEW.platform_role IS DISTINCT FROM OLD.platform_role
     AND current_user IN ('turnosbahia_app', 'turnosbahia_portal') THEN
    RAISE EXCEPTION 'No se permite modificar platform_role desde el rol runtime' USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.prevent_profile_role_self_escalation() FROM PUBLIC;

DROP TRIGGER IF EXISTS profiles_prevent_role_self_escalation ON public.profiles;
CREATE TRIGGER profiles_prevent_role_self_escalation
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.prevent_profile_role_self_escalation();

-- Bloquear acceso directo vía Data API (PUBLIC, anon, authenticated)
REVOKE ALL ON TABLE public.profiles FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.profiles FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.profiles FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON TABLE public.profiles FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    -- Privilegios mínimos: UPDATE acotado por columna (nunca platform_role ni id),
    -- sin DELETE; INSERT protegido por RLS WITH CHECK (platform_role = 'user') + trigger BEFORE INSERT.
    REVOKE ALL ON TABLE public.profiles FROM turnosbahia_app;
    GRANT SELECT, INSERT, UPDATE (full_name, phone, updated_at)
      ON TABLE public.profiles TO turnosbahia_app;
  END IF;
END $$;

-- Segunda capa de aislamiento: FORCE ROW LEVEL SECURITY
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT
  TO turnosbahia_app
  USING (id = (SELECT private.current_actor_uid()));

DROP POLICY IF EXISTS profiles_insert_own ON public.profiles;
CREATE POLICY profiles_insert_own ON public.profiles
  FOR INSERT
  TO turnosbahia_app
  WITH CHECK (
    id = (SELECT private.current_actor_uid())
    AND platform_role = 'user'
  );

-- MEDIUM-01: permite a cualquier actor (incluyendo platform_admin) editar su propio
-- full_name y phone; la inmutabilidad de platform_role queda doblemente garantizada
-- por los privilegios de columna GRANT UPDATE y el trigger BEFORE UPDATE.
DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE
  TO turnosbahia_app
  USING (id = (SELECT private.current_actor_uid()))
  WITH CHECK (id = (SELECT private.current_actor_uid()));

-- Política explícita para el rol migrador/mantenimiento (nunca presente en runtime web)
-- para migraciones de datos y setup autorizado de pruebas sin requerir BYPASSRLS.
DROP POLICY IF EXISTS profiles_migrator_maintenance ON public.profiles;
CREATE POLICY profiles_migrator_maintenance ON public.profiles
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- Rate Limiting atómico respaldado por PostgreSQL (MEDIUM-04)
-- Tabla en esquema no expuesto `private`, sin acceso directo desde runtime;
-- únicamente accesible mediante `private.consume_rate_limit(...)`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS private.rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  attempts integer NOT NULL CHECK (attempts >= 0),
  window_expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expires_idx
  ON private.rate_limit_buckets (window_expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE private.rate_limit_buckets FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE private.rate_limit_buckets FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    REVOKE ALL ON TABLE private.rate_limit_buckets FROM turnosbahia_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON TABLE private.rate_limit_buckets FROM turnosbahia_portal;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.consume_rate_limit(
  p_bucket_key text,
  p_max_attempts integer,
  p_window_seconds integer
)
RETURNS TABLE (
  allowed boolean,
  current_attempts integer,
  remaining integer,
  retry_after_seconds integer,
  reset_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_new_expiry timestamptz := v_now + make_interval(secs => p_window_seconds);
  v_attempts integer;
  v_expires timestamptz;
BEGIN
  IF p_bucket_key IS NULL OR length(btrim(p_bucket_key)) = 0 OR length(p_bucket_key) > 128 THEN
    RAISE EXCEPTION 'bucket_key inválido';
  END IF;
  IF p_max_attempts < 1 OR p_max_attempts > 10000 THEN
    RAISE EXCEPTION 'p_max_attempts fuera de rango';
  END IF;
  IF p_window_seconds < 1 OR p_window_seconds > 86400 THEN
    RAISE EXCEPTION 'p_window_seconds fuera de rango';
  END IF;

  -- Purga acotada y no bloqueante de buckets expirados antiguos
  DELETE FROM private.rate_limit_buckets
  WHERE bucket_key IN (
    SELECT b.bucket_key
    FROM private.rate_limit_buckets AS b
    WHERE b.window_expires_at <= v_now - interval '5 minutes'
    LIMIT 50
    FOR UPDATE SKIP LOCKED
  );

  INSERT INTO private.rate_limit_buckets (bucket_key, attempts, window_expires_at, updated_at)
  VALUES (p_bucket_key, 1, v_new_expiry, v_now)
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    attempts = CASE
      WHEN private.rate_limit_buckets.window_expires_at <= v_now THEN 1
      ELSE private.rate_limit_buckets.attempts + 1
    END,
    window_expires_at = CASE
      WHEN private.rate_limit_buckets.window_expires_at <= v_now THEN v_new_expiry
      ELSE private.rate_limit_buckets.window_expires_at
    END,
    updated_at = v_now
  RETURNING
    private.rate_limit_buckets.attempts,
    private.rate_limit_buckets.window_expires_at
  INTO v_attempts, v_expires;

  allowed := v_attempts <= p_max_attempts;
  current_attempts := v_attempts;
  remaining := GREATEST(0, p_max_attempts - v_attempts);
  retry_after_seconds := CASE
    WHEN allowed THEN 0
    ELSE GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_expires - v_now)))::integer)
  END;
  reset_at := v_expires;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.consume_rate_limit(text, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.consume_rate_limit(text, integer, integer) TO turnosbahia_app;
  END IF;
END $$;
