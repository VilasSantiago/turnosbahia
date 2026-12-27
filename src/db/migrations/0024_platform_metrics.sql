-- Solo contadores diarios por canal y destino. Ningún identificador de visitantes.
CREATE TABLE private.site_entries (
  day date NOT NULL,
  channel text NOT NULL CHECK(channel IN ('google','bing','search','instagram','facebook','whatsapp',
    'tiktok','youtube','linkedin','x','telegram','mail','qr','link','ads','campaign','referral','direct')),
  landing text NOT NULL CHECK(landing IN ('directory','profile','registration')),
  hits bigint NOT NULL CHECK(hits>0),
  PRIMARY KEY(day,channel,landing)
);

CREATE TABLE private.operating_expenses (
  id uuid PRIMARY KEY,
  incurred date NOT NULL CHECK(incurred >= date '2000-01-01'),
  category text NOT NULL CHECK(category IN ('hosting','database','email','domain','fees','ads','other')),
  currency text NOT NULL CHECK(currency IN ('ARS','USD')),
  cents bigint NOT NULL CHECK(cents BETWEEN 1 AND 99999999999),
  rate_cents integer CHECK(rate_cents IS NULL OR (currency='USD' AND rate_cents BETWEEN 1 AND 9999999)),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  voided_at timestamptz,
  voided_by uuid REFERENCES public.profiles(id),
  CHECK((voided_at IS NULL)=(voided_by IS NULL))
);
CREATE INDEX operating_expenses_day ON private.operating_expenses(incurred DESC,created_at DESC) WHERE voided_at IS NULL;
CREATE INDEX operating_expenses_author ON private.operating_expenses(created_by);
CREATE INDEX operating_expenses_voider ON private.operating_expenses(voided_by) WHERE voided_by IS NOT NULL;
CREATE INDEX bookings_metrics_created ON public.bookings(created_at);

DO $$
DECLARE t text; r name;
BEGIN
  FOREACH t IN ARRAY ARRAY['site_entries','operating_expenses'] LOOP
    EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY metrics_maintenance ON private.%I FOR ALL TO turnosbahia_migrator USING(true) WITH CHECK(true)',t);
    EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,turnosbahia_app,turnosbahia_portal',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON private.%I FROM %I',t,r);
    END LOOP;
  END LOOP;
END $$;

CREATE FUNCTION private.record_site_entry(p_channel text,p_landing text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  INSERT INTO private.site_entries AS counter(day,channel,landing,hits)
  VALUES((statement_timestamp() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,p_channel,p_landing,1)
  ON CONFLICT(day,channel,landing) DO UPDATE SET hits=counter.hits+1
$$;

CREATE FUNCTION private.add_operating_expense(p_id uuid,p_day date,p_category text,p_currency text,p_cents bigint,p_rate integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.is_platform_admin() IS NOT TRUE THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  IF p_day>(statement_timestamp() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date THEN
    RAISE EXCEPTION 'Fecha futura' USING ERRCODE='22023';
  END IF;
  INSERT INTO private.operating_expenses(id,incurred,category,currency,cents,rate_cents,created_by)
    VALUES(p_id,p_day,p_category,p_currency,p_cents,p_rate,private.current_actor_uid());
  PERFORM private.record_audit_log('admin.expense.added','expense',p_id::text);
END $$;

CREATE FUNCTION private.void_operating_expense(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.is_platform_admin() IS NOT TRUE THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  UPDATE private.operating_expenses SET voided_at=clock_timestamp(),voided_by=private.current_actor_uid()
    WHERE id=p_id AND voided_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Gasto no disponible' USING ERRCODE='P0002'; END IF;
  PERFORM private.record_audit_log('admin.expense.voided','expense',p_id::text);
END $$;

-- Lectura cerrada. No expone nombres de clientes, precios individuales ni identificadores de reserva.
CREATE FUNCTION private.platform_metrics(p_end date,p_days integer,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  first_day date:=p_end-p_days+1;
  zone_name constant text:='America/Argentina/Buenos_Aires';
BEGIN
  IF private.is_platform_admin() IS NOT TRUE THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  IF p_days IS NULL OR p_days NOT IN (1,7,30,90) OR p_end IS NULL OR p_end<date '2000-01-01'
    OR p_end>(statement_timestamp() AT TIME ZONE zone_name)::date OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 1000000
    THEN RAISE EXCEPTION 'Período inválido' USING ERRCODE='22023'; END IF;
  RETURN (
    WITH amount AS (
      SELECT (created_at AT TIME ZONE zone_name)::date AS day, status, source, snapshot_pricing_mode,
        establishment_id, snapshot_total_price, status IN ('confirmed','completed') AS valid
      FROM public.bookings WHERE created_at>=((first_day-p_days)::timestamp AT TIME ZONE zone_name)
        AND created_at<((p_end+1)::timestamp AT TIME ZONE zone_name)
    ), volume AS (
      SELECT day, count(*) FILTER(WHERE valid) AS booked,
        coalesce(sum(snapshot_total_price) FILTER(WHERE valid),0) AS gross,
        count(*) FILTER(WHERE status='confirmed') AS confirmed,
        coalesce(sum(snapshot_total_price) FILTER(WHERE status='confirmed'),0) AS "confirmedValue",
        count(*) FILTER(WHERE status='completed') AS completed,
        coalesce(sum(snapshot_total_price) FILTER(WHERE status='completed'),0) AS "completedValue",
        count(*) FILTER(WHERE valid AND snapshot_pricing_mode='starting_from') AS minimum,
        count(*) FILTER(WHERE valid AND source='online') AS online,
        count(*) FILTER(WHERE status IN ('cancelled_by_client','cancelled_by_professional')) AS cancelled,
        count(*) FILTER(WHERE status='no_show') AS absent
      FROM amount GROUP BY day
    ), costs AS (
      SELECT id,incurred AS day,category,currency,cents,rate_cents AS rate,created_at
      FROM private.operating_expenses WHERE incurred BETWEEN first_day AND p_end AND voided_at IS NULL
    )
    SELECT jsonb_build_object(
      'volume',coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY day) FROM volume v),'[]'::jsonb),
      'activeShops',(SELECT count(DISTINCT establishment_id) FROM amount WHERE valid AND day>=first_day),
      'traffic',coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY day) FROM private.site_entries e
        WHERE day BETWEEN first_day-p_days AND p_end),'[]'::jsonb),
      'firstEntry',(SELECT min(day) FROM private.site_entries),
      'expenses',coalesce((SELECT jsonb_agg(to_jsonb(c)-'created_at' ORDER BY day DESC,created_at DESC,id)
        FROM (SELECT * FROM costs ORDER BY day DESC,created_at DESC,id LIMIT 10 OFFSET p_offset) c),'[]'::jsonb),
      'expenseCount',(SELECT count(*) FROM costs),
      'ars',coalesce((SELECT sum(cents) FROM costs WHERE currency='ARS'),0),
      'usd',coalesce((SELECT sum(cents) FROM costs WHERE currency='USD'),0),
      'converted',CASE WHEN NOT EXISTS(SELECT FROM costs WHERE currency='USD' AND rate IS NULL)
        THEN coalesce((SELECT sum(CASE WHEN currency='USD' THEN round(cents::numeric*rate/100) ELSE cents END) FROM costs),0) END
    )
  );
END $$;

DO $$
DECLARE f regprocedure; r name;
BEGIN
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='private'::regnamespace
    AND proname IN ('record_site_entry','add_operating_expense','void_operating_expense','platform_metrics')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,turnosbahia_app,turnosbahia_portal',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO turnosbahia_app',f);
  END LOOP;
END $$;
