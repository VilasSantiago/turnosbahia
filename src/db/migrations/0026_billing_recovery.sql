-- Recuperar el consentimiento original. La revisión publicada puede haber cambiado.
CREATE FUNCTION private.billing_resume(p_shop bigint,p_ref uuid)
RETURNS TABLE(plan text,ars integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT a.plan,a.ars
  FROM private.billing_agreements a
  JOIN public.establishments e ON e.id=a.shop
  JOIN public.establishment_subscriptions s ON s.establishment_id=e.id
  JOIN public.plans p ON p.id=s.plan_id
  WHERE a.ref=p_ref AND a.shop=p_shop AND a.owner_id=private.current_actor_uid()
    AND private.is_establishment_owner(p_shop) AND EXISTS(SELECT FROM private.billing_sandbox)
    AND a.state='creating' AND e.moderation_status='approved'
    AND s.status='active' AND p.code='free' AND s.pending_plan_id IS NULL
$$;

CREATE OR REPLACE FUNCTION private.billing_link(p_ref uuid,p_provider text,p_cancel boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE local_id bigint;
BEGIN
  PERFORM private.mp_worker();
  SELECT shop INTO STRICT local_id FROM private.billing_agreements WHERE ref=p_ref;
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:'||local_id,0));
  IF NOT EXISTS(SELECT FROM private.billing_sandbox) THEN RAISE EXCEPTION 'Deshabilitado'; END IF;
  -- Dos reintentos de la misma operación comparten el resultado, sin duplicar auditoría.
  IF EXISTS(SELECT FROM private.billing_agreements WHERE ref=p_ref AND provider_id=p_provider
      AND ((p_cancel AND state='cancelled') OR (NOT p_cancel AND state IN ('pending','active'))))
    THEN RETURN; END IF;
  IF p_cancel THEN
    UPDATE private.billing_agreements SET state='cancelled',cancelled_at=clock_timestamp()
      WHERE ref=p_ref AND provider_id=p_provider AND state IN ('pending','active','review');
  ELSE
    UPDATE private.billing_agreements SET state='pending',provider_id=p_provider
      WHERE ref=p_ref AND state='creating';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contrato desactualizado' USING ERRCODE='P0002'; END IF;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',local_id,CASE WHEN p_cancel THEN 'billing.cancelled' ELSE 'billing.pending' END,
      'establishment',local_id::text,'{}');
END $$;

CREATE FUNCTION private.billing_reconcile(p_ref uuid,p_provider text,p_invoice text,p_payment text,
  p_ars integer,p_debit timestamptz,p_review boolean,p_approved timestamptz,p_cancelled timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a private.billing_agreements%ROWTYPE;
  sub public.establishment_subscriptions%ROWTYPE;
  local_id bigint;
  dest bigint;
  free_id bigint;
  closing timestamptz;
  result text;
BEGIN
  PERFORM private.mp_worker();
  IF NOT EXISTS(SELECT FROM private.billing_sandbox) OR p_review IS NULL OR p_debit IS NULL OR NOT isfinite(p_debit)
    THEN RAISE EXCEPTION 'Operación inválida' USING ERRCODE='42501'; END IF;
  SELECT shop INTO STRICT local_id FROM private.billing_agreements WHERE ref=p_ref;
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:'||local_id,0));
  SELECT * INTO STRICT a FROM private.billing_agreements WHERE ref=p_ref AND provider_id=p_provider AND ars=p_ars FOR UPDATE;
  -- Puede llegar el webhook entre el PUT del emulador y la confirmación local.
  IF p_cancelled IS NOT NULL AND a.state<>'cancelled' THEN
    PERFORM private.billing_link(p_ref,p_provider,true);
    SELECT * INTO STRICT a FROM private.billing_agreements WHERE ref=p_ref;
  END IF;
  IF NOT p_review AND EXISTS(SELECT FROM private.billing_invoices WHERE invoice=p_invoice
    AND payment=p_payment AND ref=p_ref AND debit=p_debit) THEN RETURN 'duplicate'; END IF;
  IF EXISTS(SELECT FROM public.audit_logs WHERE establishment_id=a.shop AND action='billing.review'
    AND actor_role='system' AND metadata_json->>'reference'=a.ref::text
    AND metadata_json->>'invoice'=p_invoice AND metadata_json->>'payment'=p_payment)
    THEN RETURN 'review'; END IF;
  IF NOT p_review AND EXISTS(SELECT FROM private.billing_invoices WHERE ref=p_ref AND debit>p_debit) THEN
    IF a.state<>'cancelled' THEN RETURN 'stale'; END IF;
    p_review:=true;
  END IF;
  SELECT * INTO STRICT sub FROM public.establishment_subscriptions WHERE establishment_id=a.shop FOR UPDATE;
  SELECT id INTO STRICT dest FROM public.plans WHERE code=a.plan;
  SELECT id INTO STRICT free_id FROM public.plans WHERE code='free';
  closing:=((p_debit AT TIME ZONE 'America/Argentina/Buenos_Aires') + interval '1 month')
    AT TIME ZONE 'America/Argentina/Buenos_Aires';
  PERFORM 1 FROM public.establishments e JOIN public.establishment_members m ON m.establishment_id=e.id
    WHERE e.id=a.shop AND e.moderation_status='approved' AND m.user_id=a.owner_id AND m.is_active
    AND m.role='owner' FOR SHARE OF e,m;
  IF NOT FOUND OR p_review OR a.state NOT IN ('active','pending','cancelled')
    OR p_approved IS NULL OR NOT isfinite(p_approved) OR p_approved<a.accepted_at-interval '1 second'
    OR p_approved>clock_timestamp()+interval '5 minutes'
    OR (a.state='cancelled' AND (
      p_approved>=least(a.cancelled_at,p_cancelled) OR p_debit>=least(a.cancelled_at,p_cancelled)
      OR EXISTS(SELECT FROM private.billing_agreements other WHERE other.shop=a.shop
          AND other.ref<>a.ref AND (other.state<>'cancelled' OR other.accepted_at>=a.accepted_at))))
    OR sub.status<>'active'
    OR NOT ((sub.plan_id=free_id AND sub.pending_plan_id IS NULL)
      OR (sub.plan_id=dest AND sub.pending_request_id IS NOT DISTINCT FROM a.ref))
    OR p_debit<a.accepted_at-interval '1 second' OR p_debit>clock_timestamp()+interval '5 minutes'
    OR closing<=clock_timestamp() OR (a.paid_until IS NOT NULL AND p_debit<a.paid_until-interval '3 days') THEN
    UPDATE private.billing_agreements SET state='review' WHERE ref=a.ref AND state<>'cancelled';
    result:='review';
  ELSE
    INSERT INTO private.billing_invoices(invoice,payment,ref,debit) VALUES(p_invoice,p_payment,a.ref,p_debit);
    UPDATE private.billing_agreements
      SET state=CASE WHEN a.state='cancelled' THEN 'cancelled' ELSE 'active' END,paid_until=closing
      WHERE ref=a.ref;
    -- Si no llega otra cuota aprobada, el worker de P2 puede reducir al cierre.
    UPDATE public.establishment_subscriptions SET plan_id=dest,current_period_start=p_debit,current_period_end=closing,
      pending_plan_id=free_id,pending_request_id=a.ref,pending_requested_by=a.owner_id,assigned_by=NULL
      WHERE id=sub.id;
    result:='paid';
  END IF;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',a.shop,'billing.'||result,'establishment',a.shop::text,
      jsonb_build_object('plan',a.plan,'ars',a.ars,'debit',p_debit) ||
      CASE WHEN result='review' THEN jsonb_build_object('reference',a.ref,'invoice',p_invoice,
        'payment',p_payment,'approved_at',p_approved,'cancelled_at',least(a.cancelled_at,p_cancelled))
      ELSE '{}'::jsonb END);
  RETURN result;
END $$;

-- Retirar al rol web la liquidación anterior sin fechas verificadas.
DO $$
DECLARE f regprocedure; r name;
BEGIN
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='private'::regnamespace
    AND proname IN ('billing_resume','billing_reconcile','billing_settle')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,turnosbahia_app,turnosbahia_portal',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
    IF f <> 'private.billing_settle(uuid,text,text,text,integer,timestamptz,boolean)'::regprocedure THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_app',f);
    END IF;
  END LOOP;
END $$;
