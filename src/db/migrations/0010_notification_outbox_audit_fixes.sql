-- ============================================================================
-- Fase 2.4 (Remediación post-auditoría Codex) — `0010_notification_outbox_audit_fixes`
--
-- Resuelve en PostgreSQL sin reescribir historial ni reiniciar la base:
-- - 2.4-H01: escalar a `dead_letter` + revisión manual reintentos en `pending`
--   (`first_attempt_at IS NOT NULL`) fuera de la ventana de idempotencia de 24 h,
--   preservando cancelación por `expires_at` y envíos iniciales programados.
-- - 2.4-H02: añadir margen de seguridad de ventana de idempotencia en reclamo y
--   función condicional `private.renew_notification_lease(...)` para verificar
--   estado, token, caducidad y ventana de 24 h antes de iniciar HTTP.
-- - 2.4-H03: purgar `encrypted_envelope` en TODA transición terminal de OTP
--   (pasos 1B/1C, trigger, constraint CHECK y saneamiento de filas previas).
-- - 2.4-M01: validar tipos estrictos de `encrypted_envelope` al encolar.
-- - 2.4-M02: excluir explícitamente filas con `expected_booking_version IS NOT NULL`
--   del reclamo cuando el llamador no dispone de validador de versión de reserva.
-- ============================================================================

-- ============================================================================
-- 1. 2.4-H03 — Saneamiento de filas OTP previas en dead_letter + CHECK + trigger
-- ============================================================================
UPDATE public.notification_outbox
SET encrypted_envelope = NULL,
    updated_at = now()
