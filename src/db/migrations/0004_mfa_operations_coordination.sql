-- ============================================================================
-- Migración 0004: Coordinación persistente de operaciones MFA por usuario
-- en esquema interno `private` (Fase 2.2 — ADR-017, HIGH-01..03, MEDIUM-01..02).
--
-- Garantías de diseño:
-- - 100% idempotente. Ejecutada exclusivamente por `turnosbahia_migrator`.
-- - Cero secretos TOTP, cero QR, cero `otpauth://` y cero códigos persistidos.
-- - Cero locks de sesión y cero transacciones SQL abiertas durante llamadas HTTP
--   (100% compatible con Supavisor Transaction Mode y múltiples instancias).
-- - `blocked_inconsistent` permanece dentro del índice único parcial por `user_id`
--   (MEDIUM-01), impidiendo nuevas operaciones hasta resolución administrativa
--   fuera de banda (`private.resolve_blocked_mfa_operation`, solo migrador).
-- - Preserva íntegramente ADR-014 (`REFERENCES public.profiles(id)`) y ADR-015.
-- ============================================================================

CREATE TABLE IF NOT EXISTS private.mfa_operations (
  operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL,
  operation_kind text NOT NULL,
  status text NOT NULL,
  expected_verified_count smallint NOT NULL,
  factor_id uuid NULL,
  baseline_verified_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  baseline_unverified_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  attempt_token uuid NOT NULL DEFAULT gen_random_uuid(),
  last_phase text NOT NULL,
  reconcile_attempts smallint NOT NULL DEFAULT 0,
  in_flight_expires_at timestamptz NULL,
  awaiting_expires_at timestamptz NULL,
  last_error_code text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz NULL
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_kind_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_kind_check
      CHECK (operation_kind IN ('initial_enroll', 'backup_enroll'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_expected_verified_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_expected_verified_check
      CHECK (
        (operation_kind = 'initial_enroll' AND expected_verified_count = 0)
        OR (operation_kind = 'backup_enroll' AND expected_verified_count = 1)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_status_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_status_check
      CHECK (
        status IN (
          'starting_enroll',
          'awaiting_verification',
          'verifying',
          'discarding',
          'uncertain_remote',
          'reconciling',
          'blocked_inconsistent',
          'completed',
          'discarded',
          'failed',
          'resolved_admin'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_last_phase_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_last_phase_check
      CHECK (
        last_phase IN (
          'starting_enroll',
          'awaiting_verification',
          'verifying',
          'discarding'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_reconcile_attempts_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_reconcile_attempts_check
      CHECK (reconcile_attempts BETWEEN 0 AND 3);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_factor_required_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_factor_required_check
      CHECK (
        status NOT IN (
          'awaiting_verification',
          'verifying',
          'discarding',
          'completed',
          'discarded'
        )
        OR factor_id IS NOT NULL
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_in_flight_deadline_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_in_flight_deadline_check
      CHECK (
        (
          status IN ('starting_enroll', 'verifying', 'discarding', 'reconciling')
          AND in_flight_expires_at IS NOT NULL
        )
        OR (
          status NOT IN ('starting_enroll', 'verifying', 'discarding', 'reconciling')
          AND in_flight_expires_at IS NULL
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_terminal_completed_at_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_terminal_completed_at_check
      CHECK (
        (
          status IN ('completed', 'discarded', 'failed', 'resolved_admin')
          AND completed_at IS NOT NULL
        )
        OR (
          status NOT IN ('completed', 'discarded', 'failed', 'resolved_admin')
          AND completed_at IS NULL
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mfa_operations_error_code_length_check'
      AND conrelid = 'private.mfa_operations'::regclass
  ) THEN
    ALTER TABLE private.mfa_operations
      ADD CONSTRAINT mfa_operations_error_code_length_check
      CHECK (
        last_error_code IS NULL
        OR length(btrim(last_error_code)) BETWEEN 2 AND 80
      );
  END IF;
END $$;

-- Invariante estructural en motor PostgreSQL: jamás coexiste más de una
-- operación MFA activa o bloqueada (`blocked_inconsistent`, MEDIUM-01) por usuario.
CREATE UNIQUE INDEX IF NOT EXISTS mfa_operations_one_active_per_user_uidx
  ON private.mfa_operations (user_id)
  WHERE status IN (
    'starting_enroll',
    'awaiting_verification',
    'verifying',
    'discarding',
    'uncertain_remote',
    'reconciling',
    'blocked_inconsistent'
  );

-- Índice de FK `user_id` (`schema-foreign-key-indexes`) y consultas por usuario.
CREATE INDEX IF NOT EXISTS mfa_operations_user_created_idx
  ON private.mfa_operations (user_id, created_at DESC);

-- Índice parcial para purga acotada de operaciones terminales antiguas.
CREATE INDEX IF NOT EXISTS mfa_operations_terminal_cleanup_idx
  ON private.mfa_operations (completed_at)
  WHERE completed_at IS NOT NULL;

-- Inmutabilidad a nivel de motor (MEDIUM-01):
-- Impide alterar atributos de identidad/baseline y prohíbe sustituir o borrar un
-- `factor_id` una vez vinculado a la operación MFA.
CREATE OR REPLACE FUNCTION private.prevent_mfa_operation_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.operation_kind IS DISTINCT FROM OLD.operation_kind
     OR NEW.expected_verified_count IS DISTINCT FROM OLD.expected_verified_count
     OR NEW.baseline_verified_ids IS DISTINCT FROM OLD.baseline_verified_ids
     OR NEW.baseline_unverified_ids IS DISTINCT FROM OLD.baseline_unverified_ids THEN
    RAISE EXCEPTION 'Los atributos inmutables de private.mfa_operations no pueden modificarse'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.factor_id IS NOT NULL
     AND NEW.factor_id IS DISTINCT FROM OLD.factor_id THEN
    RAISE EXCEPTION 'No se permite sustituir ni limpiar un factor_id ya vinculado a la operación MFA'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mfa_operations_immutable_fields ON private.mfa_operations;
CREATE TRIGGER mfa_operations_immutable_fields
  BEFORE UPDATE ON private.mfa_operations
  FOR EACH ROW
  EXECUTE FUNCTION private.prevent_mfa_operation_immutable_mutation();

-- Sin acceso directo para PUBLIC, roles Data API ni roles runtime.
REVOKE ALL ON TABLE private.mfa_operations FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE private.mfa_operations FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE private.mfa_operations FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    REVOKE ALL ON TABLE private.mfa_operations FROM turnosbahia_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON TABLE private.mfa_operations FROM turnosbahia_portal;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Lectura de la operación MFA activa o bloqueada para un usuario (solo lectura).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.get_active_mfa_operation(
  p_user_id uuid
)
RETURNS TABLE (
  operation_id uuid,
  user_id uuid,
  session_id uuid,
  operation_kind text,
  status text,
  expected_verified_count smallint,
  factor_id uuid,
  baseline_verified_ids uuid[],
  baseline_unverified_ids uuid[],
  last_phase text,
  reconcile_attempts smallint,
  in_flight_expires_at timestamptz,
  awaiting_expires_at timestamptz,
  last_error_code text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    op.operation_id,
    op.user_id,
    op.session_id,
    op.operation_kind,
    op.status,
    op.expected_verified_count,
    op.factor_id,
    op.baseline_verified_ids,
    op.baseline_unverified_ids,
    op.last_phase,
    op.reconcile_attempts,
    op.in_flight_expires_at,
    op.awaiting_expires_at,
    op.last_error_code,
    op.created_at,
    op.updated_at
  FROM private.mfa_operations AS op
  WHERE op.user_id = p_user_id
    AND op.status IN (
      'starting_enroll',
      'awaiting_verification',
      'verifying',
      'discarding',
      'uncertain_remote',
      'reconciling',
      'blocked_inconsistent'
    )
  LIMIT 1;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Adquisición atómica de inicio de enrolamiento (`starting_enroll`) por usuario.
--    Serializada con `pg_advisory_xact_lock` (namespace 2204) + índice único parcial.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.begin_mfa_enroll_operation(
  p_user_id uuid,
  p_session_id uuid,
  p_kind text,
  p_baseline_verified_ids uuid[],
  p_baseline_unverified_ids uuid[],
  p_in_flight_seconds integer DEFAULT 45
)
RETURNS TABLE (
  outcome text,
  operation_id uuid,
  attempt_token uuid,
  existing_status text,
  existing_session_id uuid,
  existing_factor_id uuid,
  existing_kind text,
  existing_in_flight_expires_at timestamptz,
  existing_awaiting_expires_at timestamptz,
  existing_reconcile_attempts smallint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_verified uuid[];
  v_unverified uuid[];
  v_expected_verified smallint;
  v_existing private.mfa_operations%ROWTYPE;
  v_new_op_id uuid;
  v_new_token uuid;
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL THEN
    RAISE EXCEPTION 'user_id y session_id son obligatorios' USING ERRCODE = '22023';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('initial_enroll', 'backup_enroll') THEN
    RAISE EXCEPTION 'operation_kind inválido' USING ERRCODE = '22023';
  END IF;
  IF p_in_flight_seconds IS NULL OR p_in_flight_seconds < 15 OR p_in_flight_seconds > 120 THEN
    RAISE EXCEPTION 'p_in_flight_seconds fuera de rango (15..120)' USING ERRCODE = '22023';
  END IF;

  v_verified := COALESCE(p_baseline_verified_ids, '{}'::uuid[]);
  v_unverified := COALESCE(p_baseline_unverified_ids, '{}'::uuid[]);
  IF array_position(v_verified, NULL) IS NOT NULL
     OR array_position(v_unverified, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'baseline factor_ids no puede contener NULL' USING ERRCODE = '22023';
  END IF;

  v_expected_verified := CASE WHEN p_kind = 'initial_enroll' THEN 0 ELSE 1 END;
  IF cardinality(v_verified) <> v_expected_verified THEN
    RAISE EXCEPTION 'baseline_verified_ids no coincide con expected_verified_count'
      USING ERRCODE = '22023';
  END IF;
  IF cardinality(v_unverified) <> 0 THEN
    RAISE EXCEPTION 'No se permite iniciar enrolamiento con factores pendientes previos sin resolver'
      USING ERRCODE = '22023';
  END IF;

  -- Serializa todas las transiciones MFA de este usuario en ~2 ms (Supavisor-safe)
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2204));

  v_now := clock_timestamp();

  -- Purga acotada y no bloqueante de operaciones terminales antiguas (> 7 días)
  DELETE FROM private.mfa_operations AS t
  WHERE t.operation_id IN (
    SELECT old.operation_id
    FROM private.mfa_operations AS old
    WHERE old.completed_at IS NOT NULL
      AND old.completed_at <= v_now - interval '7 days'
    LIMIT 50
    FOR UPDATE SKIP LOCKED
  );

  SELECT *
  INTO v_existing
  FROM private.mfa_operations AS op
  WHERE op.user_id = p_user_id
    AND op.status IN (
      'starting_enroll',
      'awaiting_verification',
      'verifying',
      'discarding',
      'uncertain_remote',
      'reconciling',
      'blocked_inconsistent'
    )
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY
    SELECT
      CASE
        WHEN v_existing.status = 'blocked_inconsistent' THEN 'blocked_inconsistent'::text
        ELSE 'conflict'::text
      END,
      v_existing.operation_id,
      NULL::uuid,
      v_existing.status,
      v_existing.session_id,
      v_existing.factor_id,
      v_existing.operation_kind,
      v_existing.in_flight_expires_at,
      v_existing.awaiting_expires_at,
      v_existing.reconcile_attempts;
    RETURN;
  END IF;

  v_new_op_id := gen_random_uuid();
  v_new_token := gen_random_uuid();

  INSERT INTO private.mfa_operations (
    operation_id,
    user_id,
    session_id,
    operation_kind,
    status,
    expected_verified_count,
    factor_id,
    baseline_verified_ids,
    baseline_unverified_ids,
    attempt_token,
    last_phase,
    reconcile_attempts,
    in_flight_expires_at,
    awaiting_expires_at,
    last_error_code,
    created_at,
    updated_at,
    completed_at
  )
  VALUES (
    v_new_op_id,
    p_user_id,
    p_session_id,
    p_kind,
    'starting_enroll',
    v_expected_verified,
    NULL,
    v_verified,
    v_unverified,
    v_new_token,
    'starting_enroll',
    0,
    v_now + make_interval(secs => p_in_flight_seconds),
    NULL,
    NULL,
    v_now,
    v_now,
    NULL
  );

  RETURN QUERY
  SELECT
    'acquired'::text,
    v_new_op_id,
    v_new_token,
    NULL::text,
    NULL::uuid,
    NULL::uuid,
    NULL::text,
    NULL::timestamptz,
    NULL::timestamptz,
    0::smallint;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Reclamo atómico de paso (`verify`, `discard`, `reconcile`) sobre una operación.
--    Valida estrictamente `user_id`, `session_id` (HIGH-02), `operation_id`,
--    `factor_id`, estado esperado y límite acotado de reconciliaciones (HIGH-01).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.claim_mfa_operation_step(
  p_user_id uuid,
  p_session_id uuid,
  p_operation_id uuid,
  p_action text,
  p_expected_factor_id uuid DEFAULT NULL,
  p_in_flight_seconds integer DEFAULT 45
)
RETURNS TABLE (
  outcome text,
  attempt_token uuid,
  operation_kind text,
  current_status text,
  last_phase text,
  factor_id uuid,
  baseline_verified_ids uuid[],
  baseline_unverified_ids uuid[],
  expected_verified_count smallint,
  reconcile_attempts smallint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_row private.mfa_operations%ROWTYPE;
  v_new_token uuid;
  v_next_reconcile smallint;
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'user_id, session_id y operation_id son obligatorios'
      USING ERRCODE = '22023';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('verify', 'discard', 'reconcile') THEN
    RAISE EXCEPTION 'p_action inválido' USING ERRCODE = '22023';
  END IF;
  IF p_in_flight_seconds IS NULL OR p_in_flight_seconds < 15 OR p_in_flight_seconds > 120 THEN
    RAISE EXCEPTION 'p_in_flight_seconds fuera de rango (15..120)' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2204));

  v_now := clock_timestamp();

  SELECT *
  INTO v_row
  FROM private.mfa_operations AS op
  WHERE op.operation_id = p_operation_id
    AND op.user_id = p_user_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY
    SELECT
      'not_found'::text,
      NULL::uuid,
      NULL::text,
      NULL::text,
      NULL::text,
      NULL::uuid,
      '{}'::uuid[],
      '{}'::uuid[],
      0::smallint,
      0::smallint;
    RETURN;
  END IF;

  IF v_row.status = 'blocked_inconsistent' THEN
    RETURN QUERY
    SELECT
      'blocked_inconsistent'::text,
      NULL::uuid,
      v_row.operation_kind,
      v_row.status,
      v_row.last_phase,
      v_row.factor_id,
      v_row.baseline_verified_ids,
      v_row.baseline_unverified_ids,
      v_row.expected_verified_count,
      v_row.reconcile_attempts;
    RETURN;
  END IF;

  IF v_row.status IN ('completed', 'discarded', 'failed', 'resolved_admin') THEN
    RETURN QUERY
    SELECT
      'already_terminal'::text,
      NULL::uuid,
      v_row.operation_kind,
      v_row.status,
      v_row.last_phase,
      v_row.factor_id,
      v_row.baseline_verified_ids,
      v_row.baseline_unverified_ids,
      v_row.expected_verified_count,
      v_row.reconcile_attempts;
    RETURN;
  END IF;

  -- HIGH-02: ninguna otra sesión puede continuar, descartar ni reconciliar
  -- silenciosamente una operación abierta en otra sesión.
  IF v_row.session_id <> p_session_id THEN
    RETURN QUERY
    SELECT
      'session_mismatch'::text,
      NULL::uuid,
      v_row.operation_kind,
      v_row.status,
      v_row.last_phase,
      v_row.factor_id,
      v_row.baseline_verified_ids,
      v_row.baseline_unverified_ids,
      v_row.expected_verified_count,
      v_row.reconcile_attempts;
    RETURN;
  END IF;

  IF p_action = 'verify' THEN
    IF v_row.status <> 'awaiting_verification' THEN
      RETURN QUERY
      SELECT
        'invalid_state'::text,
        NULL::uuid,
        v_row.operation_kind,
        v_row.status,
        v_row.last_phase,
        v_row.factor_id,
        v_row.baseline_verified_ids,
        v_row.baseline_unverified_ids,
        v_row.expected_verified_count,
        v_row.reconcile_attempts;
      RETURN;
    END IF;

    IF p_expected_factor_id IS NULL OR v_row.factor_id IS DISTINCT FROM p_expected_factor_id THEN
      RETURN QUERY
      SELECT
        'factor_mismatch'::text,
        NULL::uuid,
        v_row.operation_kind,
        v_row.status,
        v_row.last_phase,
        v_row.factor_id,
        v_row.baseline_verified_ids,
        v_row.baseline_unverified_ids,
        v_row.expected_verified_count,
        v_row.reconcile_attempts;
      RETURN;
    END IF;

    IF v_row.awaiting_expires_at IS NOT NULL AND v_row.awaiting_expires_at <= v_now THEN
      RETURN QUERY
      SELECT
        'expired'::text,
        NULL::uuid,
        v_row.operation_kind,
        v_row.status,
        v_row.last_phase,
        v_row.factor_id,
        v_row.baseline_verified_ids,
        v_row.baseline_unverified_ids,
        v_row.expected_verified_count,
        v_row.reconcile_attempts;
      RETURN;
    END IF;

    v_new_token := gen_random_uuid();
    UPDATE private.mfa_operations AS op
    SET
      status = 'verifying',
      last_phase = 'verifying',
      attempt_token = v_new_token,
      in_flight_expires_at = v_now + make_interval(secs => p_in_flight_seconds),
      updated_at = v_now
    WHERE op.operation_id = v_row.operation_id;

    RETURN QUERY
    SELECT
      'acquired'::text,
      v_new_token,
      v_row.operation_kind,
      'verifying'::text,
      'verifying'::text,
      v_row.factor_id,
      v_row.baseline_verified_ids,
      v_row.baseline_unverified_ids,
      v_row.expected_verified_count,
      v_row.reconcile_attempts;
    RETURN;
  END IF;

  IF p_action = 'discard' THEN
    IF v_row.status <> 'awaiting_verification' THEN
      RETURN QUERY
      SELECT
        'invalid_state'::text,
        NULL::uuid,
        v_row.operation_kind,
        v_row.status,
        v_row.last_phase,
        v_row.factor_id,
        v_row.baseline_verified_ids,
        v_row.baseline_unverified_ids,
        v_row.expected_verified_count,
        v_row.reconcile_attempts;
      RETURN;
    END IF;

    IF p_expected_factor_id IS NULL OR v_row.factor_id IS DISTINCT FROM p_expected_factor_id THEN
      RETURN QUERY
      SELECT
        'factor_mismatch'::text,
        NULL::uuid,
        v_row.operation_kind,
        v_row.status,
        v_row.last_phase,
        v_row.factor_id,
        v_row.baseline_verified_ids,
        v_row.baseline_unverified_ids,
        v_row.expected_verified_count,
        v_row.reconcile_attempts;
      RETURN;
    END IF;

    v_new_token := gen_random_uuid();
    UPDATE private.mfa_operations AS op
    SET
      status = 'discarding',
      last_phase = 'discarding',
      attempt_token = v_new_token,
      in_flight_expires_at = v_now + make_interval(secs => p_in_flight_seconds),
      updated_at = v_now
    WHERE op.operation_id = v_row.operation_id;

    RETURN QUERY
    SELECT
      'acquired'::text,
      v_new_token,
      v_row.operation_kind,
      'discarding'::text,
      'discarding'::text,
      v_row.factor_id,
      v_row.baseline_verified_ids,
      v_row.baseline_unverified_ids,
      v_row.expected_verified_count,
      v_row.reconcile_attempts;
    RETURN;
  END IF;

  -- p_action = 'reconcile': solo sobre `uncertain_remote`, in-flight vencido o `awaiting_verification` expirado.
  IF NOT (
    v_row.status = 'uncertain_remote'
    OR (
      v_row.status IN ('starting_enroll', 'verifying', 'discarding', 'reconciling')
      AND v_row.in_flight_expires_at IS NOT NULL
      AND v_row.in_flight_expires_at <= v_now
    )
    OR (
      v_row.status = 'awaiting_verification'
      AND v_row.awaiting_expires_at IS NOT NULL
      AND v_row.awaiting_expires_at <= v_now
    )
  ) THEN
    RETURN QUERY
    SELECT
      'conflict_in_flight'::text,
      NULL::uuid,
      v_row.operation_kind,
      v_row.status,
      v_row.last_phase,
      v_row.factor_id,
      v_row.baseline_verified_ids,
      v_row.baseline_unverified_ids,
      v_row.expected_verified_count,
      v_row.reconcile_attempts;
    RETURN;
  END IF;

  -- HIGH-01 / MEDIUM-01: reconciliación acotada (máx. 3 intentos); al agotar el cupo
  -- pasa a bloqueo persistente `blocked_inconsistent`.
  IF v_row.reconcile_attempts >= 3 THEN
    UPDATE private.mfa_operations AS op
    SET
      status = 'blocked_inconsistent',
      attempt_token = gen_random_uuid(),
      in_flight_expires_at = NULL,
      last_error_code = 'RECONCILE_LIMIT_EXCEEDED',
      updated_at = v_now
    WHERE op.operation_id = v_row.operation_id;

    RETURN QUERY
    SELECT
      'blocked_inconsistent'::text,
      NULL::uuid,
      v_row.operation_kind,
      'blocked_inconsistent'::text,
      v_row.last_phase,
      v_row.factor_id,
      v_row.baseline_verified_ids,
      v_row.baseline_unverified_ids,
      v_row.expected_verified_count,
      v_row.reconcile_attempts;
    RETURN;
  END IF;

  v_new_token := gen_random_uuid();
  v_next_reconcile := v_row.reconcile_attempts + 1;

  UPDATE private.mfa_operations AS op
  SET
    status = 'reconciling',
    attempt_token = v_new_token,
    reconcile_attempts = v_next_reconcile,
    in_flight_expires_at = v_now + make_interval(secs => p_in_flight_seconds),
    updated_at = v_now
  WHERE op.operation_id = v_row.operation_id;

  RETURN QUERY
  SELECT
    'acquired'::text,
    v_new_token,
    v_row.operation_kind,
    'reconciling'::text,
    v_row.last_phase,
    v_row.factor_id,
    v_row.baseline_verified_ids,
    v_row.baseline_unverified_ids,
    v_row.expected_verified_count,
    v_next_reconcile;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Finalización protegida por fencing token (`attempt_token`) y `session_id`
--    (HIGH-01, MEDIUM-01).
--    - Exige `p_session_id` coincidente con `op.session_id`.
--    - Impide sustituir un `factor_id` previamente vinculado y prohíbe vincular
--      un factor de procedencia no probada al reconciliar `starting_enroll`.
--    - Aplica matriz de transiciones estricta por `(status, last_phase)`.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS private.finalize_mfa_operation_step(
  uuid,
  uuid,
  uuid,
  text,
  uuid,
  text,
  integer
);

CREATE OR REPLACE FUNCTION private.finalize_mfa_operation_step(
  p_user_id uuid,
  p_session_id uuid,
  p_operation_id uuid,
  p_attempt_token uuid,
  p_next_status text,
  p_factor_id uuid DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_awaiting_seconds integer DEFAULT 900
)
RETURNS TABLE (
  applied boolean,
  final_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_row private.mfa_operations%ROWTYPE;
  v_effective_status text;
  v_effective_factor_id uuid;
  v_effective_error_code text;
  v_effective_awaiting_expires timestamptz;
  v_effective_completed_at timestamptz;
  v_transition_allowed boolean := false;
BEGIN
  IF p_user_id IS NULL
     OR p_session_id IS NULL
     OR p_operation_id IS NULL
     OR p_attempt_token IS NULL THEN
    RAISE EXCEPTION 'user_id, session_id, operation_id y attempt_token son obligatorios'
      USING ERRCODE = '22023';
  END IF;
  IF p_next_status IS NULL THEN
    RAISE EXCEPTION 'p_next_status es obligatorio' USING ERRCODE = '22023';
  END IF;
  IF p_awaiting_seconds IS NULL OR p_awaiting_seconds < 0 OR p_awaiting_seconds > 1800 THEN
    RAISE EXCEPTION 'p_awaiting_seconds fuera de rango (0..1800)' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2204));

  v_now := clock_timestamp();

  SELECT *
  INTO v_row
  FROM private.mfa_operations AS op
  WHERE op.operation_id = p_operation_id
    AND op.user_id = p_user_id
    AND op.session_id = p_session_id
    AND op.attempt_token = p_attempt_token
    AND op.status IN ('starting_enroll', 'verifying', 'discarding', 'reconciling')
  LIMIT 1;

  -- Fencing estricto por attempt_token y session_id: si otro proceso reclamó/cerró la operación, no aplicar.
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text;
    RETURN;
  END IF;

  -- MEDIUM-01: impedir sustitución de un factor_id previamente vinculado
  IF v_row.factor_id IS NOT NULL
     AND p_factor_id IS NOT NULL
     AND p_factor_id IS DISTINCT FROM v_row.factor_id THEN
    RAISE EXCEPTION 'No se permite sustituir un factor_id ya vinculado a la operación MFA'
      USING ERRCODE = '22023';
  END IF;

  -- HIGH-01: impedir vincular un factor no probado al reconciliar starting_enroll
  IF v_row.status = 'reconciling'
     AND v_row.last_phase = 'starting_enroll'
     AND p_factor_id IS NOT NULL THEN
    RAISE EXCEPTION 'No se permite vincular un factor_id de procedencia no probada al reconciliar starting_enroll'
      USING ERRCODE = '22023';
  END IF;

  -- Validar matriz legal de transiciones estricta por `(status, last_phase)` en PostgreSQL
  IF v_row.status = 'starting_enroll'
     AND v_row.last_phase = 'starting_enroll'
     AND p_next_status IN ('awaiting_verification', 'failed', 'uncertain_remote', 'blocked_inconsistent') THEN
    v_transition_allowed := true;
  ELSIF v_row.status = 'verifying'
     AND v_row.last_phase = 'verifying'
     AND p_next_status IN ('completed', 'awaiting_verification', 'uncertain_remote', 'blocked_inconsistent') THEN
    v_transition_allowed := true;
  ELSIF v_row.status = 'discarding'
     AND v_row.last_phase = 'discarding'
     AND p_next_status IN ('discarded', 'completed', 'awaiting_verification', 'uncertain_remote', 'blocked_inconsistent') THEN
    v_transition_allowed := true;
  ELSIF v_row.status = 'reconciling' THEN
    IF v_row.last_phase = 'starting_enroll'
       AND p_next_status IN ('uncertain_remote', 'blocked_inconsistent') THEN
      v_transition_allowed := true;
    ELSIF v_row.last_phase = 'verifying'
       AND p_next_status IN ('completed', 'uncertain_remote', 'blocked_inconsistent') THEN
      v_transition_allowed := true;
    ELSIF v_row.last_phase = 'discarding'
       AND p_next_status IN ('discarded', 'completed', 'uncertain_remote', 'blocked_inconsistent') THEN
      v_transition_allowed := true;
    ELSIF v_row.last_phase = 'awaiting_verification'
       AND p_next_status IN ('completed', 'awaiting_verification', 'uncertain_remote', 'blocked_inconsistent') THEN
      v_transition_allowed := true;
    END IF;
  END IF;

  IF NOT v_transition_allowed THEN
    RAISE EXCEPTION 'Transición de estado MFA inválida: % -> % (last_phase=%)',
      v_row.status, p_next_status, v_row.last_phase
      USING ERRCODE = '22023';
  END IF;

  v_effective_status := p_next_status;
  v_effective_error_code := NULLIF(btrim(COALESCE(p_error_code, '')), '');

  -- HIGH-01 / MEDIUM-01: si una reconciliación agota el 3er intento sin evidencia
  -- concluyente, escala automáticamente a bloqueo persistente `blocked_inconsistent`.
  IF v_row.status = 'reconciling'
     AND v_effective_status = 'uncertain_remote'
     AND v_row.reconcile_attempts >= 3 THEN
    v_effective_status := 'blocked_inconsistent';
    v_effective_error_code := COALESCE(v_effective_error_code, 'RECONCILE_LIMIT_EXCEEDED');
  END IF;

  v_effective_factor_id := COALESCE(v_row.factor_id, p_factor_id);
  IF v_effective_status IN ('awaiting_verification', 'completed', 'discarded')
     AND v_effective_factor_id IS NULL THEN
    RAISE EXCEPTION 'factor_id es obligatorio para el estado %', v_effective_status
      USING ERRCODE = '22023';
  END IF;

  IF v_effective_status = 'awaiting_verification' THEN
    IF v_row.status = 'starting_enroll' THEN
      v_effective_awaiting_expires := v_now + make_interval(secs => GREATEST(p_awaiting_seconds, 60));
    ELSIF v_row.status = 'reconciling' THEN
      -- QR expirado confirmado todavía pendiente: vencer ventana de `verify` para admitir únicamente descarte explícito
      v_effective_awaiting_expires := v_now;
    ELSE
      -- Retorno desde `verifying` (código incorrecto 4xx) o `discarding` (clave errónea): preserva vencimiento
      v_effective_awaiting_expires := COALESCE(v_row.awaiting_expires_at, v_now);
    END IF;
  ELSE
    v_effective_awaiting_expires := v_row.awaiting_expires_at;
  END IF;

  v_effective_completed_at := CASE
    WHEN v_effective_status IN ('completed', 'discarded', 'failed') THEN v_now
    ELSE NULL
  END;

  IF v_effective_status = 'blocked_inconsistent' AND v_effective_error_code IS NULL THEN
    v_effective_error_code := 'INCONSISTENT_STATE';
  END IF;

  UPDATE private.mfa_operations AS op
  SET
    status = v_effective_status,
    last_phase = CASE
      WHEN v_effective_status = 'awaiting_verification' THEN 'awaiting_verification'
      ELSE op.last_phase
    END,
    factor_id = v_effective_factor_id,
    attempt_token = gen_random_uuid(),
    in_flight_expires_at = NULL,
    awaiting_expires_at = v_effective_awaiting_expires,
    last_error_code = CASE
      WHEN v_effective_status IN ('completed', 'discarded') THEN NULL
      WHEN v_effective_status = 'awaiting_verification' AND v_row.status = 'starting_enroll' THEN NULL
      ELSE v_effective_error_code
    END,
    updated_at = v_now,
    completed_at = v_effective_completed_at
  WHERE op.operation_id = v_row.operation_id;

  RETURN QUERY SELECT true, v_effective_status;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Cuarentena administrativa fuera de banda (SOLO `turnosbahia_migrator` / CLI, HIGH-02).
--    Permite escalar de forma segura y auditada operaciones abandonadas (`awaiting_verification`
--    o sesiones perdidas), `uncertain_remote` o pasos in-flight con deadline vencido
--    (`in_flight_expires_at <= now()`) hacia `blocked_inconsistent`, PRESERVANDO la
--    exclusión en el índice único parcial y rotando `attempt_token` antes de regularizar
--    Supabase Auth. Rechaza cualquier operación in-flight todavía activa (`in_flight_active`).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.quarantine_mfa_operation(
  p_user_id uuid,
  p_operation_id uuid,
  p_quarantine_reason text
)
RETURNS TABLE (
  outcome text,
  previous_status text,
  audit_log_id bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_reason text;
  v_row private.mfa_operations%ROWTYPE;
  v_audit_id bigint;
BEGIN
  IF p_user_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'user_id y operation_id son obligatorios' USING ERRCODE = '22023';
  END IF;

  v_reason := btrim(COALESCE(p_quarantine_reason, ''));
  IF length(v_reason) < 5 OR length(v_reason) > 80 THEN
    RAISE EXCEPTION 'p_quarantine_reason debe tener entre 5 y 80 caracteres'
      USING ERRCODE = '22023';
  END IF;
  IF v_reason ~* '(otpauth://|data:image/svg\+xml)' THEN
    RAISE EXCEPTION 'p_quarantine_reason contiene contenido prohibido'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2204));

  v_now := clock_timestamp();

  SELECT *
  INTO v_row
  FROM private.mfa_operations AS op
  WHERE op.operation_id = p_operation_id
    AND op.user_id = p_user_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::bigint;
    RETURN;
  END IF;

  IF v_row.status IN ('completed', 'discarded', 'failed', 'resolved_admin') THEN
    RETURN QUERY SELECT 'already_terminal'::text, v_row.status, NULL::bigint;
    RETURN;
  END IF;

  IF v_row.status = 'blocked_inconsistent' THEN
    RETURN QUERY SELECT 'already_blocked'::text, v_row.status, NULL::bigint;
    RETURN;
  END IF;

  -- HIGH-02: nunca interferir con una llamada HTTP remota potencialmente en ejecución
  IF v_row.status IN ('starting_enroll', 'verifying', 'discarding', 'reconciling')
     AND (v_row.in_flight_expires_at IS NULL OR v_row.in_flight_expires_at > v_now) THEN
    RETURN QUERY SELECT 'in_flight_active'::text, v_row.status, NULL::bigint;
    RETURN;
  END IF;

  -- Transicionar a `blocked_inconsistent` PRESERVANDO la exclusión (`completed_at = NULL`)
  -- y rotando `attempt_token` para invalidar cualquier respuesta tardía.
  UPDATE private.mfa_operations AS op
  SET
    status = 'blocked_inconsistent',
    attempt_token = gen_random_uuid(),
    in_flight_expires_at = NULL,
    last_error_code = 'ADMIN_QUARANTINED',
    updated_at = v_now
  WHERE op.operation_id = v_row.operation_id;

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
    NULL,
    'cli_bootstrap',
    NULL,
    'cli.mfa_operation.quarantined',
    'mfa_operation',
    v_row.operation_id::text,
    jsonb_build_object(
      'userId', p_user_id::text,
      'previousStatus', v_row.status,
      'factorId', COALESCE(v_row.factor_id::text, 'none'),
      'reason', v_reason
    )
  )
  RETURNING id INTO v_audit_id;

  RETURN QUERY SELECT 'quarantined'::text, v_row.status, v_audit_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Resolución administrativa definitiva fuera de banda (SOLO `turnosbahia_migrator` / CLI).
--    HIGH-02: restringida EXCLUSIVAMENTE a `status = 'blocked_inconsistent'`.
--    Jamás libera operaciones activas, en curso ni inciertas sin cuarentena previa
--    y regularización verificada en Supabase Auth.
--    Registra auditoría obligatoria `cli.mfa_operation.resolved` en `public.audit_logs`.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.resolve_blocked_mfa_operation(
  p_user_id uuid,
  p_operation_id uuid,
  p_resolution_reason text
)
RETURNS TABLE (
  resolved boolean,
  previous_status text,
  audit_log_id bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_reason text;
  v_row private.mfa_operations%ROWTYPE;
  v_audit_id bigint;
BEGIN
  IF p_user_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'user_id y operation_id son obligatorios' USING ERRCODE = '22023';
  END IF;

  v_reason := btrim(COALESCE(p_resolution_reason, ''));
  IF length(v_reason) < 5 OR length(v_reason) > 80 THEN
    RAISE EXCEPTION 'p_resolution_reason debe tener entre 5 y 80 caracteres'
      USING ERRCODE = '22023';
  END IF;
  IF v_reason ~* '(otpauth://|data:image/svg\+xml)' THEN
    RAISE EXCEPTION 'p_resolution_reason contiene contenido prohibido'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2204));

  v_now := clock_timestamp();

  SELECT *
  INTO v_row
  FROM private.mfa_operations AS op
  WHERE op.operation_id = p_operation_id
    AND op.user_id = p_user_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text, NULL::bigint;
    RETURN;
  END IF;

  -- HIGH-02: solo se admite liberación definitiva desde estado seguro `blocked_inconsistent`
  IF v_row.status <> 'blocked_inconsistent' THEN
    RETURN QUERY SELECT false, v_row.status, NULL::bigint;
    RETURN;
  END IF;

  UPDATE private.mfa_operations AS op
  SET
    status = 'resolved_admin',
    attempt_token = gen_random_uuid(),
    in_flight_expires_at = NULL,
    last_error_code = v_reason,
    updated_at = v_now,
    completed_at = v_now
  WHERE op.operation_id = v_row.operation_id;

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
    NULL,
    'cli_bootstrap',
    NULL,
    'cli.mfa_operation.resolved',
    'mfa_operation',
    v_row.operation_id::text,
    jsonb_build_object(
      'userId', p_user_id::text,
      'previousStatus', v_row.status,
      'factorId', COALESCE(v_row.factor_id::text, 'none'),
      'reason', v_reason
    )
  )
  RETURNING id INTO v_audit_id;

  RETURN QUERY SELECT true, v_row.status, v_audit_id;
END;
$$;

-- Privilegios estrictos por principio de menor privilegio
REVOKE ALL ON FUNCTION private.prevent_mfa_operation_immutable_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.get_active_mfa_operation(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.begin_mfa_enroll_operation(uuid, uuid, text, uuid[], uuid[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.claim_mfa_operation_step(uuid, uuid, uuid, text, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.finalize_mfa_operation_step(uuid, uuid, uuid, uuid, text, uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.quarantine_mfa_operation(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.resolve_blocked_mfa_operation(uuid, uuid, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.prevent_mfa_operation_immutable_mutation() FROM anon;
    REVOKE ALL ON FUNCTION private.get_active_mfa_operation(uuid) FROM anon;
    REVOKE ALL ON FUNCTION private.begin_mfa_enroll_operation(uuid, uuid, text, uuid[], uuid[], integer) FROM anon;
    REVOKE ALL ON FUNCTION private.claim_mfa_operation_step(uuid, uuid, uuid, text, uuid, integer) FROM anon;
    REVOKE ALL ON FUNCTION private.finalize_mfa_operation_step(uuid, uuid, uuid, uuid, text, uuid, text, integer) FROM anon;
    REVOKE ALL ON FUNCTION private.quarantine_mfa_operation(uuid, uuid, text) FROM anon;
    REVOKE ALL ON FUNCTION private.resolve_blocked_mfa_operation(uuid, uuid, text) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.prevent_mfa_operation_immutable_mutation() FROM authenticated;
    REVOKE ALL ON FUNCTION private.get_active_mfa_operation(uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION private.begin_mfa_enroll_operation(uuid, uuid, text, uuid[], uuid[], integer) FROM authenticated;
    REVOKE ALL ON FUNCTION private.claim_mfa_operation_step(uuid, uuid, uuid, text, uuid, integer) FROM authenticated;
    REVOKE ALL ON FUNCTION private.finalize_mfa_operation_step(uuid, uuid, uuid, uuid, text, uuid, text, integer) FROM authenticated;
    REVOKE ALL ON FUNCTION private.quarantine_mfa_operation(uuid, uuid, text) FROM authenticated;
    REVOKE ALL ON FUNCTION private.resolve_blocked_mfa_operation(uuid, uuid, text) FROM authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON FUNCTION private.prevent_mfa_operation_immutable_mutation() FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.get_active_mfa_operation(uuid) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.begin_mfa_enroll_operation(uuid, uuid, text, uuid[], uuid[], integer) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.claim_mfa_operation_step(uuid, uuid, uuid, text, uuid, integer) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.finalize_mfa_operation_step(uuid, uuid, uuid, uuid, text, uuid, text, integer) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.quarantine_mfa_operation(uuid, uuid, text) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.resolve_blocked_mfa_operation(uuid, uuid, text) FROM turnosbahia_portal;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    REVOKE ALL ON FUNCTION private.prevent_mfa_operation_immutable_mutation() FROM turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.get_active_mfa_operation(uuid) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.begin_mfa_enroll_operation(uuid, uuid, text, uuid[], uuid[], integer) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.claim_mfa_operation_step(uuid, uuid, uuid, text, uuid, integer) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.finalize_mfa_operation_step(uuid, uuid, uuid, uuid, text, uuid, text, integer) TO turnosbahia_app;
    -- Explícitamente revocadas de runtime: solo turnosbahia_migrator puede poner en cuarentena y resolver bloqueos
    REVOKE ALL ON FUNCTION private.quarantine_mfa_operation(uuid, uuid, text) FROM turnosbahia_app;
    REVOKE ALL ON FUNCTION private.resolve_blocked_mfa_operation(uuid, uuid, text) FROM turnosbahia_app;
  END IF;
END $$;
