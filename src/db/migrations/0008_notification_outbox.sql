-- ============================================================================
-- Fase 2.4 — Transactional Outbox de Notificaciones (`public.notification_outbox`)
--
-- Garantías implementadas (docs/ARCHITECTURE.md §7, docs/DATABASE.md §§3.5–3.6,
-- H-05, M-06 y Criterio de Aceptación #11):
-- - `idempotency_key UNIQUE` con formato seguro para header `Idempotency-Key` de Resend.
-- - Payloads y destinatario protegidos en reposo mediante sobre AES-256-GCM
--   (`encrypted_envelope`) + `recipient_masked` para dead_letter saneado, con borrado
--   automático del sobre cifrado al pasar a `sent` o `cancelled`.
-- - Consumo concurrente con `FOR UPDATE SKIP LOCKED`, `claim_token` (fencing token)
--   y `lease_until`, sin transacciones SQL abiertas durante llamadas HTTP externas.
-- - Recuperación segura de trabajos abandonados respetando `expires_at` (jamás reenvía
--   OTP vencido ni recordatorio obsoleto) y ventana de idempotencia de 24 h de Resend
--   (si venció la ventana, escala a `dead_letter` con `requires_manual_review = true`).
-- - Prioridad explícita (OTP primero) y métricas de antigüedad de cola y cuota.
-- - `FORCE ROW LEVEL SECURITY` y cero acceso directo vía Data API ni tabla directa
--   desde `turnosbahia_app`; acceso exclusivo vía funciones `SECURITY DEFINER`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.notification_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idempotency_key text NOT NULL,
  establishment_id bigint NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  booking_id bigint NULL,
  expected_booking_version integer NULL,
  type text NOT NULL,
  channel text NOT NULL DEFAULT 'email',
  priority smallint NOT NULL DEFAULT 50,
  recipient_masked text NOT NULL,
  encrypted_envelope jsonb NULL,
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5,
  claim_token uuid NULL,
  lease_until timestamptz NULL,
  first_attempt_at timestamptz NULL,
  provider_name text NOT NULL DEFAULT 'resend',
  provider_message_id text NULL,
  last_error_code text NULL,
  last_error text NULL,
  requires_manual_review boolean NOT NULL DEFAULT false,
  sent_at timestamptz NULL,
  cancelled_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_idempotency_key_key'
      AND conrelid = 'public.notification_outbox'::regclass
  ) THEN
    ALTER TABLE public.notification_outbox
      ADD CONSTRAINT notification_outbox_idempotency_key_key UNIQUE (idempotency_key);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_idempotency_key_check'
      AND conrelid = 'public.notification_outbox'::regclass
  ) THEN
    ALTER TABLE public.notification_outbox
      ADD CONSTRAINT notification_outbox_idempotency_key_check
      CHECK (
        length(btrim(idempotency_key)) BETWEEN 8 AND 160
        AND idempotency_key ~ '^[A-Za-z0-9:._-]+$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_type_channel_check'
      AND conrelid = 'public.notification_outbox'::regclass
  ) THEN
    ALTER TABLE public.notification_outbox
      ADD CONSTRAINT notification_outbox_type_channel_check
      CHECK (
        type IN (
          'admin_establishment_pending',
          'establishment_moderation_result',
          'booking_confirmed',
          'booking_cancelled',
          'booking_rescheduled',
          'booking_reminder',
          'deposit_credit_issued',
          'client_dni_otp'
        )
        AND channel = 'email'
        AND priority BETWEEN 1 AND 100
        AND provider_name = 'resend'
        AND length(btrim(recipient_masked)) BETWEEN 3 AND 160
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_scope_check'
      AND conrelid = 'public.notification_outbox'::regclass
  ) THEN
    ALTER TABLE public.notification_outbox
      ADD CONSTRAINT notification_outbox_scope_check
      CHECK (
        (booking_id IS NULL OR establishment_id IS NOT NULL)
        AND (
          expected_booking_version IS NULL
          OR (booking_id IS NOT NULL AND expected_booking_version >= 1)
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_expiry_policy_check'
      AND conrelid = 'public.notification_outbox'::regclass
  ) THEN
    ALTER TABLE public.notification_outbox
      ADD CONSTRAINT notification_outbox_expiry_policy_check
      CHECK (
        (expires_at IS NULL OR expires_at > created_at)
        AND (
          type NOT IN ('client_dni_otp', 'booking_reminder')
          OR expires_at IS NOT NULL
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notification_outbox_state_consistency_check'
      AND conrelid = 'public.notification_outbox'::regclass
  ) THEN
    ALTER TABLE public.notification_outbox
      ADD CONSTRAINT notification_outbox_state_consistency_check
      CHECK (
        status IN ('pending', 'processing', 'sent', 'cancelled', 'dead_letter')
        AND attempts >= 0
        AND attempts <= 10
        AND max_attempts BETWEEN 1 AND 10
        AND ((status = 'processing') = (claim_token IS NOT NULL AND lease_until IS NOT NULL))
        AND (
          status <> 'sent'
          OR (
            sent_at IS NOT NULL
            AND provider_message_id IS NOT NULL
            AND encrypted_envelope IS NULL
            AND cancelled_at IS NULL
            AND requires_manual_review = false
          )
        )
        AND (
          status <> 'cancelled'
          OR (
            cancelled_at IS NOT NULL
            AND encrypted_envelope IS NULL
            AND sent_at IS NULL
          )
        )
        AND (
          status NOT IN ('pending', 'processing')
          OR encrypted_envelope IS NOT NULL
        )
        AND (
          encrypted_envelope IS NULL
          OR (
            jsonb_typeof(encrypted_envelope) = 'object'
            AND encrypted_envelope ? 'ciphertext'
            AND encrypted_envelope ? 'iv'
            AND encrypted_envelope ? 'authTag'
            AND encrypted_envelope ? 'keyVersion'
          )
        )
        AND (
          last_error_code IS NULL
          OR last_error_code ~ '^[A-Z0-9_]{2,80}$'
        )
        AND (
          last_error IS NULL
          OR length(last_error) <= 300
        )
        AND (
          provider_message_id IS NULL
          OR length(btrim(provider_message_id)) BETWEEN 2 AND 160
        )
      );
  END IF;
END $$;

-- Índices cubrientes (incluye índice de FK establishment_id + índices parciales de cola)
CREATE INDEX IF NOT EXISTS notification_outbox_establishment_id_idx
  ON public.notification_outbox (establishment_id);

CREATE INDEX IF NOT EXISTS notification_outbox_pending_due_idx
  ON public.notification_outbox (priority ASC, next_attempt_at ASC, scheduled_for ASC, id ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS notification_outbox_processing_lease_idx
  ON public.notification_outbox (lease_until ASC, id ASC)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS notification_outbox_booking_pending_idx
  ON public.notification_outbox (establishment_id, booking_id, type)
  WHERE status = 'pending' AND booking_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS notification_outbox_dead_letter_idx
  ON public.notification_outbox (updated_at DESC, id DESC)
  WHERE status = 'dead_letter';

CREATE INDEX IF NOT EXISTS notification_outbox_sent_at_idx
  ON public.notification_outbox (sent_at DESC)
  WHERE status = 'sent';

-- ============================================================================
-- 2. Trigger de inmutabilidad de identidad y estados terminales
-- ============================================================================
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

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.protect_notification_outbox_invariants() FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'turnosbahia_portal', 'turnosbahia_app']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.protect_notification_outbox_invariants() FROM %I',
        v_role
      );
    END IF;
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS notification_outbox_protect_invariants ON public.notification_outbox;
CREATE TRIGGER notification_outbox_protect_invariants
  BEFORE UPDATE ON public.notification_outbox
  FOR EACH ROW
  EXECUTE FUNCTION private.protect_notification_outbox_invariants();

-- ============================================================================
-- 3. Privilegios mínimos y FORCE ROW LEVEL SECURITY
--    Cero acceso directo a la tabla para PUBLIC, anon, authenticated,
--    turnosbahia_portal y turnosbahia_app (acceso exclusivo vía private.*).
-- ============================================================================
REVOKE ALL ON TABLE public.notification_outbox FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'turnosbahia_portal', 'turnosbahia_app']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.notification_outbox FROM %I', v_role);
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.notification_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_outbox FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_outbox_migrator_maintenance ON public.notification_outbox;
CREATE POLICY notification_outbox_migrator_maintenance ON public.notification_outbox
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- ============================================================================
-- 4. Helper interno de contexto de worker (no ejecutable por runtime)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.is_notification_worker_context()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(NULLIF(current_setting('app.worker_scope', true), ''), '') = 'notification_dispatcher'
    AND private.current_actor_uid() IS NULL
    AND COALESCE(NULLIF(current_setting('app.portal_identity_id', true), ''), '') = '';
