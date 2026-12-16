# Diseño de Base de Datos (PostgreSQL) — Turnos Bahía

Este documento define el modelo entidad-relación, tipos de datos, restricciones de integridad, locks de concurrencia, índices, políticas RLS multi-tenant y convenciones de migración, aplicando las reglas de `.agents/skills/supabase-postgres-best-practices/`.

---

## 1. Convenciones globales de PostgreSQL

- **Claves primarias:** `bigint generated always as identity` como PK interna (8 bytes, secuencial, sin fragmentación B-tree) + columna `public_id uuid default gen_random_uuid() unique not null` en entidades expuestas por URL/API para impedir enumeración secuencial.
- **Tipos de datos:**
  - Instantes: siempre `timestamptz` (UTC). Nunca `timestamp` sin zona horaria.
  - Horarios locales de agenda: `time` + `date` interpretados siempre en `establishments.timezone` (IANA, por defecto `'America/Argentina/Buenos_Aires'`).
  - Dinero: `numeric(12,2)` (aritmética decimal exacta en ARS; nunca `float`).
  - Texto y enums: `text` con `CHECK` constraints explícitos (evolución de valores más limpia que `CREATE TYPE ... ENUM`).
  - Intervalos ocupados: `tstzrange` semi-abierto `'[)'` (permite turnos contiguos `10:00–10:30` y `10:30–11:00` sin solapamiento).
- **Identificadores:** siempre `snake_case` en minúsculas.
- **Índices en claves foráneas:** PostgreSQL **no** indexa FKs automáticamente; toda FK lleva índice explícito (`schema-foreign-key-indexes`).
- **Connection Pooling (Serverless / Supavisor):** Conexión desde Next.js + Drizzle en **Transaction Mode** con `prepare: false` (`conn-pooling`, `conn-prepared-statements`). Prohibido usar estado de sesión o `pg_advisory_lock` de sesión.

---

## 2. Modelo Entidad-Relación (ER)

```mermaid
erDiagram
    profiles ||--o{ establishment_members : belongs
    categories ||--o{ establishments : classifies
    plans ||--o{ establishment_subscriptions : defines
    establishments ||--|| establishment_subscriptions : subscribes
    establishments ||--o| mp_accounts : connects
    establishments ||--o{ establishment_members : has
    establishments ||--o{ professionals : owns
    establishments ||--o{ services : offers
    establishments ||--o{ service_addons : offers
    establishments ||--o{ establishment_clients : tracks
    establishments ||--o{ bookings : receives
    establishments ||--o{ deposit_credits : issues

    professionals ||--o{ working_hours : defines
    professionals ||--o{ schedule_exceptions : defines
    schedule_exceptions ||--o{ schedule_exception_ranges : splits
    professionals ||--o{ time_blocks : blocks
    professionals ||--o{ professional_services : performs
    services ||--o{ professional_services : assigned_to
    professionals ||--o{ bookings : attends

    bookings ||--o{ booking_addons : snapshots
    bookings ||--o{ payment_attempts : attempts
    bookings ||--o| deposit_credits : originates
```

---

## 3. Definición de tablas clave

### 3.1 Identidad, categorías y planes

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`profiles`** | `id uuid PK` (ref `auth.users`), `platform_role text` (`user \| platform_admin`), `full_name text`, `phone text`, `dni_hash text`, `dni_encrypted text`, `created_at timestamptz` | `CHECK (platform_role IN ('user','platform_admin'))`. Índice en `dni_hash`. |
| **`categories`** | `id bigint PK`, `slug text UNIQUE`, `name text`, `active boolean`, `sort_order int` | Administrada por `platform_admin`. |
| **`plans`** | `id bigint PK`, `code text UNIQUE` (`free \| pro \| unlimited`), `name text`, `monthly_booking_limit int` (NULL = ilimitado), `max_professionals_included int`, `extra_professional_allowed boolean`, `deposits_enabled boolean`, `directory_priority int` | Parametriza límites (ej. Free=15, Pro=50, Unlimited=NULL) sin redeploy. |

