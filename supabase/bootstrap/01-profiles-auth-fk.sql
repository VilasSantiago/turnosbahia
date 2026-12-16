-- ============================================================================
-- Enlace FK física public.profiles(id) -> auth.users(id) (ADR-014 — Opción A)
-- Ejecutar con el rol administrativo postgres de Supabase local/CI DESPUÉS de
-- aplicar las migraciones Drizzle (`npm run db:migrate`).
--
-- Garantías transaccionales verificadas en PostgreSQL 17.12:
--   1. Mantiene `turnosbahia_migrator` como propietario final de `public.profiles`.
--   2. Otorga `WITH INHERIT TRUE, SET FALSE` únicamente dentro de esta TX.
--   3. Restaura exactamente el estado original de `pg_auth_members` mediante
--      `REVOKE ... GRANTED BY postgres` antes de COMMIT (y ante error por ROLLBACK).
--   4. 100% idempotente.
--   5. Compatibilidad con Supabase Cloud pendiente de validación empírica previa
--      al despliegue comercial.
-- ============================================================================

\set ON_ERROR_STOP on
\set QUIET on

BEGIN;

GRANT turnosbahia_migrator TO postgres WITH INHERIT TRUE, SET FALSE;

DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'La tabla public.profiles debe existir antes de ejecutar 01-profiles-auth-fk.sql (ejecutá npm run db:migrate primero).';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_id_auth_users_fkey'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_id_auth_users_fkey
      FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE RESTRICT;
  END IF;
END $$;

REVOKE turnosbahia_migrator FROM postgres GRANTED BY postgres;

COMMIT;
