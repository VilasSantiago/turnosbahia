-- ============================================================================
-- Fase 2.3 (Remediación 2.3-M01) — Política SELECT de public.professionals
--
-- Desacopla la política SELECT de `public.professionals` de la consulta interna
-- a `public.professionals` dentro de `private.can_access_professional` (STABLE),
-- evitando falsos rechazos RLS en `INSERT ... RETURNING` sobre filas recién
-- insertadas por el owner, mientras `private.can_access_professional` mantiene
-- validación estricta de pertenencia del par `(establishment_id, professional_id)`
-- para invocaciones directas y políticas RLS de tablas dependientes (Fases 3–4).
-- ============================================================================

DROP POLICY IF EXISTS professionals_select_scoped ON public.professionals;
CREATE POLICY professionals_select_scoped ON public.professionals
  FOR SELECT
  TO turnosbahia_app
  USING (
    (SELECT private.is_platform_admin())
    OR private.is_establishment_owner(establishment_id)
    OR (
      is_active = true
      AND id = private.current_actor_professional_id(establishment_id)
    )
  );
