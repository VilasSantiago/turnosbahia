-- ============================================================================
-- Fase 2.3 (Remediación post-auditoría Codex) — Endurecimiento multi-tenant:
-- - 2.3-M01: validar pertenencia real (establishment_id, id) en can_access_professional
-- - 2.3-H02: bloquear promoción a platform_admin con membresía comercial y
--            serializar carreras vía bloqueo compartido FOR SHARE en public.profiles
-- - 2.3-H03: restringir columnas actualizables de public.establishments y
--            bloquear mutación/borrado de deposit_policy_* desde runtime
--
-- Migración idempotente posterior a 0005 sin reescribir historial ni reiniciar BD.
-- ============================================================================

-- ============================================================================
-- 1. 2.3-M01 — Validar pertenencia real del par (establishment_id, professional_id)
-- ============================================================================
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
    AND EXISTS (
      SELECT 1
      FROM public.professionals AS pr
      WHERE pr.id = target_professional_id
        AND pr.establishment_id = target_establishment_id
        AND (
          private.is_platform_admin()
          OR private.is_establishment_owner(target_establishment_id)
          OR (
            pr.is_active = true
            AND EXISTS (
              SELECT 1
              FROM public.establishment_members AS m
              JOIN public.profiles AS p ON p.id = m.user_id
              WHERE m.establishment_id = target_establishment_id
                AND m.user_id = private.current_actor_uid()
                AND p.platform_role = 'user'
                AND m.role = 'staff'
                AND m.is_active = true
                AND m.professional_id = target_professional_id
            )
          )
        )
    );
$$;

REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_portal') THEN
    REVOKE ALL ON FUNCTION private.can_access_professional(bigint, bigint) FROM turnosbahia_portal;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    GRANT EXECUTE ON FUNCTION private.can_access_professional(bigint, bigint) TO turnosbahia_app;
  END IF;
END $$;

-- ============================================================================
-- 2. 2.3-H02 — Bloquear promoción a platform_admin de cuentas con membresía
--    comercial y serializar promoción vs. alta/asignación sobre public.profiles
-- ============================================================================
CREATE OR REPLACE FUNCTION private.prevent_admin_promotion_with_commercial_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.platform_role = 'platform_admin' THEN
    IF EXISTS (
      SELECT 1
      FROM public.establishment_members AS m
      WHERE m.user_id = NEW.id
    ) THEN
      RAISE EXCEPTION
        'No se puede promover a platform_admin una cuenta con membresía comercial en establecimientos'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.prevent_admin_promotion_with_commercial_membership() FROM PUBLIC;

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'turnosbahia_portal', 'turnosbahia_app']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
      EXECUTE format(
        'REVOKE ALL ON FUNCTION private.prevent_admin_promotion_with_commercial_membership() FROM %I',
        v_role
      );
    END IF;
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS profiles_prevent_admin_with_memberships ON public.profiles;
CREATE TRIGGER profiles_prevent_admin_with_memberships
  BEFORE INSERT OR UPDATE OF platform_role ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.prevent_admin_promotion_with_commercial_membership();

-- Serializar asignación/actualización de membresía con bloqueo compartido FOR SHARE
-- sobre public.profiles (entra en conflicto con FOR UPDATE / FOR NO KEY UPDATE de promoción).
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

  -- Coherencia con validateActorContext y 2.3-H02: FOR SHARE serializa contra promoción a platform_admin
  SELECT p.platform_role
  INTO v_platform_role
  FROM public.profiles AS p
  WHERE p.id = NEW.user_id
  FOR SHARE;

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

-- Serializar alta inicial de establecimiento con FOR SHARE sobre public.profiles desde el inicio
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

  -- 2.3-H02: FOR SHARE serializa el alta contra promoción concurrente a platform_admin
  SELECT p.platform_role
  INTO v_profile_role
  FROM public.profiles AS p
  WHERE p.id = v_actor_uid
  FOR SHARE;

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
-- 3. 2.3-H03 — Proteger evidencia de política de señas en public.establishments
--    Doble barrera: privilegios UPDATE por columna + trigger fail-closed
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'turnosbahia_app') THEN
    REVOKE UPDATE ON TABLE public.establishments FROM turnosbahia_app;
    GRANT SELECT ON TABLE public.establishments TO turnosbahia_app;
    -- Excluye id, public_id, created_at y las 3 columnas de evidencia de política de señas
    -- (deposit_policy_accepted_at, deposit_policy_version, deposit_policy_accepted_by)
    -- hasta habilitar el flujo dedicado de aceptación de señas (RF-18).
    GRANT UPDATE (
      slug,
      category_id,
      name,
      description,
      logo_url,
      whatsapp_contact,
      country_code,
      province,
      city,
      neighborhood,
      address_line,
      timezone,
      min_booking_notice_minutes,
      max_booking_advance_days,
      slot_interval_minutes,
      cancellation_window_hours,
      max_reschedules_per_booking,
      moderation_status,
      approved_at,
      approved_by,
      updated_at
    ) ON TABLE public.establishments TO turnosbahia_app;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.protect_establishment_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_plan_deposits_enabled boolean;
  v_category_active boolean;
  v_signer_is_active_owner boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin') THEN
      IF NEW.moderation_status IS DISTINCT FROM 'pending_review'
         OR NEW.approved_at IS NOT NULL
         OR NEW.approved_by IS NOT NULL
         OR NEW.deposit_policy_accepted_at IS NOT NULL
         OR NEW.deposit_policy_accepted_by IS NOT NULL
         OR NEW.deposit_policy_version IS NOT NULL THEN
        RAISE EXCEPTION 'Alta de establecimiento requiere estado inicial pending_review sin aprobación ni política previa'
          USING ERRCODE = '42501';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.public_id IS DISTINCT FROM OLD.public_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'No se permite modificar id, public_id ni created_at de establishments'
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

  -- 2.3-H03: bloquear cualquier alteración o borrado de evidencia de política de señas desde runtime
  -- (admin AAL2 o dueño) y exigir dueño activo + local aprobado + Plan Ilimitado activo cuando se registre.
  IF NEW.deposit_policy_accepted_at IS DISTINCT FROM OLD.deposit_policy_accepted_at
     OR NEW.deposit_policy_accepted_by IS DISTINCT FROM OLD.deposit_policy_accepted_by
     OR NEW.deposit_policy_version IS DISTINCT FROM OLD.deposit_policy_version THEN
    IF session_user NOT IN ('turnosbahia_migrator', 'postgres', 'supabase_admin') THEN
      RAISE EXCEPTION
        'La aceptación o modificación directa de la política de señas no está habilitada desde runtime'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.deposit_policy_accepted_at IS NOT NULL THEN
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

      SELECT EXISTS (
        SELECT 1
        FROM public.establishment_members AS m
        JOIN public.profiles AS prf ON prf.id = m.user_id
        WHERE m.establishment_id = NEW.id
          AND m.user_id = NEW.deposit_policy_accepted_by
          AND prf.platform_role = 'user'
          AND m.role = 'owner'
          AND m.is_active = true
      )
      INTO v_signer_is_active_owner;

      IF NOT COALESCE(v_signer_is_active_owner, false) THEN
        RAISE EXCEPTION 'deposit_policy_accepted_by debe corresponder a un owner activo del establecimiento'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.protect_establishment_invariants() FROM PUBLIC;