### 3.2 Establecimientos, membresías y multi-profesional (1:N)

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`establishments`** | `id bigint PK`, `public_id uuid UNIQUE`, `slug text UNIQUE`, `category_id bigint FK`, `name text`, `description text`, `logo_url text`, `whatsapp_contact text`, `country_code text DEFAULT 'AR'`, `province text DEFAULT 'Buenos Aires'`, `city text DEFAULT 'Bahía Blanca'`, `neighborhood text`, `address_line text`, `timezone text DEFAULT 'America/Argentina/Buenos_Aires'`, `min_booking_notice_minutes int DEFAULT 60`, `max_booking_advance_days int DEFAULT 60`, `slot_interval_minutes int DEFAULT 30`, `cancellation_window_hours int DEFAULT 24`, `max_reschedules_per_booking int DEFAULT 1`, `deposit_policy_accepted_at timestamptz`, `moderation_status text DEFAULT 'pending_review'`, `approved_at timestamptz`, `approved_by uuid` | `moderation_status IN ('pending_review','approved','rejected','suspended')`. `deposit_policy_accepted_at` obligatorio para habilitar señas (acuerdo 30 días / 100% cobertura). |
| **`establishment_subscriptions`** | `id bigint PK`, `establishment_id bigint UNIQUE FK`, `plan_id bigint FK`, `status text` (`active \| past_due \| cancelled`), `extra_professionals_count int DEFAULT 0`, `current_period_start timestamptz`, `current_period_end timestamptz`, `assigned_by uuid` | 1 suscripción vigente por establecimiento. |
| **`professionals`** | `id bigint PK`, `public_id uuid UNIQUE`, `establishment_id bigint FK`, `user_id uuid NULL FK`, `display_name text`, `bio text`, `is_active boolean DEFAULT true`, `sort_order int` | Al crear un establecimiento se crea automáticamente su primer registro `professionals`. En Free/Pro se restringe a 1 profesional activo. |
| **`establishment_members`** | `id bigint PK`, `establishment_id bigint FK`, `user_id uuid FK`, `role text` (`owner \| staff`), `professional_id bigint NULL FK` | `UNIQUE (establishment_id, user_id)`. Determina el tenant y permisos de cada usuario. |

### 3.3 Catálogo y agenda (horarios cortados + excepciones + bloqueos)

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`services`** | `id bigint PK`, `public_id uuid UNIQUE`, `establishment_id bigint FK`, `name text`, `description text`, `duration_minutes int`, `buffer_after_minutes int DEFAULT 0`, `price numeric(12,2)`, `pricing_mode text DEFAULT 'fixed'` (`fixed \| starting_from`), `deposit_enabled boolean DEFAULT false`, `deposit_type text NULL` (`fixed \| percentage`), `deposit_value numeric(12,2) NULL`, `is_active boolean DEFAULT true` | `CHECK (duration_minutes > 0 AND buffer_after_minutes >= 0 AND price >= 0)`. |
| **`service_addons`** | `id bigint PK`, `establishment_id bigint FK`, `service_id bigint NULL FK`, `name text`, `extra_duration_minutes int DEFAULT 0`, `extra_price numeric(12,2) DEFAULT 0`, `is_active boolean DEFAULT true` | `service_id` nullable permite adicionales globales del local o específicos de un servicio. |
| **`professional_services`** | `professional_id bigint FK`, `service_id bigint FK`, `duration_override_minutes int NULL`, `price_override numeric(12,2) NULL`, `is_active boolean DEFAULT true` | `PRIMARY KEY (professional_id, service_id)`. Soporta tiempos/precios distintos por profesional. |
| **`working_hours`** | `id bigint PK`, `establishment_id bigint FK`, `professional_id bigint FK`, `day_of_week smallint` (`0..6`), `start_time time`, `end_time time`, `is_active boolean DEFAULT true` | `CHECK (start_time < end_time)`. Múltiples filas por `(professional_id, day_of_week)` modelan **horarios cortados** (validación de no solapamiento entre franjas del mismo día). |
| **`schedule_exceptions`** | `id bigint PK`, `establishment_id bigint FK`, `professional_id bigint FK`, `exception_date date`, `is_closed boolean`, `reason text` | `UNIQUE (professional_id, exception_date)`. |
| **`schedule_exception_ranges`** | `id bigint PK`, `exception_id bigint FK`, `start_time time`, `end_time time` | `CHECK (start_time < end_time)`. Permite horarios cortados especiales en fechas puntuales. |
| **`time_blocks`** | `id bigint PK`, `establishment_id bigint FK`, `professional_id bigint FK`, `starts_at timestamptz`, `ends_at timestamptz`, `time_range tstzrange GENERATED ALWAYS AS (tstzrange(starts_at, ends_at, '[)')) STORED`, `reason text` | `CHECK (starts_at < ends_at)`. Índice GiST en `(professional_id, time_range)`. |

