-- MVP 1A. Solo las funciones acotadas escriben reservas. Sin acceso directo desde Data API.
CREATE TABLE IF NOT EXISTS public.establishment_clients (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  establishment_id bigint NOT NULL REFERENCES public.establishments(id),
  client_dni_hash text NOT NULL CHECK (client_dni_hash ~ '^[0-9a-f]{64}$'),
  full_name text NOT NULL, email text NOT NULL, phone text NOT NULL,
  notes text NOT NULL DEFAULT '' CHECK (length(notes)<=1000),
  is_blocked boolean NOT NULL DEFAULT false,
  UNIQUE (establishment_id,id), UNIQUE (establishment_id,client_dni_hash)
);

CREATE TABLE IF NOT EXISTS public.bookings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  establishment_id bigint NOT NULL REFERENCES public.establishments(id),
  professional_id bigint NOT NULL, service_id bigint NOT NULL,
  client_identity_id bigint CHECK (client_identity_id IS NULL), -- Solo vinculable tras OTP en 5A.
  client_dni_hash text NOT NULL,
  client_name text NOT NULL CHECK (length(btrim(client_name)) BETWEEN 2 AND 100),
  client_email text NOT NULL CHECK (length(client_email) BETWEEN 3 AND 254),
  client_phone text NOT NULL CHECK (client_phone ~ '^[+]?[0-9]{7,15}$'),
  source text NOT NULL CHECK (source IN ('online','manual_walkin')),
  request_id uuid NOT NULL, request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  time_range tstzrange GENERATED ALWAYS AS (tstzrange(starts_at,ends_at,'[)')) STORED,
  status text NOT NULL CHECK (status IN ('confirmed','completed','no_show','cancelled_by_professional',
    'cancelled_by_client','pending_payment','expired')),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  hold_expires_at timestamptz,
  payment_status text NOT NULL DEFAULT 'none' CHECK (payment_status='none'),
  quota_month date NOT NULL CHECK (extract(day FROM quota_month)=1),
  counts_toward_quota boolean GENERATED ALWAYS AS (status NOT IN ('cancelled_by_professional','expired')) STORED,
  reschedule_count integer NOT NULL DEFAULT 0 CHECK (reschedule_count>=0),
  snapshot_timezone text NOT NULL, snapshot_service_name text NOT NULL,
  snapshot_pricing_mode text NOT NULL CHECK(snapshot_pricing_mode IN ('fixed','starting_from')),
  snapshot_duration_minutes integer NOT NULL CHECK(snapshot_duration_minutes BETWEEN 1 AND 1440),
  snapshot_buffer_minutes integer NOT NULL CHECK(snapshot_buffer_minutes BETWEEN 0 AND 1439),
  snapshot_base_price numeric(12,2) NOT NULL CHECK(snapshot_base_price>=0),
  snapshot_addons_total numeric(16,2) NOT NULL CHECK(snapshot_addons_total>=0),
  snapshot_total_price numeric(16,2) NOT NULL CHECK(snapshot_total_price=snapshot_base_price+snapshot_addons_total),
  snapshot_deposit_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(snapshot_deposit_amount=0),
  snapshot_currency text NOT NULL DEFAULT 'ARS' CHECK(snapshot_currency='ARS'),
  snapshot_cancellation_window_hours integer NOT NULL CHECK(snapshot_cancellation_window_hours>=0),
  cancelled_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(establishment_id,id), UNIQUE(establishment_id,source,request_id),
  FOREIGN KEY (establishment_id,client_dni_hash) REFERENCES public.establishment_clients(establishment_id,client_dni_hash),
  FOREIGN KEY (establishment_id,professional_id,service_id)
    REFERENCES public.professional_services(establishment_id,professional_id,service_id),
  CHECK(isfinite(starts_at) AND isfinite(ends_at) AND
    ends_at=starts_at+make_interval(mins=>snapshot_duration_minutes+snapshot_buffer_minutes)),
  CHECK(status<>'pending_payment' OR (hold_expires_at IS NOT NULL AND hold_expires_at>created_at)),
  CHECK((status IN ('cancelled_by_professional','cancelled_by_client'))=(cancelled_at IS NOT NULL)),
  CONSTRAINT bookings_no_overlap EXCLUDE USING gist
    (professional_id WITH =,time_range WITH &&) WHERE (status IN ('pending_payment','confirmed'))
);
CREATE INDEX IF NOT EXISTS bookings_month_idx ON public.bookings(establishment_id,quota_month) WHERE counts_toward_quota;
CREATE INDEX IF NOT EXISTS bookings_client_idx ON public.bookings(establishment_id,client_dni_hash,starts_at DESC);
CREATE INDEX IF NOT EXISTS bookings_agenda_idx ON public.bookings(establishment_id,professional_id,starts_at);
CREATE INDEX IF NOT EXISTS bookings_offer_idx ON public.bookings(establishment_id,professional_id,service_id);
CREATE INDEX IF NOT EXISTS bookings_expire_idx ON public.bookings(establishment_id,hold_expires_at) WHERE status='pending_payment';

