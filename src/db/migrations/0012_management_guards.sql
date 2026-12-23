-- Serializar el alta y la desactivación de categoría también desde el procedimiento de 0006.
CREATE OR REPLACE FUNCTION private.lock_registration_category()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.category_id IS NOT DISTINCT FROM OLD.category_id THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.categories WHERE id = NEW.category_id AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Categoría no disponible' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.lock_registration_category() FROM PUBLIC;
-- Comparación optimista de la versión que vio el administrador y bloqueo por suscripción.
CREATE OR REPLACE FUNCTION private.change_plan(
  p_est bigint, p_from text, p_to text, p_version text, p_end timestamptz
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  sub public.establishment_subscriptions%ROWTYPE;
  dest bigint;
  closing timestamptz;
  result text;
BEGIN
  IF private.is_platform_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:' || p_est::text, 0));
  SELECT s.* INTO sub FROM public.establishment_subscriptions s
    JOIN public.plans p ON p.id = s.plan_id
    WHERE s.establishment_id = p_est AND s.status = 'active' AND p.code = p_from
      AND s.pending_plan_id IS NULL AND s.xmin::text = p_version FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Suscripción desactualizada' USING ERRCODE = 'P0002';
  END IF;
  SELECT id INTO dest FROM public.plans WHERE code = p_to AND code IN ('free','pro','unlimited');
  IF dest IS NULL OR dest = sub.plan_id OR (p_end IS NOT NULL AND
     (NOT isfinite(p_end) OR p_end <= clock_timestamp())) THEN
    RAISE EXCEPTION 'Plan o cierre inválido' USING ERRCODE = '22023';
  END IF;
  IF p_from = 'unlimited' OR (p_from = 'pro' AND p_to = 'free') THEN
    -- Un cierre vencido no prueba el fin del ciclo actual. Exigir la nueva fecha.
    IF sub.current_period_end > clock_timestamp() AND p_end IS NOT NULL THEN
      RAISE EXCEPTION 'El período ya tiene cierre' USING ERRCODE = '22023';
    END IF;
    closing := coalesce(p_end, sub.current_period_end);
    IF closing IS NULL OR closing <= clock_timestamp() THEN
      RAISE EXCEPTION 'Falta el cierre del período' USING ERRCODE = '22023';
    END IF;
    UPDATE public.establishment_subscriptions SET current_period_end = closing,
      pending_plan_id = dest, pending_request_id = gen_random_uuid(),
      pending_requested_by = private.current_actor_uid()
      WHERE id = sub.id;
    result := 'scheduled';
  ELSE
    UPDATE public.establishment_subscriptions SET plan_id = dest,
      current_period_start = clock_timestamp(), current_period_end = p_end,
      assigned_by = private.current_actor_uid() WHERE id = sub.id;
    result := 'assigned';
  END IF;
  PERFORM private.record_audit_log('admin.plan.' || result, 'establishment', p_est::text,
    jsonb_build_object('from', p_from, 'to', p_to, 'periodEnd', coalesce(closing, p_end)), p_est);
  RETURN result;
END $$;

-- 2.5 aún no emite créditos. El despliegue de la tabla futura bloquea el cambio
-- hasta incorporar la comprobación transaccional de obligaciones en la fase de señas.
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
  IF to_regclass('public.deposit_credits') IS NOT NULL THEN
    RAISE EXCEPTION 'Falta verificar los créditos' USING ERRCODE = '55000';
  END IF;
  FOR sub IN
    SELECT s.*, p.code AS dest, old.code AS origin FROM public.establishment_subscriptions s
    JOIN public.plans p ON p.id = s.pending_plan_id
    JOIN public.plans old ON old.id = s.plan_id
    WHERE s.pending_plan_id IS NOT NULL AND s.status = 'active' AND s.current_period_end <= now()
      AND (p_est IS NULL OR (s.establishment_id = p_est AND s.pending_request_id = p_request))
      AND p.code IN ('free','pro') AND p.max_professionals_included = 1
      AND NOT p.deposits_enabled AND (old.code = 'unlimited' OR (old.code = 'pro' AND p.code = 'free'))
      AND (SELECT count(*) = 1 OR bool_or(a.id = s.pending_professional_id)
           FROM public.professionals a WHERE a.establishment_id = s.establishment_id AND a.is_active)
    ORDER BY s.current_period_end, s.id LIMIT 20 FOR UPDATE OF s SKIP LOCKED
  LOOP
    -- No esperar con la suscripción tomada si ya se está modificando la agenda.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('tb:est:' || sub.establishment_id::text, 0)) THEN
      CONTINUE;
    END IF;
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
  RETURN applied;
END $$;

-- CREATE OR REPLACE conserva las ACL de 0011. Revalidar sin exigir roles opcionales.
DO $$
DECLARE
  r text;
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['private.change_plan(bigint,text,text,text,timestamptz)',
    'private.choose_retained_agenda(bigint,uuid,bigint)', 'private.apply_due_plan_reductions(bigint,uuid)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_portal')
    LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_app', f);
  END LOOP;
END $$;
