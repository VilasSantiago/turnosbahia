-- Fase 6. Mantener las referencias históricas y el control de generación para nuevas acreditaciones.
CREATE INDEX IF NOT EXISTS mp_unresolved_incidents ON public.payment_incidents(establishment_id)
  WHERE status<>'resolved';

-- Recuperar solo eventos históricos ya asociados con un pago aplicado, sin incidencia registrada.
-- El worker debe volver a verificar el recurso y disponer de una cuenta activa del receptor.
UPDATE public.webhook_events w SET status='received',processed_at=NULL,next_run_at=clock_timestamp()
  FROM public.payments p JOIN public.payment_attempts a ON a.id=p.attempt_id
    JOIN public.mp_accounts m ON m.establishment_id=p.establishment_id
  WHERE w.status='review' AND w.processed_at IS NOT NULL AND w.attempts<8
    AND p.provider=w.provider AND p.mp_payment_id=w.resource_id AND p.applied_at IS NOT NULL
    AND w.account_context=a.expected_collector_id AND a.account_generation<>m.generation
    AND a.reconciliation_status='resolved'
    AND NOT EXISTS(SELECT FROM public.payment_incidents WHERE payment_id=p.id);

-- Rechazos definitivos anteriores sin evidencia financiera, incluso si llegaron al límite del cron.
UPDATE public.payment_attempts a SET reconciliation_status='resolved'
  WHERE status='rejected' AND reconciliation_status<>'resolved' AND mp_preference_id IS NULL
    AND NOT EXISTS(SELECT FROM public.payments p WHERE p.attempt_id=a.id);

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
  UPDATE public.payment_attempts SET status=outcome,mp_preference_id=pid,checkout_url=destination,
    reconciliation_status=CASE WHEN outcome='rejected' AND reconciliation_status='pending'
      THEN 'resolved' ELSE reconciliation_status END
    WHERE booking_id=b.id AND status='created' AND outcome IN ('pending','uncertain','rejected');
  IF NOT FOUND THEN RETURN false; END IF;
  IF outcome='rejected' THEN
    UPDATE public.bookings SET status='expired',version=version+1 WHERE id=b.id;
  END IF;
  RETURN true;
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
  ELSIF op='invalidate' AND gen=a.generation AND a.refresh_claim=(j->>'claim')::uuid
    AND a.refresh_until>clock_timestamp() THEN
    UPDATE public.mp_accounts SET status='error',tokens=NULL,refresh_claim=NULL,refresh_until=NULL
      WHERE establishment_id=a.establishment_id;
    INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
      VALUES('system',a.establishment_id,'mp.refresh_rejected','establishment',a.establishment_id::text,'{}');
    RETURN '{}'::jsonb;
  ELSIF op='refresh' AND gen=a.generation AND a.refresh_claim=(j->>'claim')::uuid AND a.refresh_until>clock_timestamp() THEN
    UPDATE public.mp_accounts SET tokens=j->'tokens',token_expires_at=clock_timestamp()+make_interval(secs=>(j->>'ttl')::int),
      refresh_claim=NULL,refresh_until=NULL WHERE establishment_id=a.establishment_id;
    RETURN '{}'::jsonb;
  ELSE RAISE EXCEPTION 'Renovación descartada' USING ERRCODE='TB409'; END IF;
END $$;

