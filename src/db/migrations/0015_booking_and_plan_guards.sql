-- Remediación de Fases 3 y 4. CREATE OR REPLACE conserva firmas, permisos y triggers.
-- F3-M01: desactivar las señas en la misma transacción que la reducción.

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
  RETURN applied;
END $$;

-- Reparar configuraciones anteriores sin tocar el historial de turnos ni los planes con señas.
-- Se vuelve a comprobar el plan tras adquirir el mismo lock que las operaciones del catálogo.
DO $$
DECLARE local_id bigint;
BEGIN
  FOR local_id IN
    SELECT DISTINCT s.establishment_id FROM public.services s
      JOIN public.establishment_subscriptions sub ON sub.establishment_id=s.establishment_id
      JOIN public.plans p ON p.id=sub.plan_id
      WHERE s.deposit_enabled AND NOT p.deposits_enabled ORDER BY s.establishment_id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:'||local_id,0));
    UPDATE public.services s SET deposit_enabled=false, deposit_type=NULL, deposit_value=NULL
      FROM public.establishment_subscriptions sub JOIN public.plans p ON p.id=sub.plan_id
      WHERE s.establishment_id=local_id AND s.deposit_enabled
        AND sub.establishment_id=s.establishment_id AND NOT p.deposits_enabled;
  END LOOP;
END $$;

-- F4-H01: una cancelación profesional solo puede liberar cupo antes del inicio.

CREATE OR REPLACE FUNCTION private.guard_booking_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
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
    'service',b.snapshot_service_name);
END $$;

-- Descartar también avisos históricos de cancelaciones profesionales retroactivas.

CREATE OR REPLACE FUNCTION private.notice_is_current(p_id bigint,p_token uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.is_notification_worker_context() AND EXISTS (
   SELECT FROM public.notification_outbox n JOIN public.bookings b
     ON b.establishment_id=n.establishment_id AND b.id=n.booking_id
   WHERE n.id=p_id AND n.status='processing' AND n.claim_token=p_token AND n.lease_until>statement_timestamp()
     AND n.expected_booking_version=b.version AND (
       (n.type IN ('booking_confirmed','booking_reminder','booking_rescheduled') AND b.status='confirmed' AND b.starts_at>statement_timestamp())
       OR (n.type='booking_cancelled' AND (b.status='cancelled_by_client'
          OR (b.status='cancelled_by_professional' AND b.cancelled_at<b.starts_at)))))
$$;

-- F4-M01: solo la web exige anticipación mínima. Ambos canales respetan el reloj y la grilla.

CREATE OR REPLACE FUNCTION private.reserve_slot(j jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  local_id bigint; pro_id bigint; sid bigint; max_slots integer; occupied integer;
  source_kind text := j->>'source'; req uuid := (j->>'requestId')::uuid;
  uid uuid := private.current_actor_uid(); offer record; old_booking public.bookings%ROWTYPE;
  t timestamptz := (j->>'start')::timestamptz; finish timestamptz; stamp timestamptz;
  wall timestamp; day_local date; month_local date;
  extra_ids bigint[]; extra_count int; extra_cost numeric; extra_minutes int;
  bid bigint; ref uuid; role_name text;
BEGIN
  SELECT e.id,pr.id INTO local_id,pro_id FROM public.establishments e
    JOIN public.professionals pr ON pr.establishment_id=e.id
    WHERE e.slug=j->>'slug' AND pr.public_id=(j->>'professional')::uuid AND e.moderation_status='approved';
  IF NOT FOUND OR req IS NULL OR source_kind IS NULL OR source_kind NOT IN ('online','manual_walkin')
     OR coalesce(current_setting('app.portal_identity_id',true),'')<>''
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
  SELECT * INTO old_booking FROM public.bookings b WHERE b.establishment_id=local_id
    AND b.source=source_kind AND b.request_id=req;
  IF FOUND THEN
    IF old_booking.request_hash IS DISTINCT FROM j->>'fingerprint' OR old_booking.professional_id<>pro_id THEN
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
  INSERT INTO public.bookings(establishment_id,professional_id,service_id,source,request_id,request_hash,
    client_dni_hash,client_name,client_email,client_phone,starts_at,ends_at,status,created_at,quota_month,
    snapshot_timezone,snapshot_service_name,snapshot_pricing_mode,snapshot_duration_minutes,snapshot_buffer_minutes,
    snapshot_base_price,snapshot_addons_total,snapshot_total_price,snapshot_cancellation_window_hours)
    VALUES(local_id,pro_id,sid,source_kind,req,j->>'fingerprint',j->>'dniHash',j->>'name',j->>'email',j->>'phone',
      t,finish,'confirmed',stamp,month_local,offer.timezone,offer.name,offer.pricing_mode,occupied-offer.buffer,
      offer.buffer,offer.price,extra_cost,offer.price+extra_cost,offer.cancellation_window_hours)
    RETURNING id,public_id INTO bid,ref;
  INSERT INTO public.booking_addons(establishment_id,booking_id,addon_id,snapshot_name,snapshot_extra_price,snapshot_extra_duration_minutes)
    SELECT local_id,bid,id,name,extra_price,extra_duration_minutes FROM public.service_addons
      WHERE establishment_id=local_id AND id=ANY(extra_ids);
  INSERT INTO public.audit_logs(actor_role,actor_user_id,establishment_id,action,target_type,target_id,metadata_json)
    VALUES(role_name,uid,local_id,'booking.created','booking',bid::text,jsonb_build_object('source',source_kind));
  RETURN jsonb_build_object('reference',ref,'replayed',false,'id',bid::text,'establishment',local_id::text,
    'shop',offer.shop,'person',offer.display_name,'service',offer.name,'timezone',offer.timezone,
    'address',offer.address_line,'now',floor(extract(epoch FROM stamp)*1000));
END $$;