CREATE TABLE IF NOT EXISTS public.booking_addons (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL, booking_id bigint NOT NULL, addon_id bigint NOT NULL,
  snapshot_name text NOT NULL, snapshot_extra_duration_minutes integer NOT NULL CHECK(snapshot_extra_duration_minutes>=0),
  snapshot_extra_price numeric(12,2) NOT NULL CHECK(snapshot_extra_price>=0),
  UNIQUE (establishment_id,booking_id,addon_id),
  FOREIGN KEY (establishment_id,booking_id) REFERENCES public.bookings(establishment_id,id),
  FOREIGN KEY (establishment_id,addon_id) REFERENCES public.service_addons(establishment_id,id)
);
CREATE INDEX IF NOT EXISTS booked_extras_idx ON public.booking_addons(establishment_id,addon_id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['establishment_clients','bookings','booking_addons'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_portal','turnosbahia_worker','turnosbahia_app') LOOP
      EXECUTE format('REVOKE ALL ON public.%I FROM %I',t,r);
    END LOOP;
    EXECUTE format('DROP POLICY IF EXISTS booking_maintenance ON public.%I',t);
    EXECUTE format('CREATE POLICY booking_maintenance ON public.%I FOR ALL TO turnosbahia_migrator USING(true) WITH CHECK(true)',t);
    EXECUTE format('DROP POLICY IF EXISTS booking_read ON public.%I',t);
    EXECUTE format('GRANT SELECT ON public.%I TO turnosbahia_app',t);
  END LOOP;
END $$;
CREATE POLICY booking_read ON public.establishment_clients FOR SELECT TO turnosbahia_app
  USING (private.is_establishment_owner(establishment_id));
CREATE POLICY booking_read ON public.bookings FOR SELECT TO turnosbahia_app
  USING (private.is_establishment_owner(establishment_id) OR professional_id=private.current_actor_professional_id(establishment_id));
CREATE POLICY booking_read ON public.booking_addons FOR SELECT TO turnosbahia_app
  USING (EXISTS (SELECT FROM public.bookings b WHERE b.id=booking_id AND b.establishment_id=booking_addons.establishment_id));

-- Las pruebas de 2.4 usaron identificadores sintéticos antes de existir bookings.
-- No asignarlos a reservas reales ni borrar esos avisos. La FK rige toda nueva escritura.
DO $$
DECLARE previous bigint;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.notification_outbox'::regclass AND conname='notification_booking_fk') THEN
    SELECT max(booking_id) INTO previous FROM public.notification_outbox;
    IF previous IS NOT NULL AND NOT EXISTS (SELECT FROM public.bookings) THEN
      PERFORM setval(pg_get_serial_sequence('public.bookings','id'),greatest(1,previous),true);
    END IF;
    ALTER TABLE public.notification_outbox ADD CONSTRAINT notification_booking_fk
      FOREIGN KEY(establishment_id,booking_id) REFERENCES public.bookings(establishment_id,id) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT FROM public.notification_outbox n WHERE n.booking_id IS NOT NULL AND
    NOT EXISTS (SELECT FROM public.bookings b WHERE b.id=n.booking_id AND b.establishment_id=n.establishment_id)) THEN
    ALTER TABLE public.notification_outbox VALIDATE CONSTRAINT notification_booking_fk;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS notification_booking_idx ON public.notification_outbox(establishment_id,booking_id);

CREATE OR REPLACE FUNCTION private.guard_booking_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF (to_jsonb(NEW)-ARRAY['status','version','cancelled_at','counts_toward_quota','time_range']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['status','version','cancelled_at','counts_toward_quota','time_range'])
     OR NEW.version<>OLD.version+1 OR NOT (
       (OLD.status='confirmed' AND NEW.status IN ('cancelled_by_professional','cancelled_by_client','completed','no_show'))
       OR (OLD.status='pending_payment' AND NEW.status='expired' AND OLD.hold_expires_at<=clock_timestamp())
     ) THEN RAISE EXCEPTION 'Cambio de reserva inválido' USING ERRCODE='23514'; END IF;
  IF NEW.status IN ('completed','no_show') AND OLD.ends_at>clock_timestamp() THEN
    RAISE EXCEPTION 'El turno todavía no terminó' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER protect_booking BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION private.guard_booking_snapshot();

CREATE OR REPLACE FUNCTION private.guard_booking_extra() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_OP<>'INSERT' OR NOT EXISTS (SELECT FROM public.bookings b
    JOIN public.service_addons a ON a.establishment_id=b.establishment_id AND (a.service_id IS NULL OR a.service_id=b.service_id)
    WHERE b.id=NEW.booking_id AND b.establishment_id=NEW.establishment_id AND a.id=NEW.addon_id) THEN
    RAISE EXCEPTION 'Adicional inválido' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER protect_booking_extra BEFORE INSERT OR UPDATE OR DELETE ON public.booking_addons
  FOR EACH ROW EXECUTE FUNCTION private.guard_booking_extra();

-- Solo datos de presentación. Jamás devolver contactos de clientes, motivos o identificadores de cuenta.
CREATE OR REPLACE FUNCTION private.directory(p_slug text, p_q text, p_category text, p_area text, p_service text, p_page integer)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH local_list AS MATERIALIZED (
    SELECT e.*, c.name category, p.directory_priority,
      EXISTS (SELECT FROM public.services s JOIN public.professional_services ps ON ps.service_id=s.id AND ps.is_active
        JOIN public.professionals pr ON pr.id=ps.professional_id AND pr.is_active
        WHERE s.establishment_id=e.id AND s.is_active) AS bookable
    FROM public.establishments e JOIN public.categories c ON c.id=e.category_id
    JOIN public.establishment_subscriptions sub ON sub.establishment_id=e.id AND sub.status='active'
    JOIN public.plans p ON p.id=sub.plan_id
    WHERE e.moderation_status='approved' AND (p_slug IS NULL OR e.slug=p_slug)
      AND (p_category='' OR c.slug=p_category)
      AND strpos(lower(coalesce(e.neighborhood,'')),lower(p_area))>0
      AND (strpos(lower(e.name||' '||c.name),lower(p_q))>0 OR EXISTS (
        SELECT FROM public.services s JOIN public.professional_services ps ON ps.service_id=s.id AND ps.is_active
        JOIN public.professionals pr ON pr.id=ps.professional_id AND pr.is_active
        WHERE s.establishment_id=e.id AND s.is_active AND strpos(lower(s.name),lower(p_q))>0))
      AND (p_service='' OR EXISTS (
        SELECT FROM public.services s JOIN public.professional_services ps ON ps.service_id=s.id AND ps.is_active
        JOIN public.professionals pr ON pr.id=ps.professional_id AND pr.is_active
        WHERE s.establishment_id=e.id AND s.is_active AND strpos(lower(s.name),lower(p_service))>0))
    ORDER BY p.directory_priority DESC,bookable DESC,e.name,e.id LIMIT 13 OFFSET 12*(least(greatest(p_page,1),10000)-1)
  )
  SELECT jsonb_build_object('slug',e.slug,'name',e.name,'description',e.description,'category',e.category,
    'city',e.city,'area',e.neighborhood,'address',e.address_line,'whatsapp',e.whatsapp_contact,
    'timezone',e.timezone,'interval',e.slot_interval_minutes,'advance',e.max_booking_advance_days,
    'notice',e.min_booking_notice_minutes,'cancellation',e.cancellation_window_hours,
    'offers',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'service',s.public_id,'professional',pr.public_id,'person',pr.display_name,'name',s.name,
        'description',s.description,'pricing',s.pricing_mode,'price',coalesce(ps.price_override,s.price)::text,
        'duration',coalesce(ps.duration_override_minutes,s.duration_minutes),'buffer',s.buffer_after_minutes,
        'weekly',coalesce((SELECT jsonb_agg(jsonb_build_object('day',w.day_of_week,'start',left(w.start_time::text,5),
          'end',left(w.end_time::text,5)) ORDER BY w.day_of_week,w.start_time)
          FROM public.working_hours w WHERE w.professional_id=pr.id AND w.is_active),'[]'::jsonb),
        'extras',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id::text,'name',a.name,
          'duration',a.extra_duration_minutes,'price',a.extra_price::text) ORDER BY a.name,a.id)
          FROM public.service_addons a WHERE a.establishment_id=e.id AND a.is_active
          AND (a.service_id IS NULL OR a.service_id=s.id)),'[]'::jsonb)
      ) ORDER BY s.name,s.id,pr.sort_order,pr.id)
      FROM public.services s JOIN public.professional_services ps ON ps.service_id=s.id AND ps.is_active
      JOIN public.professionals pr ON pr.id=ps.professional_id AND pr.is_active
      WHERE s.establishment_id=e.id AND s.is_active AND strpos(lower(s.name),lower(p_service))>0
    ),'[]'::jsonb))
  FROM local_list e ORDER BY e.directory_priority DESC,e.bookable DESC,e.name,e.id
