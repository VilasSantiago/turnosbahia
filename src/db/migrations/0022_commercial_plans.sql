-- Importes mensuales de referencia de la suscripción. Las señas del local siguen en ARS.
ALTER TABLE public.plans ADD COLUMN IF NOT EXISTS monthly_price_usd integer;
ALTER TABLE public.plans DROP CONSTRAINT IF EXISTS plans_limits_check;
ALTER TABLE public.plans ADD CONSTRAINT plans_limits_check CHECK (
  (monthly_booking_limit IS NULL OR monthly_booking_limit > 0)
  AND max_professionals_included > 0 AND directory_priority >= 0
  AND ((code = 'unlimited') = (monthly_booking_limit IS NULL))
  AND (NOT extra_professional_allowed OR code = 'unlimited')
  AND (NOT deposits_enabled OR code IN ('pro','unlimited'))
  AND (CASE WHEN code = 'free' THEN monthly_price_usd = 0 ELSE monthly_price_usd > 0 END)
);

UPDATE public.plans SET
  monthly_price_usd = CASE code WHEN 'free' THEN 0 WHEN 'pro' THEN 10 WHEN 'unlimited' THEN 35 END,
  monthly_booking_limit = CASE WHEN code = 'pro' THEN 300 ELSE monthly_booking_limit END,
  deposits_enabled = (code IN ('pro','unlimited')),
  updated_at = now()
WHERE monthly_price_usd IS NULL;
ALTER TABLE public.plans ALTER COLUMN monthly_price_usd SET NOT NULL;