### 3.4 Clientes del establecimiento, reservas, créditos y pagos

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`establishment_clients`** | `id bigint PK`, `establishment_id bigint FK`, `client_dni_hash text`, `client_dni_encrypted text`, `full_name text`, `email text`, `phone text`, `notes text`, `is_blocked boolean DEFAULT false` | `UNIQUE (establishment_id, client_dni_hash)`. Cartera aislada por tenant. |
| **`bookings`** | `id bigint PK`, `public_id uuid UNIQUE`, `establishment_id bigint FK`, `professional_id bigint FK`, `service_id bigint FK`, `client_user_id uuid NULL`, `client_dni_hash text`, `client_name text`, `client_email text`, `client_phone text`, `source text` (`online \| manual_walkin`), `starts_at timestamptz`, `ends_at timestamptz`, `time_range tstzrange GENERATED ALWAYS AS (tstzrange(starts_at, ends_at, '[)')) STORED`, `status text`, `hold_expires_at timestamptz NULL`, `payment_status text` (`none \| pending \| paid \| covered_by_credit`), `counts_toward_quota boolean DEFAULT true`, `reschedule_count int DEFAULT 0`, `deposit_policy_accepted_at timestamptz NULL`, **snapshots inmutables** (`snapshot_service_name`, `snapshot_pricing_mode`, `snapshot_duration_minutes`, `snapshot_buffer_minutes`, `snapshot_base_price`, `snapshot_addons_total`, `snapshot_total_price`, `snapshot_deposit_amount`, `snapshot_currency`, `snapshot_cancellation_window_hours`), `cancelled_at timestamptz NULL`, `created_at timestamptz` | **Constraint anti-double-booking `bookings_no_overlap`** (ver sección 4). `CHECK (starts_at < ends_at)`. |
| **`booking_addons`** | `id bigint PK`, `booking_id bigint FK`, `addon_id bigint NULL FK`, `snapshot_name text`, `snapshot_extra_duration_minutes int`, `snapshot_extra_price numeric(12,2)` | Congela adicionales contratados en la reserva. |
| **`deposit_credits`** | `id bigint PK`, `public_id uuid UNIQUE`, `establishment_id bigint FK`, `origin_booking_id bigint UNIQUE FK`, `client_dni_hash text`, `code_hash text UNIQUE`, `code_last4 text`, `original_deposit_amount numeric(12,2)`, `covers_full_next_deposit boolean DEFAULT true`, `status text` (`active \| redeemed \| expired \| voided`), `redeemed_booking_id bigint NULL UNIQUE FK`, `expires_at timestamptz NOT NULL`, `redeemed_at timestamptz NULL`, `created_at timestamptz` | `expires_at` = emisión + **30 días corridos**. `CHECK ((status = 'redeemed') = (redeemed_booking_id IS NOT NULL))`. |
| **`mp_accounts`** | `id bigint PK`, `establishment_id bigint UNIQUE FK`, `mp_user_id text`, `access_token_encrypted text`, `refresh_token_encrypted text`, `token_expires_at timestamptz`, `encryption_key_version smallint DEFAULT 1`, `status text` (`active \| revoked \| error`) | Cifrado AES-256-GCM en aplicación. Nunca expuesto a frontend ni a Admin. |
| **`payment_attempts`** | `id bigint PK`, `booking_id bigint FK`, `establishment_id bigint FK`, `provider text DEFAULT 'mercadopago'`, `mp_preference_id text`, `mp_payment_id text NULL UNIQUE`, `expected_amount numeric(12,2)`, `paid_amount numeric(12,2) NULL`, `currency text DEFAULT 'ARS'`, `status text` (`created \| approved \| rejected \| expired \| late_conflict`), `created_at timestamptz` | Trazabilidad completa de intentos y detección de pagos tardíos. |

### 3.5 Seguridad, webhooks, outbox y auditoría

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`dni_verification_challenges`** | `id bigint PK`, `dni_hash text`, `channel text DEFAULT 'email'`, `otp_hash text`, `attempts smallint DEFAULT 0`, `expires_at timestamptz`, `consumed_at timestamptz NULL`, `created_at timestamptz` | TTL 10 min, máx. 5 intentos, limpieza periódica. |
| **`webhook_events`** | `id bigint PK`, `provider text`, `external_event_id text`, `payload_hash text`, `status text` (`received \| processed \| ignored \| failed`), `processed_at timestamptz NULL`, `created_at timestamptz` | `UNIQUE (provider, external_event_id)` → idempotencia estricta. |
| **`notification_outbox`** | `id bigint PK`, `idempotency_key text UNIQUE`, `establishment_id bigint NULL`, `booking_id bigint NULL`, `type text`, `channel text DEFAULT 'email'`, `recipient text`, `payload_json jsonb`, `scheduled_for timestamptz`, `status text` (`pending \| processing \| sent \| cancelled \| dead_letter`), `attempts smallint DEFAULT 0`, `last_error text NULL`, `sent_at timestamptz NULL` | Índice parcial `(scheduled_for) WHERE status = 'pending'`. Consumo con `FOR UPDATE SKIP LOCKED`. |
| **`audit_logs`** | `id bigint PK`, `actor_user_id uuid NULL`, `actor_role text`, `establishment_id bigint NULL`, `action text`, `target_type text`, `target_id text`, `metadata_json jsonb`, `created_at timestamptz` | Solo inserción (*append-only*), sin PII sensible en `metadata_json`. |

