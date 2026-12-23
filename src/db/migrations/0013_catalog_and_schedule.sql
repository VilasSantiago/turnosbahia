-- Catálogo privado y configuración de agenda (Fase 3). Todos los rangos son [inicio, fin).
CREATE TABLE IF NOT EXISTS public.services (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  description text CHECK (length(description) <= 1000),
  duration_minutes int NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  buffer_after_minutes int NOT NULL DEFAULT 0 CHECK (buffer_after_minutes BETWEEN 0 AND 1439),
  price numeric(12,2) NOT NULL CHECK (price BETWEEN 0 AND 9999999999.99),
  pricing_mode text NOT NULL DEFAULT 'fixed' CHECK (pricing_mode IN ('fixed','starting_from')),
  deposit_enabled boolean NOT NULL DEFAULT false,
  deposit_type text,
  deposit_value numeric(12,2),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE(establishment_id,id),
  CHECK (duration_minutes + buffer_after_minutes <= 1440),
  CHECK ((NOT deposit_enabled AND deposit_type IS NULL AND deposit_value IS NULL)
    OR (deposit_enabled AND deposit_type IS NOT NULL AND deposit_value IS NOT NULL AND deposit_value > 0
      AND price > 0 AND ((deposit_type='percentage' AND deposit_value <= 100 AND round(price * deposit_value / 100,2)>0)
        OR (deposit_type='fixed' AND deposit_value <= price))))
);