CREATE OR REPLACE FUNCTION private.validate_service_configuration()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_service public.services%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'services' THEN
    IF NEW.deposit_enabled AND NOT EXISTS (
      SELECT FROM public.establishments e JOIN public.establishment_subscriptions sub ON sub.establishment_id=e.id
      JOIN public.plans p ON p.id=sub.plan_id
      WHERE e.id=NEW.establishment_id AND e.moderation_status='approved'
        AND sub.status='active' AND p.deposits_enabled
    ) THEN
      RAISE EXCEPTION 'Seña no habilitada' USING ERRCODE='42501';
    END IF;
    IF EXISTS (SELECT FROM public.professional_services ps WHERE ps.establishment_id=NEW.establishment_id
      AND ps.service_id=NEW.id AND ps.is_active AND
      (ps.duration_override_minutes + NEW.buffer_after_minutes > 1440 OR
        (NEW.deposit_enabled AND (ps.price_override=0 OR
          (NEW.deposit_type='percentage' AND round(ps.price_override * NEW.deposit_value / 100,2)=0) OR
          (NEW.deposit_type='fixed' AND NEW.deposit_value > ps.price_override))))) THEN
      RAISE EXCEPTION 'Revisar valores por profesional' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.is_active THEN
    SELECT * INTO v_service FROM public.services s WHERE s.establishment_id=NEW.establishment_id AND s.id=NEW.service_id;
    IF FOUND AND (NEW.duration_override_minutes + v_service.buffer_after_minutes > 1440
      OR (v_service.deposit_enabled AND (NEW.price_override=0 OR
          (v_service.deposit_type='percentage' AND round(NEW.price_override * v_service.deposit_value / 100,2)=0) OR
          (v_service.deposit_type='fixed' AND v_service.deposit_value > NEW.price_override)))) THEN
      RAISE EXCEPTION 'Revisar valores por profesional' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.validate_service_configuration() FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.apply_due_plan_reductions(p_est bigint DEFAULT NULL, p_request uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  sub record;
  active_ids bigint[];
  applied integer := 0;
BEGIN
  -- Una ejecución manual requiere Admin AAL2. El lote interno no acepta actor web.
  IF (p_est IS NULL) <> (p_request IS NULL)
    OR (p_est IS NOT NULL AND private.is_platform_admin() IS NOT TRUE)
    OR (p_est IS NULL AND (
      current_setting('app.worker_scope', true) IS DISTINCT FROM 'plan_reductions_cron'
      OR coalesce(current_setting('request.jwt.claim.sub', true), '') <> ''
      OR coalesce(current_setting('app.actor_aal', true), '') <> ''
      OR coalesce(current_setting('app.portal_identity_id', true), '') <> ''
    )) THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  FOR sub IN
    SELECT s.*, p.code AS dest, p.deposits_enabled AS keep_deposits, old.code AS origin FROM public.establishment_subscriptions s
    JOIN public.plans p ON p.id = s.pending_plan_id
    JOIN public.plans old ON old.id = s.plan_id
    WHERE s.pending_plan_id IS NOT NULL AND s.status = 'active' AND s.current_period_end <= now()
      AND (p_est IS NULL OR (s.establishment_id = p_est AND s.pending_request_id = p_request))
      AND p.code IN ('free','pro') AND p.max_professionals_included = 1
      AND (old.code = 'unlimited' OR (old.code = 'pro' AND p.code = 'free'))
      AND (SELECT count(*) = 1 OR bool_or(a.id = s.pending_professional_id)
           FROM public.professionals a WHERE a.establishment_id = s.establishment_id AND a.is_active)
    AND NOT private.credit_pending(s.establishment_id)
    ORDER BY s.current_period_end, s.id LIMIT 20 FOR UPDATE OF s SKIP LOCKED
  LOOP
    -- No esperar con la suscripción tomada si ya se está modificando la agenda.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('tb:est:' || sub.establishment_id::text, 0)) THEN
      CONTINUE;
    END IF;
    IF private.credit_pending(sub.establishment_id) THEN CONTINUE; END IF;
    -- Mismo lock que enforce_professional_invariants. No esperar por un UPDATE
    -- de profesional que ya tenga la fila y esté esperando el lock del cupo.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('tb:prof_limit:' || sub.establishment_id::text, 0)) THEN
      CONTINUE;
    END IF;
    BEGIN
      SELECT array_agg(a.id) INTO active_ids FROM (
        SELECT id FROM public.professionals WHERE establishment_id = sub.establishment_id
          AND is_active ORDER BY id FOR UPDATE NOWAIT
      ) a;
    EXCEPTION WHEN lock_not_available THEN
      CONTINUE;
    END;
    IF active_ids IS NULL OR (cardinality(active_ids) > 1 AND
       (sub.pending_professional_id = ANY(active_ids)) IS NOT TRUE) THEN
      CONTINUE;
    END IF;
    IF cardinality(active_ids) > 1 THEN
      UPDATE public.professionals SET is_active = false WHERE establishment_id = sub.establishment_id
        AND is_active AND id <> sub.pending_professional_id;
    END IF;
    -- Mantener la configuración al pasar a Pro. P2 aún protege los compromisos pendientes.
    IF NOT sub.keep_deposits THEN
      UPDATE public.services SET deposit_enabled=false, deposit_type=NULL, deposit_value=NULL
        WHERE establishment_id=sub.establishment_id AND deposit_enabled;
    END IF;
    UPDATE public.establishment_subscriptions SET plan_id = sub.pending_plan_id, extra_professionals_count = 0,
      current_period_start = sub.current_period_end, current_period_end = NULL,
      assigned_by = sub.pending_requested_by, pending_plan_id = NULL, pending_request_id = NULL,
      pending_requested_by = NULL, pending_professional_id = NULL WHERE id = sub.id;
    INSERT INTO public.audit_logs(actor_role, establishment_id, action, target_type, target_id, metadata_json)
      VALUES ('system', sub.establishment_id, 'system.plan.reduced', 'establishment', sub.establishment_id::text,
        jsonb_build_object('requestId', sub.pending_request_id, 'from', sub.origin, 'to', sub.dest,
          'professionalId', CASE WHEN cardinality(active_ids) = 1 THEN active_ids[1] ELSE sub.pending_professional_id END));
    IF p_est IS NOT NULL THEN
      PERFORM private.record_audit_log('admin.plan.applied', 'establishment', p_est::text,
        jsonb_build_object('requestId', sub.pending_request_id), p_est);
    END IF;
    applied := applied + 1;
  END LOOP;
  PERFORM private.expire_credits(NULL);
  RETURN applied;
END $$;