$$;

CREATE OR REPLACE FUNCTION private.agenda_day(p_slug text, p_prof uuid, p_day date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH scope AS (
    SELECT pr.id,tstzrange(p_day::timestamp AT TIME ZONE e.timezone,(p_day+1)::timestamp AT TIME ZONE e.timezone,'[)') span
    FROM public.professionals pr JOIN public.establishments e ON e.id=pr.establishment_id
    JOIN public.establishment_subscriptions sub ON sub.establishment_id=e.id AND sub.status='active'
    WHERE e.slug=p_slug AND e.moderation_status='approved' AND pr.public_id=p_prof AND pr.is_active
  )
  SELECT jsonb_build_object('now',floor(extract(epoch FROM statement_timestamp())*1000),
    'special',(SELECT CASE WHEN ex.is_closed THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(
      jsonb_build_object('start',left(r.start_time::text,5),'end',left(r.end_time::text,5)) ORDER BY r.start_time)
      FROM public.schedule_exception_ranges r WHERE r.exception_id=ex.id),'[]'::jsonb) END
      FROM public.schedule_exceptions ex WHERE ex.professional_id=sc.id AND ex.exception_date=p_day),
    'busy',coalesce((SELECT jsonb_agg(jsonb_build_object('start',extract(epoch FROM greatest(starts_at,lower(sc.span)))*1000,
      'end',extract(epoch FROM least(ends_at,upper(sc.span)))*1000)) FROM (
      SELECT starts_at,ends_at FROM public.time_blocks WHERE professional_id=sc.id AND time_range && sc.span
      UNION ALL SELECT starts_at,ends_at FROM public.bookings WHERE professional_id=sc.id AND time_range && sc.span
        AND (status='confirmed' OR (status='pending_payment' AND hold_expires_at>statement_timestamp()))
    ) AS events),'[]'::jsonb))
  FROM scope sc
