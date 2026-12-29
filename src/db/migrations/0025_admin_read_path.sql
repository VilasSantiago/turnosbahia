-- Mismos permisos SELECT y mismas funciones que 0005. PostgreSQL puede resolver
-- el permiso global AAL2 una vez y evitar buscar membresías por cada fila.
ALTER POLICY establishments_select_member_or_admin ON public.establishments
  USING ((SELECT private.is_platform_admin()) OR private.is_establishment_member(id));

ALTER POLICY establishment_subscriptions_select_member_or_admin ON public.establishment_subscriptions
  USING ((SELECT private.is_platform_admin()) OR private.is_establishment_member(establishment_id));