$$;

REVOKE ALL ON FUNCTION private.is_notification_worker_context() FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'turnosbahia_portal', 'turnosbahia_app']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.is_notification_worker_context() FROM %I',
        v_role
      );
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 5. Encolado transaccional idempotente (`private.enqueue_notification`)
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
  v_actor_uid uuid;
  v_inserted_id bigint;
  v_existing_id bigint;
  v_existing_type text;
  v_existing_est_id bigint;
BEGIN
  v_clean_key := btrim(COALESCE(p_idempotency_key, ''));
  v_clean_masked := btrim(COALESCE(p_recipient_masked, ''));
  v_scheduled_for := COALESCE(p_scheduled_for, now());
  v_actor_uid := private.current_actor_uid();

  IF length(v_clean_key) < 8 OR length(v_clean_key) > 160 OR v_clean_key !~ '^[A-Za-z0-9:._-]+$' THEN
    RAISE EXCEPTION 'idempotency_key inválida para notification_outbox' USING ERRCODE = '22023';
  END IF;

  IF p_encrypted_envelope IS NULL OR jsonb_typeof(p_encrypted_envelope) <> 'object'
     OR NOT (p_encrypted_envelope ? 'ciphertext' AND p_encrypted_envelope ? 'iv'
             AND p_encrypted_envelope ? 'authTag' AND p_encrypted_envelope ? 'keyVersion') THEN
    RAISE EXCEPTION 'encrypted_envelope inválido para notification_outbox' USING ERRCODE = '22023';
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
  ELSIF p_type IN ('booking_cancelled', 'booking_rescheduled', 'deposit_credit_issued') THEN
    IF p_establishment_id IS NULL THEN
      RAISE EXCEPTION 'Notificación de reserva/crédito requiere establishment_id' USING ERRCODE = '22023';
    END IF;
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
       AND v_actor_uid IS NOT NULL
       AND NOT private.is_establishment_member(p_establishment_id)
       AND NOT private.is_platform_admin()
       AND COALESCE(NULLIF(current_setting('app.portal_identity_id', true), ''), '') = '' THEN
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

  -- Idempotencia segura: verificar que la clave existente corresponda al mismo tipo y establecimiento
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
-- 6. Reclamado recuperable de lote (`FOR UPDATE SKIP LOCKED` + fencing token)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.claim_notification_outbox_batch(
  p_limit integer DEFAULT 10,
  p_lease_seconds integer DEFAULT 60,
  p_only_id bigint DEFAULT NULL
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
BEGIN
  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
     AND NOT private.is_notification_worker_context() THEN
    RAISE EXCEPTION 'Se requiere contexto de worker de notificaciones para reclamar lotes'
      USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50);
  v_lease_seconds := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 10), 300);

  -- Paso 1A: Cancelar y purgar sobre cifrado de notificaciones vencidas antes del envío
  -- (jamás reenviar OTP vencido ni recordatorio obsoleto, Criterio #11).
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

  -- Paso 1B: Mover a dead_letter con revisión manual trabajos abandonados fuera de
  -- la ventana de idempotencia de 24 h de Resend (nunca reenviar ciegamente).
  WITH abandoned_past_window AS (
    SELECT n.id
    FROM public.notification_outbox AS n
    WHERE (p_only_id IS NULL OR n.id = p_only_id)
      AND n.status = 'processing'
      AND n.lease_until <= now()
      AND n.first_attempt_at IS NOT NULL
      AND n.first_attempt_at + interval '24 hours' <= now()
    ORDER BY n.id ASC
    LIMIT 50
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_outbox AS n
  SET status = 'dead_letter',
      requires_manual_review = true,
      claim_token = NULL,
      lease_until = NULL,
      last_error_code = 'ABANDONED_PAST_IDEMPOTENCY_WINDOW',
      last_error = 'Envío abandonado fuera de la ventana de idempotencia de 24 h; requiere revisión antes de reenviar.',
      updated_at = now()
  FROM abandoned_past_window AS a
  WHERE n.id = a.id;

  -- Paso 1C: Mover a dead_letter con revisión manual trabajos abandonados que ya agotaron intentos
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
      last_error_code = 'ABANDONED_MAX_ATTEMPTS_REACHED',
      last_error = 'Envío abandonado tras agotar reintentos; requiere revisión antes de reenviar.',
      updated_at = now()
  FROM abandoned_exhausted AS a
  WHERE n.id = a.id;

  -- Paso 2: Reclamar atómicamente lote elegible priorizando OTP (`priority ASC`)
  RETURN QUERY
  WITH claimed AS (
    SELECT n.id
    FROM public.notification_outbox AS n
    WHERE (p_only_id IS NULL OR n.id = p_only_id)
      AND (
        (n.status = 'pending' AND n.scheduled_for <= now() AND n.next_attempt_at <= now())
        OR (n.status = 'processing' AND n.lease_until <= now())
      )
      AND (n.expires_at IS NULL OR n.expires_at > now())
      AND (n.first_attempt_at IS NULL OR n.first_attempt_at + interval '24 hours' > now())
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
-- 7. Finalización protegida por fencing token (`claim_token`)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.complete_notification_delivery(
  p_id bigint,
  p_claim_token uuid,
  p_outcome text,
  p_provider_message_id text DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_error_summary text DEFAULT NULL,
  p_retry_after_seconds integer DEFAULT NULL,
  p_requires_manual_review boolean DEFAULT false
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
  v_row public.notification_outbox%ROWTYPE;
  v_clean_msg_id text;
  v_clean_err_code text;
  v_clean_err_summary text;
  v_delay_seconds integer;
  v_next_try timestamptz;
BEGIN
  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
     AND NOT private.is_notification_worker_context() THEN
    RAISE EXCEPTION 'Se requiere contexto de worker de notificaciones para finalizar entregas'
      USING ERRCODE = '42501';
  END IF;

  IF p_outcome NOT IN ('sent', 'retry', 'cancelled', 'dead_letter') THEN
    RAISE EXCEPTION 'Outcome inválido para complete_notification_delivery' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_row
  FROM public.notification_outbox AS n
  WHERE n.id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text;
    RETURN;
  END IF;

  -- Fencing estricto: un worker rezagado con claim_token obsoleto no modifica la fila
  IF v_row.status <> 'processing' OR v_row.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN QUERY SELECT false, v_row.status;
    RETURN;
  END IF;

  v_clean_msg_id := NULLIF(btrim(COALESCE(p_provider_message_id, '')), '');
  v_clean_err_code := NULLIF(btrim(COALESCE(p_error_code, '')), '');
  v_clean_err_summary := NULLIF(left(btrim(COALESCE(p_error_summary, '')), 300), '');

  IF p_outcome = 'sent' THEN
    IF v_clean_msg_id IS NULL THEN
      RAISE EXCEPTION 'provider_message_id obligatorio para outcome sent' USING ERRCODE = '22023';
    END IF;

    UPDATE public.notification_outbox
    SET status = 'sent',
        sent_at = now(),
        provider_message_id = v_clean_msg_id,
        claim_token = NULL,
        lease_until = NULL,
        encrypted_envelope = NULL,
        last_error_code = NULL,
        last_error = NULL,
        requires_manual_review = false,
        updated_at = now()
    WHERE id = p_id;

    RETURN QUERY SELECT true, 'sent'::text;
    RETURN;
  END IF;

  IF p_outcome = 'cancelled' THEN
    UPDATE public.notification_outbox
    SET status = 'cancelled',
        cancelled_at = now(),
        claim_token = NULL,
        lease_until = NULL,
        encrypted_envelope = NULL,
        last_error_code = COALESCE(v_clean_err_code, 'CANCELLED_BEFORE_SEND'),
        last_error = v_clean_err_summary,
        updated_at = now()
    WHERE id = p_id;

    RETURN QUERY SELECT true, 'cancelled'::text;
    RETURN;
  END IF;

  IF p_outcome = 'retry' THEN
    v_delay_seconds := LEAST(
      GREATEST(
        COALESCE(
          p_retry_after_seconds,
          (30 * power(2, GREATEST(v_row.attempts - 1, 0)))::integer
        ),
        5
      ),
      3600
    );
    v_next_try := now() + make_interval(secs => v_delay_seconds);

    -- Reintentar únicamente dentro de max_attempts, vigencia (expires_at) y ventana de idempotencia (24 h)
    IF v_row.attempts < v_row.max_attempts
       AND (v_row.expires_at IS NULL OR v_next_try < v_row.expires_at)
       AND (
         v_row.first_attempt_at IS NULL
         OR v_next_try < (v_row.first_attempt_at + interval '24 hours')
       ) THEN
      UPDATE public.notification_outbox
      SET status = 'pending',
          next_attempt_at = v_next_try,
          claim_token = NULL,
          lease_until = NULL,
          last_error_code = COALESCE(v_clean_err_code, 'RETRYABLE_DELIVERY_ERROR'),
          last_error = v_clean_err_summary,
          updated_at = now()
      WHERE id = p_id;

      RETURN QUERY SELECT true, 'pending'::text;
      RETURN;
    END IF;

    -- Si venció antes del siguiente reintento y el envío no fue incierto, cancelar y purgar sobre
    IF v_row.expires_at IS NOT NULL
       AND v_next_try >= v_row.expires_at
       AND NOT COALESCE(p_requires_manual_review, false) THEN
      UPDATE public.notification_outbox
      SET status = 'cancelled',
          cancelled_at = now(),
          claim_token = NULL,
          lease_until = NULL,
          encrypted_envelope = NULL,
          last_error_code = CASE
            WHEN v_row.type = 'client_dni_otp' THEN 'EXPIRED_OTP_BEFORE_RETRY'
            ELSE 'EXPIRED_BEFORE_RETRY'
          END,
          last_error = COALESCE(v_clean_err_summary, 'La notificación venció antes del próximo reintento.'),
          updated_at = now()
      WHERE id = p_id;

      RETURN QUERY SELECT true, 'cancelled'::text;
      RETURN;
    END IF;

    -- Agotó reintentos o superó ventana de 24 h: escalar a dead_letter (revisión manual si hubo incertidumbre)
    UPDATE public.notification_outbox
    SET status = 'dead_letter',
        claim_token = NULL,
        lease_until = NULL,
        last_error_code = COALESCE(v_clean_err_code, 'MAX_RETRIES_EXHAUSTED'),
        last_error = v_clean_err_summary,
        requires_manual_review = COALESCE(p_requires_manual_review, false)
          OR (
            v_row.first_attempt_at IS NOT NULL
            AND v_next_try >= (v_row.first_attempt_at + interval '24 hours')
          ),
        updated_at = now()
    WHERE id = p_id;

    RETURN QUERY SELECT true, 'dead_letter'::text;
    RETURN;
  END IF;

  -- Outcome explícito 'dead_letter'
  UPDATE public.notification_outbox
  SET status = 'dead_letter',
      claim_token = NULL,
      lease_until = NULL,
      last_error_code = COALESCE(v_clean_err_code, 'PERMANENT_DELIVERY_ERROR'),
      last_error = v_clean_err_summary,
      requires_manual_review = COALESCE(p_requires_manual_review, false),
      updated_at = now()
  WHERE id = p_id;

  RETURN QUERY SELECT true, 'dead_letter'::text;
END;
$$;

-- ============================================================================
-- 8. Cancelación transaccional de pendientes (reprogramación/cancelación)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.cancel_pending_notifications(
  p_establishment_id bigint,
  p_booking_id bigint,
  p_types text[],
  p_reason_code text DEFAULT 'CANCELLED_BY_WORKFLOW'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cancelled_count integer;
  v_clean_reason text;
BEGIN
  IF p_establishment_id IS NULL OR p_booking_id IS NULL OR p_types IS NULL OR array_length(p_types, 1) IS NULL THEN
    RAISE EXCEPTION 'Parámetros obligatorios inválidos para cancel_pending_notifications'
      USING ERRCODE = '22023';
  END IF;

  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
     AND NOT private.is_establishment_member(p_establishment_id)
     AND NOT private.is_platform_admin()
     AND NOT private.is_notification_worker_context()
     AND COALESCE(NULLIF(current_setting('app.portal_identity_id', true), ''), '') = '' THEN
    RAISE EXCEPTION 'Actor no autorizado para cancelar notificaciones pendientes'
      USING ERRCODE = '42501';
  END IF;

  v_clean_reason := COALESCE(NULLIF(btrim(p_reason_code), ''), 'CANCELLED_BY_WORKFLOW');

  WITH updated AS (
    UPDATE public.notification_outbox AS n
    SET status = 'cancelled',
        cancelled_at = now(),
        encrypted_envelope = NULL,
        last_error_code = v_clean_reason,
        last_error = 'Notificación cancelada antes del envío por cambio de estado.',
        updated_at = now()
    WHERE n.establishment_id = p_establishment_id
      AND n.booking_id = p_booking_id
      AND n.type = ANY(p_types)
      AND n.status = 'pending'
    RETURNING n.id
  )
  SELECT count(*)::integer INTO v_cancelled_count FROM updated;

  RETURN COALESCE(v_cancelled_count, 0);
END;
$$;

-- ============================================================================
-- 9. Lectura saneada de dead_letter (EXCLUSIVO platform_admin AAL2; sin PII ni sobres)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.list_dead_letter_notifications(
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  id bigint,
  idempotency_key text,
  establishment_id bigint,
  booking_id bigint,
  type text,
  channel text,
  priority smallint,
  recipient_masked text,
  status text,
  attempts smallint,
  max_attempts smallint,
  last_error_code text,
  last_error text,
  requires_manual_review boolean,
  scheduled_for timestamptz,
  expires_at timestamptz,
  first_attempt_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
BEGIN
  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
     AND NOT private.is_platform_admin() THEN
    RAISE EXCEPTION 'Solo platform_admin (AAL2) puede consultar dead_letter de notificaciones'
      USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);

  RETURN QUERY
  SELECT
    n.id,
    n.idempotency_key,
    n.establishment_id,
    n.booking_id,
    n.type,
    n.channel,
    n.priority,
    n.recipient_masked,
    n.status,
    n.attempts,
    n.max_attempts,
    n.last_error_code,
    n.last_error,
    n.requires_manual_review,
    n.scheduled_for,
    n.expires_at,
    n.first_attempt_at,
    n.created_at,
    n.updated_at
  FROM public.notification_outbox AS n
  WHERE n.status = 'dead_letter'
  ORDER BY n.updated_at DESC, n.id DESC
  LIMIT v_limit;
END;
$$;

-- ============================================================================
-- 10. Salud de cola, antigüedad y métricas de cuota (Admin AAL2 o worker)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.get_notification_queue_health()
RETURNS TABLE (
  pending_due_count integer,
  processing_count integer,
  abandoned_processing_count integer,
  dead_letter_count integer,
  manual_review_count integer,
  oldest_pending_age_seconds integer,
  sent_last_24h_count integer,
  sent_current_month_count integer,
  quota_rate_limited_last_hour_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
     AND NOT private.is_platform_admin()
     AND NOT private.is_notification_worker_context() THEN
    RAISE EXCEPTION 'Solo platform_admin (AAL2) o worker autorizado puede consultar salud de cola'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.status = 'pending'
        AND n.scheduled_for <= now()
        AND n.next_attempt_at <= now()
        AND (n.expires_at IS NULL OR n.expires_at > now())
    ) AS pending_due_count,
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.status = 'processing'
    ) AS processing_count,
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.status = 'processing'
        AND n.lease_until <= now()
    ) AS abandoned_processing_count,
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.status = 'dead_letter'
    ) AS dead_letter_count,
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.status = 'dead_letter'
        AND n.requires_manual_review = true
    ) AS manual_review_count,
    COALESCE(
      (
        SELECT GREATEST(0, floor(extract(epoch FROM (now() - min(n.scheduled_for)))))::integer
        FROM public.notification_outbox AS n
        WHERE n.status = 'pending'
          AND n.scheduled_for <= now()
          AND (n.expires_at IS NULL OR n.expires_at > now())
      ),
      0
    ) AS oldest_pending_age_seconds,
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.status = 'sent'
        AND n.sent_at >= now() - interval '24 hours'
    ) AS sent_last_24h_count,
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.status = 'sent'
        AND n.sent_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    ) AS sent_current_month_count,
    (
      SELECT count(*)::integer
      FROM public.notification_outbox AS n
      WHERE n.last_error_code IN ('PROVIDER_RATE_LIMITED', 'PROVIDER_QUOTA_EXCEEDED')
        AND n.updated_at >= now() - interval '1 hour'
    ) AS quota_rate_limited_last_hour_count;