$$;

CREATE OR REPLACE FUNCTION private.slot_fits(pro_id bigint,t timestamptz,finish timestamptz,zone_name text,grid int)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE exception_id_for_day bigint; closed boolean; opening time; closing time;
  wall timestamp := t AT TIME ZONE zone_name; day_local date := wall::date;
BEGIN
  SELECT id,is_closed INTO exception_id_for_day,closed FROM public.schedule_exceptions
    WHERE professional_id=pro_id AND exception_date=day_local;
  IF FOUND THEN
    SELECT start_time,end_time INTO opening,closing FROM public.schedule_exception_ranges
      WHERE exception_id=exception_id_for_day AND NOT closed AND wall::time>=start_time AND wall::time<end_time;
  ELSE
    SELECT start_time,end_time INTO opening,closing FROM public.working_hours WHERE professional_id=pro_id
      AND day_of_week=extract(dow FROM day_local) AND is_active AND wall::time>=start_time AND wall::time<end_time;
  END IF;
  -- Evalúa minutos reales, también si el reloj se adelanta o retrocede durante el turno.
  IF opening IS NULL OR mod(extract(epoch FROM (wall::time-opening))::int,60*grid)<>0
     OR EXISTS (SELECT FROM generate_series(t,finish-interval '1 minute',interval '1 minute') AS m
       WHERE m AT TIME ZONE zone_name < day_local+opening OR m AT TIME ZONE zone_name >= day_local+closing)
     OR EXISTS (SELECT FROM public.time_blocks WHERE professional_id=pro_id AND time_range && tstzrange(t,finish,'[)')) THEN
    RETURN false;
  END IF;

  RETURN true;