CREATE OR REPLACE FUNCTION private.mp_receive(j jsonb,origin text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.mp_worker();
  -- Acusar recibo tras persistir un webhook firmado aunque la cuenta conocida esté desconectada.
  -- Nunca elegir una cuenta para acreditar basándose solo en el cuerpo recibido.
  IF origin='signed_webhook' THEN
    IF NOT EXISTS(SELECT FROM public.mp_accounts WHERE mp_user_id=j->>'collector')
      AND NOT EXISTS(SELECT FROM public.payments p JOIN public.payment_attempts a ON a.id=p.attempt_id
        WHERE p.provider='mp' AND p.mp_payment_id=j->>'resource' AND a.expected_collector_id=j->>'collector')
      THEN RETURN; END IF;
    origin:='webhook';
  ELSIF NOT EXISTS(SELECT FROM public.mp_accounts WHERE mp_user_id=j->>'collector' AND status='active')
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
    EXISTS(SELECT FROM public.mp_accounts m WHERE m.mp_user_id=account_context AND m.status='active') AND
    ((status IN ('received','failed') AND next_run_at<=clock_timestamp()) OR
     (status='processing' AND lease_until<=clock_timestamp()))
    ORDER BY next_run_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.webhook_events SET status='processing',claim=gen_random_uuid(),attempts=attempts+1,
    lease_until=clock_timestamp()+interval '45 seconds' WHERE id=e.id RETURNING * INTO e;
  RETURN jsonb_build_object('id',e.id::text,'collector',e.account_context,'resource',e.resource_id,'claim',e.claim);
END $$;

-- Priorizar los resultados inciertos. next_check identifica la consulta HTTP en curso.
CREATE OR REPLACE FUNCTION private.mp_due() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.payment_attempts%ROWTYPE; stamp timestamptz:=clock_timestamp(); due timestamptz;
BEGIN
  PERFORM private.mp_worker();
  SELECT * INTO a FROM public.payment_attempts WHERE reconciliation_status='pending'
    AND status<>'rejected' AND next_check<=stamp
    ORDER BY (status='expired' AND mp_preference_id IS NOT NULL),next_check,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  due:=stamp+CASE
    WHEN a.status<>'expired' OR a.created_at>stamp-interval '1 hour' THEN interval '10 minutes'
    WHEN a.created_at>stamp-interval '6 hours' THEN interval '30 minutes'
    WHEN a.created_at>stamp-interval '24 hours' THEN interval '2 hours'
    ELSE interval '6 hours' END;
  UPDATE public.payment_attempts SET next_check=due WHERE id=a.id;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',a.establishment_id,'mp.reconcile','attempt',a.id::text,'{}');
  RETURN jsonb_build_object('reference',a.external_reference,'generation',coalesce(
    (SELECT m.generation FROM public.mp_accounts m WHERE m.establishment_id=a.establishment_id
      AND m.mp_user_id=a.expected_collector_id AND m.status='active'),a.account_generation),
    'collector',a.expected_collector_id,'fence',due);
END $$;

CREATE OR REPLACE FUNCTION private.mp_search_result(ref uuid,fence timestamptz,outcome text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.payment_attempts%ROWTYPE; result text;
BEGIN
  PERFORM private.mp_worker();
  SELECT * INTO a FROM public.payment_attempts WHERE external_reference=ref AND next_check=fence
    AND reconciliation_status='pending' AND status='expired' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF outcome='empty' AND a.mp_preference_id IS NOT NULL
    AND EXISTS(SELECT FROM public.bookings WHERE id=a.booking_id AND status='expired'
      AND hold_expires_at<=clock_timestamp()-interval '24 hours')
    AND NOT EXISTS(SELECT FROM public.payments WHERE attempt_id=a.id) THEN
    result:='resolved';
  ELSIF outcome IN ('empty','failed') AND a.created_at<=clock_timestamp()-interval '7 days' THEN
    result:='review';
  ELSE RETURN;
  END IF;
  UPDATE public.payment_attempts SET reconciliation_status=result,checkout_url=NULL WHERE id=a.id;
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('system',a.establishment_id,'mp.search_'||result,'attempt',a.id::text,jsonb_build_object('outcome',outcome));
END $$;

REVOKE ALL ON FUNCTION private.mp_search_result(uuid,timestamptz,text) FROM PUBLIC,turnosbahia_portal;
DO $$ DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION private.mp_search_result(uuid,timestamptz,text) FROM %I',r);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION private.mp_search_result(uuid,timestamptz,text) TO turnosbahia_app;

CREATE OR REPLACE FUNCTION private.mp_apply(eid bigint,fence uuid,gen uuid,j jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ev public.webhook_events%ROWTYPE; a public.payment_attempts%ROWTYPE; b public.bookings%ROWTYPE;
  p public.payments%ROWTYPE; c public.deposit_credits%ROWTYPE; offer record; stamp timestamptz; mail text;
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
    AND expected_collector_id=ev.account_context;
  -- Una reversión sin referencia solo puede afectar al pago ya identificado de ese receptor.
  -- Nunca acreditar reservas nuevas por esta vía.
  IF a.id IS NULL AND coalesce(j->>'reference','')='' AND
     (state IN ('charged_back','refunded','in_mediation') OR (j->>'refunded')::numeric>0) THEN
    SELECT t.* INTO a FROM public.payment_attempts t JOIN public.payments known ON known.attempt_id=t.id
      WHERE known.provider=ev.provider AND known.mp_payment_id=ev.resource_id AND known.applied_at IS NOT NULL
        AND t.expected_collector_id=ev.account_context;
  END IF;
  IF a.id IS NULL THEN
    event_state:=CASE WHEN coalesce(j->>'reference','')='' THEN 'ignored' ELSE 'review' END;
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
      ELSIF p.applied_at IS NOT NULL THEN
        event_state:='ignored';
      ELSIF state<>'approved' THEN
        event_state:='ignored';
        IF a.reconciliation_status='pending' AND a.status='expired' AND a.created_at<=stamp-interval '7 days' THEN
          UPDATE public.payment_attempts SET reconciliation_status=CASE
            WHEN state IN ('rejected','cancelled') AND NOT EXISTS(SELECT FROM public.payments other
              WHERE other.attempt_id=a.id AND other.id<>p.id AND other.status NOT IN ('rejected','cancelled'))
            THEN 'resolved' ELSE 'review' END WHERE id=a.id;
        END IF;
      ELSIF EXISTS(SELECT FROM public.payments WHERE booking_id=b.id AND applied_at IS NOT NULL) THEN
        reason:='duplicate_payment';
      ELSIF a.account_generation IS DISTINCT FROM gen THEN
        reason:='generation_mismatch';
      ELSIF a.reconciliation_status='review' OR a.status='rejected' OR b.status NOT IN ('expired','pending_payment')
        OR b.payment_status<>'pending' OR b.starts_at<=stamp OR (b.status='expired' AND b.hold_expires_at>stamp) THEN
        reason:='inadmissible';
      ELSE
        -- El cambio de correo por doble OTP y la escritura en outbox quedan serializados.
        SELECT email_normalized INTO mail FROM private.client_identities
          WHERE id=b.client_identity_id AND revoked_at IS NULL FOR SHARE;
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
            AND mail IS NOT NULL
          FOR SHARE OF m;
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
              'establishment',b.establishment_id::text,'email',mail,'expires',c.expires_at);
          END;
          UPDATE public.payment_attempts SET status=CASE WHEN collision THEN 'late_conflict' ELSE 'approved' END,
            reconciliation_status='resolved',checkout_url=NULL WHERE id=a.id;
          result:=jsonb_build_object('id',b.id::text,'establishment',b.establishment_id::text,'shop',offer.name,
            'service',b.snapshot_service_name,'person',offer.display_name,'address',offer.address_line,
            'timezone',b.snapshot_timezone,'reference',b.public_id,'version',b.version,'email',mail,
            'start',b.starts_at,'credit',delivery,'now',floor(extract(epoch FROM stamp)*1000));
        END IF;
      END IF;
      IF p.applied_at IS NULL OR reason='reversal' THEN UPDATE public.payments SET status=state WHERE id=p.id; END IF;
      IF reason IS NOT NULL THEN
        INSERT INTO public.payment_incidents(establishment_id,payment_id,reason) VALUES(b.establishment_id,p.id,reason)
          ON CONFLICT DO NOTHING;
        UPDATE public.payment_attempts SET reconciliation_status='review',checkout_url=NULL WHERE id=a.id;
        -- Sincroniza también con la restitución concurrente de un canje.
        PERFORM 1 FROM public.deposit_credits WHERE origin_booking_id=b.id FOR UPDATE;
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
      jsonb_build_object('booking',b.id,'review',c.review_required));
  IF c.status='expired' THEN RETURN NULL; END IF;
  IF c.review_required THEN RETURN jsonb_build_object('review',true); END IF;
  RETURN jsonb_build_object('identity',b.client_identity_id::text,'credit',c.public_id,'establishment',b.establishment_id::text,
    'email',mail,'expires',c.expires_at);
END $$;
