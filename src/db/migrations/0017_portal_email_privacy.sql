-- Los desafíos no duplican los correos de las reservas ni persisten el destino propuesto.
CREATE OR REPLACE FUNCTION private.portal_email_hash(cid uuid, address text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
  SELECT encode(sha256(convert_to(cid::text||':'||address,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION private.portal_email_hash(uuid,text) FROM PUBLIC,turnosbahia_app,turnosbahia_portal;
DO $$ BEGIN
  IF EXISTS(SELECT FROM pg_attribute WHERE attrelid='private.dni_verification_challenges'::regclass
    AND attname='email_normalized' AND NOT attisdropped) THEN
    ALTER TABLE private.dni_verification_challenges RENAME COLUMN email_normalized TO email_hash;
    ALTER TABLE private.dni_verification_challenges RENAME COLUMN new_email TO new_email_hash;
    UPDATE private.dni_verification_challenges SET email_hash=private.portal_email_hash(id,email_hash),
      new_email_hash=private.portal_email_hash(id,new_email_hash);
    ALTER TABLE private.dni_verification_challenges ADD CONSTRAINT portal_email_fingerprints
      CHECK(email_hash ~ '^[a-f0-9]{64}$' AND (new_email_hash IS NULL OR new_email_hash ~ '^[a-f0-9]{64}$'));
  END IF;
END $$;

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
    (id,purpose,scope_hash,dni_hash,email_hash,new_email_hash,booking_id,identity_id,session_hash,otp_hash,expires_at)
    VALUES(cid,purpose_key,scope_key,dni,private.portal_email_hash(cid,mail),
      private.portal_email_hash(cid,replacement),booking,who,digest,commitment,clock_timestamp()+interval '10 minutes');
  RETURN true;
END $$;

-- Se reemplaza de forma transaccional la firma de consumo anterior.
DROP FUNCTION IF EXISTS private.portal_consume(uuid,text,text,text);
CREATE OR REPLACE FUNCTION private.portal_consume(cid uuid, candidate text, digest text, previous text, replacement text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c private.dni_verification_challenges%ROWTYPE; who bigint; mail text;
BEGIN
  SELECT * INTO c FROM private.dni_verification_challenges WHERE id=cid FOR UPDATE;
  IF NOT FOUND OR c.consumed_at IS NOT NULL OR c.attempts>=5 OR c.expires_at<=clock_timestamp() THEN RETURN false; END IF;
  IF encode(sha256(convert_to(candidate,'UTF8')),'hex') IS DISTINCT FROM c.otp_hash
    OR private.portal_email_hash(cid,replacement) IS DISTINCT FROM c.new_email_hash
    OR (c.purpose='change' AND (previous IS DISTINCT FROM c.session_hash OR private.portal_identity(previous) IS DISTINCT FROM c.identity_id)) THEN
    UPDATE private.dni_verification_challenges SET attempts=attempts+1,
      consumed_at=CASE WHEN attempts=4 THEN clock_timestamp() END WHERE id=cid;
    RETURN false;
  END IF;
  UPDATE private.dni_verification_challenges SET consumed_at=clock_timestamp() WHERE id=cid;
  IF c.purpose='link' THEN
    SELECT client_email INTO mail FROM public.bookings WHERE id=c.booking_id
      AND client_dni_hash=c.dni_hash AND client_identity_id IS NULL;
    IF NOT FOUND OR private.portal_email_hash(cid,mail) IS DISTINCT FROM c.email_hash THEN RETURN false; END IF;
    INSERT INTO private.client_identities(dni_hash,email_normalized) VALUES(c.dni_hash,mail)
      ON CONFLICT(dni_hash,email_normalized) DO NOTHING;
  ELSE
    SELECT email_normalized INTO mail FROM private.client_identities WHERE id=c.identity_id;
    IF NOT FOUND OR private.portal_email_hash(cid,mail) IS DISTINCT FROM c.email_hash THEN RETURN false; END IF;
  END IF;
  SELECT id INTO who FROM private.client_identities WHERE dni_hash=c.dni_hash AND email_normalized=mail
    AND revoked_at IS NULL AND (c.purpose='link' OR id=c.identity_id) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF c.purpose='link' THEN
    UPDATE public.bookings SET client_identity_id=who WHERE id=c.booking_id AND client_identity_id IS NULL
      AND client_dni_hash=c.dni_hash AND client_email=mail;
    IF NOT FOUND THEN RETURN false; END IF;
  ELSIF c.purpose='change' THEN
    PERFORM 1 FROM private.portal_sessions WHERE token_hash=previous AND identity_id=who
      AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    BEGIN
      UPDATE private.client_identities SET email_normalized=replacement,verified_at=clock_timestamp() WHERE id=who;
    EXCEPTION WHEN unique_violation THEN RETURN false; END;
    UPDATE private.portal_sessions SET revoked_at=clock_timestamp() WHERE identity_id=who AND revoked_at IS NULL;
    INSERT INTO public.audit_logs(actor_role,action,target_type,target_id)
      VALUES('client_dni_session','portal.email_changed','client_identity',who::text);
  END IF;
  INSERT INTO private.portal_sessions(token_hash,identity_id,expires_at)
    VALUES(digest,who,clock_timestamp()+interval '30 minutes');
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION private.portal_consume(uuid,text,text,text,text) FROM PUBLIC,turnosbahia_portal;
GRANT EXECUTE ON FUNCTION private.portal_consume(uuid,text,text,text,text) TO turnosbahia_app;
