-- ============================================================================
-- Migración 0003: Helpers RBAC administrativos (AAL2) y tabla append-only
-- `public.audit_logs` con FORCE RLS y derivación en servidor de actor y rol
-- (Fase 2.2 — Etapa 4). 100% idempotente. Ejecutada por turnosbahia_migrator.
-- ============================================================================

-- 1. Helper transaccional de nivel AAL (nunca lee encabezados ni parámetros del cliente)
CREATE OR REPLACE FUNCTION private.current_actor_aal()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN NULLIF(current_setting('app.actor_aal', true), '') IN ('aal1', 'aal2')
      THEN current_setting('app.actor_aal', true)
    ELSE NULL
  END;
$$;

-- 2. Helper RLS administrativo: exige SIMULTÁNEAMENTE platform_role = 'platform_admin'
--    en public.profiles Y app.actor_aal = 'aal2' verificado en servidor.
CREATE OR REPLACE FUNCTION private.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    private.current_actor_aal() = 'aal2'
    AND EXISTS (
      SELECT 1
      FROM public.profiles AS p
      WHERE p.id = private.current_actor_uid()
        AND p.platform_role = 'platform_admin'
    );
$$;

REVOKE ALL ON FUNCTION private.current_actor_aal() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.is_platform_admin() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.current_actor_aal() FROM anon;
    REVOKE ALL ON FUNCTION private.is_platform_admin() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.current_actor_aal() FROM authenticated;
    REVOKE ALL ON FUNCTION private.is_platform_admin() FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON FUNCTION private.current_actor_aal() FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.is_platform_admin() FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.current_actor_aal() TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.is_platform_admin() TO turnosbahia_app;
  END IF;
END $$;

