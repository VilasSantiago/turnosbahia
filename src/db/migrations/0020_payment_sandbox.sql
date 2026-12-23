-- Mercado Pago de prueba. El migrador administra la lista cerrada de establecimientos de 0018.
CREATE TABLE IF NOT EXISTS private.mp_authorizations (
  establishment_id bigint PRIMARY KEY REFERENCES public.establishments(id),
  owner_id uuid NOT NULL REFERENCES public.profiles(id),
  nonce text UNIQUE NOT NULL CHECK(nonce ~ '^[0-9a-f]{64}$'),
  verifier jsonb, expires_at timestamptz NOT NULL, consumed_at timestamptz,
  CHECK ((verifier IS NULL)=(consumed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS mp_auth_owner ON private.mp_authorizations(owner_id);
CREATE TABLE IF NOT EXISTS public.mp_accounts (
  establishment_id bigint PRIMARY KEY REFERENCES public.establishments(id),
  generation uuid NOT NULL UNIQUE, mp_user_id text NOT NULL CHECK(mp_user_id ~ '^[1-9][0-9]{0,18}$'),
  status text NOT NULL CHECK(status IN ('active','revoked','error')), tokens jsonb,
  token_expires_at timestamptz NOT NULL, refresh_claim uuid, refresh_until timestamptz,
  CHECK((refresh_claim IS NULL)=(refresh_until IS NULL)),
  CHECK((status='active')=(tokens IS NOT NULL)),
  CHECK(tokens IS NULL OR (jsonb_typeof(tokens)='object' AND tokens ?& ARRAY['iv','ciphertext','authTag','keyVersion']))
);
CREATE UNIQUE INDEX IF NOT EXISTS mp_one_collector ON public.mp_accounts(mp_user_id) WHERE status='active';
CREATE TABLE IF NOT EXISTS public.payment_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL REFERENCES public.establishments(id), booking_id bigint NOT NULL UNIQUE,
  provider text NOT NULL DEFAULT 'mp' CHECK(provider='mp'), environment text NOT NULL DEFAULT 'test' CHECK(environment='test'),
  account_generation uuid NOT NULL, external_reference uuid NOT NULL UNIQUE, expected_collector_id text NOT NULL,
  expected_amount numeric(12,2) NOT NULL CHECK(expected_amount>0),currency text NOT NULL DEFAULT 'ARS' CHECK(currency='ARS'),
  ip_hash text NOT NULL CHECK(ip_hash ~ '^[a-f0-9]{64}$'),
  mp_preference_id text UNIQUE, checkout_url text,
  status text NOT NULL DEFAULT 'created' CHECK(status IN ('created','pending','uncertain','expired','rejected','approved','late_conflict')),
  reconciliation_status text NOT NULL DEFAULT 'pending' CHECK(reconciliation_status IN ('pending','resolved','review')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), next_check timestamptz NOT NULL DEFAULT clock_timestamp()+interval '10 minutes',
  UNIQUE(establishment_id,id,booking_id),
  FOREIGN KEY(establishment_id,booking_id) REFERENCES public.bookings(establishment_id,id)
);
CREATE INDEX IF NOT EXISTS mp_attempt_ip ON public.payment_attempts(ip_hash,created_at);
CREATE INDEX IF NOT EXISTS mp_attempt_check ON public.payment_attempts(next_check) WHERE reconciliation_status='pending';
CREATE TABLE IF NOT EXISTS public.payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, establishment_id bigint NOT NULL, attempt_id bigint NOT NULL, booking_id bigint NOT NULL,
  provider text NOT NULL DEFAULT 'mp' CHECK(provider='mp'), mp_payment_id text NOT NULL,
  paid_amount numeric(16,2) NOT NULL CHECK(paid_amount>=0), currency text NOT NULL, status text NOT NULL,
  applied_at timestamptz, UNIQUE(provider,mp_payment_id), UNIQUE(establishment_id,id),
  FOREIGN KEY(establishment_id,attempt_id,booking_id) REFERENCES public.payment_attempts(establishment_id,id,booking_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS mp_single_payment ON public.payments(booking_id) WHERE applied_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS mp_payments_attempt ON public.payments(attempt_id);
CREATE TABLE IF NOT EXISTS public.payment_incidents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, establishment_id bigint NOT NULL, payment_id bigint NOT NULL,
  reason text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_review','resolved')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), resolved_at timestamptz, UNIQUE(payment_id,reason),
  FOREIGN KEY(establishment_id,payment_id) REFERENCES public.payments(establishment_id,id)
);
CREATE TABLE IF NOT EXISTS public.webhook_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, provider text NOT NULL DEFAULT 'mp' CHECK(provider='mp'),
  external_event_id text NOT NULL, resource_id text NOT NULL, account_context text NOT NULL, payload_hash text NOT NULL,
  source text NOT NULL CHECK(source IN ('webhook','reconciliation')),
  status text NOT NULL DEFAULT 'received' CHECK(status IN ('received','processing','processed','ignored','failed','review')),
  attempts integer NOT NULL DEFAULT 0, claim uuid, lease_until timestamptz, next_run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(provider,external_event_id), CHECK ((status='processing')=(claim IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS mp_event_claim ON public.webhook_events(status,next_run_at,lease_until);
DO $$ DECLARE t regclass;
BEGIN
  FOREACH t IN ARRAY ARRAY['private.mp_authorizations'::regclass,'public.mp_accounts'::regclass,
    'public.payment_attempts'::regclass,'public.payments'::regclass,'public.payment_incidents'::regclass,
    'public.webhook_events'::regclass] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,turnosbahia_app,turnosbahia_portal',t);
    IF NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=t AND polname='payment_maintenance') THEN
      EXECUTE format('CREATE POLICY payment_maintenance ON %s FOR ALL TO turnosbahia_migrator USING(true) WITH CHECK(true)',t);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.mp_worker() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF current_setting('app.worker_scope',true) IS DISTINCT FROM 'payment_processing'
    OR coalesce(current_setting('app.portal_identity_id',true),'')<>''
    OR coalesce(current_setting('request.jwt.claim.sub',true),'')<>''
    OR coalesce(current_setting('app.actor_aal',true),'')<>'' THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
END $$;

CREATE OR REPLACE FUNCTION private.mp_link(shop bigint,op text,j jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE uid uuid:=private.current_actor_uid(); auth private.mp_authorizations%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:'||shop,0));
  IF NOT private.is_establishment_owner(shop) OR uid IS NULL OR NOT EXISTS(
    SELECT FROM private.credit_sandbox x JOIN public.establishments e ON e.id=x.establishment_id
      WHERE x.establishment_id=shop AND (op='disconnect' OR
        (e.moderation_status='approved' AND EXISTS(SELECT FROM public.establishment_subscriptions s JOIN public.plans p
         ON p.id=s.plan_id WHERE s.establishment_id=shop AND s.status='active' AND p.deposits_enabled)))) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501';
  END IF;
  IF op='disconnect' THEN
    UPDATE public.mp_accounts SET status='revoked',tokens=NULL,refresh_claim=NULL,refresh_until=NULL WHERE establishment_id=shop;
    UPDATE private.mp_authorizations SET expires_at=clock_timestamp(),verifier=NULL,consumed_at=clock_timestamp() WHERE establishment_id=shop;
  ELSIF op='begin' THEN
    IF EXISTS(SELECT FROM public.mp_accounts WHERE establishment_id=shop AND status='active') THEN
      RAISE EXCEPTION 'Cuenta vinculada' USING ERRCODE='TB409'; END IF;
    INSERT INTO private.mp_authorizations(establishment_id,owner_id,nonce,verifier,expires_at)
      VALUES(shop,uid,j->>'nonce',j->'verifier',clock_timestamp()+interval '10 minutes')
      ON CONFLICT(establishment_id) DO UPDATE SET nonce=excluded.nonce,owner_id=uid,verifier=excluded.verifier,
        consumed_at=NULL,expires_at=excluded.expires_at;
  ELSE
    SELECT * INTO auth FROM private.mp_authorizations WHERE establishment_id=shop AND owner_id=uid AND nonce=j->>'nonce'
      AND expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Autorización inválida' USING ERRCODE='42501'; END IF;
    IF op='consume' AND auth.consumed_at IS NULL THEN
      UPDATE private.mp_authorizations SET consumed_at=clock_timestamp(),verifier=NULL WHERE establishment_id=shop;
      RETURN auth.verifier;
    ELSIF op='finish' AND auth.consumed_at IS NOT NULL AND auth.consumed_at>clock_timestamp()-interval '1 minute' THEN
      UPDATE private.mp_authorizations SET expires_at=clock_timestamp() WHERE establishment_id=shop;
      INSERT INTO public.mp_accounts(establishment_id,generation,mp_user_id,status,tokens,token_expires_at)
        VALUES(shop,(j->>'generation')::uuid,j->>'collector','active',j->'tokens',clock_timestamp()+make_interval(secs=>(j->>'ttl')::int))
        ON CONFLICT(establishment_id) DO UPDATE SET generation=excluded.generation,mp_user_id=excluded.mp_user_id,
          status='active',tokens=excluded.tokens,token_expires_at=excluded.token_expires_at,refresh_claim=NULL,refresh_until=NULL;
    ELSE RAISE EXCEPTION 'Autorización consumida' USING ERRCODE='42501'; END IF;
  END IF;
  INSERT INTO public.audit_logs(actor_role,actor_user_id,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('establishment_owner',uid,shop,'mp.'||op,'establishment',shop::text,'{}');
  RETURN '{}'::jsonb;
END $$;

CREATE OR REPLACE FUNCTION private.mp_token(collector text,gen uuid,op text,j jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.mp_accounts%ROWTYPE; fence uuid;
BEGIN
  PERFORM private.mp_worker();
  SELECT * INTO a FROM public.mp_accounts WHERE mp_user_id=collector AND status='active'
    AND (gen IS NULL OR generation=gen) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cuenta no disponible' USING ERRCODE='TB409'; END IF;
  IF op='claim' THEN
    IF a.token_expires_at<=clock_timestamp()+interval '90 seconds' THEN
      IF a.refresh_until>clock_timestamp() THEN RAISE EXCEPTION 'Renovación en curso' USING ERRCODE='TB409'; END IF;
      fence:=gen_random_uuid();
      UPDATE public.mp_accounts SET refresh_claim=fence,refresh_until=clock_timestamp()+interval '30 seconds'
        WHERE establishment_id=a.establishment_id;
    END IF;
    RETURN jsonb_build_object('generation',a.generation,'shop',a.establishment_id::text,'tokens',a.tokens,'claim',fence);
  ELSIF op='refresh' AND gen=a.generation AND a.refresh_claim=(j->>'claim')::uuid AND a.refresh_until>clock_timestamp() THEN
    UPDATE public.mp_accounts SET tokens=j->'tokens',token_expires_at=clock_timestamp()+make_interval(secs=>(j->>'ttl')::int),
      refresh_claim=NULL,refresh_until=NULL WHERE establishment_id=a.establishment_id;
    RETURN '{}'::jsonb;
  ELSE RAISE EXCEPTION 'Renovación descartada' USING ERRCODE='TB409'; END IF;
END $$;

ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS booking_deposit_state;
ALTER TABLE public.bookings ADD CONSTRAINT booking_deposit_state CHECK(
  (payment_status='none' AND snapshot_deposit_amount=0 AND deposit_policy_version IS NULL)
  OR (source='online' AND client_identity_id IS NOT NULL AND snapshot_deposit_amount>0
    AND snapshot_deposit_amount<=snapshot_total_price AND deposit_policy_version IS NOT DISTINCT FROM 'p3-local-v1'
    AND (payment_status IN ('paid','covered_by_credit') OR (payment_status='pending'
      AND status IN ('pending_payment','expired') AND hold_expires_at IS NOT NULL))));
CREATE INDEX IF NOT EXISTS mp_pending_dni ON public.bookings(client_dni_hash,hold_expires_at) WHERE status='pending_payment';

CREATE OR REPLACE FUNCTION private.mp_connected(shop text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT FROM public.establishments e JOIN public.mp_accounts a ON a.establishment_id=e.id
    JOIN private.credit_sandbox x ON x.establishment_id=e.id
    WHERE e.slug=shop AND a.status='active' AND e.moderation_status='approved')
$$;

CREATE OR REPLACE FUNCTION private.credit_pending(shop bigint) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT FROM public.deposit_credits WHERE establishment_id=shop AND status='active'
    AND (review_required OR expires_at>clock_timestamp()))
  OR EXISTS(SELECT FROM public.bookings WHERE establishment_id=shop AND (
    (status IN ('confirmed','pending_payment') AND payment_status IN ('paid','covered_by_credit'))
    OR (status='pending_payment' AND payment_status='pending' AND hold_expires_at>clock_timestamp())))
  OR EXISTS(SELECT FROM public.payment_incidents WHERE establishment_id=shop AND status<>'resolved')
$$;

CREATE OR REPLACE FUNCTION private.reserve_slot_core(j jsonb,digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  local_id bigint; pro_id bigint; sid bigint; max_slots integer; occupied integer;
  source_kind text := j->>'source'; req uuid := (j->>'requestId')::uuid;
  uid uuid := private.current_actor_uid(); offer record; old_booking public.bookings%ROWTYPE;
  t timestamptz := (j->>'start')::timestamptz; finish timestamptz; stamp timestamptz;
  wall timestamp; day_local date; month_local date;
  extra_ids bigint[]; extra_count int; extra_cost numeric; extra_minutes int;
  who bigint; amount numeric:=0; spec jsonb; pay text:='none'; selected bigint;
  account public.mp_accounts%ROWTYPE; attempt uuid; hold timestamptz;
  bid bigint; ref uuid; role_name text;
BEGIN
  SELECT e.id,pr.id INTO local_id,pro_id FROM public.establishments e
    JOIN public.professionals pr ON pr.establishment_id=e.id
    WHERE e.slug=j->>'slug' AND pr.public_id=(j->>'professional')::uuid AND e.moderation_status='approved';
  IF NOT FOUND OR req IS NULL OR source_kind IS NULL OR source_kind NOT IN ('online','manual_walkin')
     OR (digest IS NULL AND coalesce(current_setting('app.portal_identity_id',true),'')<>'')
     OR coalesce(current_setting('app.worker_scope',true),'')<>'' THEN
    RAISE EXCEPTION 'No disponible' USING ERRCODE='42501';
  END IF;
  IF source_kind='manual_walkin' AND NOT (private.is_establishment_owner(local_id)
       OR coalesce(private.current_actor_professional_id(local_id)=pro_id,false)) THEN
    RAISE EXCEPTION 'Agenda ajena' USING ERRCODE='42501';
  END IF;
  IF uid IS NOT NULL AND NOT EXISTS(SELECT FROM public.profiles WHERE id=uid AND platform_role='user') THEN
    RAISE EXCEPTION 'Cuenta inválida' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('tb:est:'||local_id,0));
  SELECT p.monthly_booking_limit INTO max_slots FROM public.establishment_subscriptions sub
    JOIN public.plans p ON p.id=sub.plan_id WHERE sub.establishment_id=local_id AND sub.status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Plan inactivo' USING ERRCODE='42501'; END IF;
  IF max_slots IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('tb:quota:'||local_id,0));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:agenda:'||pro_id,0));
  IF source_kind='manual_walkin' THEN
    IF private.is_establishment_owner(local_id) THEN role_name:='establishment_owner';
    ELSIF private.current_actor_professional_id(local_id)=pro_id THEN role_name:='staff';
    ELSE RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
  ELSE role_name:=CASE WHEN uid IS NULL THEN 'public_guest' ELSE 'user' END;
  END IF;
  IF digest IS NOT NULL THEN
    SELECT i.id INTO who FROM private.client_identities i JOIN private.portal_sessions sess ON sess.identity_id=i.id
      WHERE i.id=private.current_portal_identity_id() AND sess.token_hash=digest AND sess.expires_at>clock_timestamp()
        AND sess.revoked_at IS NULL AND i.revoked_at IS NULL AND i.dni_hash=j->>'dniHash'
        AND i.email_normalized=j->>'email' AND i.email_normalized LIKE '%@example.com' FOR SHARE OF i,sess;
    IF NOT FOUND OR uid IS NOT NULL OR source_kind<>'online' OR j->>'consent' IS DISTINCT FROM 'p3-local-v1' THEN
      RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
    role_name:='client_dni_session';
  END IF;
  SELECT * INTO old_booking FROM public.bookings b WHERE b.establishment_id=local_id
    AND b.source=source_kind AND b.request_id=req;
  IF FOUND THEN
    IF (digest IS NULL)<>(old_booking.payment_status='none')
       OR (digest IS NOT NULL AND old_booking.client_identity_id IS DISTINCT FROM who)
       OR old_booking.request_hash IS DISTINCT FROM j->>'fingerprint' OR old_booking.professional_id<>pro_id THEN
      RAISE EXCEPTION 'Solicitud reutilizada' USING ERRCODE='TB409';
    END IF;
    RETURN jsonb_build_object('reference',old_booking.public_id,'replayed',true,'status',old_booking.status,
      'checkout',(SELECT pa.checkout_url FROM public.payment_attempts pa JOIN public.mp_accounts m
        ON m.generation=pa.account_generation AND m.status='active' WHERE pa.booking_id=old_booking.id
        AND old_booking.status='pending_payment' AND old_booking.hold_expires_at>clock_timestamp()));
  END IF;

  SELECT e.name AS shop,e.address_line,e.timezone,e.cancellation_window_hours,e.slot_interval_minutes,
    e.min_booking_notice_minutes,e.max_booking_advance_days,pr.display_name,s.id,s.name,
    coalesce(ps.duration_override_minutes,s.duration_minutes) AS duration,s.buffer_after_minutes AS buffer,
    coalesce(ps.price_override,s.price) AS price,s.pricing_mode
    INTO offer FROM public.establishments e JOIN public.professionals pr ON pr.establishment_id=e.id
    JOIN public.professional_services ps ON ps.professional_id=pr.id
    JOIN public.services s ON s.id=ps.service_id
    WHERE e.id=local_id AND e.slug=j->>'slug' AND e.moderation_status='approved'
      AND pr.id=pro_id AND pr.is_active AND ps.is_active AND s.is_active AND s.public_id=(j->>'service')::uuid
    FOR SHARE OF e,pr,ps,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Oferta inválida' USING ERRCODE='TB409'; END IF;
  sid:=offer.id;
  SELECT array_agg(value::bigint) INTO extra_ids FROM jsonb_array_elements_text(j->'extras');
  SELECT count(*),coalesce(sum(extra_price),0),coalesce(sum(extra_duration_minutes),0)
    INTO extra_count,extra_cost,extra_minutes FROM public.service_addons
    WHERE establishment_id=local_id AND id=ANY(extra_ids) AND is_active AND (service_id IS NULL OR service_id=sid);
  occupied:=offer.duration+extra_minutes+offer.buffer;
  IF extra_count<>coalesce(cardinality(extra_ids),0) OR occupied>1440
     OR (offer.price+extra_cost)*100 IS DISTINCT FROM (j->>'price')::numeric
     OR occupied IS DISTINCT FROM (j->>'occupied')::integer
     OR occupied-offer.buffer IS DISTINCT FROM (j->>'duration')::integer THEN
    RAISE EXCEPTION 'Oferta modificada' USING ERRCODE='TB409';
  END IF;

  stamp:=clock_timestamp();
  month_local:=date_trunc('month',stamp AT TIME ZONE offer.timezone)::date;
  wall:=t AT TIME ZONE offer.timezone;
  day_local:=wall::date;
  finish:=t+make_interval(mins=>occupied);
  IF NOT isfinite(t) OR extract(second FROM wall)<>0 OR day_local IS DISTINCT FROM (j->>'date')::date
    OR t<stamp
    OR (source_kind='online' AND t<stamp+make_interval(mins=>offer.min_booking_notice_minutes))
    OR day_local>(stamp AT TIME ZONE offer.timezone)::date+offer.max_booking_advance_days THEN
    RAISE EXCEPTION 'Fuera de ventana' USING ERRCODE='TB409';
  END IF;
  IF NOT private.slot_fits(pro_id,t,finish,offer.timezone,offer.slot_interval_minutes) THEN
    RAISE EXCEPTION 'Fuera de horario' USING ERRCODE='TB409';
  END IF;
  UPDATE public.bookings SET status='expired',version=version+1
    WHERE establishment_id=local_id AND status='pending_payment' AND hold_expires_at<=stamp
      AND (professional_id=pro_id OR max_slots IS NOT NULL);
  IF EXISTS (SELECT FROM public.bookings WHERE professional_id=pro_id AND status IN ('confirmed','pending_payment')
      AND time_range && tstzrange(t,finish,'[)')) THEN
    RAISE EXCEPTION 'Horario ocupado' USING ERRCODE='TB409';
  END IF;
  IF max_slots IS NOT NULL AND (SELECT count(*) FROM public.bookings WHERE establishment_id=local_id
      AND quota_month=month_local AND counts_toward_quota)>=max_slots THEN
    RAISE EXCEPTION 'Cupo alcanzado' USING ERRCODE='TB429';
  END IF;

  INSERT INTO public.establishment_clients(establishment_id,client_dni_hash,full_name,email,phone)
    VALUES(local_id,j->>'dniHash',j->>'name',j->>'email',j->>'phone')
    ON CONFLICT(establishment_id,client_dni_hash) DO NOTHING;
  IF EXISTS(SELECT FROM public.establishment_clients WHERE establishment_id=local_id
      AND client_dni_hash=j->>'dniHash' AND is_blocked FOR SHARE) THEN
    RAISE EXCEPTION 'No disponible' USING ERRCODE='TB409';
  END IF;
  IF source_kind='online' THEN
    spec:=private.sandbox_deposit(j->>'slug',(j->>'service')::uuid);
    IF (digest IS NULL)<>(spec IS NULL) THEN RAISE EXCEPTION 'Oferta modificada' USING ERRCODE='TB409'; END IF;
  END IF;
  IF digest IS NOT NULL THEN
    amount:=(spec->>'value')::numeric;
    IF spec->>'type'='percentage' THEN amount:=round((offer.price+extra_cost)*amount/100,2); END IF;
    IF amount IS NULL OR amount<=0 OR amount>offer.price+extra_cost OR amount*100 IS DISTINCT FROM (j->>'deposit')::numeric
      THEN RAISE EXCEPTION 'Seña modificada' USING ERRCODE='TB409'; END IF;
    pay:='paid'; -- Exclusivamente seña de prueba. Nunca aceptar un estado enviado por el cliente.
    IF j ? 'creditHash' AND j ? 'mode' THEN RAISE EXCEPTION 'Modo inválido' USING ERRCODE='TB409'; END IF;
    IF j ? 'creditHash' THEN
      SELECT id INTO selected FROM public.deposit_credits
        WHERE establishment_id=local_id AND client_identity_id=who AND client_dni_hash=j->>'dniHash'
        AND code_hash=j->>'creditHash' AND status='active' AND NOT review_required AND expires_at>clock_timestamp()
        FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Crédito inválido' USING ERRCODE='TB409'; END IF;
      pay:='covered_by_credit';
    ELSIF j->>'mode'='checkout' THEN
      SELECT * INTO account FROM public.mp_accounts WHERE establishment_id=local_id AND status='active';
      IF NOT FOUND OR coalesce(j->>'ipHash','') !~ '^[0-9a-f]{64}$' OR t<=stamp+interval '15 minutes' THEN
        RAISE EXCEPTION 'Pago no disponible' USING ERRCODE='TB409'; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('tb:hold:dni:'||(j->>'dniHash'),0));
      PERFORM pg_advisory_xact_lock(hashtextextended('tb:hold:ip:'||(j->>'ipHash'),0));
      IF (SELECT count(*) FROM public.bookings WHERE client_dni_hash=j->>'dniHash' AND status='pending_payment'
          AND hold_expires_at>clock_timestamp())>=2 OR
        (SELECT count(*) FROM public.payment_attempts a JOIN public.bookings b ON b.id=a.booking_id
          WHERE a.ip_hash=j->>'ipHash' AND b.status='pending_payment' AND b.hold_expires_at>clock_timestamp())>=2
        THEN RAISE EXCEPTION 'Demasiadas reservas en espera' USING ERRCODE='TB429'; END IF;
      hold:=stamp+interval '15 minutes'; pay:='pending'; attempt:=gen_random_uuid();
    ELSIF EXISTS(SELECT FROM public.mp_accounts WHERE establishment_id=local_id) THEN
      RAISE EXCEPTION 'No se permite simular el pago' USING ERRCODE='TB409';
    END IF;
    IF private.portal_identity(digest) IS DISTINCT FROM who OR (hold IS NOT NULL AND t<=clock_timestamp()+interval '15 minutes') THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
  END IF;
  INSERT INTO public.bookings(establishment_id,professional_id,service_id,source,request_id,request_hash,
    client_dni_hash,client_name,client_email,client_phone,starts_at,ends_at,status,hold_expires_at,created_at,quota_month,
    snapshot_timezone,snapshot_service_name,snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,
    snapshot_base_price,snapshot_addons_total,snapshot_total_price,snapshot_cancellation_window_hours,
    client_identity_id,payment_status,snapshot_deposit_amount,deposit_policy_version)
    VALUES(local_id,pro_id,sid,source_kind,req,j->>'fingerprint',j->>'dniHash',j->>'name',j->>'email',j->>'phone',
      t,finish,CASE WHEN hold IS NULL THEN 'confirmed' ELSE 'pending_payment' END,hold,stamp,month_local,offer.timezone,offer.name,offer.pricing_mode,occupied-offer.buffer,
      offer.buffer,offer.price,extra_cost,offer.price+extra_cost,offer.cancellation_window_hours,
      who,pay,amount,CASE WHEN who IS NOT NULL THEN 'p3-local-v1' END)
    RETURNING id,public_id INTO bid,ref;
  IF hold IS NOT NULL THEN
    INSERT INTO public.payment_attempts(establishment_id,booking_id,account_generation,external_reference,
      expected_collector_id,expected_amount,ip_hash,created_at)
      VALUES(local_id,bid,account.generation,attempt,account.mp_user_id,amount,j->>'ipHash',stamp);
  END IF;
  IF selected IS NOT NULL THEN
    UPDATE public.deposit_credits SET status='redeemed',redeemed_booking_id=bid,redeemed_at=clock_timestamp(),code_encrypted=NULL
      WHERE id=selected AND code_hash=j->>'creditHash' AND client_identity_id=who AND client_dni_hash=j->>'dniHash'
        AND establishment_id=local_id AND status='active' AND NOT review_required AND expires_at>clock_timestamp();
    IF NOT FOUND THEN RAISE EXCEPTION 'Crédito no disponible' USING ERRCODE='TB409'; END IF;
    INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
      VALUES(role_name,local_id,'credit.redeemed','credit',selected::text,jsonb_build_object('booking',bid));
  END IF;
  IF who IS NOT NULL THEN
    INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
      VALUES(role_name,local_id,'deposit.accepted','booking',bid::text,
        jsonb_build_object('identity',who,'stage','reservation','version','p3-local-v1','payment',pay));
  END IF;
  INSERT INTO public.booking_addons(establishment_id,booking_id,addon_id,snapshot_name,snapshot_extra_price,snapshot_extra_duration_minutes)
    SELECT local_id,bid,id,name,extra_price,extra_duration_minutes FROM public.service_addons
      WHERE establishment_id=local_id AND id=ANY(extra_ids);
  INSERT INTO public.audit_logs(actor_role,actor_user_id,establishment_id,action,target_type,target_id,metadata_json)
    VALUES(role_name,uid,local_id,'booking.created','booking',bid::text,jsonb_build_object('source',source_kind));
  RETURN jsonb_build_object('reference',ref,'replayed',false,'id',bid::text,'establishment',local_id::text,
    'attempt',attempt,'collector',account.mp_user_id,'generation',account.generation,'created',stamp,'expires',hold,
    'amount',(amount*100)::bigint,'shop',offer.shop,'person',offer.display_name,'service',offer.name,'timezone',offer.timezone,
    'address',offer.address_line,'now',floor(extract(epoch FROM stamp)*1000));
END $$;

CREATE OR REPLACE FUNCTION private.guard_booking_snapshot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF OLD.payment_status='pending' AND OLD.status IN ('pending_payment','expired') AND NEW.version=OLD.version+1
    AND current_setting('app.worker_scope',true)='payment_processing'
    AND (to_jsonb(NEW)-ARRAY['status','payment_status','version','time_range','counts_toward_quota']) =
        (to_jsonb(OLD)-ARRAY['status','payment_status','version','time_range','counts_toward_quota'])
    AND ((NEW.status='expired' AND OLD.status='pending_payment' AND NEW.payment_status='pending')
      OR (NEW.status IN ('expired','confirmed') AND NEW.payment_status='paid'
        AND EXISTS(SELECT FROM public.payments WHERE booking_id=OLD.id AND applied_at IS NOT NULL)))
    THEN RETURN NEW; END IF;
  IF OLD.client_identity_id IS NULL AND NEW.client_identity_id IS NOT NULL
     AND (to_jsonb(NEW)-ARRAY['client_identity_id','counts_toward_quota','time_range']) =
         (to_jsonb(OLD)-ARRAY['client_identity_id','counts_toward_quota','time_range'])
     AND EXISTS(SELECT FROM private.client_identities i WHERE i.id=NEW.client_identity_id
       AND i.dni_hash=OLD.client_dni_hash AND i.email_normalized=OLD.client_email AND i.revoked_at IS NULL)
    THEN RETURN NEW; END IF;
  IF OLD.status='confirmed' AND NEW.status='confirmed' AND NEW.version=OLD.version+1
     AND NEW.reschedule_count=OLD.reschedule_count+1 AND NEW.starts_at<>OLD.starts_at
     AND OLD.starts_at>clock_timestamp() AND NEW.starts_at>clock_timestamp()
     AND OLD.starts_at-make_interval(hours=>OLD.snapshot_cancellation_window_hours)>=clock_timestamp()
     AND OLD.client_identity_id=private.current_portal_identity_id()
     AND (to_jsonb(NEW)-ARRAY['starts_at','ends_at','reschedule_count','version','time_range','counts_toward_quota']) =
         (to_jsonb(OLD)-ARRAY['starts_at','ends_at','reschedule_count','version','time_range','counts_toward_quota'])
    THEN RETURN NEW; END IF;
  IF (to_jsonb(NEW)-ARRAY['status','version','cancelled_at','counts_toward_quota','time_range']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['status','version','cancelled_at','counts_toward_quota','time_range'])
     OR NEW.version<>OLD.version+1 OR NOT (
       (OLD.status='confirmed' AND NEW.status IN ('cancelled_by_professional','cancelled_by_client','completed','no_show'))
       OR (OLD.status='pending_payment' AND NEW.status='expired' AND OLD.hold_expires_at<=clock_timestamp())
     ) THEN RAISE EXCEPTION 'Cambio de reserva inválido' USING ERRCODE='23514'; END IF;
  IF NEW.status='cancelled_by_professional' AND
      (OLD.starts_at<=clock_timestamp() OR NEW.cancelled_at>=OLD.starts_at) THEN
    RAISE EXCEPTION 'El turno ya comenzó' USING ERRCODE='23514';
  END IF;
  IF NEW.status IN ('completed','no_show') AND OLD.ends_at>clock_timestamp() THEN
    RAISE EXCEPTION 'El turno todavía no terminó' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION private.mp_expire() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n int; slot record;
BEGIN
  PERFORM private.mp_worker();
  FOR slot IN SELECT id,establishment_id,professional_id FROM public.bookings WHERE status='pending_payment'
    AND payment_status='pending' AND hold_expires_at<=clock_timestamp() ORDER BY hold_expires_at LIMIT 100
  LOOP
    IF pg_try_advisory_xact_lock_shared(hashtextextended('tb:est:'||slot.establishment_id,0))
      AND pg_try_advisory_xact_lock(hashtextextended('tb:quota:'||slot.establishment_id,0))
      AND pg_try_advisory_xact_lock(hashtextextended('tb:agenda:'||slot.professional_id,0)) THEN
      UPDATE public.bookings SET status='expired',version=version+1 WHERE id=slot.id AND status='pending_payment'
        AND hold_expires_at<=clock_timestamp();
    END IF;
  END LOOP;
  UPDATE public.payment_attempts a SET status='expired' FROM public.bookings b WHERE b.id=a.booking_id
    AND b.status='expired' AND a.status IN ('created','pending','uncertain');
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION private.mp_preference(ref uuid,outcome text,pid text,destination text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.bookings%ROWTYPE;
BEGIN
  PERFORM private.mp_worker();
  SELECT x.* INTO STRICT b FROM public.payment_attempts a JOIN public.bookings x ON x.id=a.booking_id
    WHERE a.external_reference=ref;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('tb:est:'||b.establishment_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:quota:'||b.establishment_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:agenda:'||b.professional_id,0));
  PERFORM 1 FROM public.bookings WHERE id=b.id AND status='pending_payment' AND hold_expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF outcome='pending' AND NOT EXISTS(SELECT FROM public.payment_attempts a JOIN public.mp_accounts m
      ON m.generation=a.account_generation WHERE a.booking_id=b.id AND m.status='active') THEN RETURN false; END IF;
  UPDATE public.payment_attempts SET status=outcome,mp_preference_id=pid,checkout_url=destination
    WHERE booking_id=b.id AND status='created' AND outcome IN ('pending','uncertain','rejected');
  IF NOT FOUND THEN RETURN false; END IF;
  IF outcome='rejected' THEN
    UPDATE public.bookings SET status='expired',version=version+1 WHERE id=b.id;
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION private.mp_receive(j jsonb,origin text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.mp_worker();
  IF NOT EXISTS(SELECT FROM public.mp_accounts WHERE mp_user_id=j->>'collector' AND status='active')
    THEN RAISE EXCEPTION 'Cuenta desconocida' USING ERRCODE='42501'; END IF;
  INSERT INTO public.webhook_events(external_event_id,resource_id,account_context,payload_hash,source)
    VALUES(origin||':'||(j->>'event'),j->>'resource',j->>'collector',j->>'digest',origin)
    ON CONFLICT(provider,external_event_id) DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION private.mp_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.webhook_events%ROWTYPE;
BEGIN
  PERFORM private.mp_worker();
  UPDATE public.webhook_events SET status='review',claim=NULL,lease_until=NULL
    WHERE status='processing' AND attempts>=8 AND lease_until<=clock_timestamp();
  SELECT * INTO e FROM public.webhook_events WHERE attempts<8 AND
    ((status IN ('received','failed') AND next_run_at<=clock_timestamp()) OR
     (status='processing' AND lease_until<=clock_timestamp()))
    ORDER BY next_run_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.webhook_events SET status='processing',claim=gen_random_uuid(),attempts=attempts+1,
    lease_until=clock_timestamp()+interval '45 seconds' WHERE id=e.id RETURNING * INTO e;
  RETURN jsonb_build_object('id',e.id::text,'collector',e.account_context,'resource',e.resource_id,'claim',e.claim);
END $$;

CREATE OR REPLACE FUNCTION private.mp_release(eid bigint,fence uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.mp_worker();
  UPDATE public.webhook_events SET status=CASE WHEN attempts>=8 THEN 'review' ELSE 'failed' END,claim=NULL,lease_until=NULL,
    next_run_at=clock_timestamp()+make_interval(secs=>15*(1<<attempts))
    WHERE id=eid AND status='processing' AND claim=fence AND lease_until>clock_timestamp();
END $$;

CREATE OR REPLACE FUNCTION private.mp_due() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.payment_attempts%ROWTYPE;
BEGIN
  PERFORM private.mp_worker();
  SELECT * INTO a FROM public.payment_attempts WHERE reconciliation_status='pending' AND next_check<=clock_timestamp()
    ORDER BY next_check,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.payment_attempts SET next_check=clock_timestamp()+interval '10 minutes',
    reconciliation_status=CASE WHEN created_at<clock_timestamp()-interval '7 days' THEN 'review' ELSE 'pending' END WHERE id=a.id;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',a.establishment_id,'mp.reconcile','attempt',a.id::text,'{}');
  RETURN jsonb_build_object('reference',a.external_reference,'generation',a.account_generation,'collector',a.expected_collector_id);
END $$;

-- El recibo de un webhook nunca constituye prueba del pago. Solo se aplica la respuesta de GET /v1/payments.
CREATE OR REPLACE FUNCTION private.mp_apply(eid bigint,fence uuid,gen uuid,j jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ev public.webhook_events%ROWTYPE; a public.payment_attempts%ROWTYPE; b public.bookings%ROWTYPE;
  p public.payments%ROWTYPE; c public.deposit_credits%ROWTYPE; offer record; stamp timestamptz;
  reason text; collision boolean:=false; delivery jsonb; result jsonb; state text:=j->>'status';
  amount numeric:=(j->>'cents')::numeric/100; event_state text:='processed';
BEGIN
  PERFORM private.mp_worker();
  SELECT * INTO ev FROM public.webhook_events WHERE id=eid AND status='processing' AND claim=fence
    AND lease_until>clock_timestamp() FOR UPDATE;
  IF NOT FOUND OR ev.resource_id IS DISTINCT FROM j->>'payment' THEN
    RAISE EXCEPTION 'Evento no disponible' USING ERRCODE='TB409'; END IF;
  SELECT * INTO a FROM public.payment_attempts WHERE external_reference=CASE WHEN j->>'reference' ~
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (j->>'reference')::uuid END
    AND expected_collector_id=ev.account_context AND account_generation=gen;
  IF NOT FOUND THEN
    event_state:='review';
  ELSE
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('tb:est:'||a.establishment_id,0));
    PERFORM pg_advisory_xact_lock(hashtextextended('tb:quota:'||a.establishment_id,0));
    SELECT * INTO STRICT b FROM public.bookings WHERE id=a.booking_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('tb:agenda:'||b.professional_id,0));
    SELECT * INTO STRICT b FROM public.bookings WHERE id=a.booking_id FOR UPDATE;
    SELECT * INTO STRICT a FROM public.payment_attempts WHERE id=a.id FOR UPDATE;
    stamp:=clock_timestamp();
    INSERT INTO public.payments(establishment_id,attempt_id,booking_id,mp_payment_id,paid_amount,currency,status)
      VALUES(a.establishment_id,a.id,b.id,ev.resource_id,amount,j->>'currency',state)
      ON CONFLICT(provider,mp_payment_id) DO NOTHING;
    SELECT * INTO STRICT p FROM public.payments WHERE mp_payment_id=ev.resource_id FOR UPDATE;
    IF p.attempt_id<>a.id THEN
      event_state:='review';
    ELSE
      IF j->'live' IS DISTINCT FROM 'false'::jsonb OR j->>'collector' IS DISTINCT FROM a.expected_collector_id
         OR j->>'currency' IS DISTINCT FROM 'ARS' OR amount IS DISTINCT FROM a.expected_amount
         OR amount<>b.snapshot_deposit_amount OR p.paid_amount<>amount OR p.currency<>j->>'currency' THEN
        reason:='mismatch';
      ELSIF state IN ('charged_back','refunded','in_mediation') OR (j->>'refunded')::numeric>0 THEN
        reason:='reversal';
      ELSIF p.applied_at IS NOT NULL OR state<>'approved' THEN
        event_state:='ignored';
      ELSIF EXISTS(SELECT FROM public.payments WHERE booking_id=b.id AND applied_at IS NOT NULL) THEN
        reason:='duplicate_payment';
      ELSIF a.reconciliation_status='review' OR a.status='rejected' OR b.status NOT IN ('expired','pending_payment')
        OR b.payment_status<>'pending' OR b.starts_at<=stamp OR (b.status='expired' AND b.hold_expires_at>stamp) THEN
        reason:='inadmissible';
      ELSE
        SELECT e.name,e.address_line,pr.display_name,e.slot_interval_minutes,pl.monthly_booking_limit INTO offer
          FROM public.establishments e JOIN public.professionals pr ON pr.establishment_id=e.id
          JOIN public.professional_services ps ON ps.professional_id=pr.id JOIN public.services s ON s.id=ps.service_id
          JOIN public.establishment_subscriptions sub ON sub.establishment_id=e.id JOIN public.plans pl ON sub.plan_id=pl.id
          JOIN public.mp_accounts m ON m.establishment_id=e.id JOIN private.credit_sandbox x ON x.establishment_id=e.id
          WHERE e.id=b.establishment_id AND e.moderation_status='approved' AND pr.id=b.professional_id AND s.id=b.service_id
            AND s.is_active AND ps.is_active AND pr.is_active AND sub.status='active' AND pl.deposits_enabled
            AND m.generation=gen AND m.status='active' AND m.mp_user_id=a.expected_collector_id
            AND NOT EXISTS(SELECT FROM public.establishment_clients WHERE establishment_id=e.id
              AND client_dni_hash=b.client_dni_hash AND is_blocked)
            AND EXISTS(SELECT FROM private.client_identities WHERE id=b.client_identity_id AND revoked_at IS NULL);
        IF NOT FOUND OR NOT private.slot_fits(b.professional_id,b.starts_at,b.ends_at,b.snapshot_timezone,offer.slot_interval_minutes)
          OR (offer.monthly_booking_limit IS NOT NULL AND offer.monthly_booking_limit<=(SELECT count(*) FROM public.bookings
            WHERE establishment_id=b.establishment_id AND quota_month=b.quota_month AND counts_toward_quota AND id<>b.id))
          THEN reason:='inadmissible';
        ELSE
          UPDATE public.bookings SET status='expired',version=version+1 WHERE professional_id=b.professional_id
            AND status='pending_payment' AND hold_expires_at<=stamp AND id<>b.id;
          UPDATE public.payments SET applied_at=stamp WHERE id=p.id;
          BEGIN
            UPDATE public.bookings SET status='confirmed',payment_status='paid',version=version+1
              WHERE id=b.id RETURNING * INTO b;
          EXCEPTION WHEN exclusion_violation THEN
            IF b.hold_expires_at>stamp THEN RAISE; END IF;
            collision:=true;
            UPDATE public.bookings SET status='expired',payment_status='paid',version=version+1
              WHERE id=a.booking_id RETURNING * INTO b;
            INSERT INTO public.deposit_credits(establishment_id,client_identity_id,client_dni_hash,origin_booking_id,
              notice_booking_id,original_deposit_amount,created_at,expires_at)
              VALUES(b.establishment_id,b.client_identity_id,b.client_dni_hash,b.id,b.id,b.snapshot_deposit_amount,
                stamp,stamp+interval '720 hours') RETURNING * INTO c;
            delivery:=jsonb_build_object('identity',b.client_identity_id::text,'credit',c.public_id,
              'establishment',b.establishment_id::text,'email',b.client_email,'expires',c.expires_at);
          END;
          UPDATE public.payment_attempts SET status=CASE WHEN collision THEN 'late_conflict' ELSE 'approved' END,
            reconciliation_status='resolved',checkout_url=NULL WHERE id=a.id;
          result:=jsonb_build_object('id',b.id::text,'establishment',b.establishment_id::text,'shop',offer.name,
            'service',b.snapshot_service_name,'person',offer.display_name,'address',offer.address_line,
            'timezone',b.snapshot_timezone,'reference',b.public_id,'version',b.version,'email',b.client_email,
            'start',b.starts_at,'credit',delivery,'now',floor(extract(epoch FROM stamp)*1000));
        END IF;
      END IF;
      IF p.applied_at IS NULL OR reason='reversal' THEN UPDATE public.payments SET status=state WHERE id=p.id; END IF;
      IF reason IS NOT NULL THEN
        INSERT INTO public.payment_incidents(establishment_id,payment_id,reason) VALUES(b.establishment_id,p.id,reason)
          ON CONFLICT DO NOTHING;
        UPDATE public.payment_attempts SET reconciliation_status='review',checkout_url=NULL WHERE id=a.id;
        UPDATE public.deposit_credits SET review_required=true,code_encrypted=NULL,code_hash=NULL,code_last4=NULL
          WHERE origin_booking_id=b.id AND status='active' AND NOT review_required;
        event_state:='review';
      END IF;
      INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
        VALUES('system',b.establishment_id,CASE WHEN collision THEN 'mp.late_conflict' ELSE 'mp.'||event_state END,
          'payment',p.id::text,jsonb_build_object('source',ev.source,'reason',reason,'booking',b.id));
    END IF;
  END IF;
  UPDATE public.webhook_events SET status=event_state,processed_at=clock_timestamp(),claim=NULL,lease_until=NULL
    WHERE id=eid AND claim=fence AND lease_until>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'Asignación vencida' USING ERRCODE='TB409'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION private.mp_summary(shop bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT private.is_establishment_owner(shop) OR NOT EXISTS(SELECT FROM private.credit_sandbox WHERE establishment_id=shop)
    THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('connected',EXISTS(SELECT FROM public.mp_accounts WHERE establishment_id=shop AND status='active'),
    'conflicts',(SELECT count(*) FROM public.payment_attempts WHERE establishment_id=shop AND status='late_conflict'),
    'review',(SELECT count(*) FROM public.payment_attempts WHERE establishment_id=shop AND reconciliation_status='review'));
END $$;

DO $$ DECLARE f record; r record;
BEGIN
  FOR f IN SELECT oid::regprocedure signature,proname FROM pg_proc WHERE pronamespace='private'::regnamespace
    AND left(proname,3)='mp_' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_portal','turnosbahia_worker','turnosbahia_app') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r.rolname);
    END LOOP;
    IF f.proname IN ('mp_link','mp_summary','mp_connected','mp_token','mp_expire','mp_preference','mp_receive',
      'mp_claim','mp_release','mp_due','mp_apply') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_app',f.signature);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.credit_after_cancel(b public.bookings)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.deposit_credits%ROWTYPE; stamp timestamptz:=clock_timestamp(); mail text; review boolean;
BEGIN
  IF b.payment_status='none' OR b.status NOT IN ('cancelled_by_client','cancelled_by_professional')
    OR (b.status='cancelled_by_client' AND b.cancelled_at>b.starts_at-make_interval(hours=>b.snapshot_cancellation_window_hours))
    THEN RETURN NULL; END IF;
  SELECT email_normalized INTO STRICT mail FROM private.client_identities WHERE id=b.client_identity_id FOR SHARE;
  review:=NOT EXISTS(SELECT FROM public.establishments e JOIN public.establishment_subscriptions sub ON sub.establishment_id=e.id
    JOIN public.plans p ON p.id=sub.plan_id WHERE e.id=b.establishment_id AND e.moderation_status='approved'
      AND sub.status='active' AND p.deposits_enabled);
  IF b.payment_status='paid' THEN
    review:=review OR EXISTS(SELECT FROM public.payment_attempts WHERE booking_id=b.id AND reconciliation_status='review');
    INSERT INTO public.deposit_credits(establishment_id,client_identity_id,client_dni_hash,origin_booking_id,
      notice_booking_id,original_deposit_amount,created_at,expires_at,review_required)
    VALUES(b.establishment_id,b.client_identity_id,b.client_dni_hash,b.id,b.id,b.snapshot_deposit_amount,stamp,
      stamp+interval '720 hours',review) RETURNING * INTO c;
  ELSE
    SELECT * INTO STRICT c FROM public.deposit_credits WHERE redeemed_booking_id=b.id AND status='redeemed' FOR UPDATE;
    UPDATE public.deposit_credits SET status=CASE WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'active' END,
      redeemed_booking_id=NULL,redeemed_at=NULL,notice_booking_id=b.id,code_hash=NULL,code_last4=NULL,review_required=review OR EXISTS(
        SELECT FROM public.payment_attempts WHERE booking_id=c.origin_booking_id AND reconciliation_status='review')
      WHERE id=c.id RETURNING * INTO c;
  END IF;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',b.establishment_id,CASE WHEN c.status='expired' THEN 'credit.expired'
      WHEN c.origin_booking_id=b.id THEN 'credit.issued' ELSE 'credit.restored' END,'credit',c.id::text,
      jsonb_build_object('booking',b.id,'review',review));
  IF c.status='expired' THEN RETURN NULL; END IF;
  IF c.review_required THEN RETURN jsonb_build_object('review',true); END IF;
  RETURN jsonb_build_object('identity',b.client_identity_id::text,'credit',c.public_id,'establishment',b.establishment_id::text,
    'email',mail,'expires',c.expires_at);
END $$;
