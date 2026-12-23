-- 5B. El migrador solo incorpora locales de prueba de forma explícita. Sin altas por defecto.
CREATE TABLE IF NOT EXISTS private.credit_sandbox (
  establishment_id bigint PRIMARY KEY REFERENCES public.establishments(id)
);
ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_payment_status_check,
  DROP CONSTRAINT IF EXISTS bookings_snapshot_deposit_amount_check,
  ADD COLUMN IF NOT EXISTS deposit_policy_version text;
CREATE UNIQUE INDEX IF NOT EXISTS booking_credit_owner
  ON public.bookings(establishment_id,id,client_identity_id,client_dni_hash);
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.bookings'::regclass AND conname='booking_deposit_state') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT booking_deposit_state CHECK (
      (payment_status='none' AND snapshot_deposit_amount=0 AND deposit_policy_version IS NULL)
      OR (payment_status IN ('paid','covered_by_credit') AND client_identity_id IS NOT NULL
        AND source='online' AND snapshot_deposit_amount>0 AND snapshot_deposit_amount<=snapshot_total_price
        AND deposit_policy_version IS NOT DISTINCT FROM 'p3-local-v1'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.deposit_credits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  establishment_id bigint NOT NULL REFERENCES public.establishments(id),
  client_identity_id bigint NOT NULL,
  client_dni_hash text NOT NULL,
  origin_booking_id bigint NOT NULL UNIQUE,
  notice_booking_id bigint NOT NULL UNIQUE,
  redeemed_booking_id bigint UNIQUE,
  original_deposit_amount numeric(12,2) NOT NULL CHECK(original_deposit_amount>0),
  covers_full_next_deposit boolean NOT NULL DEFAULT true CHECK(covers_full_next_deposit),
  code_hash text UNIQUE CHECK(code_hash ~ '^[0-9a-f]{64}$'),
  code_last4 text CHECK(code_last4 ~ '^[A-HJ-NP-Z2-9]{4}$'),
  code_encrypted jsonb,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','redeemed','expired','voided')),
  review_required boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  FOREIGN KEY(establishment_id,origin_booking_id,client_identity_id,client_dni_hash)
    REFERENCES public.bookings(establishment_id,id,client_identity_id,client_dni_hash),
  FOREIGN KEY(establishment_id,notice_booking_id,client_identity_id,client_dni_hash)
    REFERENCES public.bookings(establishment_id,id,client_identity_id,client_dni_hash),
  FOREIGN KEY(establishment_id,redeemed_booking_id,client_identity_id,client_dni_hash)
    REFERENCES public.bookings(establishment_id,id,client_identity_id,client_dni_hash),
  CHECK(isfinite(created_at) AND expires_at=created_at+interval '720 hours'),
  CHECK((status='redeemed')=(redeemed_booking_id IS NOT NULL) AND (status='redeemed')=(redeemed_at IS NOT NULL)),
  CHECK(redeemed_at IS NULL OR (redeemed_at>=created_at AND redeemed_at<expires_at)),
  CHECK((code_hash IS NULL)=(code_last4 IS NULL)),
  CHECK(code_encrypted IS NULL OR (status='active' AND code_hash IS NOT NULL AND
    jsonb_typeof(code_encrypted)='object' AND code_encrypted ?& ARRAY['iv','authTag','ciphertext','keyVersion']))
);
CREATE INDEX IF NOT EXISTS credits_holder ON public.deposit_credits(client_identity_id,expires_at) WHERE status='active';
CREATE INDEX IF NOT EXISTS credits_local ON public.deposit_credits(establishment_id,expires_at) WHERE status='active';
CREATE INDEX IF NOT EXISTS credits_expiry ON public.deposit_credits(expires_at) WHERE status='active' AND NOT review_required;
DO $$ DECLARE t regclass;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.deposit_credits'::regclass,'private.credit_sandbox'::regclass] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC,turnosbahia_app,turnosbahia_portal',t);
    IF NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=t AND polname='credit_maintenance') THEN
      EXECUTE format('CREATE POLICY credit_maintenance ON %s FOR ALL TO turnosbahia_migrator USING(true) WITH CHECK(true)',t);
    END IF;
  END LOOP;
