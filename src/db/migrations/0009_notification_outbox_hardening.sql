-- ============================================================================
-- Fase 2.4 (Endurecimiento autoauditoría) — `private.enqueue_notification` y
-- `private.complete_notification_delivery`
--
-- 1. Exige actor autenticado/autorizado (miembro, portal verificado, admin AAL2
--    o worker) para `booking_cancelled`, `booking_rescheduled` y
--    `deposit_credit_issued`, y exige `establishment_id NOT NULL` para todo
--    evento `booking_*`.
-- 2. En `complete_notification_delivery`, purga siempre `encrypted_envelope = NULL`
--    para `client_dni_otp` cuando expira antes de reintentar o cae en `dead_letter`,
--    impidiendo retención de códigos OTP vencidos o fallidos en reposo.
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
BEGIN
  v_clean_key := btrim(COALESCE(p_idempotency_key, ''));
  v_clean_masked := btrim(COALESCE(p_recipient_masked, ''));
  v_scheduled_for := COALESCE(p_scheduled_for, now());
  v_has_portal_identity :=
    COALESCE(NULLIF(current_setting('app.portal_identity_id', true), ''), '') <> '';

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

    -- OTP jamás debe retener código ni pasar a reenvío tras vencer; cancelar y purgar sobre
    IF v_row.expires_at IS NOT NULL
       AND v_next_try >= v_row.expires_at
       AND (
         v_row.type = 'client_dni_otp'
         OR NOT COALESCE(p_requires_manual_review, false)
       ) THEN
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

    UPDATE public.notification_outbox
    SET status = 'dead_letter',
        claim_token = NULL,
        lease_until = NULL,
        encrypted_envelope = CASE
          WHEN v_row.type = 'client_dni_otp' THEN NULL
          ELSE encrypted_envelope
        END,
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

  UPDATE public.notification_outbox
  SET status = 'dead_letter',
      claim_token = NULL,
      lease_until = NULL,
      encrypted_envelope = CASE
        WHEN v_row.type = 'client_dni_otp' THEN NULL
        ELSE encrypted_envelope
      END,
      last_error_code = COALESCE(v_clean_err_code, 'PERMANENT_DELIVERY_ERROR'),
      last_error = v_clean_err_summary,
      requires_manual_review = COALESCE(p_requires_manual_review, false),
      updated_at = now()
  WHERE id = p_id;

  RETURN QUERY SELECT true, 'dead_letter'::text;
END;
$$;