-- 3. Tabla append-only `public.audit_logs` conforme a docs/DATABASE.md §3.5
--    Nota Fase 2.3: `establishment_id` permanece nullable hasta crear `public.establishments`
--    (FK compuesta/referencial diferida a Fase 2.3).
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id uuid NULL,
  actor_role text NOT NULL,
  establishment_id bigint NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_actor_role_check'
      AND conrelid = 'public.audit_logs'::regclass
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_actor_role_check
      CHECK (
        actor_role IN (
          'public_guest',
          'client_dni_session',
          'user',
          'staff',
          'establishment_owner',
          'platform_admin_aal1',
          'platform_admin',
          'system',
          'cli_bootstrap'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_action_length_check'
      AND conrelid = 'public.audit_logs'::regclass
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_action_length_check
      CHECK (length(btrim(action)) BETWEEN 3 AND 100);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_target_type_length_check'
      AND conrelid = 'public.audit_logs'::regclass
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_target_type_length_check
      CHECK (length(btrim(target_type)) BETWEEN 2 AND 60);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_target_id_length_check'
      AND conrelid = 'public.audit_logs'::regclass
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_target_id_length_check
      CHECK (length(btrim(target_id)) BETWEEN 1 AND 128);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_metadata_object_check'
      AND conrelid = 'public.audit_logs'::regclass
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_metadata_object_check
      CHECK (jsonb_typeof(metadata_json) = 'object');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS audit_logs_created_at_idx
  ON public.audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS audit_logs_actor_user_idx
  ON public.audit_logs (actor_user_id, created_at DESC)
  WHERE actor_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_logs_action_idx
  ON public.audit_logs (action, created_at DESC);

-- Garantía append-only a nivel de trigger (defensa en profundidad contra UPDATE/DELETE)
CREATE OR REPLACE FUNCTION private.prevent_audit_logs_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'public.audit_logs es append-only: no se permiten operaciones %', TG_OP
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.prevent_audit_logs_mutation() FROM PUBLIC;

DROP TRIGGER IF EXISTS audit_logs_append_only ON public.audit_logs;
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION private.prevent_audit_logs_mutation();

-- Privilegios estrictos: turnosbahia_app NO tiene INSERT/UPDATE/DELETE directo sobre la tabla;
-- solo SELECT bajo FORCE RLS (`private.is_platform_admin()`). Las inserciones desde runtime
-- pasan obligatoriamente por `private.record_audit_log(...)` que deriva actor_user_id y actor_role
-- desde el contexto transaccional verificado, impidiendo falsificación de eventos privilegiados.
REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.audit_logs FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.audit_logs FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON TABLE public.audit_logs FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    REVOKE ALL ON TABLE public.audit_logs FROM turnosbahia_app;
    GRANT SELECT ON TABLE public.audit_logs TO turnosbahia_app;
  END IF;
END $$;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS audit_logs_select_admin ON public.audit_logs;
CREATE POLICY audit_logs_select_admin ON public.audit_logs
  FOR SELECT
  TO turnosbahia_app
  USING ((SELECT private.is_platform_admin()));

DROP POLICY IF EXISTS audit_logs_migrator_maintenance ON public.audit_logs;
CREATE POLICY audit_logs_migrator_maintenance ON public.audit_logs
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- 4. Función controlada SECURITY DEFINER para emitir auditoría desde runtime web:
--    deriva actor_user_id y actor_role únicamente desde el contexto verificado en servidor
--    y bloquea acciones reservadas a CLI/privilegios elevados (`cli.*`, `admin.privilege.*`).
CREATE OR REPLACE FUNCTION private.record_audit_log(
  p_action text,
  p_target_type text,
  p_target_id text,
  p_metadata_json jsonb DEFAULT '{}'::jsonb,
  p_establishment_id bigint DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_uid uuid;
  v_actor_aal text;
  v_profile_role text;
  v_effective_role text;
  v_clean_action text;
  v_clean_target_type text;
  v_clean_target_id text;
  v_inserted_id bigint;
BEGIN
  v_clean_action := btrim(COALESCE(p_action, ''));
  v_clean_target_type := btrim(COALESCE(p_target_type, ''));
  v_clean_target_id := btrim(COALESCE(p_target_id, ''));

  IF length(v_clean_action) < 3 OR length(v_clean_action) > 100 THEN
    RAISE EXCEPTION 'action inválida para audit_logs' USING ERRCODE = '22023';
  END IF;
  IF length(v_clean_target_type) < 2 OR length(v_clean_target_type) > 60 THEN
    RAISE EXCEPTION 'target_type inválido para audit_logs' USING ERRCODE = '22023';
  END IF;
  IF length(v_clean_target_id) < 1 OR length(v_clean_target_id) > 128 THEN
    RAISE EXCEPTION 'target_id inválido para audit_logs' USING ERRCODE = '22023';
  END IF;
  IF p_metadata_json IS NULL OR jsonb_typeof(p_metadata_json) <> 'object' THEN
    RAISE EXCEPTION 'metadata_json debe ser un objeto JSON' USING ERRCODE = '22023';
  END IF;
  IF octet_length(p_metadata_json::text) > 8192 THEN
    RAISE EXCEPTION 'metadata_json excede el tamaño máximo permitido' USING ERRCODE = '22023';
  END IF;
  IF p_metadata_json::text ~* '(otpauth://|data:image/svg\+xml)' THEN
    RAISE EXCEPTION 'metadata_json contiene material MFA prohibido' USING ERRCODE = '22023';
  END IF;

  -- Impedir falsificación de eventos reservados a CLI/bootstrap privilegiado desde runtime web
  IF v_clean_action LIKE 'cli.%' OR v_clean_action LIKE 'admin.privilege.%' THEN
    RAISE EXCEPTION 'Acción de auditoría reservada a procedimientos administrativos fuera de runtime'
      USING ERRCODE = '42501';
  END IF;

  v_actor_uid := private.current_actor_uid();
  v_actor_aal := private.current_actor_aal();

  IF v_actor_uid IS NULL THEN
    v_effective_role := 'public_guest';
  ELSE
    SELECT p.platform_role
    INTO v_profile_role
    FROM public.profiles AS p
    WHERE p.id = v_actor_uid;

    IF v_profile_role IS NULL THEN
      RAISE EXCEPTION 'Actor sin perfil verificado en public.profiles'
        USING ERRCODE = '42501';
    END IF;

    IF v_profile_role = 'platform_admin' THEN
      IF v_actor_aal = 'aal2' THEN
        v_effective_role := 'platform_admin';
      ELSE
        v_effective_role := 'platform_admin_aal1';
      END IF;
    ELSE
      v_effective_role := 'user';
    END IF;
  END IF;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    establishment_id,
    action,
    target_type,
    target_id,
    metadata_json
  )
  VALUES (
    v_actor_uid,
    v_effective_role,
    p_establishment_id,
    v_clean_action,
    v_clean_target_type,
    v_clean_target_id,
    p_metadata_json
  )
  RETURNING id INTO v_inserted_id;

  RETURN v_inserted_id;
END;
$$;

REVOKE ALL ON FUNCTION private.record_audit_log(text, text, text, jsonb, bigint) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.record_audit_log(text, text, text, jsonb, bigint) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.record_audit_log(text, text, text, jsonb, bigint) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON FUNCTION private.record_audit_log(text, text, text, jsonb, bigint) FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.record_audit_log(text, text, text, jsonb, bigint) TO turnosbahia_app;
  END IF;
END $$;
