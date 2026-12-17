-- ============================================================================
-- Migración 0005: Esquema multi-tenant core (Fase 2.3)
-- Tablas: categories, plans, establishments, establishment_subscriptions,
-- professionals, establishment_members + FK audit_logs.establishment_id.
-- Incluye: FKs compuestas (H-03), CHECKs (M-05), slugs reservados (L-02),
-- helpers private.* SECURITY DEFINER, FORCE RLS estricto por tenant y agenda
-- (H-02 / H-04) y límite concurrente de profesionales por plan.
-- 100% idempotente. Ejecutada exclusivamente por turnosbahia_migrator.
-- ============================================================================

-- ============================================================================
-- 1. public.categories (administrada por platform_admin; lectura de activas)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.categories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_slug_key'
      AND conrelid = 'public.categories'::regclass
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_slug_key UNIQUE (slug);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_slug_format_check'
      AND conrelid = 'public.categories'::regclass
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_slug_format_check
      CHECK (
        length(slug) BETWEEN 2 AND 60
        AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_name_length_check'
      AND conrelid = 'public.categories'::regclass
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_name_length_check
      CHECK (length(btrim(name)) BETWEEN 2 AND 80);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_sort_order_check'
      AND conrelid = 'public.categories'::regclass
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_sort_order_check
      CHECK (sort_order >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS categories_active_sort_idx
  ON public.categories (active, sort_order, name);

-- Semilla idempotente de rubros iniciales (Bahía Blanca)
INSERT INTO public.categories (slug, name, active, sort_order)
VALUES
  ('peluquerias', 'Peluquerías', true, 10),
  ('barberias', 'Barberías', true, 20),
  ('estetica', 'Centros de estética', true, 30),
  ('tatuajes', 'Tatuajes y piercing', true, 40),
  ('nutricion', 'Nutrición', true, 50),
  ('salud-y-bienestar', 'Salud y bienestar', true, 60),
  ('otros-servicios', 'Otros servicios', true, 100)
ON CONFLICT (slug) DO NOTHING;

-- ============================================================================
-- 2. public.plans (catálogo paramétrico: free | pro | unlimited)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.plans (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text NOT NULL,
  name text NOT NULL,
  monthly_booking_limit integer NULL,
  max_professionals_included integer NOT NULL,
  extra_professional_allowed boolean NOT NULL DEFAULT false,
  deposits_enabled boolean NOT NULL DEFAULT false,
  directory_priority integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plans_code_key'
      AND conrelid = 'public.plans'::regclass
  ) THEN
    ALTER TABLE public.plans
      ADD CONSTRAINT plans_code_key UNIQUE (code);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plans_code_check'
      AND conrelid = 'public.plans'::regclass
  ) THEN
    ALTER TABLE public.plans
      ADD CONSTRAINT plans_code_check
      CHECK (code IN ('free', 'pro', 'unlimited'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plans_name_length_check'
      AND conrelid = 'public.plans'::regclass
  ) THEN
    ALTER TABLE public.plans
      ADD CONSTRAINT plans_name_length_check
      CHECK (length(btrim(name)) BETWEEN 2 AND 60);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plans_limits_check'
      AND conrelid = 'public.plans'::regclass
  ) THEN
    ALTER TABLE public.plans
      ADD CONSTRAINT plans_limits_check
      CHECK (
        (monthly_booking_limit IS NULL OR monthly_booking_limit > 0)
        AND max_professionals_included > 0
        AND directory_priority >= 0
        AND ((code = 'unlimited') = (monthly_booking_limit IS NULL))
        AND (NOT extra_professional_allowed OR code = 'unlimited')
        AND (NOT deposits_enabled OR code = 'unlimited')
      );
  END IF;
END $$;

-- Semilla idempotente de planes aprobados (docs/PRODUCT.md §3)
INSERT INTO public.plans (
  code,
  name,
  monthly_booking_limit,
  max_professionals_included,
  extra_professional_allowed,
  deposits_enabled,
  directory_priority
)
VALUES
  ('free', 'Plan Free', 15, 1, false, false, 10),
  ('pro', 'Plan Pro', 50, 1, false, false, 50),
  ('unlimited', 'Plan Ilimitado', NULL, 5, true, true, 100)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- 3. public.establishments (tenant principal con ubicación agnóstica y L-02)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.establishments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id uuid NOT NULL DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  category_id bigint NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  name text NOT NULL,
  description text NULL,
  logo_url text NULL,
  whatsapp_contact text NULL,
  country_code text NOT NULL DEFAULT 'AR',
  province text NOT NULL DEFAULT 'Buenos Aires',
  city text NOT NULL DEFAULT 'Bahía Blanca',
  neighborhood text NULL,
  address_line text NULL,
  timezone text NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
  min_booking_notice_minutes integer NOT NULL DEFAULT 60,
  max_booking_advance_days integer NOT NULL DEFAULT 60,
  slot_interval_minutes integer NOT NULL DEFAULT 30,
  cancellation_window_hours integer NOT NULL DEFAULT 24,
  max_reschedules_per_booking integer NOT NULL DEFAULT 1,
  deposit_policy_accepted_at timestamptz NULL,
  deposit_policy_version text NULL,
  deposit_policy_accepted_by uuid NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  moderation_status text NOT NULL DEFAULT 'pending_review',
  approved_at timestamptz NULL,
  approved_by uuid NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishments_public_id_key'
      AND conrelid = 'public.establishments'::regclass
  ) THEN
    ALTER TABLE public.establishments
      ADD CONSTRAINT establishments_public_id_key UNIQUE (public_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishments_slug_key'
      AND conrelid = 'public.establishments'::regclass
  ) THEN
    ALTER TABLE public.establishments
      ADD CONSTRAINT establishments_slug_key UNIQUE (slug);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishments_slug_format_and_reserved_check'
      AND conrelid = 'public.establishments'::regclass
  ) THEN
    ALTER TABLE public.establishments
      ADD CONSTRAINT establishments_slug_format_and_reserved_check
      CHECK (
        length(slug) BETWEEN 3 AND 60
        AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
        AND slug NOT IN (
          'api', 'admin', 'login', 'logout', 'registro', 'recuperar',
          'cuenta', 'mfa', 'mi-turno', 'panel', 'dashboard', 'auth',
          'oauth', 'webhooks', 'cron', 'health', 'buscar', 'directorio',
          'categorias', 'planes', 'ayuda', 'soporte', 'terminos',
          'privacidad', 'contacto', 'nosotros', 'static', 'assets',
          'public', 'private', 'next', 'favicon', 'robots', 'sitemap',
          'app', 'www', 'root', 'system', 'turnos', 'reservas', 'booking',
          'bookings', 'establecimiento', 'establecimientos', 'profesional',
          'profesionales', 'cliente', 'clientes', 'pagos', 'mercadopago'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishments_text_fields_check'
      AND conrelid = 'public.establishments'::regclass
  ) THEN
    ALTER TABLE public.establishments
      ADD CONSTRAINT establishments_text_fields_check
      CHECK (
        length(btrim(name)) BETWEEN 2 AND 100
        AND (description IS NULL OR length(btrim(description)) <= 1000)
        AND (logo_url IS NULL OR (length(logo_url) <= 500 AND logo_url ~ '^https://'))
        AND (whatsapp_contact IS NULL OR whatsapp_contact ~ '^[0-9]{8,15}$')
        AND country_code ~ '^[A-Z]{2}$'
        AND length(btrim(province)) BETWEEN 2 AND 80
        AND length(btrim(city)) BETWEEN 2 AND 80
        AND (neighborhood IS NULL OR length(btrim(neighborhood)) BETWEEN 2 AND 80)
        AND (address_line IS NULL OR length(btrim(address_line)) BETWEEN 3 AND 160)
        AND length(btrim(timezone)) BETWEEN 3 AND 64
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishments_booking_rules_check'
      AND conrelid = 'public.establishments'::regclass
  ) THEN
    ALTER TABLE public.establishments
      ADD CONSTRAINT establishments_booking_rules_check
      CHECK (
        min_booking_notice_minutes >= 0
        AND min_booking_notice_minutes <= 43200
        AND max_booking_advance_days BETWEEN 1 AND 365
        AND slot_interval_minutes > 0
        AND slot_interval_minutes <= 120
        AND cancellation_window_hours >= 0
        AND cancellation_window_hours <= 720
        AND max_reschedules_per_booking >= 0
        AND max_reschedules_per_booking <= 10
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishments_moderation_status_check'
      AND conrelid = 'public.establishments'::regclass
  ) THEN
    ALTER TABLE public.establishments
      ADD CONSTRAINT establishments_moderation_status_check
      CHECK (
        moderation_status IN ('pending_review', 'approved', 'rejected', 'suspended')
        AND (
          moderation_status <> 'approved'
          OR (approved_at IS NOT NULL AND approved_by IS NOT NULL)
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishments_deposit_policy_consistency_check'
      AND conrelid = 'public.establishments'::regclass
  ) THEN
    ALTER TABLE public.establishments
      ADD CONSTRAINT establishments_deposit_policy_consistency_check
      CHECK (
        (deposit_policy_accepted_at IS NULL) = (deposit_policy_version IS NULL)
        AND (deposit_policy_accepted_at IS NULL) = (deposit_policy_accepted_by IS NULL)
        AND (deposit_policy_version IS NULL OR length(btrim(deposit_policy_version)) BETWEEN 2 AND 40)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS establishments_category_id_idx
  ON public.establishments (category_id);

CREATE INDEX IF NOT EXISTS establishments_directory_idx
  ON public.establishments (moderation_status, city, category_id);

CREATE INDEX IF NOT EXISTS establishments_approved_by_idx
  ON public.establishments (approved_by)
  WHERE approved_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS establishments_deposit_policy_accepted_by_idx
  ON public.establishments (deposit_policy_accepted_by)
  WHERE deposit_policy_accepted_by IS NOT NULL;

-- ============================================================================
-- 4. public.establishment_subscriptions (1 suscripción vigente por local)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.establishment_subscriptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  plan_id bigint NOT NULL REFERENCES public.plans(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active',
  extra_professionals_count integer NOT NULL DEFAULT 0,
  current_period_start timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz NULL,
  assigned_by uuid NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishment_subscriptions_establishment_id_key'
      AND conrelid = 'public.establishment_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.establishment_subscriptions
      ADD CONSTRAINT establishment_subscriptions_establishment_id_key UNIQUE (establishment_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishment_subscriptions_status_check'
      AND conrelid = 'public.establishment_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.establishment_subscriptions
      ADD CONSTRAINT establishment_subscriptions_status_check
      CHECK (status IN ('active', 'past_due', 'cancelled'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishment_subscriptions_counts_and_period_check'
      AND conrelid = 'public.establishment_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.establishment_subscriptions
      ADD CONSTRAINT establishment_subscriptions_counts_and_period_check
      CHECK (
        extra_professionals_count >= 0
        AND extra_professionals_count <= 50
        AND (current_period_end IS NULL OR current_period_end > current_period_start)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS establishment_subscriptions_plan_id_idx
  ON public.establishment_subscriptions (plan_id);

CREATE INDEX IF NOT EXISTS establishment_subscriptions_assigned_by_idx
  ON public.establishment_subscriptions (assigned_by)
  WHERE assigned_by IS NOT NULL;

-- ============================================================================
-- 5. public.professionals (1:N por establecimiento; sin user_id duplicado §3.6)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.professionals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id uuid NOT NULL DEFAULT gen_random_uuid(),
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  display_name text NOT NULL,
  bio text NULL,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'professionals_public_id_key'
      AND conrelid = 'public.professionals'::regclass
  ) THEN
    ALTER TABLE public.professionals
      ADD CONSTRAINT professionals_public_id_key UNIQUE (public_id);
  END IF;

  -- H-03 / DATABASE.md §3.6: padre compuesto para FKs locales
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'professionals_establishment_id_id_key'
      AND conrelid = 'public.professionals'::regclass
  ) THEN
    ALTER TABLE public.professionals
      ADD CONSTRAINT professionals_establishment_id_id_key UNIQUE (establishment_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'professionals_fields_check'
      AND conrelid = 'public.professionals'::regclass
  ) THEN
    ALTER TABLE public.professionals
      ADD CONSTRAINT professionals_fields_check
      CHECK (
        length(btrim(display_name)) BETWEEN 2 AND 100
        AND (bio IS NULL OR length(btrim(bio)) <= 500)
        AND sort_order >= 0
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS professionals_establishment_active_idx
  ON public.professionals (establishment_id, is_active, sort_order);

-- ============================================================================
-- 6. public.establishment_members (única autoridad de membresía y agenda H-04)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.establishment_members (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  establishment_id bigint NOT NULL REFERENCES public.establishments(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  role text NOT NULL,
  professional_id bigint NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishment_members_establishment_user_key'
      AND conrelid = 'public.establishment_members'::regclass
  ) THEN
    ALTER TABLE public.establishment_members
      ADD CONSTRAINT establishment_members_establishment_user_key UNIQUE (establishment_id, user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishment_members_role_check'
      AND conrelid = 'public.establishment_members'::regclass
  ) THEN
    ALTER TABLE public.establishment_members
      ADD CONSTRAINT establishment_members_role_check
      CHECK (
        role IN ('owner', 'staff')
        AND (role <> 'staff' OR professional_id IS NOT NULL)
      );
  END IF;

  -- H-03: FK compuesta impide vincular un profesional de otro establecimiento
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'establishment_members_same_establishment_professional_fkey'
      AND conrelid = 'public.establishment_members'::regclass
  ) THEN
    ALTER TABLE public.establishment_members
      ADD CONSTRAINT establishment_members_same_establishment_professional_fkey
      FOREIGN KEY (establishment_id, professional_id)
      REFERENCES public.professionals(establishment_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

-- Un profesional puede tener a lo sumo 1 cuenta staff activa asignada
CREATE UNIQUE INDEX IF NOT EXISTS establishment_members_active_staff_professional_uidx
  ON public.establishment_members (establishment_id, professional_id)
  WHERE role = 'staff' AND is_active = true AND professional_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS establishment_members_user_active_idx
  ON public.establishment_members (user_id, is_active, establishment_id);

CREATE INDEX IF NOT EXISTS establishment_members_est_prof_idx
  ON public.establishment_members (establishment_id, professional_id)
  WHERE professional_id IS NOT NULL;

-- ============================================================================
-- 7. FK pendiente de Fase 2.2 en public.audit_logs.establishment_id
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_establishment_id_fkey'
      AND conrelid = 'public.audit_logs'::regclass
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_establishment_id_fkey
      FOREIGN KEY (establishment_id)
      REFERENCES public.establishments(id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS audit_logs_establishment_id_idx
  ON public.audit_logs (establishment_id, created_at DESC)
  WHERE establishment_id IS NOT NULL;

-- ============================================================================
-- 8. Helpers RLS en esquema private (SECURITY DEFINER, SET search_path = '')
-- ============================================================================
CREATE OR REPLACE FUNCTION private.is_establishment_member(target_establishment_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT target_establishment_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.establishment_members AS m
      JOIN public.profiles AS p ON p.id = m.user_id
      WHERE m.establishment_id = target_establishment_id
        AND m.user_id = private.current_actor_uid()
        AND p.platform_role = 'user'
        AND m.is_active = true
        AND (
          m.role = 'owner'
          OR (
            m.role = 'staff'
            AND m.professional_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM public.professionals AS pr
              WHERE pr.id = m.professional_id
                AND pr.establishment_id = m.establishment_id
                AND pr.is_active = true
            )
          )
        )
    );
$$;

CREATE OR REPLACE FUNCTION private.is_establishment_owner(target_establishment_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT target_establishment_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.establishment_members AS m
      JOIN public.profiles AS p ON p.id = m.user_id
      WHERE m.establishment_id = target_establishment_id
        AND m.user_id = private.current_actor_uid()
        AND p.platform_role = 'user'
        AND m.role = 'owner'
        AND m.is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION private.current_actor_professional_id(target_establishment_id bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.professional_id
  FROM public.establishment_members AS m
  JOIN public.profiles AS p ON p.id = m.user_id
  JOIN public.professionals AS pr
    ON pr.id = m.professional_id
   AND pr.establishment_id = m.establishment_id
  WHERE m.establishment_id = target_establishment_id
    AND m.user_id = private.current_actor_uid()
    AND p.platform_role = 'user'
    AND m.role = 'staff'
    AND m.is_active = true
    AND pr.is_active = true
  LIMIT 1;
$$;

-- H-04: dueño accede a todas las agendas de su local; staff accede EXCLUSIVAMENTE a su propia agenda activa;
-- platform_admin solo con AAL2.
CREATE OR REPLACE FUNCTION private.can_access_professional(
  target_establishment_id bigint,
  target_professional_id bigint
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT target_establishment_id IS NOT NULL
    AND target_professional_id IS NOT NULL
    AND (
      private.is_platform_admin()
      OR private.is_establishment_owner(target_establishment_id)
      OR EXISTS (
        SELECT 1
        FROM public.establishment_members AS m
        JOIN public.profiles AS p ON p.id = m.user_id
        JOIN public.professionals AS pr
          ON pr.id = m.professional_id
         AND pr.establishment_id = m.establishment_id
        WHERE m.establishment_id = target_establishment_id
          AND m.user_id = private.current_actor_uid()
          AND p.platform_role = 'user'
          AND m.role = 'staff'
          AND m.is_active = true
          AND m.professional_id = target_professional_id
          AND pr.is_active = true
      )
    );
$$;

REVOKE ALL ON FUNCTION private.is_establishment_member(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.is_establishment_owner(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.current_actor_professional_id(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.is_establishment_member(bigint) FROM anon;
    REVOKE ALL ON FUNCTION private.is_establishment_owner(bigint) FROM anon;
    REVOKE ALL ON FUNCTION private.current_actor_professional_id(bigint) FROM anon;
    REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.is_establishment_member(bigint) FROM authenticated;
    REVOKE ALL ON FUNCTION private.is_establishment_owner(bigint) FROM authenticated;
    REVOKE ALL ON FUNCTION private.current_actor_professional_id(bigint) FROM authenticated;
    REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON FUNCTION private.is_establishment_member(bigint) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.is_establishment_owner(bigint) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.current_actor_professional_id(bigint) FROM turnosbahia_portal;
    REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.is_establishment_member(bigint) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.is_establishment_owner(bigint) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.current_actor_professional_id(bigint) TO turnosbahia_app;
    GRANT EXECUTE ON FUNCTION private.can_access_professional(bigint, bigint) TO turnosbahia_app;
  END IF;
END $$;

-- ============================================================================
-- 9. Triggers de invariantes de negocio y seguridad (defensa en profundidad)
-- ============================================================================

-- 9.1 Invariantes de establishments (inmutabilidad de moderación para dueños y elegibilidad de señas)
CREATE OR REPLACE FUNCTION private.protect_establishment_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_plan_deposits_enabled boolean;
  v_category_active boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin') THEN
      IF NEW.moderation_status IS DISTINCT FROM 'pending_review'
         OR NEW.approved_at IS NOT NULL
         OR NEW.approved_by IS NOT NULL
         OR NEW.deposit_policy_accepted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Alta de establecimiento requiere estado inicial pending_review sin aprobación ni política previa'
          USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.public_id IS DISTINCT FROM OLD.public_id THEN
    RAISE EXCEPTION 'No se permite modificar id ni public_id de establishments'
      USING ERRCODE = '42501';
  END IF;

  IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin') THEN
    IF NOT private.is_platform_admin() THEN
      IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
         OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
         OR NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
        RAISE EXCEPTION 'Solo platform_admin (AAL2) puede modificar el estado de moderación'
          USING ERRCODE = '42501';
      END IF;

      IF OLD.moderation_status = 'approved' AND NEW.slug IS DISTINCT FROM OLD.slug THEN
        RAISE EXCEPTION 'No se permite cambiar el slug de un establecimiento aprobado'
          USING ERRCODE = '42501';
      END IF;

      IF NEW.category_id IS DISTINCT FROM OLD.category_id THEN
        SELECT c.active INTO v_category_active
        FROM public.categories AS c
        WHERE c.id = NEW.category_id;

        IF COALESCE(v_category_active, false) = false THEN
          RAISE EXCEPTION 'La categoría seleccionada no existe o está inactiva'
            USING ERRCODE = '22023';
        END IF;
      END IF;
    ELSIF NEW.moderation_status = 'approved'
          AND OLD.moderation_status IS DISTINCT FROM 'approved'
          AND NEW.approved_by IS DISTINCT FROM private.current_actor_uid() THEN
      RAISE EXCEPTION 'approved_by debe coincidir con el platform_admin autenticado'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.deposit_policy_accepted_at IS DISTINCT FROM OLD.deposit_policy_accepted_at
     AND NEW.deposit_policy_accepted_at IS NOT NULL THEN
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
       AND NEW.deposit_policy_accepted_by IS DISTINCT FROM private.current_actor_uid() THEN
      RAISE EXCEPTION 'deposit_policy_accepted_by debe coincidir con el actor autenticado'
        USING ERRCODE = '42501';
    END IF;

    SELECT p.deposits_enabled
    INTO v_plan_deposits_enabled
    FROM public.establishment_subscriptions AS es
    JOIN public.plans AS p ON p.id = es.plan_id
    WHERE es.establishment_id = NEW.id
      AND es.status = 'active';

    IF NEW.moderation_status <> 'approved' OR COALESCE(v_plan_deposits_enabled, false) = false THEN
      RAISE EXCEPTION 'La política de señas solo puede aceptarse en establecimientos aprobados con Plan Ilimitado activo'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.protect_establishment_invariants() FROM PUBLIC;

DROP TRIGGER IF EXISTS establishments_protect_invariants ON public.establishments;
CREATE TRIGGER establishments_protect_invariants
  BEFORE INSERT OR UPDATE ON public.establishments
  FOR EACH ROW
  EXECUTE FUNCTION private.protect_establishment_invariants();

-- 9.2 Invariantes de establishment_subscriptions (extras solo en plan unlimited)
CREATE OR REPLACE FUNCTION private.enforce_subscription_plan_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_extra_allowed boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.establishment_id IS DISTINCT FROM OLD.establishment_id) THEN
    RAISE EXCEPTION 'No se permite modificar id ni establishment_id en establishment_subscriptions'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.extra_professional_allowed
  INTO v_extra_allowed
  FROM public.plans AS p
  WHERE p.id = NEW.plan_id;

  IF v_extra_allowed IS NULL THEN
    RAISE EXCEPTION 'Plan inexistente en public.plans' USING ERRCODE = '23503';
  END IF;

  IF NEW.extra_professionals_count > 0 AND NOT v_extra_allowed THEN
    RAISE EXCEPTION 'Solo el Plan Ilimitado admite profesionales adicionales'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.enforce_subscription_plan_invariants() FROM PUBLIC;

DROP TRIGGER IF EXISTS establishment_subscriptions_enforce_invariants ON public.establishment_subscriptions;
CREATE TRIGGER establishment_subscriptions_enforce_invariants
  BEFORE INSERT OR UPDATE ON public.establishment_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION private.enforce_subscription_plan_invariants();

-- 9.3 Invariantes de professionals + límite concurrente de profesionales activos por plan
CREATE OR REPLACE FUNCTION private.enforce_professional_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max_allowed integer;
  v_active_count integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.public_id IS DISTINCT FROM OLD.public_id
       OR NEW.establishment_id IS DISTINCT FROM OLD.establishment_id THEN
      RAISE EXCEPTION 'No se permite modificar id, public_id ni establishment_id de professionals'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Lock transaccional por establecimiento para serializar altas/reactivaciones concurrentes
  PERFORM pg_advisory_xact_lock(
    hashtextextended('tb:prof_limit:' || NEW.establishment_id::text, 0)
  );

  IF (TG_OP = 'INSERT' AND NEW.is_active = true)
     OR (TG_OP = 'UPDATE' AND OLD.is_active = false AND NEW.is_active = true) THEN
    SELECT p.max_professionals_included + es.extra_professionals_count
    INTO v_max_allowed
    FROM public.establishment_subscriptions AS es
    JOIN public.plans AS p ON p.id = es.plan_id
    WHERE es.establishment_id = NEW.establishment_id
      AND es.status = 'active';

    IF v_max_allowed IS NULL THEN
      RAISE EXCEPTION 'El establecimiento no posee suscripción activa registrada'
        USING ERRCODE = '42501';
    END IF;

    SELECT count(*)::integer
    INTO v_active_count
    FROM public.professionals AS pr
    WHERE pr.establishment_id = NEW.establishment_id
      AND pr.is_active = true
      AND (TG_OP = 'INSERT' OR pr.id <> NEW.id);

    IF v_active_count + 1 > v_max_allowed THEN
      RAISE EXCEPTION 'Límite de profesionales activos alcanzado para el plan vigente (%/%)'
        , v_active_count, v_max_allowed
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.is_active = true AND NEW.is_active = false
     AND session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin') THEN
    SELECT count(*)::integer
    INTO v_active_count
    FROM public.professionals AS pr
    WHERE pr.establishment_id = NEW.establishment_id
      AND pr.is_active = true
      AND pr.id <> NEW.id;

    IF v_active_count < 1 THEN
      RAISE EXCEPTION 'El establecimiento debe conservar al menos un profesional activo'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.enforce_professional_invariants() FROM PUBLIC;

DROP TRIGGER IF EXISTS professionals_enforce_invariants ON public.professionals;
CREATE TRIGGER professionals_enforce_invariants
  BEFORE INSERT OR UPDATE ON public.professionals
  FOR EACH ROW
  EXECUTE FUNCTION private.enforce_professional_invariants();

-- 9.4 Invariantes de establishment_members (incompatibilidad admin, anti-autoescalamiento y consistencia)
CREATE OR REPLACE FUNCTION private.protect_establishment_members_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_platform_role text;
  v_prof_active boolean;
  v_remaining_owners integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.establishment_id IS DISTINCT FROM OLD.establishment_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'No se permite modificar id, establishment_id ni user_id de establishment_members'
        USING ERRCODE = '42501';
    END IF;

    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin')
       AND NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'No se permite modificar role de establishment_members desde runtime'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Coherencia con validateActorContext (HIGH-02 Fase 2.2): platform_admin jamás recibe membresía comercial
  SELECT p.platform_role
  INTO v_platform_role
  FROM public.profiles AS p
  WHERE p.id = NEW.user_id;

  IF v_platform_role IS NULL THEN
    RAISE EXCEPTION 'Perfil inexistente para el miembro' USING ERRCODE = '23503';
  END IF;

  IF v_platform_role = 'platform_admin' THEN
    RAISE EXCEPTION 'Una cuenta platform_admin no puede tener membresía comercial de establecimiento'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.role = 'staff' AND NEW.is_active = true THEN
    SELECT pr.is_active
    INTO v_prof_active
    FROM public.professionals AS pr
    WHERE pr.id = NEW.professional_id
      AND pr.establishment_id = NEW.establishment_id;

    -- Si la pareja (establishment_id, professional_id) no existe, delegar el rechazo 23503
    -- a la FK compuesta `establishment_members_same_establishment_professional_fkey` (H-03).
    IF FOUND AND v_prof_active = false THEN
      RAISE EXCEPTION 'Un miembro staff activo debe estar asignado a un profesional activo del mismo establecimiento'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.role = 'owner' AND OLD.is_active = true
     AND (NEW.is_active = false OR NEW.role <> 'owner') THEN
    SELECT count(*)::integer
    INTO v_remaining_owners
    FROM public.establishment_members AS m
    WHERE m.establishment_id = OLD.establishment_id
      AND m.role = 'owner'
      AND m.is_active = true
      AND m.id <> OLD.id;

    IF v_remaining_owners < 1 THEN
      RAISE EXCEPTION 'El establecimiento debe conservar al menos un owner activo'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.protect_establishment_members_invariants() FROM PUBLIC;

DROP TRIGGER IF EXISTS establishment_members_protect_invariants ON public.establishment_members;
CREATE TRIGGER establishment_members_protect_invariants
  BEFORE INSERT OR UPDATE ON public.establishment_members
  FOR EACH ROW
  EXECUTE FUNCTION private.protect_establishment_members_invariants();

-- ============================================================================
-- 10. Función atómica de alta inicial: establecimiento pending_review + plan free
--     + primer profesional + membresía owner + auditoría append-only
-- ============================================================================
CREATE OR REPLACE FUNCTION private.create_establishment_with_owner(
  p_name text,
  p_slug text,
  p_category_id bigint,
  p_initial_professional_name text,
  p_description text DEFAULT NULL,
  p_whatsapp_contact text DEFAULT NULL,
  p_country_code text DEFAULT 'AR',
  p_province text DEFAULT 'Buenos Aires',
  p_city text DEFAULT 'Bahía Blanca',
  p_neighborhood text DEFAULT NULL,
  p_address_line text DEFAULT NULL,
  p_timezone text DEFAULT 'America/Argentina/Buenos_Aires'
)
RETURNS TABLE (
  establishment_id bigint,
  establishment_public_id uuid,
  establishment_slug text,
  professional_id bigint,
  professional_public_id uuid,
  membership_id bigint,
  subscription_id bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_uid uuid;
  v_profile_role text;
  v_category_active boolean;
  v_free_plan_id bigint;
  v_est_id bigint;
  v_est_public_id uuid;
  v_est_slug text;
  v_prof_id bigint;
  v_prof_public_id uuid;
  v_membership_id bigint;
  v_subscription_id bigint;
BEGIN
  v_actor_uid := private.current_actor_uid();
  IF v_actor_uid IS NULL THEN
    RAISE EXCEPTION 'Se requiere sesión verificada para crear un establecimiento'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.platform_role
  INTO v_profile_role
  FROM public.profiles AS p
  WHERE p.id = v_actor_uid;

  IF v_profile_role IS NULL THEN
    RAISE EXCEPTION 'El actor no posee perfil verificado en public.profiles'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_role <> 'user' THEN
    RAISE EXCEPTION 'Las cuentas platform_admin no pueden crear establecimientos comerciales'
      USING ERRCODE = '42501';
  END IF;

  SELECT c.active
  INTO v_category_active
  FROM public.categories AS c
  WHERE c.id = p_category_id;

  IF COALESCE(v_category_active, false) = false THEN
    RAISE EXCEPTION 'Categoría inexistente o inactiva'
      USING ERRCODE = '22023';
  END IF;

  SELECT pl.id
  INTO v_free_plan_id
  FROM public.plans AS pl
  WHERE pl.code = 'free';

  IF v_free_plan_id IS NULL THEN
    RAISE EXCEPTION 'Plan inicial free no encontrado en public.plans'
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.establishments (
    name,
    slug,
    category_id,
    description,
    whatsapp_contact,
    country_code,
    province,
    city,
    neighborhood,
    address_line,
    timezone,
    moderation_status
  )
  VALUES (
    btrim(p_name),
    lower(btrim(p_slug)),
    p_category_id,
    NULLIF(btrim(COALESCE(p_description, '')), ''),
    NULLIF(btrim(COALESCE(p_whatsapp_contact, '')), ''),
    upper(btrim(COALESCE(p_country_code, 'AR'))),
    btrim(COALESCE(p_province, 'Buenos Aires')),
    btrim(COALESCE(p_city, 'Bahía Blanca')),
    NULLIF(btrim(COALESCE(p_neighborhood, '')), ''),
    NULLIF(btrim(COALESCE(p_address_line, '')), ''),
    btrim(COALESCE(p_timezone, 'America/Argentina/Buenos_Aires')),
    'pending_review'
  )
  RETURNING id, public_id, slug
  INTO v_est_id, v_est_public_id, v_est_slug;

  INSERT INTO public.establishment_subscriptions (
    establishment_id,
    plan_id,
    status,
    extra_professionals_count
  )
  VALUES (
    v_est_id,
    v_free_plan_id,
    'active',
    0
  )
  RETURNING id INTO v_subscription_id;

  INSERT INTO public.professionals (
    establishment_id,
    display_name,
    is_active,
    sort_order
  )
  VALUES (
    v_est_id,
    btrim(p_initial_professional_name),
    true,
    0
  )
  RETURNING id, public_id INTO v_prof_id, v_prof_public_id;

  INSERT INTO public.establishment_members (
    establishment_id,
    user_id,
    role,
    professional_id,
    is_active
  )
  VALUES (
    v_est_id,
    v_actor_uid,
    'owner',
    v_prof_id,
    true
  )
  RETURNING id INTO v_membership_id;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    establishment_id,
    action,
    target_type,
    target_id,
    metadata_json
  )
  VALUES (
    v_actor_uid,
    'establishment_owner',
    v_est_id,
    'establishment.created',
    'establishment',
    v_est_public_id::text,
    jsonb_build_object(
      'slug', v_est_slug,
      'planCode', 'free',
      'moderationStatus', 'pending_review'
    )
  );

  RETURN QUERY SELECT
    v_est_id,
    v_est_public_id,
    v_est_slug,
    v_prof_id,
    v_prof_public_id,
    v_membership_id,
    v_subscription_id;
END;
$$;

REVOKE ALL ON FUNCTION private.create_establishment_with_owner(
  text, text, bigint, text, text, text, text, text, text, text, text, text
) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.create_establishment_with_owner(
      text, text, bigint, text, text, text, text, text, text, text, text, text
    ) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.create_establishment_with_owner(
      text, text, bigint, text, text, text, text, text, text, text, text, text
    ) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON FUNCTION private.create_establishment_with_owner(
      text, text, bigint, text, text, text, text, text, text, text, text, text
    ) FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.create_establishment_with_owner(
      text, text, bigint, text, text, text, text, text, text, text, text, text
    ) TO turnosbahia_app;
  END IF;
END $$;

-- ============================================================================
-- 11. Actualizar private.record_audit_log para derivar rol multi-tenant real
--     cuando p_establishment_id IS NOT NULL (impide falsificar tenant ajeno)
-- ============================================================================
CREATE OR REPLACE FUNCTION private.record_audit_log(
  p_action text,
  p_target_type text,
  p_target_id text,
  p_metadata_json jsonb DEFAULT '{}'::jsonb,
  p_establishment_id bigint DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_uid uuid;
  v_actor_aal text;
  v_profile_role text;
  v_member_role text;
  v_effective_role text;
  v_clean_action text;
  v_clean_target_type text;
  v_clean_target_id text;
  v_inserted_id bigint;
BEGIN
  v_clean_action := btrim(COALESCE(p_action, ''));
  v_clean_target_type := btrim(COALESCE(p_target_type, ''));
  v_clean_target_id := btrim(COALESCE(p_target_id, ''));

  IF length(v_clean_action) < 3 OR length(v_clean_action) > 100 THEN
    RAISE EXCEPTION 'action inválida para audit_logs' USING ERRCODE = '22023';
  END IF;
  IF length(v_clean_target_type) < 2 OR length(v_clean_target_type) > 60 THEN
    RAISE EXCEPTION 'target_type inválido para audit_logs' USING ERRCODE = '22023';
  END IF;
  IF length(v_clean_target_id) < 1 OR length(v_clean_target_id) > 128 THEN
    RAISE EXCEPTION 'target_id inválido para audit_logs' USING ERRCODE = '22023';
  END IF;
  IF p_metadata_json IS NULL OR jsonb_typeof(p_metadata_json) <> 'object' THEN
    RAISE EXCEPTION 'metadata_json debe ser un objeto JSON' USING ERRCODE = '22023';
  END IF;
  IF octet_length(p_metadata_json::text) > 8192 THEN
    RAISE EXCEPTION 'metadata_json excede el tamaño máximo permitido' USING ERRCODE = '22023';
  END IF;
  IF p_metadata_json::text ~* '(otpauth://|data:image/svg\+xml)' THEN
    RAISE EXCEPTION 'metadata_json contiene material MFA prohibido' USING ERRCODE = '22023';
  END IF;

  IF v_clean_action LIKE 'cli.%' OR v_clean_action LIKE 'admin.privilege.%' THEN
    RAISE EXCEPTION 'Acción de auditoría reservada a procedimientos administrativos fuera de runtime'
      USING ERRCODE = '42501';
  END IF;

  v_actor_uid := private.current_actor_uid();
  v_actor_aal := private.current_actor_aal();

  IF v_actor_uid IS NULL THEN
    IF p_establishment_id IS NOT NULL THEN
      RAISE EXCEPTION 'Un actor anónimo no puede atribuir eventos a un establishment_id privado'
        USING ERRCODE = '42501';
    END IF;
    v_effective_role := 'public_guest';
  ELSE
    SELECT p.platform_role
    INTO v_profile_role
    FROM public.profiles AS p
    WHERE p.id = v_actor_uid;

    IF v_profile_role IS NULL THEN
      RAISE EXCEPTION 'Actor sin perfil verificado en public.profiles'
        USING ERRCODE = '42501';
    END IF;

    IF v_profile_role = 'platform_admin' THEN
      IF v_actor_aal = 'aal2' THEN
        v_effective_role := 'platform_admin';
      ELSE
        v_effective_role := 'platform_admin_aal1';
      END IF;
    ELSIF p_establishment_id IS NOT NULL THEN
      SELECT m.role
      INTO v_member_role
      FROM public.establishment_members AS m
      LEFT JOIN public.professionals AS pr
        ON pr.id = m.professional_id
       AND pr.establishment_id = m.establishment_id
      WHERE m.establishment_id = p_establishment_id
        AND m.user_id = v_actor_uid
        AND m.is_active = true
        AND (
          m.role = 'owner'
          OR (m.role = 'staff' AND m.professional_id IS NOT NULL AND pr.is_active = true)
        );

      IF v_member_role = 'owner' THEN
        v_effective_role := 'establishment_owner';
      ELSIF v_member_role = 'staff' THEN
        v_effective_role := 'staff';
      ELSE
        RAISE EXCEPTION 'Actor sin membresía activa en el establecimiento indicado'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      v_effective_role := 'user';
    END IF;
  END IF;

  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    establishment_id,
    action,
    target_type,
    target_id,
    metadata_json
  )
  VALUES (
    v_actor_uid,
    v_effective_role,
    p_establishment_id,
    v_clean_action,
    v_clean_target_type,
    v_clean_target_id,
    p_metadata_json
  )
  RETURNING id INTO v_inserted_id;

  RETURN v_inserted_id;
END;
$$;

-- ============================================================================
-- 12. Privilegios mínimos y FORCE ROW LEVEL SECURITY en las 6 tablas nuevas
--     (Cero acceso vía Data API: PUBLIC, anon, authenticated y turnosbahia_portal)
-- ============================================================================
REVOKE ALL ON TABLE public.categories FROM PUBLIC;
REVOKE ALL ON TABLE public.plans FROM PUBLIC;
REVOKE ALL ON TABLE public.establishments FROM PUBLIC;
REVOKE ALL ON TABLE public.establishment_subscriptions FROM PUBLIC;
REVOKE ALL ON TABLE public.professionals FROM PUBLIC;
REVOKE ALL ON TABLE public.establishment_members FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'turnosbahia_portal']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.categories FROM %I', v_role);
      EXECUTE format('REVOKE ALL ON TABLE public.plans FROM %I', v_role);
      EXECUTE format('REVOKE ALL ON TABLE public.establishments FROM %I', v_role);
      EXECUTE format('REVOKE ALL ON TABLE public.establishment_subscriptions FROM %I', v_role);
      EXECUTE format('REVOKE ALL ON TABLE public.professionals FROM %I', v_role);
      EXECUTE format('REVOKE ALL ON TABLE public.establishment_members FROM %I', v_role);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    REVOKE ALL ON TABLE public.categories FROM turnosbahia_app;
    REVOKE ALL ON TABLE public.plans FROM turnosbahia_app;
    REVOKE ALL ON TABLE public.establishments FROM turnosbahia_app;
    REVOKE ALL ON TABLE public.establishment_subscriptions FROM turnosbahia_app;
    REVOKE ALL ON TABLE public.professionals FROM turnosbahia_app;
    REVOKE ALL ON TABLE public.establishment_members FROM turnosbahia_app;

    -- Privilegios mínimos por tabla (cero DELETE físico en runtime; cero escritura directa en plans/subscriptions)
    GRANT SELECT, INSERT, UPDATE ON TABLE public.categories TO turnosbahia_app;
    GRANT SELECT ON TABLE public.plans TO turnosbahia_app;
    GRANT SELECT, UPDATE ON TABLE public.establishments TO turnosbahia_app;
    GRANT SELECT ON TABLE public.establishment_subscriptions TO turnosbahia_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE public.professionals TO turnosbahia_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE public.establishment_members TO turnosbahia_app;
  END IF;
END $$;

-- 12.1 RLS public.categories
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS categories_select_active_or_admin ON public.categories;
CREATE POLICY categories_select_active_or_admin ON public.categories
  FOR SELECT
  TO turnosbahia_app
  USING (active = true OR (SELECT private.is_platform_admin()));

DROP POLICY IF EXISTS categories_insert_admin ON public.categories;
CREATE POLICY categories_insert_admin ON public.categories
  FOR INSERT
  TO turnosbahia_app
  WITH CHECK ((SELECT private.is_platform_admin()));

DROP POLICY IF EXISTS categories_update_admin ON public.categories;
CREATE POLICY categories_update_admin ON public.categories
  FOR UPDATE
  TO turnosbahia_app
  USING ((SELECT private.is_platform_admin()))
  WITH CHECK ((SELECT private.is_platform_admin()));

DROP POLICY IF EXISTS categories_migrator_maintenance ON public.categories;
CREATE POLICY categories_migrator_maintenance ON public.categories
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- 12.2 RLS public.plans (catálogo de solo lectura en runtime)
ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS plans_select_app ON public.plans;
CREATE POLICY plans_select_app ON public.plans
  FOR SELECT
  TO turnosbahia_app
  USING (true);

DROP POLICY IF EXISTS plans_migrator_maintenance ON public.plans;
CREATE POLICY plans_migrator_maintenance ON public.plans
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- 12.3 RLS public.establishments (estrictamente privado por membresía o platform_admin AAL2)
ALTER TABLE public.establishments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.establishments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS establishments_select_member_or_admin ON public.establishments;
CREATE POLICY establishments_select_member_or_admin ON public.establishments
  FOR SELECT
  TO turnosbahia_app
  USING (
    private.is_establishment_member(id)
    OR (SELECT private.is_platform_admin())
  );

DROP POLICY IF EXISTS establishments_update_owner_or_admin ON public.establishments;
CREATE POLICY establishments_update_owner_or_admin ON public.establishments
  FOR UPDATE
  TO turnosbahia_app
  USING (
    private.is_establishment_owner(id)
    OR (SELECT private.is_platform_admin())
  )
  WITH CHECK (
    private.is_establishment_owner(id)
    OR (SELECT private.is_platform_admin())
  );

DROP POLICY IF EXISTS establishments_migrator_maintenance ON public.establishments;
CREATE POLICY establishments_migrator_maintenance ON public.establishments
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- 12.4 RLS public.establishment_subscriptions (lectura miembro/admin; alta atómica vía create_establishment_with_owner)
ALTER TABLE public.establishment_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.establishment_subscriptions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS establishment_subscriptions_select_member_or_admin ON public.establishment_subscriptions;
CREATE POLICY establishment_subscriptions_select_member_or_admin ON public.establishment_subscriptions
  FOR SELECT
  TO turnosbahia_app
  USING (
    private.is_establishment_member(establishment_id)
    OR (SELECT private.is_platform_admin())
  );

DROP POLICY IF EXISTS establishment_subscriptions_migrator_maintenance ON public.establishment_subscriptions;
CREATE POLICY establishment_subscriptions_migrator_maintenance ON public.establishment_subscriptions
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- 12.5 RLS public.professionals (H-04: dueño ve todo su local; staff ve EXCLUSIVAMENTE su propia agenda)
ALTER TABLE public.professionals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.professionals FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS professionals_select_scoped ON public.professionals;
CREATE POLICY professionals_select_scoped ON public.professionals
  FOR SELECT
  TO turnosbahia_app
  USING (private.can_access_professional(establishment_id, id));

DROP POLICY IF EXISTS professionals_insert_owner ON public.professionals;
CREATE POLICY professionals_insert_owner ON public.professionals
  FOR INSERT
  TO turnosbahia_app
  WITH CHECK (private.is_establishment_owner(establishment_id));

DROP POLICY IF EXISTS professionals_update_owner ON public.professionals;
CREATE POLICY professionals_update_owner ON public.professionals
  FOR UPDATE
  TO turnosbahia_app
  USING (private.is_establishment_owner(establishment_id))
  WITH CHECK (private.is_establishment_owner(establishment_id));

DROP POLICY IF EXISTS professionals_migrator_maintenance ON public.professionals;
CREATE POLICY professionals_migrator_maintenance ON public.professionals
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);

-- 12.6 RLS public.establishment_members (staff solo ve su propia fila; owner gestiona staff de su local)
ALTER TABLE public.establishment_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.establishment_members FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS establishment_members_select_scoped ON public.establishment_members;
CREATE POLICY establishment_members_select_scoped ON public.establishment_members
  FOR SELECT
  TO turnosbahia_app
  USING (
    (user_id = (SELECT private.current_actor_uid()) AND is_active = true)
    OR private.is_establishment_owner(establishment_id)
    OR (SELECT private.is_platform_admin())
  );

DROP POLICY IF EXISTS establishment_members_insert_staff_by_owner ON public.establishment_members;
CREATE POLICY establishment_members_insert_staff_by_owner ON public.establishment_members
  FOR INSERT
  TO turnosbahia_app
  WITH CHECK (
    private.is_establishment_owner(establishment_id)
    AND role = 'staff'
    AND professional_id IS NOT NULL
  );

DROP POLICY IF EXISTS establishment_members_update_staff_by_owner ON public.establishment_members;
CREATE POLICY establishment_members_update_staff_by_owner ON public.establishment_members
  FOR UPDATE
  TO turnosbahia_app
  USING (
    private.is_establishment_owner(establishment_id)
    AND role = 'staff'
  )
  WITH CHECK (
    private.is_establishment_owner(establishment_id)
    AND role = 'staff'
    AND professional_id IS NOT NULL
  );

DROP POLICY IF EXISTS establishment_members_migrator_maintenance ON public.establishment_members;
CREATE POLICY establishment_members_migrator_maintenance ON public.establishment_members
  FOR ALL
  TO turnosbahia_migrator
  USING (true)
  WITH CHECK (true);
