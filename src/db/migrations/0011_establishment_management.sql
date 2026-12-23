-- Una única reducción pendiente por suscripción. La agenda es siempre del mismo local.
ALTER TABLE public.establishment_subscriptions
  ADD COLUMN IF NOT EXISTS pending_plan_id bigint REFERENCES public.plans(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS pending_request_id uuid,
  ADD COLUMN IF NOT EXISTS pending_requested_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS pending_professional_id bigint;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'subscription_pending_consistency'
                 AND conrelid = 'public.establishment_subscriptions'::regclass) THEN
    ALTER TABLE public.establishment_subscriptions
      ADD CONSTRAINT subscription_pending_consistency CHECK (
        (pending_plan_id IS NULL AND pending_request_id IS NULL
          AND pending_requested_by IS NULL AND pending_professional_id IS NULL)
        OR (pending_plan_id IS NOT NULL AND pending_plan_id <> plan_id
          AND pending_request_id IS NOT NULL AND pending_requested_by IS NOT NULL
          AND current_period_end IS NOT NULL)
      ),
      ADD CONSTRAINT subscription_pending_agenda_fk
        FOREIGN KEY (establishment_id, pending_professional_id)
        REFERENCES public.professionals(establishment_id, id) ON DELETE RESTRICT;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS subscriptions_due_idx
  ON public.establishment_subscriptions (current_period_end, id) WHERE pending_plan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS subscriptions_pending_plan_idx
  ON public.establishment_subscriptions (pending_plan_id) WHERE pending_plan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS subscriptions_pending_admin_idx
  ON public.establishment_subscriptions (pending_requested_by) WHERE pending_requested_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS subscriptions_pending_agenda_idx
  ON public.establishment_subscriptions (establishment_id, pending_professional_id)
  WHERE pending_professional_id IS NOT NULL;

-- Serializar el alta y la desactivación de categoría también desde el procedimiento de 0006.
CREATE OR REPLACE FUNCTION private.lock_registration_category()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.categories WHERE id = NEW.category_id AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Categoría no disponible' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.lock_registration_category() FROM PUBLIC;
CREATE OR REPLACE TRIGGER establishments_lock_category
  BEFORE INSERT OR UPDATE OF category_id ON public.establishments
  FOR EACH ROW EXECUTE FUNCTION private.lock_registration_category();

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
    -- Solo se informa una fecha si el contrato no tenía cierre registrado.
    IF sub.current_period_end IS NOT NULL AND p_end IS NOT NULL THEN
      RAISE EXCEPTION 'El período ya tiene cierre' USING ERRCODE = '22023';
    END IF;
    closing := coalesce(sub.current_period_end, p_end);
    IF closing IS NULL THEN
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

CREATE OR REPLACE FUNCTION private.choose_retained_agenda(p_est bigint, p_request uuid, p_prof bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.establishment_members WHERE establishment_id = p_est AND is_active
    AND user_id = private.current_actor_uid() AND role = 'owner' FOR SHARE;
  IF NOT FOUND OR private.is_establishment_owner(p_est) IS NOT TRUE THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.establishment_subscriptions WHERE establishment_id = p_est
    AND status = 'active' AND pending_request_id = p_request FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Solicitud desactualizada' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.professionals WHERE establishment_id = p_est AND id = p_prof
    AND is_active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agenda no disponible' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.establishment_subscriptions SET pending_professional_id = p_prof
    WHERE establishment_id = p_est;
  PERFORM private.record_audit_log('establishment.plan.agenda_selected', 'professional',
    p_prof::text, jsonb_build_object('requestId', p_request), p_est);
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
    OR (p_est IS NULL AND private.current_actor_uid() IS NOT NULL) THEN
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

REVOKE ALL ON FUNCTION private.change_plan(bigint,text,text,text,timestamptz),
  private.choose_retained_agenda(bigint,uuid,bigint), private.apply_due_plan_reductions(bigint,uuid)
  FROM PUBLIC, anon, authenticated, turnosbahia_portal;
GRANT EXECUTE ON FUNCTION private.change_plan(bigint,text,text,text,timestamptz),
  private.choose_retained_agenda(bigint,uuid,bigint), private.apply_due_plan_reductions(bigint,uuid)
  TO turnosbahia_app;
