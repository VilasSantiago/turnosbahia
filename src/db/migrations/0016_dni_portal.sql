-- 5A. Identidades verificadas por par, sin acceso directo desde el rol web.
CREATE TABLE IF NOT EXISTS private.client_identities (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dni_hash text NOT NULL CHECK (dni_hash ~ '^[a-f0-9]{64}$'),
  email_normalized text NOT NULL CHECK (email_normalized=lower(email_normalized)),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  UNIQUE(dni_hash,email_normalized), UNIQUE(id,dni_hash)
);
CREATE TABLE IF NOT EXISTS private.portal_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  identity_id bigint NOT NULL REFERENCES private.client_identities(id),
  expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS portal_sessions_identity ON private.portal_sessions(identity_id);
CREATE INDEX IF NOT EXISTS portal_sessions_expiry ON private.portal_sessions(expires_at);
ALTER TABLE public.bookings DROP CONSTRAINT IF EXISTS bookings_client_identity_id_check;
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.bookings'::regclass AND conname='booking_verified_pair') THEN
    ALTER TABLE public.bookings ADD CONSTRAINT booking_verified_pair FOREIGN KEY(client_identity_id,client_dni_hash)
      REFERENCES private.client_identities(id,dni_hash);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS portal_bookings ON public.bookings(client_identity_id,starts_at DESC,id DESC)
  WHERE client_identity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS private.dni_verification_challenges (
  id uuid PRIMARY KEY, purpose text NOT NULL CHECK (purpose IN ('link','login','change')),
  scope_hash text NOT NULL, dni_hash text NOT NULL,
  email_normalized text NOT NULL, new_email text,
  booking_id bigint REFERENCES public.bookings(id),
  identity_id bigint REFERENCES private.client_identities(id),
  session_hash text, otp_hash text NOT NULL, attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at timestamptz NOT NULL, consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((purpose='link')=(booking_id IS NOT NULL)),
  CHECK ((purpose='change')=(new_email IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS portal_otp_active ON private.dni_verification_challenges(scope_hash) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS portal_otp_expiry ON private.dni_verification_challenges(expires_at);
CREATE INDEX IF NOT EXISTS portal_otp_identity ON private.dni_verification_challenges(identity_id);
CREATE INDEX IF NOT EXISTS portal_otp_booking ON private.dni_verification_challenges(booking_id);
DO $$ DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_identities','portal_sessions','dni_verification_challenges'] LOOP
    EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_portal','turnosbahia_app','turnosbahia_worker') LOOP
      EXECUTE format('REVOKE ALL ON private.%I FROM %I',t,r);
    END LOOP;
    EXECUTE format('DROP POLICY IF EXISTS portal_maintenance ON private.%I',t);
    EXECUTE format('CREATE POLICY portal_maintenance ON private.%I FOR ALL TO turnosbahia_migrator USING(true) WITH CHECK(true)',t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.portal_identity(digest text)
RETURNS bigint LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
  SELECT s.identity_id FROM private.portal_sessions s JOIN private.client_identities i ON i.id=s.identity_id
    WHERE s.token_hash=digest AND s.revoked_at IS NULL AND i.revoked_at IS NULL AND s.expires_at>clock_timestamp()
$$;
CREATE OR REPLACE FUNCTION private.portal_logout(digest text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  UPDATE private.portal_sessions SET revoked_at=clock_timestamp() WHERE token_hash=digest AND revoked_at IS NULL
$$;

-- Un reenvío anula únicamente el desafío de la misma operación y sus correos aún pendientes.
CREATE OR REPLACE FUNCTION private.portal_start(cid uuid, scope_key text, dni text, mail text, ref uuid,
  replacement text, digest text, commitment text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE booking bigint; who bigint; purpose_key text; prev uuid;
BEGIN
  DELETE FROM private.dni_verification_challenges WHERE id IN
    (SELECT id FROM private.dni_verification_challenges WHERE expires_at<now() ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED);
  DELETE FROM private.portal_sessions WHERE token_hash IN
    (SELECT token_hash FROM private.portal_sessions WHERE expires_at<now() ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED);
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:otp:'||scope_key,0));
  IF ref IS NOT NULL THEN
    purpose_key:='link';
    SELECT id INTO booking FROM public.bookings WHERE public_id=ref AND client_identity_id IS NULL
      AND client_dni_hash=dni AND client_email=mail;
    IF NOT FOUND OR replacement IS NOT NULL THEN RETURN false; END IF;
  ELSE
    SELECT id INTO who FROM private.client_identities WHERE dni_hash=dni AND email_normalized=mail AND revoked_at IS NULL;
    IF NOT FOUND THEN RETURN false; END IF;
    purpose_key:='login';
    IF replacement IS NOT NULL THEN
      purpose_key:='change';
      IF private.portal_identity(digest) IS DISTINCT FROM who OR
        EXISTS(SELECT FROM private.client_identities WHERE dni_hash=dni AND email_normalized=replacement)
        THEN RETURN false; END IF;
    END IF;
  END IF;
  UPDATE private.dni_verification_challenges SET consumed_at=clock_timestamp()
    WHERE scope_hash=scope_key AND consumed_at IS NULL RETURNING id INTO prev;
  IF prev IS NOT NULL THEN
    UPDATE public.notification_outbox SET status='cancelled',cancelled_at=clock_timestamp(),encrypted_envelope=NULL
      WHERE status='pending' AND idempotency_key IN ('portal:'||prev||':current','portal:'||prev||':new');
  END IF;
  INSERT INTO private.dni_verification_challenges
    (id,purpose,scope_hash,dni_hash,email_normalized,new_email,booking_id,identity_id,session_hash,otp_hash,expires_at)
    VALUES(cid,purpose_key,scope_key,dni,mail,replacement,booking,who,digest,commitment,clock_timestamp()+interval '10 minutes');
  RETURN true;
END $$;

-- El verificador compara en tiempo constante. Solo ve un compromiso SHA-256 del HMAC.
CREATE OR REPLACE FUNCTION private.portal_attempt(cid uuid)
RETURNS TABLE(scope_key text,expected text) LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT scope_hash,otp_hash FROM private.dni_verification_challenges
    WHERE id=cid AND consumed_at IS NULL AND attempts<5 AND expires_at>clock_timestamp() FOR UPDATE
$$;

CREATE OR REPLACE FUNCTION private.portal_consume(cid uuid, candidate text, digest text, previous text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c private.dni_verification_challenges%ROWTYPE; who bigint;
BEGIN
  SELECT * INTO c FROM private.dni_verification_challenges WHERE id=cid FOR UPDATE;
  IF NOT FOUND OR c.consumed_at IS NOT NULL OR c.attempts>=5 OR c.expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF encode(sha256(convert_to(candidate,'UTF8')),'hex') IS DISTINCT FROM c.otp_hash
    OR (c.purpose='change' AND (previous IS DISTINCT FROM c.session_hash OR private.portal_identity(previous) IS DISTINCT FROM c.identity_id)) THEN
    UPDATE private.dni_verification_challenges SET attempts=attempts+1,
      consumed_at=CASE WHEN attempts=4 THEN clock_timestamp() END WHERE id=cid;
    RETURN false;
  END IF;
  UPDATE private.dni_verification_challenges SET consumed_at=clock_timestamp() WHERE id=cid;
  IF c.purpose='link' THEN
    INSERT INTO private.client_identities(dni_hash,email_normalized) VALUES(c.dni_hash,c.email_normalized)
      ON CONFLICT(dni_hash,email_normalized) DO NOTHING;
  END IF;
  SELECT id INTO who FROM private.client_identities WHERE dni_hash=c.dni_hash AND email_normalized=c.email_normalized
    AND revoked_at IS NULL AND (c.purpose='link' OR id=c.identity_id) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF c.purpose='link' THEN
    UPDATE public.bookings SET client_identity_id=who WHERE id=c.booking_id AND client_identity_id IS NULL
      AND client_dni_hash=c.dni_hash AND client_email=c.email_normalized;
    IF NOT FOUND THEN RETURN false; END IF;
  ELSIF c.purpose='change' THEN
    PERFORM 1 FROM private.portal_sessions WHERE token_hash=previous AND identity_id=who
      AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    BEGIN
      UPDATE private.client_identities SET email_normalized=c.new_email,verified_at=clock_timestamp() WHERE id=who;
    EXCEPTION WHEN unique_violation THEN RETURN false; END;
    UPDATE private.portal_sessions SET revoked_at=clock_timestamp() WHERE identity_id=who AND revoked_at IS NULL;
    INSERT INTO public.audit_logs(actor_role,action,target_type,target_id)
      VALUES('client_dni_session','portal.email_changed','client_identity',who::text);
  END IF;
  INSERT INTO private.portal_sessions(token_hash,identity_id,expires_at)
    VALUES(digest,who,clock_timestamp()+interval '30 minutes');
  RETURN true;
END $$;

-- Una vinculación no cambia el estado, la versión ni los avisos de la reserva.
CREATE OR REPLACE FUNCTION private.guard_booking_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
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

-- La identidad local por sí sola no otorga acceso. Se vuelve a verificar la sesión opaca.
CREATE OR REPLACE FUNCTION private.portal_history(digest text, ref uuid, skip_rows integer)
RETURNS SETOF jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('ref',b.public_id,'version',b.version,'shop',e.name,'slug',e.slug,'professional',pr.public_id,
    'person',pr.display_name,'service',b.snapshot_service_name,'serviceId',s.public_id,'zone',b.snapshot_timezone,
    'start',b.starts_at,'end',b.ends_at,'status',b.status,'amount',b.snapshot_total_price::text,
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

CREATE OR REPLACE FUNCTION private.portal_manage(digest text, ref uuid, expected integer, target timestamptz)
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
  IF b.version IS DISTINCT FROM expected OR b.status<>'confirmed' OR b.starts_at<=stamp OR b.payment_status<>'none'
    THEN RAISE EXCEPTION 'Reserva modificada' USING ERRCODE='TB409'; END IF;
  IF target IS NULL THEN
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
    'original',original,'start',b.starts_at,'now',floor(extract(epoch FROM stamp)*1000),'replayed',false);
END $$;

DO $$ DECLARE f record; r text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature,p.proname AS name FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.proname IN
    ('portal_identity','portal_logout','portal_start','portal_attempt','portal_consume','portal_history','portal_manage')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_portal','turnosbahia_worker','turnosbahia_app') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f.signature,r);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f.signature,
      CASE WHEN f.name IN ('portal_history','portal_manage') THEN 'turnosbahia_portal' ELSE 'turnosbahia_app' END);
  END LOOP;
END $$;
