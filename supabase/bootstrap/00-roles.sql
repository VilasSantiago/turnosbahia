-- ============================================================================
-- Bootstrap de roles separados para PostgreSQL (Supabase local / CI)
-- Ejecutar con superusuario postgres de Supabase local pasando contraseñas
-- generadas en entorno local o CI (CERO contraseñas hardcodeadas y CERO eco
-- de contraseñas en stdout/stderr — MEDIUM-03):
--
--   psql -q "$SUPABASE_ADMIN_DB_URL" \
--     -v migrator_password="$LOCAL_MIGRATOR_PASSWORD" \
--     -v app_password="$LOCAL_APP_PASSWORD" \
--     -f supabase/bootstrap/00-roles.sql
-- ============================================================================

\set ON_ERROR_STOP on
\set QUIET on

-- Cargar contraseñas en configuración de sesión sin retornar ni imprimir los valores
SELECT 'configured' AS status
FROM (SELECT set_config('turnosbahia.migrator_password', :'migrator_password', false)) AS _m
\g /dev/null

SELECT 'configured' AS status
FROM (SELECT set_config('turnosbahia.app_password', :'app_password', false)) AS _a
\g /dev/null

DO $$
DECLARE
  v_migrator_pwd text := current_setting('turnosbahia.migrator_password', true);
  v_app_pwd      text := current_setting('turnosbahia.app_password', true);
BEGIN
  IF v_migrator_pwd IS NULL OR length(v_migrator_pwd) < 16 THEN
    RAISE EXCEPTION 'migrator_password es obligatorio (mínimo 16 caracteres)';
  END IF;
  IF v_app_pwd IS NULL OR length(v_app_pwd) < 16 THEN
    RAISE EXCEPTION 'app_password es obligatorio (mínimo 16 caracteres)';
  END IF;

  -- 1. Rol migrador: dueño de tablas futuras de negocio y esquema private, SIN SUPERUSER ni BYPASSRLS
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_migrator') THEN
    EXECUTE format(
      'CREATE ROLE turnosbahia_migrator LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
      v_migrator_pwd
    );
  ELSE
    EXECUTE format('ALTER ROLE turnosbahia_migrator WITH PASSWORD %L NOBYPASSRLS', v_migrator_pwd);
  END IF;

  -- 2. Rol runtime web: SIN BYPASSRLS y SIN propiedad de tablas privadas (H-02)
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    EXECUTE format(
      'CREATE ROLE turnosbahia_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS',
      v_app_pwd
    );
  ELSE
    EXECUTE format('ALTER ROLE turnosbahia_app WITH PASSWORD %L NOBYPASSRLS', v_app_pwd);
  END IF;

  -- 3. Roles acotados de contexto local (NOLOGIN, asumibles vía SET LOCAL ROLE cuando corresponda)
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    CREATE ROLE turnosbahia_portal NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_worker') THEN
    CREATE ROLE turnosbahia_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

-- Permisos base del migrador (extensión btree_gist se habilita desde superusuario/migración inicial)
CREATE EXTENSION IF NOT EXISTS btree_gist;

GRANT CONNECT ON DATABASE postgres TO turnosbahia_migrator, turnosbahia_app;
GRANT USAGE, CREATE ON SCHEMA public TO turnosbahia_migrator;
GRANT CREATE ON DATABASE postgres TO turnosbahia_migrator;

-- El rol runtime NO puede crear objetos en public ni bypassear RLS
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO turnosbahia_app, turnosbahia_portal, turnosbahia_worker;

-- Permitir a turnosbahia_migrator y turnosbahia_app resolver el esquema auth y auth.uid()/auth.role().
-- En PostgreSQL administrado por Supabase (local, CI y Cloud), auth pertenece a supabase_admin y el rol
-- administrativo postgres (no superusuario) no posee GRANT OPTION sobre auth, pero sí ADMIN OPTION sobre
-- el rol sin BYPASSRLS "authenticated" (que posee USAGE en auth y cero privilegios sobre auth.users ni private).
-- turnosbahia_portal NO recibe authenticated para mantener aislamiento estricto del portal DNI.
DO $$
DECLARE
  v_auth_owner oid;
  v_can_grant_auth boolean := false;
BEGIN
  SELECT nspowner INTO v_auth_owner
  FROM pg_namespace
  WHERE nspname = 'auth';

  IF v_auth_owner IS NOT NULL THEN
    SELECT (r.rolsuper OR r.oid = v_auth_owner)
    INTO v_can_grant_auth
    FROM pg_roles r
    WHERE r.rolname = current_user;

    IF v_can_grant_auth THEN
      GRANT USAGE ON SCHEMA auth TO turnosbahia_migrator, turnosbahia_app;
      IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'auth' AND p.proname = 'uid' AND p.pronargs = 0
      ) THEN
        GRANT EXECUTE ON FUNCTION auth.uid() TO turnosbahia_migrator, turnosbahia_app;
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'auth' AND p.proname = 'role' AND p.pronargs = 0
      ) THEN
        GRANT EXECUTE ON FUNCTION auth.role() TO turnosbahia_migrator, turnosbahia_app;
      END IF;
    ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      GRANT authenticated TO turnosbahia_migrator, turnosbahia_app;
    ELSE
      RAISE EXCEPTION 'No es posible otorgar USAGE en esquema auth desde el rol actual (%)', current_user;
    END IF;
  END IF;
END $$;

-- Permitir a turnosbahia_app asumir el rol acotado turnosbahia_portal únicamente vía
-- SET LOCAL ROLE explícito, sin heredar automáticamente sus privilegios (MEDIUM-05).
GRANT turnosbahia_portal TO turnosbahia_app WITH INHERIT FALSE, SET TRUE;

-- Limpiar variables temporales de sesión
RESET turnosbahia.migrator_password;
RESET turnosbahia.app_password;
