-- 5B-M01. Un saldo en revisión conserva el derecho, nunca el instrumento de canje.
CREATE OR REPLACE FUNCTION private.check_credit_delivery() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT FROM public.deposit_credits c WHERE c.id=NEW.id AND c.status='active' AND NOT c.review_required
    AND (c.code_encrypted IS NULL OR NOT EXISTS(SELECT FROM public.notification_outbox n
      WHERE n.establishment_id=c.establishment_id AND n.booking_id=c.notice_booking_id
        AND n.type='deposit_credit_issued' AND n.expected_booking_version IS NOT NULL AND n.expires_at=date_trunc('milliseconds',c.expires_at)))) THEN
    RAISE EXCEPTION 'Entrega de crédito incompleta' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION private.seal_credit(ref uuid,mac text,suffix text,envelope jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- Solo existe una fila sin sellar en la propia transacción de cancelación.
  UPDATE public.deposit_credits SET code_hash=mac,code_last4=suffix,code_encrypted=envelope
    WHERE public_id=ref AND status='active' AND NOT review_required AND code_encrypted IS NULL AND code_hash IS NULL;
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
  IF c.review_required THEN RETURN jsonb_build_object('review',true); END IF;
  RETURN jsonb_build_object('identity',b.client_identity_id::text,'credit',c.public_id,'establishment',b.establishment_id::text,
    'email',mail,'expires',c.expires_at);
END $$;

CREATE OR REPLACE FUNCTION private.review_credits() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE local_id bigint;
BEGIN
  IF TG_TABLE_NAME='establishments' THEN local_id:=NEW.id; ELSE local_id:=NEW.establishment_id; END IF;
  WITH affected AS (
    UPDATE public.deposit_credits SET review_required=true,code_encrypted=NULL,code_hash=NULL,code_last4=NULL WHERE establishment_id=local_id AND status='active'
      AND NOT review_required AND expires_at>clock_timestamp() RETURNING id)
  INSERT INTO public.audit_logs(actor_role,establishment_id,action,target_type,target_id,metadata_json)
    SELECT 'system',local_id,'credit.review','credit',id::text,'{}' FROM affected;
  RETURN NEW;
END $$;

-- También dispara scrub_credit_notice en las filas afectadas por 0018.
UPDATE public.deposit_credits SET code_encrypted=NULL,code_hash=NULL,code_last4=NULL
  WHERE review_required AND status='active' AND (code_encrypted IS NOT NULL OR code_hash IS NOT NULL);
SET CONSTRAINTS public.validate_credit_delivery IMMEDIATE;
SET CONSTRAINTS public.validate_credit_delivery DEFERRED;
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.deposit_credits'::regclass AND conname='credit_review_no_code') THEN
    ALTER TABLE public.deposit_credits ADD CONSTRAINT credit_review_no_code CHECK (
      NOT review_required OR (code_encrypted IS NULL AND code_hash IS NULL AND code_last4 IS NULL));
  END IF;
END $$;

-- 5B-L02. El índice parcial solo cubre saldos activos.
CREATE INDEX IF NOT EXISTS credits_establishment_fk ON public.deposit_credits(establishment_id);

-- 5B-M02. Se evalúa antes de LIMIT y de nuevo bajo el bloqueo exclusivo del local.
CREATE INDEX IF NOT EXISTS booking_deposit_obligation ON public.bookings(establishment_id)
  WHERE status IN ('confirmed','pending_payment') AND payment_status IN ('paid','covered_by_credit');
CREATE OR REPLACE FUNCTION private.credit_pending(shop bigint) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT FROM public.deposit_credits WHERE establishment_id=shop AND status='active'
    AND (review_required OR expires_at>clock_timestamp()))
    OR EXISTS(SELECT FROM public.bookings WHERE establishment_id=shop
      AND status IN ('confirmed','pending_payment') AND payment_status IN ('paid','covered_by_credit'))
$$;
