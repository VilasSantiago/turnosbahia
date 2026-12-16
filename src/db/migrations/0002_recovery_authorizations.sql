-- ============================================================================
-- Migración 0002: Autorizaciones de recuperación de contraseña de consumo único
-- atómico e irreversible en esquema interno `private` (Fase 2.1 — HIGH-01).
-- 100% idempotente. Ejecutada exclusivamente por turnosbahia_migrator.
-- ============================================================================

CREATE TABLE IF NOT EXISTS private.recovery_authorizations (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL,
  session_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'recovery_authorizations_token_hash_hex_check'
      AND conrelid = 'private.recovery_authorizations'::regclass
  ) THEN
    ALTER TABLE private.recovery_authorizations
      ADD CONSTRAINT recovery_authorizations_token_hash_hex_check
      CHECK (token_hash ~ '^[0-9a-f]{64}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'recovery_authorizations_expires_after_created_check'
      AND conrelid = 'private.recovery_authorizations'::regclass
  ) THEN
    ALTER TABLE private.recovery_authorizations
      ADD CONSTRAINT recovery_authorizations_expires_after_created_check
      CHECK (expires_at > created_at);
  END IF;
END $$;

-- Garantiza a nivel de motor de BD que jamás coexistan múltiples autorizaciones
-- pendientes (no consumidas) para un mismo usuario, incluso bajo emisiones concurrentes.
CREATE UNIQUE INDEX IF NOT EXISTS recovery_authorizations_one_active_per_user_uidx
  ON private.recovery_authorizations (user_id)
  WHERE consumed_at IS NULL;

-- Índice para purga acotada y no bloqueante de autorizaciones vencidas.
CREATE INDEX IF NOT EXISTS recovery_authorizations_expires_idx
  ON private.recovery_authorizations (expires_at);

-- Sin acceso directo para PUBLIC, roles Data API ni roles runtime.
REVOKE ALL ON TABLE private.recovery_authorizations FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE private.recovery_authorizations FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE private.recovery_authorizations FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    REVOKE ALL ON TABLE private.recovery_authorizations FROM turnosbahia_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON TABLE private.recovery_authorizations FROM turnosbahia_portal;
  END IF;
END $$;

-- 1. Emisión serializada por usuario con purga acotada de vencidos e invalidación
--    de cualquier autorización pendiente previa del mismo usuario.
CREATE OR REPLACE FUNCTION private.issue_recovery_authorization(
  p_token_hash text,
  p_user_id uuid,
  p_session_id uuid,
  p_ttl_seconds integer DEFAULT 600
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'token_hash inválido';
  END IF;
  IF p_user_id IS NULL OR p_session_id IS NULL THEN
    RAISE EXCEPTION 'user_id y session_id son obligatorios';
  END IF;
  IF p_ttl_seconds IS NULL OR p_ttl_seconds < 1 OR p_ttl_seconds > 3600 THEN
    RAISE EXCEPTION 'p_ttl_seconds fuera de rango';
  END IF;

  -- Serializa emisiones concurrentes para el mismo usuario sin bloquear a otros usuarios
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2101));

  v_now := clock_timestamp();

  -- Purga acotada y no bloqueante de registros vencidos antiguos
  DELETE FROM private.recovery_authorizations
  WHERE token_hash IN (
    SELECT r.token_hash
    FROM private.recovery_authorizations AS r
    WHERE r.expires_at <= v_now - interval '5 minutes'
    LIMIT 50
    FOR UPDATE SKIP LOCKED
  );

  -- Invalidar cualquier autorización pendiente anterior del mismo usuario
  UPDATE private.recovery_authorizations
  SET consumed_at = v_now
  WHERE user_id = p_user_id
    AND consumed_at IS NULL;

  INSERT INTO private.recovery_authorizations (
    token_hash,
    user_id,
    session_id,
    expires_at,
    consumed_at,
    created_at
  )
  VALUES (
    p_token_hash,
    p_user_id,
    p_session_id,
    v_now + make_interval(secs => p_ttl_seconds),
    NULL,
    v_now
  );
END;
$$;

-- 2. Verificación de solo lectura (para habilitar /recuperar/nueva-clave sin consumir)
CREATE OR REPLACE FUNCTION private.verify_recovery_authorization(
  p_token_hash text,
  p_user_id uuid,
  p_session_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;
  IF p_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM private.recovery_authorizations
    WHERE token_hash = p_token_hash
      AND user_id = p_user_id
      AND session_id = p_session_id
      AND consumed_at IS NULL
      AND expires_at > clock_timestamp()
  );
END;
$$;

-- 3. Consumo único, atómico e irreversible ANTES de invocar supabase.auth.updateUser().
--    No existe ninguna transición de reactivación ni liberación.
CREATE OR REPLACE FUNCTION private.consume_recovery_authorization(
  p_token_hash text,
  p_user_id uuid,
  p_session_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_consumed_hash text;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;
  IF p_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE private.recovery_authorizations
  SET consumed_at = clock_timestamp()
  WHERE token_hash = p_token_hash
    AND user_id = p_user_id
    AND session_id = p_session_id
    AND consumed_at IS NULL
    AND expires_at > clock_timestamp()
  RETURNING token_hash INTO v_consumed_hash;

  RETURN v_consumed_hash IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.issue_recovery_authorization(text, uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.verify_recovery_authorization(text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.consume_recovery_authorization(text, uuid, uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.issue_recovery_authorization(text, uuid, uuid, integer) FROM anon;
    REVOKE ALL ON FUNCTION private.verify_recovery_authorization(text, uuid, uuid) FROM anon;
    REVOKE ALL ON FUNCTION private.consume_recovery_authorization(text, uuid, uuid) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.issue_recovery_authorization(text, uuid, uuid, integer) FROM authenticated;
    REVOKE ALL ON FUNCTION private.verify_recovery_authorization(text, uuid, uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION private.consume_recovery_authorization(text, uuid, uuid) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON FUNCTION private.issue_recovery_authorization(text, uuid, uuid, integer) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.verify_recovery_authorization(text, uuid, uuid) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.consume_recovery_authorization(text, uuid, uuid) FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.issue_recovery_authorization(text, uuid, uuid, integer) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.verify_recovery_authorization(text, uuid, uuid) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.consume_recovery_authorization(text, uuid, uuid) TO turnosbahia_app;
  END IF;
END $$;