END $$;

-- Un mismo orden de adquisición para web, recepción y cambios de agenda.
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
    OR t<stamp+make_interval(mins=>offer.min_booking_notice_minutes)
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
      AND (p_status='cancelled_by_professional' OR ends_at<=clock_timestamp()) RETURNING * INTO b;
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

CREATE OR REPLACE FUNCTION private.notice_is_current(p_id bigint,p_token uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.is_notification_worker_context() AND EXISTS (
   SELECT FROM public.notification_outbox n JOIN public.bookings b
     ON b.establishment_id=n.establishment_id AND b.id=n.booking_id
   WHERE n.id=p_id AND n.status='processing' AND n.claim_token=p_token AND n.lease_until>statement_timestamp()
     AND n.expected_booking_version=b.version AND (
       (n.type IN ('booking_confirmed','booking_reminder','booking_rescheduled') AND b.status='confirmed' AND b.starts_at>statement_timestamp())
       OR (n.type='booking_cancelled' AND b.status IN ('cancelled_by_professional','cancelled_by_client'))))
$$;

-- Escritura de cartera solo para el dueño. La FK por DNI nunca confiere una identidad de portal.
CREATE OR REPLACE FUNCTION private.edit_customer(p_client uuid,p_version text,p_blocked boolean,p_notes text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE est bigint;
BEGIN
  SELECT establishment_id INTO est FROM public.establishment_clients WHERE public_id=p_client;
  IF NOT FOUND OR NOT private.is_establishment_owner(est) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tb:est:'||est,0));
  UPDATE public.establishment_clients SET is_blocked=p_blocked,notes=p_notes
    WHERE public_id=p_client AND xmin::text=p_version AND private.is_establishment_owner(est);
  IF NOT FOUND THEN RAISE EXCEPTION 'Ficha desactualizada' USING ERRCODE='TB409'; END IF;
  INSERT INTO public.audit_logs(actor_role,actor_user_id,establishment_id,action,target_type,target_id,metadata_json)
    VALUES('establishment_owner',private.current_actor_uid(),est,'client.updated','client',p_client::text,
      jsonb_build_object('blocked',p_blocked));
END $$;

CREATE OR REPLACE FUNCTION private.ensure_existing_slots(p_prof bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.professionals pr WHERE pr.id=p_prof AND
    (private.is_establishment_owner(pr.establishment_id) OR
     private.current_actor_professional_id(pr.establishment_id)=pr.id)) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE='42501';
  END IF;
  IF EXISTS(SELECT FROM public.bookings b WHERE b.professional_id=p_prof AND b.ends_at>clock_timestamp()
    AND (b.status='confirmed' OR (b.status='pending_payment' AND b.hold_expires_at>clock_timestamp()))
    AND NOT private.slot_fits(p_prof,b.starts_at,b.ends_at,b.snapshot_timezone,1)) THEN
    RAISE EXCEPTION 'Existen compromisos' USING ERRCODE='TB409';
  END IF;
END $$;

DO $$
DECLARE f regprocedure; r text;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace
    WHERE ns.nspname='private' AND p.proname IN ('guard_booking_snapshot','guard_booking_extra','slot_fits',
      'reserve_slot','finish_booking','notice_is_current','edit_customer','ensure_existing_slots','directory','agenda_day')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','turnosbahia_portal','turnosbahia_worker','turnosbahia_app') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
    IF (SELECT proname FROM pg_proc WHERE oid=f) NOT IN ('guard_booking_snapshot','guard_booking_extra','slot_fits') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_app',f);
    END IF;
  END LOOP;
END $$;
