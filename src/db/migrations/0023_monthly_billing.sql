-- Facturación de la plataforma, separada de las señas y las cuentas de cada local.
-- Nadie puede iniciar contratos hasta que el migrador habilite el laboratorio local.
CREATE TABLE private.billing_sandbox (enabled boolean PRIMARY KEY CHECK (enabled));
CREATE TABLE private.billing_prices (
  plan text PRIMARY KEY CHECK(plan IN ('pro','unlimited')),
  revision uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  ars integer NOT NULL CHECK(ars BETWEEN 1 AND 99999999),
  published_by uuid NOT NULL REFERENCES public.profiles(id),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX billing_prices_admin ON private.billing_prices(published_by);
CREATE TABLE private.billing_agreements (
  ref uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop bigint NOT NULL REFERENCES public.establishments(id),
  owner_id uuid NOT NULL REFERENCES public.profiles(id),
  plan text NOT NULL REFERENCES private.billing_prices(plan),
  revision uuid NOT NULL,
  ars integer NOT NULL CHECK(ars > 0),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  provider_id text UNIQUE CHECK(provider_id ~ '^[a-zA-Z0-9_-]{1,128}$'),
  state text NOT NULL DEFAULT 'creating' CHECK(state IN ('creating','pending','active','review','cancelled')),
  paid_until timestamptz,
  cancelled_at timestamptz,
  CHECK((state='creating') = (provider_id IS NULL)),
  CHECK((state='cancelled') = (cancelled_at IS NOT NULL))
);
CREATE UNIQUE INDEX billing_one_agreement ON private.billing_agreements(shop) WHERE state <> 'cancelled';
CREATE INDEX billing_shop ON private.billing_agreements(shop,accepted_at);
CREATE INDEX billing_owner ON private.billing_agreements(owner_id);
CREATE INDEX billing_plan ON private.billing_agreements(plan);
CREATE TABLE private.billing_invoices (
  invoice text PRIMARY KEY CHECK(invoice ~ '^[1-9][0-9]{0,18}$'),
  payment text UNIQUE NOT NULL CHECK(payment ~ '^[1-9][0-9]{0,18}$'),
  ref uuid NOT NULL REFERENCES private.billing_agreements(ref),
  debit timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(ref,debit)
);
DO $$
DECLARE t text; r name;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing_sandbox','billing_prices','billing_agreements','billing_invoices'] LOOP
    EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY billing_maintenance ON private.%I FOR ALL TO turnosbahia_migrator USING(true) WITH CHECK(true)',t);
    EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,turnosbahia_app,turnosbahia_portal',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON private.%I FROM %I',t,r);
    END LOOP;
  END LOOP;
END $$;