---

## 4. Constraints de concurrencia y protocolo de locks

### 4.1 Prevención de *double-booking* en el motor PostgreSQL

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_no_overlap'
      AND conrelid = 'public.bookings'::regclass
  ) THEN
    ALTER TABLE public.bookings
    ADD CONSTRAINT bookings_no_overlap
    EXCLUDE USING gist (
      professional_id WITH =,
      time_range WITH &&
    )
    WHERE (status IN ('pending_payment', 'confirmed'));
  END IF;
END $$;
```

### 4.2 Orden determinista de Advisory Locks (cero *deadlocks*)
Dentro de transacciones de reserva, reprogramación o creación de bloqueos (`SET LOCAL statement_timeout = '5s'`):
1. Si la operación afecta cupo mensual (`Free`/`Pro`): `SELECT pg_advisory_xact_lock(hashtext('est_quota:' || establishment_id::text));`
2. Luego siempre en orden ascendente de `professional_id`: `SELECT pg_advisory_xact_lock(hashtext('prof_sched:' || professional_id::text));`
3. **Regla estricta:** usar únicamente `pg_advisory_xact_lock` (nunca de sesión) y **jamás** realizar llamadas HTTP externas dentro de la transacción.

---

## 5. Estrategia de índices clave

- `bookings_prof_active_idx`: `(professional_id, starts_at) WHERE status IN ('pending_payment', 'confirmed')` → consulta de disponibilidad y calendario.
- `bookings_pending_holds_idx`: `(hold_expires_at) WHERE status = 'pending_payment'` → expiración de holds y reconciliación.
- `bookings_est_quota_idx`: `(establishment_id, created_at) WHERE counts_toward_quota = true` → verificación rápida de cupo mensual.
- `bookings_client_dni_idx`: `(client_dni_hash, starts_at DESC)` → portal de cliente por DNI.
- `deposit_credits_lookup_idx`: `(establishment_id, client_dni_hash) WHERE status = 'active'` → créditos disponibles.
- `establishments_directory_idx`: `(moderation_status, city, category_id)` → búsqueda pública del directorio.
- `notification_outbox_pending_idx`: `(scheduled_for) WHERE status = 'pending'` → worker de despacho Resend.
- Índices B-tree explícitos en **todas las columnas FK y columnas filtradas por RLS** (`establishment_id`, `user_id`, `professional_id`).

---

## 6. Aislamiento multi-tenant mediante RLS (Segunda capa)

Aplicando `security-rls-basics.md` y `security-rls-performance.md`:

- Todas las tablas privadas de tenant llevan `ENABLE ROW LEVEL SECURITY` y `FORCE ROW LEVEL SECURITY`.
- Funciones helper en esquema no expuesto `private` con `SECURITY DEFINER`, `SET search_path = ''`, verificación explícita de `(select auth.uid())` y `REVOKE EXECUTE ... FROM PUBLIC`:
  - `private.is_establishment_member(target_establishment_id bigint)`
  - `private.is_establishment_owner(target_establishment_id bigint)`
  - `private.is_platform_admin()`
- Todas las políticas envuelven las funciones en subconsulta `(select private.is_establishment_member(establishment_id))` para evaluación cacheada por consulta en lugar de por fila.
- Las tablas altamente sensibles (`mp_accounts`, `dni_verification_challenges`, `webhook_events`) niegan todo acceso a roles `anon` y `authenticated`, siendo accesibles únicamente por el rol privilegiado de backend controlado desde `src/modules/`.

---

## 7. Convenciones de migraciones

- Todas las migraciones viven versionadas en `src/db/migrations/` y se ejecutan de forma determinista en CI/staging antes de producción.
- Toda adición de constraints utiliza bloques idempotentes `DO $$ ... IF NOT EXISTS ... END $$` (PostgreSQL no soporta `ADD CONSTRAINT IF NOT EXISTS`).
- Prohibidos los cambios destructivos (`DROP TABLE`, `DROP COLUMN`) en una sola migración sin estrategia *expand-and-contract* y autorización explícita.