END $$;

-- Configuración sintética de la oferta. La evidencia del dueño se registra al guardar el servicio.
CREATE OR REPLACE FUNCTION private.sandbox_deposit(shop text,service uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('type',s.deposit_type,'value',s.deposit_value::text)
 FROM private.credit_sandbox x JOIN public.establishments e ON e.id=x.establishment_id
 JOIN public.services s ON s.establishment_id=e.id
 JOIN public.establishment_subscriptions sub ON sub.establishment_id=e.id
 JOIN public.plans p ON p.id=sub.plan_id
 WHERE e.slug=shop AND s.public_id=service AND s.deposit_enabled AND s.is_active AND e.moderation_status='approved'
   AND sub.status='active' AND p.deposits_enabled
   AND EXISTS(SELECT FROM public.audit_logs l WHERE l.establishment_id=e.id AND l.target_id=s.id::text
     AND l.action='catalog.service' AND l.metadata_json->>'depositPolicyVersion'='p3-local-v1'
     AND l.metadata_json->>'stage'='activation' AND EXISTS(SELECT FROM public.establishment_members member
       WHERE member.establishment_id=e.id AND member.user_id=l.actor_user_id AND member.role='owner' AND member.is_active))
$$;

-- El servicio de aplicación genera y cifra el código con AAD tras recibir el ID.
-- Un COMMIT parcial sin sobre o sin aviso revierte también la cancelación.
CREATE OR REPLACE FUNCTION private.check_credit_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT FROM public.deposit_credits c WHERE c.id=NEW.id AND c.status='active'
    AND (c.code_encrypted IS NULL OR NOT EXISTS(SELECT FROM public.notification_outbox n
      WHERE n.establishment_id=c.establishment_id AND n.booking_id=c.notice_booking_id
        AND n.type='deposit_credit_issued' AND n.expected_booking_version IS NOT NULL AND n.expires_at=date_trunc('milliseconds',c.expires_at)))) THEN
    RAISE EXCEPTION 'Entrega de crédito incompleta' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.deposit_credits'::regclass AND tgname='validate_credit_delivery') THEN
    CREATE CONSTRAINT TRIGGER validate_credit_delivery AFTER INSERT OR UPDATE ON public.deposit_credits
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='active' AND NEW.code_encrypted IS NULL)
      EXECUTE FUNCTION private.check_credit_delivery();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.seal_credit(ref uuid,mac text,suffix text,envelope jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- Solo existe una fila sin sellar en la propia transacción de cancelación.
  UPDATE public.deposit_credits SET code_hash=mac,code_last4=suffix,code_encrypted=envelope
    WHERE public_id=ref AND status='active' AND code_encrypted IS NULL AND code_hash IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Crédito no disponible' USING ERRCODE='TB409'; END IF;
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
    INSERT INTO public.deposit_credits(establishment_id,client_identity_id,client_dni_hash,origin_booking_id,
      notice_booking_id,original_deposit_amount,created_at,expires_at,review_required)
    VALUES(b.establishment_id,b.client_identity_id,b.client_dni_hash,b.id,b.id,b.snapshot_deposit_amount,stamp,
      stamp+interval '720 hours',review) RETURNING * INTO c;
  ELSE
    SELECT * INTO STRICT c FROM public.deposit_credits WHERE redeemed_booking_id=b.id AND status='redeemed' FOR UPDATE;
    UPDATE public.deposit_credits SET status=CASE WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'active' END,
      redeemed_booking_id=NULL,redeemed_at=NULL,notice_booking_id=b.id,code_hash=NULL,code_last4=NULL,review_required=review
      WHERE id=c.id RETURNING * INTO c;
  END IF;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',b.establishment_id,CASE WHEN c.status='expired' THEN 'credit.expired'
      WHEN c.origin_booking_id=b.id THEN 'credit.issued' ELSE 'credit.restored' END,'credit',c.id::text,
      jsonb_build_object('booking',b.id,'review',review));
  IF c.status='expired' THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('identity',b.client_identity_id::text,'credit',c.public_id,'establishment',b.establishment_id::text,
    'email',mail,'expires',c.expires_at);