CREATE FUNCTION private.billing_catalog() RETURNS TABLE(plan text,revision uuid,ars integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p.plan,p.revision,p.ars FROM private.billing_prices p
  WHERE EXISTS(SELECT FROM private.billing_sandbox) ORDER BY p.ars
$$;

CREATE FUNCTION private.billing_publish(p_plan text,p_ars integer,p_revision uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.is_platform_admin() IS NOT TRUE OR NOT EXISTS(SELECT FROM private.billing_sandbox) THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  IF p_revision IS NULL THEN
    INSERT INTO private.billing_prices(plan,ars,published_by) VALUES(p_plan,p_ars,private.current_actor_uid());
  ELSE
    UPDATE private.billing_prices SET revision=gen_random_uuid(),ars=p_ars,
      published_at=clock_timestamp(),published_by=private.current_actor_uid()
      WHERE plan=p_plan AND revision=p_revision;
    IF NOT FOUND THEN RAISE EXCEPTION 'Precio desactualizado' USING ERRCODE='P0002'; END IF;
  END IF;
  PERFORM private.record_audit_log('admin.billing.published','plan',p_plan,jsonb_build_object('ars',p_ars));
END $$;

CREATE FUNCTION private.billing_start(p_shop bigint,p_plan text,p_revision uuid,p_ars integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE request uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:'||p_shop,0));
  PERFORM 1 FROM public.establishment_members WHERE establishment_id=p_shop AND role='owner'
    AND user_id=private.current_actor_uid() AND is_active FOR SHARE;
  IF NOT FOUND OR private.is_establishment_owner(p_shop) IS NOT TRUE OR NOT EXISTS(SELECT FROM private.billing_sandbox)
    THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.establishments e JOIN public.establishment_subscriptions s ON s.establishment_id=e.id
    JOIN public.plans p ON p.id=s.plan_id WHERE e.id=p_shop AND e.moderation_status='approved'
    AND s.status='active' AND p.code='free' AND s.pending_plan_id IS NULL FOR UPDATE OF s FOR SHARE OF e;
  IF NOT FOUND THEN RAISE EXCEPTION 'Local no disponible' USING ERRCODE='P0002'; END IF;
  PERFORM 1 FROM private.billing_prices WHERE plan=p_plan AND revision=p_revision AND ars=p_ars FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Precio desactualizado' USING ERRCODE='P0002'; END IF;
  INSERT INTO private.billing_agreements(shop,owner_id,plan,revision,ars)
    VALUES(p_shop,private.current_actor_uid(),p_plan,p_revision,p_ars) RETURNING ref INTO request;
  PERFORM private.record_audit_log('billing.monthly.accepted','establishment',p_shop::text,
    jsonb_build_object('plan',p_plan,'ars',p_ars,'revision',p_revision,'frequency','monthly'),p_shop);
  RETURN request;
END $$;

CREATE FUNCTION private.billing_current(p_shop bigint)
RETURNS TABLE(ref uuid,provider_id text,plan text,state text,ars integer,paid_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT a.ref,a.provider_id,a.plan,a.state,a.ars,a.paid_until FROM private.billing_agreements a
  WHERE a.shop=p_shop AND private.is_establishment_owner(p_shop)
    AND EXISTS(SELECT FROM private.billing_sandbox)
    AND (a.state<>'cancelled' OR a.paid_until>now())
  ORDER BY a.accepted_at DESC LIMIT 1
$$;

-- El identificador se vincula una vez, después de validar la respuesta del proveedor.
CREATE FUNCTION private.billing_link(p_ref uuid,p_provider text,p_cancel boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE local_id bigint;
BEGIN
  PERFORM private.mp_worker();
  SELECT shop INTO STRICT local_id FROM private.billing_agreements WHERE ref=p_ref;
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:'||local_id,0));
  IF NOT EXISTS(SELECT FROM private.billing_sandbox) THEN RAISE EXCEPTION 'Deshabilitado'; END IF;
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

-- No mezclar una asignación manual con un checkout en curso. P2 puede reducir a Free.
CREATE FUNCTION private.billing_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.plan_id<>OLD.plan_id AND EXISTS(SELECT FROM private.billing_agreements
    WHERE shop=OLD.establishment_id AND state<>'cancelled')
    AND current_setting('app.worker_scope',true) IS DISTINCT FROM 'payment_processing'
    AND NEW.plan_id IS DISTINCT FROM OLD.pending_plan_id THEN
    RAISE EXCEPTION 'Suscripción en curso' USING ERRCODE='P0002';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.billing_guard() FROM PUBLIC;
CREATE TRIGGER billing_guard BEFORE UPDATE OF plan_id ON public.establishment_subscriptions
FOR EACH ROW EXECUTE FUNCTION private.billing_guard();

CREATE FUNCTION private.billing_settle(p_ref uuid,p_provider text,p_invoice text,p_payment text,
  p_ars integer,p_debit timestamptz,p_review boolean)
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
  IF NOT p_review AND EXISTS(SELECT FROM private.billing_invoices WHERE invoice=p_invoice
    AND payment=p_payment AND ref=p_ref AND debit=p_debit) THEN RETURN 'duplicate'; END IF;
  IF a.state='review' THEN RETURN 'review'; END IF;
  IF NOT p_review AND EXISTS(SELECT FROM private.billing_invoices WHERE ref=p_ref AND debit>p_debit)
    THEN RETURN 'stale'; END IF;
  SELECT * INTO STRICT sub FROM public.establishment_subscriptions WHERE establishment_id=a.shop FOR UPDATE;
  SELECT id INTO STRICT dest FROM public.plans WHERE code=a.plan;
  SELECT id INTO STRICT free_id FROM public.plans WHERE code='free';
  closing:=((p_debit AT TIME ZONE 'America/Argentina/Buenos_Aires') + interval '1 month')
    AT TIME ZONE 'America/Argentina/Buenos_Aires';
  PERFORM 1 FROM public.establishments e JOIN public.establishment_members m ON m.establishment_id=e.id
    WHERE e.id=a.shop AND e.moderation_status='approved' AND m.user_id=a.owner_id AND m.is_active
    AND m.role='owner' FOR SHARE OF e,m;
  IF NOT FOUND OR p_review OR a.state NOT IN ('active','pending') OR sub.status<>'active'
    OR NOT ((sub.plan_id=free_id AND sub.pending_plan_id IS NULL)
      OR (sub.plan_id=dest AND sub.pending_request_id IS NOT DISTINCT FROM a.ref))
    OR p_debit<a.accepted_at-interval '1 second' OR p_debit>clock_timestamp()+interval '5 minutes'
    OR closing<=clock_timestamp() OR (a.paid_until IS NOT NULL AND p_debit<a.paid_until-interval '3 days') THEN
    UPDATE private.billing_agreements SET state='review' WHERE ref=a.ref AND state<>'cancelled';
    result:='review';
  ELSE
    INSERT INTO private.billing_invoices(invoice,payment,ref,debit) VALUES(p_invoice,p_payment,a.ref,p_debit);
    UPDATE private.billing_agreements SET state='active',paid_until=closing WHERE ref=a.ref;
    -- Si no llega otra cuota aprobada, el worker de P2 puede reducir al cierre.
    UPDATE public.establishment_subscriptions SET plan_id=dest,current_period_start=p_debit,current_period_end=closing,
      pending_plan_id=free_id,pending_request_id=a.ref,pending_requested_by=a.owner_id,assigned_by=NULL
      WHERE id=sub.id;
    result:='paid';
  END IF;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',a.shop,'billing.'||result,'establishment',a.shop::text,
      jsonb_build_object('plan',a.plan,'ars',a.ars,'debit',p_debit));
  RETURN result;
END $$;

DO $$
DECLARE f regprocedure; r name;
BEGIN
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='private'::regnamespace
    AND proname IN ('billing_catalog','billing_publish','billing_current','billing_start','billing_link','billing_settle','billing_guard')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,turnosbahia_app,turnosbahia_portal',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
    IF f <> 'private.billing_guard()'::regprocedure THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_app',f);
    END IF;
  END LOOP;
END $$;