WHERE type = 'client_dni_otp'
  AND status = 'dead_letter'
  AND encrypted_envelope IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_otp_terminal_scrub_check'
      AND conrelid = 'public.notification_outbox'::regclass
  ) THEN
    ALTER TABLE public.notification_outbox
      ADD CONSTRAINT notification_outbox_otp_terminal_scrub_check
      CHECK (
        type <> 'client_dni_otp'
        OR status NOT IN ('sent', 'cancelled', 'dead_letter')
        OR encrypted_envelope IS NULL
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.protect_notification_outbox_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.establishment_id IS DISTINCT FROM OLD.establishment_id
     OR NEW.booking_id IS DISTINCT FROM OLD.booking_id
     OR NEW.type IS DISTINCT FROM OLD.type
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'No se permite modificar campos inmutables de notification_outbox'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('sent', 'cancelled') THEN
    RAISE EXCEPTION 'No se permite modificar ni reactivar una notificación en estado terminal (%)'
      , OLD.status
      USING ERRCODE = '42501';
  END IF;

  -- 2.4-H03: garantía invariante de purga de sobre OTP en cualquier estado terminal
  IF NEW.type = 'client_dni_otp'
     AND NEW.status IN ('sent', 'cancelled', 'dead_letter') THEN
    NEW.encrypted_envelope := NULL;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.protect_notification_outbox_invariants() FROM PUBLIC;

-- ============================================================================
-- 2. 2.4-M01 — Validación estricta de tipos de `encrypted_envelope` al encolar
-- ============================================================================
CREATE OR REPLACE FUNCTION private.enqueue_notification(
  p_idempotency_key text,
  p_type text,
  p_recipient_masked text,
  p_encrypted_envelope jsonb,
  p_establishment_id bigint DEFAULT NULL,
  p_booking_id bigint DEFAULT NULL,
  p_expected_booking_version integer DEFAULT NULL,
  p_priority smallint DEFAULT 50,
  p_scheduled_for timestamptz DEFAULT now(),
  p_expires_at timestamptz DEFAULT NULL,
  p_max_attempts smallint DEFAULT 5
)
RETURNS TABLE (
  id bigint,
  enqueued boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_key text;
  v_clean_masked text;
  v_scheduled_for timestamptz;
  v_inserted_id bigint;
  v_existing_id bigint;
  v_existing_type text;
  v_existing_est_id bigint;
  v_has_portal_identity boolean;
  v_key_version numeric;
BEGIN
  v_clean_key := btrim(COALESCE(p_idempotency_key, ''));
  v_clean_masked := btrim(COALESCE(p_recipient_masked, ''));
  v_scheduled_for := COALESCE(p_scheduled_for, now());
  v_has_portal_identity :=
    COALESCE(NULLIF(current_setting('app.portal_identity_id', true), ''), '') <> '';

  IF length(v_clean_key) < 8 OR length(v_clean_key) > 160 OR v_clean_key !~ '^[A-Za-z0-9:._-]+$' THEN
    RAISE EXCEPTION 'idempotency_key inválida para notification_outbox' USING ERRCODE = '22023';
  END IF;

  -- 2.4-M01: validar claves Y tipos estrictos del sobre cifrado antes de persistir
  IF p_encrypted_envelope IS NULL
     OR jsonb_typeof(p_encrypted_envelope) <> 'object'
     OR jsonb_typeof(p_encrypted_envelope -> 'ciphertext') <> 'string'
     OR jsonb_typeof(p_encrypted_envelope -> 'iv') <> 'string'
     OR jsonb_typeof(p_encrypted_envelope -> 'authTag') <> 'string'
     OR jsonb_typeof(p_encrypted_envelope -> 'keyVersion') <> 'number'
     OR length(btrim(p_encrypted_envelope ->> 'ciphertext')) = 0
     OR length(btrim(p_encrypted_envelope ->> 'iv')) = 0
     OR length(btrim(p_encrypted_envelope ->> 'authTag')) = 0 THEN
    RAISE EXCEPTION 'encrypted_envelope inválido para notification_outbox' USING ERRCODE = '22023';
  END IF;

  v_key_version := (p_encrypted_envelope ->> 'keyVersion')::numeric;
  IF v_key_version < 1 OR v_key_version <> trunc(v_key_version) THEN
    RAISE EXCEPTION 'keyVersion inválido en encrypted_envelope' USING ERRCODE = '22023';
  END IF;

  IF p_type = 'admin_establishment_pending' THEN
    IF p_establishment_id IS NULL THEN
      RAISE EXCEPTION 'admin_establishment_pending requiere establishment_id' USING ERRCODE = '22023';
    END IF;
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
       AND NOT private.is_establishment_owner(p_establishment_id)
       AND NOT private.is_platform_admin() THEN
      RAISE EXCEPTION 'Actor no autorizado para encolar aviso de alta de establecimiento'
        USING ERRCODE = '42501';
    END IF;
  ELSIF p_type = 'establishment_moderation_result' THEN
    IF p_establishment_id IS NULL THEN
      RAISE EXCEPTION 'establishment_moderation_result requiere establishment_id' USING ERRCODE = '22023';
    END IF;
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
       AND NOT private.is_platform_admin() THEN
      RAISE EXCEPTION 'Solo platform_admin (AAL2) puede encolar resultado de moderación'
        USING ERRCODE = '42501';
    END IF;
  ELSIF p_type IN ('booking_confirmed', 'booking_reminder') THEN
    IF p_establishment_id IS NULL THEN
      RAISE EXCEPTION 'Notificación de reserva requiere establishment_id' USING ERRCODE = '22023';
    END IF;
  ELSIF p_type IN ('booking_cancelled', 'booking_rescheduled', 'deposit_credit_issued') THEN
    IF p_establishment_id IS NULL THEN
      RAISE EXCEPTION 'Notificación de reserva/crédito requiere establishment_id' USING ERRCODE = '22023';
    END IF;
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
       AND NOT private.is_establishment_member(p_establishment_id)
       AND NOT private.is_platform_admin()
       AND NOT private.is_notification_worker_context()
       AND NOT v_has_portal_identity THEN
      RAISE EXCEPTION 'Actor no autorizado para encolar esta notificación sobre el establecimiento indicado'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.notification_outbox (
    idempotency_key,
    establishment_id,
    booking_id,
    expected_booking_version,
    type,
    channel,
    priority,
    recipient_masked,
    encrypted_envelope,
    scheduled_for,
    next_attempt_at,
    expires_at,
    status,
    attempts,
    max_attempts
  )
  VALUES (
    v_clean_key,
    p_establishment_id,
    p_booking_id,
    p_expected_booking_version,
    p_type,
    'email',
    p_priority,
    v_clean_masked,
    p_encrypted_envelope,
    v_scheduled_for,
    v_scheduled_for,
    p_expires_at,
    'pending',
    0,
    p_max_attempts
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING public.notification_outbox.id INTO v_inserted_id;

  IF v_inserted_id IS NOT NULL THEN
    RETURN QUERY SELECT v_inserted_id, true;
    RETURN;
  END IF;

  SELECT n.id, n.type, n.establishment_id
  INTO v_existing_id, v_existing_type, v_existing_est_id
  FROM public.notification_outbox AS n
  WHERE n.idempotency_key = v_clean_key;

  IF v_existing_id IS NULL
     OR v_existing_type IS DISTINCT FROM p_type
     OR v_existing_est_id IS DISTINCT FROM p_establishment_id THEN
    RAISE EXCEPTION 'Colisión de idempotency_key con otro tipo o establecimiento'
      USING ERRCODE = '23505';
  END IF;

  RETURN QUERY SELECT v_existing_id, false;
END;
$$;

-- ============================================================================
-- 3. 2.4-H01 + 2.4-H02 + 2.4-H03 + 2.4-M02 — Reclamado recuperable endurecido
-- ============================================================================
DROP FUNCTION IF EXISTS private.claim_notification_outbox_batch(integer, integer, bigint);

CREATE OR REPLACE FUNCTION private.claim_notification_outbox_batch(
  p_limit integer DEFAULT 1,
  p_lease_seconds integer DEFAULT 60,
  p_only_id bigint DEFAULT NULL,
  p_include_booking_versioned boolean DEFAULT false,
  p_idempotency_margin_seconds integer DEFAULT 15
)
RETURNS TABLE (
  id bigint,
  idempotency_key text,
  establishment_id bigint,
  booking_id bigint,
  expected_booking_version integer,
  type text,
  channel text,
  priority smallint,
  recipient_masked text,
  encrypted_envelope jsonb,
  scheduled_for timestamptz,
  expires_at timestamptz,
  attempts smallint,
  max_attempts smallint,
  claim_token uuid,
  lease_until timestamptz,
  first_attempt_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
  v_lease_seconds integer;
  v_margin_seconds integer;
BEGIN
  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
     AND NOT private.is_notification_worker_context() THEN
    RAISE EXCEPTION 'Se requiere contexto de worker de notificaciones para reclamar lotes'
      USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 50);
  v_lease_seconds := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 10), 300);
  v_margin_seconds := LEAST(GREATEST(COALESCE(p_idempotency_margin_seconds, 15), 0), 300);

  -- Paso 1A: Cancelar y purgar sobre cifrado de notificaciones vencidas antes del envío
  WITH expired_rows AS (
    SELECT n.id
    FROM public.notification_outbox AS n
    WHERE (p_only_id IS NULL OR n.id = p_only_id)
      AND (
        n.status = 'pending'
        OR (n.status = 'processing' AND n.lease_until <= now())
      )
      AND n.expires_at IS NOT NULL
      AND n.expires_at <= now()
    ORDER BY n.id ASC
    LIMIT 50
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_outbox AS n
  SET status = 'cancelled',
      cancelled_at = now(),
      claim_token = NULL,
      lease_until = NULL,
      encrypted_envelope = NULL,
      last_error_code = CASE
        WHEN n.type = 'client_dni_otp' THEN 'EXPIRED_OTP_BEFORE_SEND'
        ELSE 'OBSOLETE_BEFORE_SEND'
      END,
      last_error = 'Notificación vencida antes del envío; descartada sin reenviar.',
      updated_at = now()
  FROM expired_rows AS e
  WHERE n.id = e.id;

  -- Paso 1B (2.4-H01 + 2.4-H02 + 2.4-H03): Escalar a dead_letter con revisión manual
  -- tanto trabajos abandonados (`processing` vencido) como reintentos en `pending`
  -- (`first_attempt_at IS NOT NULL`) fuera de la ventana de 24 h (con margen de seguridad).
  -- Los envíos iniciales programados (`first_attempt_at IS NULL`) quedan preservados.
  WITH past_idempotency_window AS (
    SELECT n.id
    FROM public.notification_outbox AS n
    WHERE (p_only_id IS NULL OR n.id = p_only_id)
      AND (
        (n.status = 'processing' AND n.lease_until <= now())
        OR (n.status = 'pending' AND n.first_attempt_at IS NOT NULL)
      )
      AND n.first_attempt_at IS NOT NULL
      AND n.first_attempt_at + interval '24 hours' <= now() + make_interval(secs => v_margin_seconds)
    ORDER BY n.id ASC
    LIMIT 50
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_outbox AS n
  SET status = 'dead_letter',
      requires_manual_review = true,
      claim_token = NULL,
      lease_until = NULL,
      encrypted_envelope = CASE
        WHEN n.type = 'client_dni_otp' THEN NULL
        ELSE n.encrypted_envelope
      END,
      last_error_code = CASE
        WHEN n.status = 'pending' THEN 'RETRY_PAST_IDEMPOTENCY_WINDOW'
        ELSE 'ABANDONED_PAST_IDEMPOTENCY_WINDOW'
      END,
      last_error = CASE
        WHEN n.status = 'pending' THEN
          'Reintento pendiente fuera de la ventana de idempotencia de 24 h; requiere revisión antes de reenviar.'
        ELSE
          'Envío abandonado fuera de la ventana de idempotencia de 24 h; requiere revisión antes de reenviar.'
      END,
      updated_at = now()
  FROM past_idempotency_window AS a
  WHERE n.id = a.id;

  -- Paso 1C (2.4-H03): Escalar a dead_letter trabajos abandonados que agotaron intentos,
  -- purgando siempre el sobre cifrado cuando se trata de client_dni_otp.
  WITH abandoned_exhausted AS (
    SELECT n.id
    FROM public.notification_outbox AS n
    WHERE (p_only_id IS NULL OR n.id = p_only_id)
      AND n.status = 'processing'
      AND n.lease_until <= now()
      AND n.attempts >= n.max_attempts
    ORDER BY n.id ASC
    LIMIT 50
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_outbox AS n
  SET status = 'dead_letter',
      requires_manual_review = true,
      claim_token = NULL,
      lease_until = NULL,
      encrypted_envelope = CASE
        WHEN n.type = 'client_dni_otp' THEN NULL
        ELSE n.encrypted_envelope
      END,
      last_error_code = 'ABANDONED_MAX_ATTEMPTS_REACHED',
      last_error = 'Envío abandonado tras agotar reintentos; requiere revisión antes de reenviar.',
      updated_at = now()
  FROM abandoned_exhausted AS a
  WHERE n.id = a.id;

  -- Paso 2 (2.4-M02 + 2.4-H02): Reclamar atómicamente priorizando OTP (`priority ASC`),
  -- excluyendo filas con `expected_booking_version` si no existe validador de reserva.
  RETURN QUERY
  WITH claimed AS (
    SELECT n.id
    FROM public.notification_outbox AS n
    WHERE (p_only_id IS NULL OR n.id = p_only_id)
      AND (p_include_booking_versioned OR n.expected_booking_version IS NULL)
      AND (
        (n.status = 'pending' AND n.scheduled_for <= now() AND n.next_attempt_at <= now())
        OR (n.status = 'processing' AND n.lease_until <= now())
      )
      AND (n.expires_at IS NULL OR n.expires_at > now())
      AND (
        n.first_attempt_at IS NULL
        OR n.first_attempt_at + interval '24 hours' > now() + make_interval(secs => v_margin_seconds)
      )
      AND n.attempts < n.max_attempts
    ORDER BY n.priority ASC, n.scheduled_for ASC, n.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_outbox AS n
  SET status = 'processing',
      claim_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => v_lease_seconds),
      attempts = n.attempts + 1,
      first_attempt_at = COALESCE(n.first_attempt_at, now()),
      updated_at = now()
  FROM claimed AS c
  WHERE n.id = c.id
  RETURNING
    n.id,
    n.idempotency_key,
    n.establishment_id,
    n.booking_id,
    n.expected_booking_version,
    n.type,
    n.channel,
    n.priority,
    n.recipient_masked,
    n.encrypted_envelope,
    n.scheduled_for,
    n.expires_at,
    n.attempts,
    n.max_attempts,
    n.claim_token,
    n.lease_until,
    n.first_attempt_at,
    n.created_at;
END;
$$;

-- ============================================================================
-- 4. 2.4-H02 — Renovación condicional de lease + verificación pre-HTTP
-- ============================================================================
CREATE OR REPLACE FUNCTION private.renew_notification_lease(
  p_id bigint,
  p_claim_token uuid,
  p_lease_seconds integer DEFAULT 60,
  p_idempotency_margin_seconds integer DEFAULT 15
)
RETURNS TABLE (
  renewed boolean,
  lease_until timestamptz,
  reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.notification_outbox%ROWTYPE;
  v_lease_seconds integer;
  v_margin_seconds integer;
  v_new_lease timestamptz;
BEGIN
  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
     AND NOT private.is_notification_worker_context() THEN
    RAISE EXCEPTION 'Se requiere contexto de worker de notificaciones para renovar lease'
      USING ERRCODE = '42501';
  END IF;

  v_lease_seconds := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 10), 300);
  v_margin_seconds := LEAST(GREATEST(COALESCE(p_idempotency_margin_seconds, 15), 0), 300);

  SELECT *
  INTO v_row
  FROM public.notification_outbox AS n
  WHERE n.id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::timestamptz, 'NOT_FOUND'::text;
    RETURN;
  END IF;

  IF v_row.status <> 'processing' OR v_row.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN QUERY SELECT false, NULL::timestamptz, 'OWNERSHIP_LOST'::text;
    RETURN;
  END IF;

  IF v_row.expires_at IS NOT NULL
     AND v_row.expires_at <= now() + make_interval(secs => v_margin_seconds) THEN
    RETURN QUERY SELECT false, NULL::timestamptz, 'EXPIRED'::text;
    RETURN;
  END IF;

  IF v_row.attempts > 1
     AND v_row.first_attempt_at IS NOT NULL
     AND v_row.first_attempt_at + interval '24 hours' <= now() + make_interval(secs => v_margin_seconds) THEN
    RETURN QUERY SELECT false, NULL::timestamptz, 'PAST_IDEMPOTENCY_WINDOW'::text;
    RETURN;
  END IF;

  v_new_lease := now() + make_interval(secs => v_lease_seconds);

  UPDATE public.notification_outbox
  SET lease_until = v_new_lease,
      updated_at = now()
  WHERE id = p_id;

  RETURN QUERY SELECT true, v_new_lease, 'OK'::text;
END;
$$;

-- ============================================================================
-- 5. Permisos EXECUTE mínimos sobre funciones nuevas/recreadas
-- ============================================================================
REVOKE ALL ON FUNCTION private.claim_notification_outbox_batch(
  integer, integer, bigint, boolean, integer
) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.renew_notification_lease(
  bigint, uuid, integer, integer
) FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'turnosbahia_portal']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.claim_notification_outbox_batch(integer, integer, bigint, boolean, integer) FROM %I',
        v_role
      );
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.renew_notification_lease(bigint, uuid, integer, integer) FROM %I',
        v_role
      );
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.claim_notification_outbox_batch(
      integer, integer, bigint, boolean, integer
    ) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.renew_notification_lease(
      bigint, uuid, integer, integer
    ) TO turnosbahia_app;
  END IF;
END $$;