END $$;

-- Si el local deja de operar se inmoviliza el saldo. Una reactivación no resuelve la revisión.
CREATE OR REPLACE FUNCTION private.review_credits() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE local_id bigint;
BEGIN
  IF TG_TABLE_NAME='establishments' THEN local_id:=NEW.id; ELSE local_id:=NEW.establishment_id; END IF;
  WITH affected AS (
    UPDATE public.deposit_credits SET review_required=true WHERE establishment_id=local_id AND status='active'
      AND NOT review_required AND expires_at>clock_timestamp() RETURNING id)
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    SELECT 'system',local_id,'credit.review','credit',id::text,'{}' FROM affected;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER review_suspended AFTER UPDATE OF moderation_status ON public.establishments
  FOR EACH ROW WHEN (NEW.moderation_status<>'approved') EXECUTE FUNCTION private.review_credits();
CREATE OR REPLACE TRIGGER review_closed AFTER UPDATE OF status ON public.establishment_subscriptions
  FOR EACH ROW WHEN (NEW.status<>'active') EXECUTE FUNCTION private.review_credits();

CREATE OR REPLACE FUNCTION private.expire_credits(holder bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  WITH due AS (
    SELECT id FROM public.deposit_credits WHERE status='active' AND NOT review_required
      AND expires_at<=statement_timestamp() AND (holder IS NULL OR client_identity_id=holder)
      ORDER BY expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
  ), expired AS (
    UPDATE public.deposit_credits c SET status='expired',code_encrypted=NULL FROM due WHERE c.id=due.id
      RETURNING c.id,c.establishment_id)
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    SELECT 'system',establishment_id,'credit.expired','credit',id::text,'{}' FROM expired;
END $$;

CREATE OR REPLACE FUNCTION private.portal_credits(digest text,selected uuid)
RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE who bigint:=private.portal_identity(digest);
BEGIN
  IF who IS NULL OR who IS DISTINCT FROM private.current_portal_identity_id() THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
  PERFORM private.expire_credits(who);
  RETURN QUERY
    SELECT jsonb_build_object('credit',c.public_id,'shop',e.name,'slug',e.slug,'suffix',c.code_last4,
      'expires',c.expires_at,'zone',e.timezone,'review',c.review_required)
      || CASE WHEN selected=c.public_id AND NOT c.review_required AND c.expires_at>clock_timestamp() THEN
          jsonb_build_object('identity',who::text,'establishment',e.id::text,'envelope',c.code_encrypted)
         ELSE '{}'::jsonb END
    FROM public.deposit_credits c JOIN public.establishments e ON e.id=c.establishment_id
    WHERE c.client_identity_id=who AND c.status='active' AND (c.review_required OR c.expires_at>clock_timestamp())
      AND (selected IS NULL OR c.public_id=selected) AND private.portal_identity(digest)=who
    ORDER BY c.expires_at,c.id;
END $$;

CREATE OR REPLACE FUNCTION private.scrub_credit_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.notification_outbox SET status='cancelled',cancelled_at=clock_timestamp(),
    encrypted_envelope=NULL,claim_token=NULL,lease_until=NULL
    WHERE type='deposit_credit_issued' AND establishment_id=OLD.establishment_id AND booking_id=OLD.notice_booking_id
      AND status IN ('pending','processing');
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER scrub_credit_notice AFTER UPDATE ON public.deposit_credits
  FOR EACH ROW WHEN (OLD.status='active' AND (NEW.status<>'active' OR NEW.review_required))
  EXECUTE FUNCTION private.scrub_credit_notice();

CREATE OR REPLACE FUNCTION private.credit_pending(shop bigint) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT FROM public.deposit_credits WHERE establishment_id=shop AND status='active'
    AND (review_required OR expires_at>clock_timestamp()))