END;
$$;

-- ============================================================================
-- 11. Permisos EXECUTE mínimos sobre funciones públicas de outbox
-- ============================================================================
REVOKE ALL ON FUNCTION private.enqueue_notification(
  text, text, text, jsonb, bigint, bigint, integer, smallint, timestamptz, timestamptz, smallint
) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.claim_notification_outbox_batch(integer, integer, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.complete_notification_delivery(
  bigint, uuid, text, text, text, text, integer, boolean
) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.cancel_pending_notifications(bigint, bigint, text[], text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.list_dead_letter_notifications(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.get_notification_queue_health() FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'turnosbahia_portal']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.enqueue_notification(text, text, text, jsonb, bigint, bigint, integer, smallint, timestamptz, timestamptz, smallint) FROM %I',
        v_role
      );
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.claim_notification_outbox_batch(integer, integer, bigint) FROM %I',
        v_role
      );
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.complete_notification_delivery(bigint, uuid, text, text, text, text, integer, boolean) FROM %I',
        v_role
      );
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.cancel_pending_notifications(bigint, bigint, text[], text) FROM %I',
        v_role
      );
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.list_dead_letter_notifications(integer) FROM %I',
        v_role
      );
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.get_notification_queue_health() FROM %I',
        v_role
      );
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.enqueue_notification(
      text, text, text, jsonb, bigint, bigint, integer, smallint, timestamptz, timestamptz, smallint
    ) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.claim_notification_outbox_batch(integer, integer, bigint)
      TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.complete_notification_delivery(
      bigint, uuid, text, text, text, text, integer, boolean
    ) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.cancel_pending_notifications(bigint, bigint, text[], text)
      TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.list_dead_letter_notifications(integer) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.get_notification_queue_health() TO turnosbahia_app;
  END IF;
END $$;