CREATE TABLE IF NOT EXISTS public.service_addons (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  service_id bigint,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  extra_duration_minutes int NOT NULL DEFAULT 0 CHECK (extra_duration_minutes BETWEEN 0 AND 1440),
  extra_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (extra_price BETWEEN 0 AND 9999999999.99),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE(establishment_id,id),
  FOREIGN KEY(establishment_id,service_id) REFERENCES public.services(establishment_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS addons_service_idx ON public.service_addons(establishment_id,service_id);

CREATE TABLE IF NOT EXISTS public.professional_services (
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  professional_id bigint NOT NULL,
  service_id bigint NOT NULL,
  duration_override_minutes int CHECK (duration_override_minutes BETWEEN 1 AND 1440),
  price_override numeric(12,2) CHECK (price_override BETWEEN 0 AND 9999999999.99),
  is_active boolean NOT NULL DEFAULT true,
  PRIMARY KEY(professional_id,service_id),
  UNIQUE(establishment_id,professional_id,service_id),
  FOREIGN KEY(establishment_id,professional_id) REFERENCES public.professionals(establishment_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(establishment_id,service_id) REFERENCES public.services(establishment_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS assignments_service_idx ON public.professional_services(establishment_id,service_id);

CREATE TABLE IF NOT EXISTS public.working_hours (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  professional_id bigint NOT NULL,
  day_of_week smallint NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  FOREIGN KEY(establishment_id,professional_id) REFERENCES public.professionals(establishment_id,id) ON DELETE RESTRICT,
  CHECK(start_time < end_time AND extract(second FROM start_time)=0 AND extract(second FROM end_time)=0),
  EXCLUDE USING gist (professional_id WITH =, day_of_week WITH =,
    int4range(extract(epoch FROM start_time)::int, extract(epoch FROM end_time)::int, '[)') WITH &&) WHERE (is_active)
);
CREATE INDEX IF NOT EXISTS weekly_prof_idx ON public.working_hours(establishment_id,professional_id,day_of_week);

CREATE TABLE IF NOT EXISTS public.schedule_exceptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  professional_id bigint NOT NULL,
  exception_date date NOT NULL CHECK(isfinite(exception_date)),
  is_closed boolean NOT NULL,
  reason text CHECK(length(reason)<=240),
  UNIQUE(professional_id,exception_date),
  FOREIGN KEY(establishment_id,professional_id) REFERENCES public.professionals(establishment_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS exceptions_prof_idx ON public.schedule_exceptions(establishment_id,professional_id);

CREATE TABLE IF NOT EXISTS public.schedule_exception_ranges (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exception_id bigint NOT NULL REFERENCES public.schedule_exceptions(id) ON DELETE CASCADE,
  start_time time NOT NULL,
  end_time time NOT NULL,
  CHECK(start_time < end_time AND extract(second FROM start_time)=0 AND extract(second FROM end_time)=0),
  EXCLUDE USING gist (exception_id WITH =,
    int4range(extract(epoch FROM start_time)::int, extract(epoch FROM end_time)::int, '[)') WITH &&)
);
CREATE INDEX IF NOT EXISTS exception_ranges_parent_idx ON public.schedule_exception_ranges(exception_id);

CREATE TABLE IF NOT EXISTS public.time_blocks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  professional_id bigint NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  time_range tstzrange GENERATED ALWAYS AS (tstzrange(starts_at,ends_at,'[)')) STORED,
  reason text CHECK(length(reason)<=240),
  CHECK(isfinite(starts_at) AND isfinite(ends_at) AND starts_at < ends_at),
  FOREIGN KEY(establishment_id,professional_id) REFERENCES public.professionals(establishment_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS blocks_prof_idx ON public.time_blocks(establishment_id,professional_id);
CREATE INDEX IF NOT EXISTS blocks_overlap_idx ON public.time_blocks USING gist(professional_id,time_range);

-- Nunca conceder acceso implícito al administrador de plataforma ni al portal.
DO $$
DECLARE
  t text;
  r text;
  can_read text;
  can_write text;
  columns_to_edit text;
  own text := 'private.is_establishment_owner(establishment_id)';
  agenda text := '(private.is_establishment_owner(establishment_id) OR professional_id = private.current_actor_professional_id(establishment_id))';
BEGIN
  FOREACH t IN ARRAY ARRAY['professional_services','services','service_addons','working_hours',
                            'schedule_exceptions','schedule_exception_ranges','time_blocks']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN
        ('anon','authenticated','turnosbahia_portal','turnosbahia_worker','turnosbahia_app')
    LOOP
      EXECUTE format('REVOKE ALL ON public.%I FROM %I',t,r);
    END LOOP;
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO turnosbahia_app',t);
    can_write := own;
    can_read := agenda;
    columns_to_edit := NULL;
    CASE t
      WHEN 'services' THEN
        can_read := own || ' OR EXISTS (SELECT FROM public.professional_services ps
          WHERE ps.establishment_id=services.establishment_id AND ps.service_id=services.id AND ps.is_active)';
        columns_to_edit := 'name,description,duration_minutes,buffer_after_minutes,price,pricing_mode,deposit_enabled,deposit_type,deposit_value,is_active';
      WHEN 'service_addons' THEN
        can_read := own || ' OR (private.is_establishment_member(establishment_id)
          AND (service_id IS NULL OR EXISTS (SELECT FROM public.services s
            WHERE s.establishment_id=service_addons.establishment_id AND s.id=service_addons.service_id)))';
        columns_to_edit := 'name,service_id,extra_duration_minutes,extra_price,is_active';
      WHEN 'professional_services' THEN
        columns_to_edit := 'duration_override_minutes,price_override,is_active';
      WHEN 'working_hours' THEN
        can_write := agenda;
        columns_to_edit := 'day_of_week,start_time,end_time,is_active';
      WHEN 'schedule_exceptions' THEN
        can_write := agenda;
        columns_to_edit := 'is_closed,reason';
      WHEN 'schedule_exception_ranges' THEN
        can_read := 'EXISTS (SELECT FROM public.schedule_exceptions e WHERE e.id=exception_id)';
        can_write := 'EXISTS (SELECT FROM public.schedule_exceptions e WHERE e.id=exception_id
          AND (private.is_establishment_owner(e.establishment_id)
            OR e.professional_id=private.current_actor_professional_id(e.establishment_id)))';
      WHEN 'time_blocks' THEN
        can_write := agenda;
    END CASE;
    IF columns_to_edit IS NOT NULL THEN
      EXECUTE format('GRANT UPDATE (%s) ON public.%I TO turnosbahia_app',columns_to_edit,t);
    END IF;
    IF t IN ('schedule_exceptions','schedule_exception_ranges','time_blocks') THEN
      EXECUTE format('GRANT DELETE ON public.%I TO turnosbahia_app',t);
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS catalog_read ON public.%I',t);
    EXECUTE format('DROP POLICY IF EXISTS catalog_write ON public.%I',t);
    EXECUTE format('DROP POLICY IF EXISTS catalog_maintenance ON public.%I',t);
    EXECUTE format('CREATE POLICY catalog_read ON public.%I FOR SELECT TO turnosbahia_app USING (%s)',t,can_read);
    EXECUTE format('CREATE POLICY catalog_write ON public.%I FOR ALL TO turnosbahia_app USING (%s) WITH CHECK (%s)',t,can_write,can_write);
    EXECUTE format('CREATE POLICY catalog_maintenance ON public.%I FOR ALL TO turnosbahia_migrator USING (true) WITH CHECK (true)',t);
  END LOOP;
END $$;

-- La configuración de seña no cobra ni modifica deposit_policy_*.
CREATE OR REPLACE FUNCTION private.validate_service_configuration()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_service public.services%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'services' THEN
    IF NEW.deposit_enabled AND NOT EXISTS (
      SELECT FROM public.establishments e JOIN public.establishment_subscriptions sub ON sub.establishment_id=e.id
      JOIN public.plans p ON p.id=sub.plan_id
      WHERE e.id=NEW.establishment_id AND e.moderation_status='approved'
        AND sub.status='active' AND p.code='unlimited' AND p.deposits_enabled
    ) THEN
      RAISE EXCEPTION 'Seña no habilitada' USING ERRCODE='42501';
    END IF;
    IF EXISTS (SELECT FROM public.professional_services ps WHERE ps.establishment_id=NEW.establishment_id
      AND ps.service_id=NEW.id AND ps.is_active AND
      (ps.duration_override_minutes + NEW.buffer_after_minutes > 1440 OR
        (NEW.deposit_enabled AND (ps.price_override=0 OR
          (NEW.deposit_type='percentage' AND round(ps.price_override * NEW.deposit_value / 100,2)=0) OR
          (NEW.deposit_type='fixed' AND NEW.deposit_value > ps.price_override))))) THEN
      RAISE EXCEPTION 'Revisar valores por profesional' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.is_active THEN
    SELECT * INTO v_service FROM public.services s WHERE s.establishment_id=NEW.establishment_id AND s.id=NEW.service_id;
    IF FOUND AND (NEW.duration_override_minutes + v_service.buffer_after_minutes > 1440
      OR (v_service.deposit_enabled AND (NEW.price_override=0 OR
          (v_service.deposit_type='percentage' AND round(NEW.price_override * v_service.deposit_value / 100,2)=0) OR
          (v_service.deposit_type='fixed' AND v_service.deposit_value > NEW.price_override)))) THEN
      RAISE EXCEPTION 'Revisar valores por profesional' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.validate_service_configuration() FROM PUBLIC;
CREATE OR REPLACE TRIGGER validate_service BEFORE INSERT OR UPDATE ON public.services
  FOR EACH ROW EXECUTE FUNCTION private.validate_service_configuration();
CREATE OR REPLACE TRIGGER validate_assignment BEFORE INSERT OR UPDATE ON public.professional_services
  FOR EACH ROW EXECUTE FUNCTION private.validate_service_configuration();