$$;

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
  IF NEW.type IN ('client_dni_otp','deposit_credit_issued')
     AND NEW.status IN ('sent', 'cancelled', 'dead_letter') THEN
    NEW.encrypted_envelope := NULL;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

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
    SELECT s.*, p.code AS dest, old.code AS origin FROM public.establishment_subscriptions s
    JOIN public.plans p ON p.id = s.pending_plan_id
    JOIN public.plans old ON old.id = s.plan_id
    WHERE s.pending_plan_id IS NOT NULL AND s.status = 'active' AND s.current_period_end <= now()
      AND (p_est IS NULL OR (s.establishment_id = p_est AND s.pending_request_id = p_request))
      AND p.code IN ('free','pro') AND p.max_professionals_included = 1
      AND NOT p.deposits_enabled AND (old.code = 'unlimited' OR (old.code = 'pro' AND p.code = 'free'))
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
    -- La selección del lote exige NOT p.deposits_enabled. Solo se limpia al aplicar P2.
    UPDATE public.services SET deposit_enabled=false, deposit_type=NULL, deposit_value=NULL
      WHERE establishment_id=sub.establishment_id AND deposit_enabled;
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

-- Los avisos de prueba se inspeccionan localmente. El worker nunca los envía al proveedor.

CREATE OR REPLACE FUNCTION private.notice_is_current(p_id bigint,p_token uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.is_notification_worker_context() AND EXISTS (
   SELECT FROM public.notification_outbox n JOIN public.bookings b
     ON b.establishment_id=n.establishment_id AND b.id=n.booking_id
   WHERE n.id=p_id AND n.status='processing' AND n.claim_token=p_token AND n.lease_until>statement_timestamp()
     AND b.deposit_policy_version IS NULL AND n.expected_booking_version=b.version AND (
       (n.type IN ('booking_confirmed','booking_reminder','booking_rescheduled') AND b.status='confirmed' AND b.starts_at>statement_timestamp())
       OR (n.type='booking_cancelled' AND (b.status='cancelled_by_client'
          OR (b.status='cancelled_by_professional' AND b.cancelled_at<b.starts_at)))))
$$;

CREATE OR REPLACE FUNCTION private.finish_booking(p_booking uuid, p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.bookings%ROWTYPE; actor text; shop text;
BEGIN
  SELECT * INTO b FROM public.bookings WHERE public_id=p_booking;
  IF NOT FOUND OR NOT (private.is_establishment_owner(b.establishment_id) OR
      coalesce(private.current_actor_professional_id(b.establishment_id)=b.professional_id,false)) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('tb:est:'||b.establishment_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:quota:'||b.establishment_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:agenda:'||b.professional_id,0));
  IF private.is_establishment_owner(b.establishment_id) THEN actor:='establishment_owner';
  ELSIF private.current_actor_professional_id(b.establishment_id)=b.professional_id THEN actor:='staff';
  ELSE RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
  UPDATE public.bookings SET status=p_status,version=version+1,
    cancelled_at=CASE WHEN p_status='cancelled_by_professional' THEN clock_timestamp() END
    WHERE public_id=p_booking AND status='confirmed' AND p_status IN ('cancelled_by_professional','completed','no_show')
      AND CASE WHEN p_status='cancelled_by_professional' THEN starts_at>clock_timestamp()
               ELSE ends_at<=clock_timestamp() END
    RETURNING * INTO b;
  IF NOT FOUND THEN RAISE EXCEPTION 'Estado o momento inválido' USING ERRCODE='TB409'; END IF;
  SELECT name INTO shop FROM public.establishments WHERE id=b.establishment_id;
  PERFORM private.cancel_pending_notifications(b.establishment_id,b.id,
    ARRAY['booking_confirmed','booking_reminder','booking_rescheduled'],'BOOKING_CHANGED');
  INSERT INTO public.audit_logs(actor_role,actor_user_id,establishment_id,action,target_type,target_id,metadata_json)
    VALUES(actor,private.current_actor_uid(),b.establishment_id,'booking.'||p_status,'booking',b.id::text,'{}');
  RETURN jsonb_build_object('id',b.id::text,'establishment',b.establishment_id::text,'shop',shop,
    'version',b.version,'email',b.client_email,'start',b.starts_at,'timezone',b.snapshot_timezone,
    'service',b.snapshot_service_name,'credit',private.credit_after_cancel(b));
END $$;

CREATE OR REPLACE FUNCTION private.portal_history(digest text, ref uuid, skip_rows integer)
RETURNS SETOF jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('ref',b.public_id,'version',b.version,'shop',e.name,'slug',e.slug,'professional',pr.public_id,
    'person',pr.display_name,'service',b.snapshot_service_name,'serviceId',s.public_id,'zone',b.snapshot_timezone,
    'start',b.starts_at,'end',b.ends_at,'status',b.status,'amount',b.snapshot_total_price::text,
    'payment',b.payment_status,'deposit',b.snapshot_deposit_amount::text,
    'cutoff',b.starts_at-make_interval(hours=>b.snapshot_cancellation_window_hours),
    'duration',b.snapshot_duration_minutes,'buffer',b.snapshot_buffer_minutes,'pricing',b.snapshot_pricing_mode,
    'extras',(SELECT string_agg(snapshot_name,', ' ORDER BY id) FROM public.booking_addons WHERE booking_id=b.id),
    'canCancel',b.status='confirmed' AND b.starts_at>statement_timestamp(),
    'canMove',b.status='confirmed' AND b.starts_at>statement_timestamp()
      AND b.starts_at-make_interval(hours=>b.snapshot_cancellation_window_hours)>=statement_timestamp()
      AND b.reschedule_count<e.max_reschedules_per_booking AND e.moderation_status='approved'
      AND pr.is_active AND s.is_active AND ps.is_active AND e.timezone=b.snapshot_timezone
      AND NOT c.is_blocked AND EXISTS(SELECT FROM public.establishment_subscriptions sub
        WHERE sub.establishment_id=e.id AND sub.status='active'),
    'window',b.snapshot_cancellation_window_hours)
  FROM public.bookings b JOIN public.establishments e ON e.id=b.establishment_id
    JOIN public.professionals pr ON pr.id=b.professional_id
    JOIN public.services s ON s.id=b.service_id
    JOIN public.professional_services ps ON ps.professional_id=pr.id AND ps.service_id=s.id
    JOIN public.establishment_clients c ON c.establishment_id=e.id AND c.client_dni_hash=b.client_dni_hash
  WHERE b.client_identity_id=private.current_portal_identity_id()
    AND b.client_identity_id=(SELECT private.portal_identity(digest)) AND (ref IS NULL OR b.public_id=ref)
  ORDER BY (b.starts_at>statement_timestamp() AND b.status='confirmed') DESC,
    CASE WHEN b.starts_at>statement_timestamp() THEN b.starts_at END ASC,b.starts_at DESC,b.id DESC
  LIMIT 21 OFFSET greatest(skip_rows,0)
$$;

CREATE OR REPLACE FUNCTION private.portal_manage(digest text, ref uuid, expected integer, target timestamptz, accept_loss boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.bookings%ROWTYPE; e public.establishments%ROWTYPE; who bigint;
  person text; mail text; stamp timestamptz; finish timestamptz; original timestamptz; action_name text;
BEGIN
  who:=private.portal_identity(digest);
  IF who IS NULL OR who IS DISTINCT FROM private.current_portal_identity_id() THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  SELECT * INTO b FROM public.bookings WHERE public_id=ref AND client_identity_id=who;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('tb:est:'||b.establishment_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:quota:'||b.establishment_id,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:agenda:'||b.professional_id,0));
  SELECT * INTO b FROM public.bookings WHERE public_id=ref AND client_identity_id=who FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
  SELECT i.email_normalized INTO mail FROM private.client_identities i JOIN private.portal_sessions sess
    ON sess.identity_id=i.id WHERE i.id=who AND sess.token_hash=digest AND sess.expires_at>clock_timestamp()
    AND i.revoked_at IS NULL AND sess.revoked_at IS NULL FOR SHARE OF i,sess;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sesión inválida' USING ERRCODE='42501'; END IF;
  IF b.version=expected+1 AND ((target IS NULL AND b.status='cancelled_by_client')
    OR (target=b.starts_at AND b.status='confirmed' AND b.reschedule_count>0)) THEN
    RETURN jsonb_build_object('replayed',true); END IF;
  SELECT * INTO e FROM public.establishments WHERE id=b.establishment_id;
  SELECT display_name INTO person FROM public.professionals WHERE id=b.professional_id;
  stamp:=clock_timestamp();
  original:=b.starts_at;
  IF b.version IS DISTINCT FROM expected OR b.status<>'confirmed' OR b.starts_at<=stamp
    THEN RAISE EXCEPTION 'Reserva modificada' USING ERRCODE='TB409'; END IF;
  IF target IS NULL THEN
    IF b.payment_status<>'none' AND stamp>original-make_interval(hours=>b.snapshot_cancellation_window_hours)
       AND accept_loss IS NOT TRUE THEN RAISE EXCEPTION 'Confirmá la pérdida de la seña' USING ERRCODE='TB409'; END IF;
    action_name:='booking.cancelled_by_client';
    UPDATE public.bookings SET status='cancelled_by_client',cancelled_at=stamp,version=version+1
      WHERE id=b.id RETURNING * INTO b;
  ELSE
    action_name:='booking.rescheduled';
    finish:=target+make_interval(mins=>b.snapshot_duration_minutes+b.snapshot_buffer_minutes);
    IF NOT isfinite(target) OR target=original OR extract(second FROM target)<>0
      OR original-make_interval(hours=>b.snapshot_cancellation_window_hours)<stamp
      OR b.reschedule_count>=e.max_reschedules_per_booking OR e.moderation_status<>'approved'
      OR e.timezone<>b.snapshot_timezone
      OR target<stamp+make_interval(mins=>e.min_booking_notice_minutes)
      OR (target AT TIME ZONE e.timezone)::date>(stamp AT TIME ZONE e.timezone)::date+e.max_booking_advance_days
      OR NOT EXISTS(SELECT FROM public.establishment_subscriptions WHERE establishment_id=e.id AND status='active')
      OR NOT EXISTS(SELECT FROM public.professional_services ps JOIN public.professionals pr ON pr.id=ps.professional_id
        JOIN public.services s ON s.id=ps.service_id WHERE ps.professional_id=b.professional_id
        AND ps.service_id=b.service_id AND ps.is_active AND pr.is_active AND s.is_active)
      OR EXISTS(SELECT FROM public.establishment_clients WHERE establishment_id=e.id AND client_dni_hash=b.client_dni_hash AND is_blocked)
      OR NOT private.slot_fits(b.professional_id,target,finish,e.timezone,e.slot_interval_minutes)
      THEN RAISE EXCEPTION 'Horario no permitido' USING ERRCODE='TB409'; END IF;
    UPDATE public.bookings SET status='expired',version=version+1 WHERE professional_id=b.professional_id
      AND status='pending_payment' AND hold_expires_at<=stamp;
    -- La exclusión GiST verifica el nuevo rango sin contar dos veces la propia reserva.
    UPDATE public.bookings SET starts_at=target,ends_at=finish,reschedule_count=reschedule_count+1,version=version+1
      WHERE id=b.id RETURNING * INTO b;
  END IF;
  PERFORM private.cancel_pending_notifications(e.id,b.id,
    ARRAY['booking_confirmed','booking_reminder','booking_rescheduled'],'BOOKING_CHANGED');
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('client_dni_session',e.id,action_name,'booking',b.id::text,jsonb_build_object('version',b.version));
  RETURN jsonb_build_object('id',b.id::text,'establishment',e.id::text,'shop',e.name,'person',person,
    'service',b.snapshot_service_name,'email',mail,'timezone',b.snapshot_timezone,'version',b.version,
    'credit',private.credit_after_cancel(b),'original',original,'start',b.starts_at,'now',floor(extract(epoch FROM stamp)*1000),'replayed',false);
END $$;

CREATE OR REPLACE FUNCTION private.portal_manage(digest text, ref uuid, expected integer, target timestamptz)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT private.portal_manage(digest,ref,expected,target,false)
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
    RETURN jsonb_build_object('reference',old_booking.public_id,'replayed',true);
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
    IF j ? 'creditHash' THEN
      SELECT id INTO selected FROM public.deposit_credits
        WHERE establishment_id=local_id AND client_identity_id=who AND client_dni_hash=j->>'dniHash'
        AND code_hash=j->>'creditHash' AND status='active' AND NOT review_required AND expires_at>clock_timestamp()
        FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Crédito inválido' USING ERRCODE='TB409'; END IF;
      pay:='covered_by_credit';
    END IF;
    IF private.portal_identity(digest) IS DISTINCT FROM who THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501'; END IF;
  END IF;
  INSERT INTO public.bookings(establishment_id,professional_id,service_id,source,request_id,request_hash,
    client_dni_hash,client_name,client_email,client_phone,starts_at,ends_at,status,created_at,quota_month,
    snapshot_timezone,snapshot_service_name,snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,
    snapshot_base_price,snapshot_addons_total,snapshot_total_price,snapshot_cancellation_window_hours,
    client_identity_id,payment_status,snapshot_deposit_amount,deposit_policy_version)
    VALUES(local_id,pro_id,sid,source_kind,req,j->>'fingerprint',j->>'dniHash',j->>'name',j->>'email',j->>'phone',
      t,finish,'confirmed',stamp,month_local,offer.timezone,offer.name,offer.pricing_mode,occupied-offer.buffer,
      offer.buffer,offer.price,extra_cost,offer.price+extra_cost,offer.cancellation_window_hours,
      who,pay,amount,CASE WHEN who IS NOT NULL THEN 'p3-local-v1' END)
    RETURNING id,public_id INTO bid,ref;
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
    'shop',offer.shop,'person',offer.display_name,'service',offer.name,'timezone',offer.timezone,
    'address',offer.address_line,'now',floor(extract(epoch FROM stamp)*1000));
END $$;

CREATE OR REPLACE FUNCTION private.reserve_slot(j jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT private.reserve_slot_core(j,NULL)
$$;
CREATE OR REPLACE FUNCTION private.portal_reserve(digest text,j jsonb)
RETURNS jsonb LANGUAGE sql STRICT SECURITY DEFINER SET search_path='' AS $$
  SELECT private.reserve_slot_core(j,digest)
$$;

DO $$ DECLARE f record; r text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature,p.proname AS name FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.proname IN
    ('sandbox_deposit','check_credit_delivery','seal_credit','credit_after_cancel','review_credits','expire_credits',
     'portal_credits','scrub_credit_notice','credit_pending','portal_manage','reserve_slot_core','portal_reserve')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_portal','turnosbahia_worker','turnosbahia_app') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r);
    END LOOP;
    IF f.name IN ('portal_manage','portal_credits','portal_reserve') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_portal',f.signature);
    ELSIF f.name IN ('sandbox_deposit','seal_credit') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_app',f.signature);
    END IF;
  END LOOP;
END $$;
