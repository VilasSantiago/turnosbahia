-- ============================================================================
-- Migración 0000: Extensión btree_gist, esquema private y helpers base de contexto
-- Fase 1 (infraestructura base: SIN tablas de negocio).
-- 100% idempotente (ejecutable múltiples veces sin error).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON SCHEMA private FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON SCHEMA private FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT USAGE ON SCHEMA private TO turnosbahia_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    GRANT USAGE ON SCHEMA private TO turnosbahia_portal;
  END IF;
END $$;

-- Helper de identidad de cuenta: trata tanto NULL como cadena vacía '' como ausente.
CREATE OR REPLACE FUNCTION private.current_actor_uid()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT NULLIF(btrim(current_setting('request.jwt.claim.sub', true)), '')::uuid;
$$;

-- Helper de identidad de portal DNI: trata tanto NULL como cadena vacía '' como ausente.
CREATE OR REPLACE FUNCTION private.current_portal_identity_id()
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT NULLIF(btrim(current_setting('app.portal_identity_id', true)), '')::bigint;
$$;

REVOKE ALL ON FUNCTION private.current_actor_uid() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.current_portal_identity_id() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.current_actor_uid() TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.current_portal_identity_id() TO turnosbahia_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    GRANT EXECUTE ON FUNCTION private.current_portal_identity_id() TO turnosbahia_portal;
  END IF;
END $$;
