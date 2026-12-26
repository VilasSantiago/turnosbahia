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
    client_identities ||--o{ portal_sessions : authenticates
    client_identities |o--o{ bookings : verifies
    client_identities ||--o{ deposit_credits : owns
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
    bookings ||--o| payment_attempts : attempts
    payment_attempts ||--o{ payments : receives
    payments ||--o{ payment_incidents : generates
    bookings ||--o| deposit_credits : originates
```

---

## 3. Definición de tablas clave

### 3.1 Identidad, categorías y planes

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`profiles`** *(implementada en Fase 2.1 — `0001` + `01-profiles-auth-fk.sql`)* | `id uuid PK` (FK física `profiles_id_auth_users_fkey` a `auth.users(id) ON DELETE RESTRICT` vía `ADR-014`), `platform_role text NOT NULL DEFAULT 'user'` (`user \| platform_admin`), `full_name text NOT NULL`, `phone text NULL`, `created_at timestamptz`, `updated_at timestamptz` *(columnas `dni_hash` / `dni_encrypted` diferidas a Fase 5A)* | `CHECK (platform_role IN ('user','platform_admin'))`, `CHECK` de longitud en `full_name` (2..100) y `phone` (6..30). `FORCE ROW LEVEL SECURITY` (`profiles_select_own`, `profiles_insert_own`, `profiles_update_own`, `profiles_migrator_maintenance`), `GRANT UPDATE (full_name, phone, updated_at)` por columna a `turnosbahia_app` y trigger `BEFORE INSERT OR UPDATE` `private.prevent_profile_role_self_escalation()` (`42501`). Revocado todo acceso directo a `PUBLIC`, `anon`, `authenticated` y `turnosbahia_portal`. |
| **`categories`** *(implementada en Fase 2.3 — `0005`)* | `id bigint PK`, `slug text UNIQUE`, `name text`, `active boolean`, `sort_order int`, `created_at`, `updated_at` | `FORCE RLS`: activas visibles en runtime, gestión exclusiva de `platform_admin` AAL2. Semilla idempotente de rubros iniciales. |
| **`plans`** *(`0005` y `0022`)* | `id bigint PK`, `code text UNIQUE` (`free \| pro \| unlimited`), `name text`, `monthly_price_usd int`, `monthly_booking_limit int` (NULL = ilimitado), `max_professionals_included int`, `extra_professional_allowed boolean`, `deposits_enabled boolean`, `directory_priority int`, `created_at`, `updated_at` | `FORCE RLS`, solo lectura en runtime (`free=15/1`, `pro=300/1+deposits`, `unlimited=NULL/5+extra+deposits`). Reducciones según [P2](PRODUCT.md#32-p2-reducción-de-plan) en `0011`. |

### 3.2 Establecimientos, membresías y multi-profesional (1:N)

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`establishments`** *(implementada en Fase 2.3 — `0005`, endurecida en `0006`)* | `id bigint PK`, `public_id uuid UNIQUE`, `slug text UNIQUE`, `category_id bigint FK`, `name text`, `description text`, `logo_url text`, `whatsapp_contact text`, `country_code text DEFAULT 'AR'`, `province text DEFAULT 'Buenos Aires'`, `city text DEFAULT 'Bahía Blanca'`, `neighborhood text`, `address_line text`, `timezone text DEFAULT 'America/Argentina/Buenos_Aires'`, `min_booking_notice_minutes int DEFAULT 60`, `max_booking_advance_days int DEFAULT 60`, `slot_interval_minutes int DEFAULT 30`, `cancellation_window_hours int DEFAULT 24`, `max_reschedules_per_booking int DEFAULT 1`, `deposit_policy_accepted_at timestamptz`, `deposit_policy_version text`, `deposit_policy_accepted_by uuid FK`, `moderation_status text DEFAULT 'pending_review'`, `approved_at timestamptz`, `approved_by uuid FK`, `created_at`, `updated_at` | `CHECK` de slugs reservados (`L-02`), `moderation_status IN ('pending_review','approved','rejected','suspended')` exigiendo `approved_at`/`approved_by` al aprobar, `FORCE RLS` estricto por membresía/admin AAL2, `GRANT UPDATE` por columna excluyendo `id`/`public_id`/`created_at` y `deposit_policy_*` en runtime (`2.3-H03`), alta atómica vía `private.create_establishment_with_owner(...)` (`FOR SHARE` en `profiles`, `2.3-H02`) y trigger `protect_establishment_invariants()` fail-closed contra autoaprobación o alteración/borrado de evidencia de señas. |
| **`establishment_subscriptions`** *(Fases 2.3 y 2.5, `0005` y `0011`)* | `id bigint PK`, `establishment_id bigint UNIQUE FK`, `plan_id bigint FK`, `status text` (`active \| past_due \| cancelled`), `extra_professionals_count int DEFAULT 0`, `current_period_start timestamptz`, `current_period_end timestamptz`, `assigned_by uuid FK`, `pending_plan_id bigint FK`, `pending_request_id uuid`, `pending_requested_by uuid FK`, `pending_professional_id bigint` (FK compuesta con el establecimiento), `created_at`, `updated_at` | 1 suscripción vigente por establecimiento. `FORCE RLS`, solo lectura para `turnosbahia_app` (alta inicial `free` vía `create_establishment_with_owner`). Trigger bloquea `extra_professionals_count > 0` fuera de `unlimited`. |
| **`professionals`** *(implementada en Fase 2.3 — `0005`, política SELECT `0007`)* | `id bigint PK`, `public_id uuid UNIQUE`, `establishment_id bigint FK`, `display_name text`, `bio text`, `is_active boolean DEFAULT true`, `sort_order int`, `created_at`, `updated_at` *(sin `user_id` duplicado conforme a §3.6)* | `UNIQUE (establishment_id, id)` (`H-03`), `FORCE RLS` por agenda (`professionals_select_scoped` en `0007` + helper estricto `private.can_access_professional` en `0006` validando pertenencia del par `(establishment_id, professional_id)`, `2.3-M01`/`H-04`) y trigger `enforce_professional_invariants()` con `pg_advisory_xact_lock` que aplica el límite concurrente por plan activo. |
| **`establishment_members`** *(implementada en Fase 2.3 — `0005`, serialización `0006`)* | `id bigint PK`, `establishment_id bigint FK`, `user_id uuid FK`, `role text` (`owner \| staff`), `professional_id bigint NULL`, `is_active boolean DEFAULT true`, `created_at`, `updated_at` | `UNIQUE (establishment_id, user_id)`, FK compuesta `(establishment_id, professional_id) → professionals(establishment_id, id)` (`H-03`), `CHECK (role <> 'staff' OR professional_id IS NOT NULL)`, índice único parcial para `staff` activo por profesional, `FORCE RLS`, bloqueo `FOR SHARE` sobre `public.profiles` + trigger `profiles_prevent_admin_with_memberships` (`2.3-H02`) contra carreras con promoción a `platform_admin`. Única autoridad de acceso por tenant y agenda. |

### 3.3 Catálogo y agenda (horarios cortados + excepciones + bloqueos)

La migración `0013_catalog_and_schedule.sql` aplica `FORCE RLS` a las siete tablas. El dueño administra el catálogo y las reglas del local. El personal solo consulta servicios asignados y edita franjas, excepciones y bloqueos de su propia agenda activa. Las claves foráneas compuestas verifican el establecimiento de cada relación. Las franjas de excepción heredan el alcance de la fecha padre.

Las exclusiones GiST impiden que se superpongan franjas semanales activas o rangos de una misma excepción. El intervalo `[inicio, fin)` admite tramos contiguos. Cada franja pertenece a un día local y puede terminar a las 24. Los bloqueos se guardan como instantes UTC y pueden cruzar el cambio de fecha. La escritura de la excepción y la sustitución de todos sus rangos son atómicas.

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`services`** | `id bigint PK`, `public_id uuid UNIQUE`, `establishment_id bigint FK`, `name text`, `description text`, `duration_minutes int`, `buffer_after_minutes int DEFAULT 0`, `price numeric(12,2)`, `pricing_mode text DEFAULT 'fixed'` (`fixed \| starting_from`), `deposit_enabled boolean DEFAULT false`, `deposit_type text NULL` (`fixed \| percentage`), `deposit_value numeric(12,2) NULL`, `is_active boolean DEFAULT true` | `CHECK (duration_minutes > 0 AND buffer_after_minutes >= 0 AND price >= 0)`. |
| **`service_addons`** | `id bigint PK`, `establishment_id bigint FK`, `service_id bigint NULL FK`, `name text`, `extra_duration_minutes int DEFAULT 0`, `extra_price numeric(12,2) DEFAULT 0`, `is_active boolean DEFAULT true` | `service_id` nullable permite adicionales globales del local o específicos de un servicio. |
| **`professional_services`** | `establishment_id bigint FK`, `professional_id bigint FK`, `service_id bigint FK`, `duration_override_minutes int NULL`, `price_override numeric(12,2) NULL`, `is_active boolean DEFAULT true` | `PRIMARY KEY (professional_id, service_id)`. Soporta tiempos/precios distintos por profesional. |
| **`working_hours`** | `id bigint PK`, `establishment_id bigint FK`, `professional_id bigint FK`, `day_of_week smallint` (`0..6`), `start_time time`, `end_time time`, `is_active boolean DEFAULT true` | `CHECK (start_time < end_time)`. Múltiples filas por `(professional_id, day_of_week)` modelan **horarios cortados** (validación de no solapamiento entre franjas del mismo día). |
| **`schedule_exceptions`** | `id bigint PK`, `establishment_id bigint FK`, `professional_id bigint FK`, `exception_date date`, `is_closed boolean`, `reason text` | `UNIQUE (professional_id, exception_date)`. |
| **`schedule_exception_ranges`** | `id bigint PK`, `exception_id bigint FK`, `start_time time`, `end_time time` | `CHECK (start_time < end_time)`. Permite horarios cortados especiales en fechas puntuales. |
| **`time_blocks`** | `id bigint PK`, `establishment_id bigint FK`, `professional_id bigint FK`, `starts_at timestamptz`, `ends_at timestamptz`, `time_range tstzrange GENERATED ALWAYS AS (tstzrange(starts_at, ends_at, '[)')) STORED`, `reason text` | `CHECK (starts_at < ends_at)`. Índice GiST en `(professional_id, time_range)`. |

### 3.4 Clientes del establecimiento, reservas, créditos y pagos

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`establishment_clients`** · 0014 | `id`, `public_id`, `establishment_id`, `client_dni_hash`, nombre y contacto de primera alta, `notes`, `is_blocked` | Una ficha por local y HMAC del DNI. Solo el dueño ve y edita las fichas. El correo de cada reserva se conserva por separado. |
| **`bookings`** · 0014 | Identificadores interno y público, FK de asignación y de ficha del mismo establecimiento, datos declarados por turno, `source`, `request_id` y `request_hash`, `starts_at`, `ends_at`, `time_range`, `status`, `version`, `hold_expires_at`, `quota_month`, `counts_toward_quota`, `reschedule_count`, creación y cancelación. Se congelan zona, nombre del servicio, modalidad, duración, margen, precios, seña, moneda y ventana de cancelación. | Exclusión `bookings_no_overlap`. Solicitud única por establecimiento y origen. Desde `0016` se vincula la identidad verificada. Desde `0018` los turnos simulados exigen esa identidad, seña positiva, versión de política y estado `paid` o `covered_by_credit`. Desde `0020` la espera de prueba usa `pending` hasta la acreditación y conserva el vencimiento al expirar. Los turnos sin seña mantienen `none` y seña cero. |
| **`booking_addons`** · 0014 | `id`, `establishment_id`, `booking_id`, `addon_id`, `snapshot_name`, `snapshot_extra_duration_minutes`, `snapshot_extra_price` | FK compuestas al turno y al adicional del local. Se comprueba que el adicional sea general o del servicio. |
| **`deposit_credits`** · 0018 | `id bigint PK`, `public_id uuid UNIQUE`, `establishment_id bigint FK`, `origin_booking_id bigint UNIQUE FK`, `notice_booking_id bigint UNIQUE FK`, `client_identity_id bigint`, `client_dni_hash text`, `review_required boolean`, `code_encrypted jsonb`, `code_hash text UNIQUE`, `code_last4 text`, `original_deposit_amount numeric(12,2)`, `covers_full_next_deposit boolean DEFAULT true`, `status text` (`active \| redeemed \| expired \| voided`), `redeemed_booking_id bigint NULL UNIQUE FK`, `expires_at timestamptz NOT NULL`, `redeemed_at timestamptz NULL`, `created_at timestamptz` | `expires_at` = emisión + **30 días corridos**. `CHECK ((status = 'redeemed') = (redeemed_booking_id IS NOT NULL))`. |
| **`private.mp_authorizations`** · 0020 | PK por local, propietario, hash de nonce único, verificador PKCE cifrado, vencimiento y consumo | Una autorización pendiente por local. Se elimina el verificador al consumirla. |
| **`mp_accounts`** · 0020 | `establishment_id` PK y FK, `generation` UUID única, `mp_user_id`, `tokens` JSONB, `token_expires_at`, `refresh_claim`, `refresh_until`, `status` | Un receptor activo por cuenta. Un sobre AES-256-GCM con `keyVersion` protege ambos tokens. La desvinculación borra el sobre. |
| **`payment_attempts`** | id, booking_id UNIQUE, establishment_id, provider, external_reference UNIQUE, expected_collector_id, account_generation, environment, ip_hash, mp_preference_id, checkout_url, expected_amount, currency, status, reconciliation_status, next_check, created_at | Un intento puede recibir varios pagos. Estados según Arquitectura §6. |
| **`payments`** | id, establishment_id, attempt_id, booking_id, provider, mp_payment_id, paid_amount, currency, status, applied_at | UNIQUE (provider, mp_payment_id). Índice único parcial por reserva aplicada. Validar pertenencia al intento y reserva. |
| **`payment_incidents`** | id, establishment_id, payment_id, reason, status, created_at, resolved_at | Una incidencia por pago y causa. Desde `0021` el índice parcial `mp_unresolved_incidents` acelera la verificación de incidencias abiertas por local. |

### 3.5 Seguridad, webhooks, outbox y auditoría

| Tabla | Columnas principales | Constraints / Notas |
| :--- | :--- | :--- |
| **`private.client_identities`** · 0016 | id, dni_hash, email_normalized, verified_at, revoked_at | Par único verificado. No imponer unicidad global del DNI. |
| **`private.portal_sessions`** · 0016 | token_hash único, identity_id FK, expires_at, revoked_at | Sin lectura directa desde roles cliente. |
| **`private.dni_verification_challenges`** · 0016–0017 | id, purpose, scope_hash, dni_hash, email_hash, new_email_hash, booking_id, identity_id, session_hash, otp_hash, attempts, expires_at, consumed_at, created_at | Vínculo individual, acceso o cambio de correo. Índice único por ámbito sin consumir. TTL 10 min y 5 intentos. |
| **`webhook_events`** | id, provider, external_event_id, resource_id, account_context, payload_hash, source, status, attempts, claim, lease_until, next_run_at, processed_at, created_at | UNIQUE (provider, external_event_id) deduplica recepción. Los eventos firmados de receptores conocidos sin conexión esperan hasta que haya credenciales activas. Procesamiento recuperable según Arquitectura §6. |
| **`notification_outbox`** *(implementada en Fase 2.4 — `0008`–`0010`, `ADR-018`)* | `id bigint PK`, `idempotency_key text UNIQUE`, `establishment_id bigint NULL FK`, `booking_id bigint NULL` *(FK compuesta en Fase 4)*, `expected_booking_version int NULL`, `type text`, `channel text DEFAULT 'email'`, `priority smallint`, `recipient_masked text`, `encrypted_envelope jsonb NULL` *(AES-256-GCM con AAD)*, `scheduled_for timestamptz`, `next_attempt_at timestamptz`, `expires_at timestamptz NULL`, `status text` (`pending \| processing \| sent \| cancelled \| dead_letter`), `attempts smallint`, `max_attempts smallint DEFAULT 5`, `claim_token uuid NULL`, `lease_until timestamptz NULL`, `first_attempt_at timestamptz NULL`, `provider_name text DEFAULT 'resend'`, `provider_message_id text NULL`, `last_error_code text NULL`, `last_error text NULL`, `requires_manual_review boolean DEFAULT false`, `sent_at`, `cancelled_at`, `created_at`, `updated_at` | Propietaria `turnosbahia_migrator`, `FORCE RLS`, cero acceso directo a tabla incluso para `turnosbahia_app` (acceso exclusivo vía funciones `SECURITY DEFINER` en `private.*`), índice FK `establishment_id` + índices parciales por prioridad/lease/dead_letter/sent_at, consumo fila a fila `FOR UPDATE SKIP LOCKED` + renovación condicional `renew_notification_lease` + fencing `claim_token`, garantía `CHECK` + trigger de purga de `encrypted_envelope = NULL` en toda transición terminal de OTP (`sent`/`cancelled`/`dead_letter`), validación estricta de tipos JSON al encolar, exclusión de filas con `expected_booking_version` sin validador y escalado a `dead_letter` fuera de ventana de 24 h (tanto `processing` como `pending`). |
| **`audit_logs`** *(implementada en Fase 2.2 — `0003`; FK `establishment_id` en Fase 2.3 — `0005`)* | `id bigint PK`, `actor_user_id uuid NULL`, `actor_role text`, `establishment_id bigint NULL FK`, `action text`, `target_type text`, `target_id text`, `metadata_json jsonb`, `created_at timestamptz` | Propietaria `turnosbahia_migrator`, *append-only* (`BEFORE UPDATE OR DELETE` trigger `42501`), `FORCE ROW LEVEL SECURITY`, FK `audit_logs_establishment_id_fkey → public.establishments(id)` e índice parcial. `turnosbahia_app` sin `INSERT/UPDATE/DELETE` directos: inserta solo vía `SECURITY DEFINER` `private.record_audit_log(...)` (deriva `actor_user_id` y `actor_role`, incluyendo `establishment_owner`/`staff` validado contra membresía activa cuando `p_establishment_id IS NOT NULL`, bloquea `cli.*`/`admin.privilege.*` y material MFA) y lee solo bajo `private.is_platform_admin()`. |
| **`private.rate_limit_buckets`** *(implementada en Fase 2.1 — `0001`)* | `bucket_key text PK`, `attempts integer CHECK (attempts >= 0)`, `window_expires_at timestamptz`, `updated_at timestamptz` | Esquema interno `private` (sin acceso directo de `PUBLIC`, `anon`, `authenticated`, `turnosbahia_app` ni `turnosbahia_portal`). Índice `rate_limit_buckets_expires_idx (window_expires_at)`. Acceso exclusivo vía función atómica `SECURITY DEFINER` `private.consume_rate_limit(p_bucket_key, p_max_attempts, p_window_seconds)` (`SET search_path = ''`, purga acotada `LIMIT 50 FOR UPDATE SKIP LOCKED`, `EXECUTE` solo `turnosbahia_app`). |
| **`private.recovery_authorizations`** *(implementada en Fase 2.1 — `0002`)* | `token_hash text PK` (`CHECK (token_hash ~ '^[0-9a-f]{64}$')`), `user_id uuid NOT NULL`, `session_id uuid NOT NULL`, `expires_at timestamptz NOT NULL`, `consumed_at timestamptz NULL`, `created_at timestamptz NOT NULL` | Esquema interno `private`, propietaria `turnosbahia_migrator`, sin acceso directo de roles runtime/Data API. `CHECK (expires_at > created_at)`. Índice único parcial `recovery_authorizations_one_active_per_user_uidx (user_id) WHERE consumed_at IS NULL` + `recovery_authorizations_expires_idx (expires_at)`. Acceso exclusivo vía 3 funciones `SECURITY DEFINER` (`SET search_path = ''`, `EXECUTE` solo `turnosbahia_app`): `private.issue_recovery_authorization` (`pg_advisory_xact_lock` por usuario + purga acotada + invalidación de pendientes previas), `private.verify_recovery_authorization` (solo lectura) y `private.consume_recovery_authorization` (consumo atómico e irreversible antes de `updateUser()`, sin lease ni reactivación). |
| **`private.mfa_operations`** *(preparada en Fase 2.2 Etapa B — `0004`, pendiente de ejecución en Etapa C; `ADR-017`)* | `operation_id uuid PK`, `user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT`, `session_id uuid NOT NULL`, `operation_kind text`, `status text`, `expected_verified_count smallint`, `factor_id uuid NULL`, `baseline_verified_ids uuid[]`, `baseline_unverified_ids uuid[]`, `attempt_token uuid NOT NULL`, `last_phase text`, `reconcile_attempts smallint DEFAULT 0`, `in_flight_expires_at timestamptz NULL`, `awaiting_expires_at timestamptz NULL`, `last_error_code text NULL`, `created_at`, `updated_at`, `completed_at timestamptz NULL` | Esquema interno `private`, propietaria `turnosbahia_migrator`, `REVOKE ALL` para `PUBLIC`, `anon`, `authenticated`, `turnosbahia_app` y `turnosbahia_portal`. Cero secretos TOTP, cero QR y cero códigos persistidos. Trigger `BEFORE UPDATE` `mfa_operations_immutable_fields` prohíbe modificar identidad/baseline y sustituir o limpiar un `factor_id` ya vinculado (`22023`). Índice único parcial `mfa_operations_one_active_per_user_uidx (user_id)` cubriendo todos los estados no terminales **incluido `blocked_inconsistent`** (`MEDIUM-01`), índice FK `(user_id, created_at DESC)` e índice parcial de purga `(completed_at) WHERE completed_at IS NOT NULL`. Acceso vía 6 funciones `SECURITY DEFINER` (`SET search_path = ''`, `pg_advisory_xact_lock` namespace `2204`): 4 otorgadas a `turnosbahia_app` (`finalize_mfa_operation_step` exige también `p_session_id` y matriz estricta por `(status, last_phase)`) y 2 exclusivas de `turnosbahia_migrator` (`quarantine_mfa_operation` y `resolve_blocked_mfa_operation`, esta última restringida exclusivamente a `status = 'blocked_inconsistent'`). |


Desde `0016` la FK compuesta de `bookings(client_identity_id, client_dni_hash)` exige la misma huella de DNI. Solo se admite pasar de una reserva sin vínculo a su par verificado, sin alterar la versión ni el resto de los datos. Las tres tablas privadas tienen RLS forzada, con acceso de mantenimiento para el migrador. La aplicación solo ejecuta funciones acotadas. `0017` sustituye los correos de desafíos por huellas por desafío y reemplaza la firma de consumo para verificar el nuevo destino. El correo de contacto de cada turno conserva su valor declarado.

Desde `0015`, `reserve_slot` exige la antelación mínima solo para reservas online y descarta horas pasadas en ambos canales. `finish_booking` y el trigger `guard_booking_snapshot` rechazan la cancelación profesional desde el inicio inclusive. `notice_is_current` descarta avisos de cancelaciones profesionales registradas a partir del inicio. Esto no altera el historial de consumos previos.

La FK `notification_booking_fk` controla toda nueva referencia a una reserva del mismo establecimiento. La migración la valida también para el histórico si no hay referencias huérfanas. Si existen identificadores de prueba previos a 0014, reserva esos números al inicializar la secuencia y evita reasignarlos. No elimina ni vincula esos avisos. Resolver el histórico con autorización antes de validar la restricción pendiente.

### 3.6 Reglas vinculantes para las tablas anteriores

- Añadir a bookings una FK nullable client_identity_id, asignable únicamente por vinculación verificada. Exigirla en créditos y comprobar que coincide con el origen y el destino. Si falta al emitir, conservar el derecho pendiente de vinculación en la reserva sin exponer ni habilitar el crédito a terceros. Para aceptar una seña exigir vinculación previa. En créditos añadir code_encrypted con IV, etiqueta y versión. Registrar versión, actor, momento y etapa de aceptación de la política.
- Garantizar UNIQUE (establishment_id, id) en padres referenciados y FK compuestas con establishment_id en cada relación local. Aplicar a profesionales, miembros, servicios, adicionales, horarios, excepciones, bloqueos, reservas, créditos de origen y destino, intentos y outbox asociado a reservas. Incorporar establishment_id en professional_services y booking_addons. La reserva referencia una asignación profesional-servicio válida del mismo local. Los rangos heredan ámbito de su excepción. Si el adicional es específico, comprobar también su servicio.
- La membresía es la autoridad de acceso. Staff requiere profesional asignado del mismo local. Evitar una segunda fuente de permisos en professionals.user_id. Cartera por DNI solo para uso interno del local, sin atribuir identidad ni sobrescribir el correo verificado.
- Exigir NOT NULL en claves obligatorias, estados, instantes de ocupación, importes y contadores requeridos. Restringir estados a §5–6 de Arquitectura. Duraciones de servicio y overrides e intervalo de grilla positivos. Márgenes, extras, precios, anticipación, ventanas, cupos finitos y contadores no negativos. Seña activa exige tipo y valor, porcentaje en (0,100] o fijo positivo hasta el precio aplicable. Validar total y redondeo a centavos en servidor. Exigir vencimiento posterior a creación para holds y coherencia entre rango ocupado y duración con buffer. Proteger snapshots contra actualizaciones.
- Extender payment_attempts con referencia única por intento, receptor esperado, entorno y estado de conciliación. Registrar pagos por separado con ID de proveedor único, FK compuesta al intento y una sola aplicación efectiva por reserva. Registrar incidencias por pago sin duplicar créditos. Webhooks requieren identificador de recurso, contexto de cuenta, reintentos, vencimiento de asignación y próxima ejecución. Outbox requiere token de asignación, vencimiento, ID de proveedor y versión de reserva. Proteger datos sensibles en payloads.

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

### 4.2 Orden de locks y conflictos

Desde la Fase 3, las mutaciones del panel toman `tb:est:{id}` exclusivo para configuración global o compartido para cambios de una agenda, seguido de `tb:agenda:{professional_id}` exclusivo. Se usa `hashtextextended(clave, 0)`. El servidor vuelve a verificar permisos y actividad tras esperar, controla las ediciones con `xmin` y registra el evento de auditoría dentro de la transacción. La consulta privada toma una instantánea de solo lectura con `REPEATABLE READ`. Las reservas comparten esas claves. En planes limitados adquieren además `tb:quota:{id}` entre establecimiento y agenda. El mes se fija al crear usando el reloj de PostgreSQL y el huso del local. La columna generada de consumo refleja P1.

Toda mutación de agenda, incluida la edición de horarios, excepciones, bloques, activación, cancelación, expiración, reprogramación y confirmación tardía, utiliza el mismo protocolo. Para cambios globales tomar primero el bloqueo del establecimiento, exclusivo para cambios de plan o suspensión y compartido para operaciones ordinarias. Después bloquear cupo si corresponde y agendas afectadas por ID ascendente, luego filas de reservas, créditos y pagos en orden estable. Usar locks transaccionales con espacios de claves separados. Aplicar timeout local acotado.
Tras esperar, releer estado, plan, límites, asignaciones, ocupación y reglas vigentes. Rechazar modificaciones que invaliden turnos confirmados o holds vigentes hasta resolverlos explícitamente. El índice GiST de time_blocks por sí solo no excluye reservas. Reintentar la transacción completa con límite ante deadlock o error de serialización, preservando idempotencia.
3. **Regla estricta:** usar únicamente `pg_advisory_xact_lock` (nunca de sesión) y **jamás** realizar llamadas HTTP externas dentro de la transacción.

---

### Reducciones de plan en la Fase 2.5

La migración `0011` mantiene una sola solicitud pendiente por suscripción. El cambio de plan compara la versión de la fila (`xmin`) que vio el administrador y bloquea la suscripción. La fecha de cierre se registra en UTC. Desde `0012` el cierre futuro vigente no se puede sobrescribir al solicitar una reducción. Si falta o venció, es obligatorio indicar un nuevo cierre futuro. La misma migración permite conservar la categoría inactiva de una ficha existente y sigue rechazando su asignación a otra ficha. La elección del dueño exige una solicitud vigente y un profesional activo del mismo establecimiento.

El lote automático exige `app.worker_scope = plan_reductions_cron` sin identidad de usuario, nivel AAL ni sesión de portal. Estos valores y el límite de 5 segundos se fijan solo en la transacción. La aplicación manual exige Admin AAL2 y una solicitud específica. El proceso de aplicación selecciona solicitudes vencidas con `FOR UPDATE SKIP LOCKED`. Usa el mismo bloqueo transaccional por establecimiento que controla las altas de profesionales. Si una agenda está en edición o falta la elección, deja la solicitud para otro intento. El cambio de plan, la desactivación de las demás agendas, la eliminación de cupos adicionales y el registro de auditoría son atómicos. La elegibilidad de señas se deriva del nuevo plan.

Desde `0015`, al aplicar una reducción a un plan sin señas se desactiva `deposit_enabled` y se limpian `deposit_type` y `deposit_value` de los servicios del local dentro de la misma transacción. La migración también corrige configuraciones residuales bajo planes sin señas. Las reservas existentes conservan sus valores.

Desde `0022`, Pro habilita señas y conserva su configuración al bajar desde Ilimitado. La reducción a Free sigue limpiándolas. La elegibilidad depende de la aprobación del local, la suscripción activa y `plans.deposits_enabled`. El precio de la suscripción en USD es independiente del valor de la seña en ARS.

Desde 0014 solo se admiten altas en agendas activas. El dueño puede consultar y gestionar compromisos anteriores de las agendas desactivadas en Calendario. Desde `0018` se excluyen antes del LIMIT los locales con créditos vigentes o en revisión y se revalida la condición bajo el bloqueo exclusivo del local. El resto del lote continúa. Desde `0019` también bloquean la reducción los turnos `confirmed` o `pending_payment` con `paid` o `covered_by_credit`. Al inmovilizar un saldo se eliminan código, HMAC y terminación. El control diferido exige aviso y sobre solo para créditos disponibles.

### Créditos de prueba · 0018

`private.credit_sandbox` nace vacía. Solo el migrador inscribe establecimientos sintéticos. Las dos tablas nuevas tienen RLS forzada y las funciones autorizadas usan un buscador de esquemas vacío. Las FK compuestas identifican local, reserva, identidad y hash del DNI en origen, destino y última emisión (`notice_booking_id`). En cada canje se registra la reserva en auditoría antes de permitir otra restitución. El control diferido impide confirmar un crédito sin cifrado y aviso. El vencimiento efectivo se compara con el reloj en cada lectura y canje, incluso sin ejecutar tareas periódicas. La consulta del titular y el lote de planes purgan hasta 100 vencidos por ejecución. Los saldos en revisión permanecen inmovilizados.

## 5. Estrategia de índices clave

- `subscriptions_due_idx` ordena por cierre e ID solo las reducciones pendientes. Las tres FK nuevas tienen índices parciales para valores presentes.

- `bookings_no_overlap` cubre el solapamiento por agenda. `bookings_agenda_idx` ordena el calendario por local, profesional e inicio.
- `bookings_expire_idx` acota las retenciones pendientes por establecimiento y vencimiento.
- `bookings_month_idx` cubre `(establishment_id, quota_month)` para las filas que consumen cupo. `bookings_client_idx` ordena la cartera por local, HMAC e inicio descendente.
- Desde 5A evaluar índice de historial por identidad verificada. Desde 5B evaluar índice de créditos activos por local e identidad.
- `establishments_directory_idx`: `(moderation_status, city, category_id)` → búsqueda pública del directorio.
- `notification_outbox_pending_idx`: `(scheduled_for) WHERE status = 'pending'` → worker de despacho Resend.
- Revisar índices de FK y filtros RLS contra prefijos ya cubiertos y planes de ejecución.

---

## 6. Aislamiento multi-tenant mediante RLS (Segunda capa)

Aplicando `security-rls-basics.md` y `security-rls-performance.md`:

- Todas las tablas privadas de tenant llevan `ENABLE ROW LEVEL SECURITY` y `FORCE ROW LEVEL SECURITY`.
- Funciones helper en esquema no expuesto `private` con `SECURITY DEFINER`, `SET search_path = ''`, verificación explícita de `(select auth.uid())` y `REVOKE EXECUTE ... FROM PUBLIC`:
  - `private.current_actor_uid()` *(implementada en Fase 1 — `0000`)*
  - `private.prevent_profile_role_self_escalation()` *(trigger `BEFORE INSERT OR UPDATE`, implementada en Fase 2.1 — `0001`)*
  - `private.consume_rate_limit(...)` *(implementada en Fase 2.1 — `0001`)*
  - `private.issue_recovery_authorization(...)`, `private.verify_recovery_authorization(...)`, `private.consume_recovery_authorization(...)` *(implementadas en Fase 2.1 — `0002`)*
  - `private.is_establishment_member(target_establishment_id bigint)`, `private.is_establishment_owner(target_establishment_id bigint)`, `private.current_actor_professional_id(target_establishment_id bigint)`, `private.can_access_professional(target_establishment_id bigint, target_professional_id bigint)` *(validando pertenencia real en `public.professionals`, `0006`)* y `private.create_establishment_with_owner(...)` *(con `FOR SHARE` sobre `public.profiles`, `0005`–`0006`)*; además del trigger `private.prevent_admin_promotion_with_commercial_membership()` en `public.profiles` (`0006`) y `professionals_select_scoped` (`0007`)
  - `private.change_plan` exige Admin AAL2. `private.choose_retained_agenda` exige una membresía de dueño activa. `private.apply_due_plan_reductions` distingue la ejecución manual por solicitud y el lote interno sin actor de usuario. Solo el rol de aplicación puede invocar estas funciones desde el runtime. El trigger `private.lock_registration_category` serializa altas con desactivaciones.
  - `private.enqueue_notification(...)`, `private.claim_notification_outbox_batch(...)`, `private.renew_notification_lease(...)`, `private.complete_notification_delivery(...)`, `private.cancel_pending_notifications(...)`, `private.list_dead_letter_notifications(...)` y `private.get_notification_queue_health()` *(implementadas en Fase 2.4 — `0008`–`0010`, junto al helper interno `private.is_notification_worker_context()` y trigger `private.protect_notification_outbox_invariants()`)*
  - `private.current_actor_aal()`, `private.is_platform_admin()`, `private.prevent_audit_logs_mutation()` y `private.record_audit_log(...)` *(implementadas en Fase 2.2 — `0003`)*
  - `private.prevent_mfa_operation_immutable_mutation()` *(trigger `BEFORE UPDATE`, revocado a runtime)*, `private.get_active_mfa_operation(...)`, `private.begin_mfa_enroll_operation(...)`, `private.claim_mfa_operation_step(...)`, `private.finalize_mfa_operation_step(...)` *(EXECUTE `turnosbahia_app`)*, `private.quarantine_mfa_operation(...)` y `private.resolve_blocked_mfa_operation(...)` *(EXECUTE exclusivo `turnosbahia_migrator`, revocadas a runtime)* *(preparadas en Fase 2.2 Etapa B — `0004`, `ADR-017`)*
- Evaluar una vez por consulta solo expresiones independientes de la fila. Medir funciones correlacionadas con EXPLAIN. Otorgar EXECUTE únicamente a roles que usen cada helper y comprobar que su propietario tenga permisos mínimos sin recursión de políticas.
- Separar rol migrador, público limitado, aplicación autenticada sin BYPASSRLS ni propiedad de tablas, portal restringido y procesos internos con privilegios por tarea. Reservar credenciales elevadas fuera del flujo de usuario. Revocar acceso directo de anon y authenticated a tablas de negocio vía Data API, incluidos desafíos, sesiones, identidades, pagos, eventos y outbox.
- En cada transacción Drizzle validar previamente la sesión en servidor, establecer rol permitido y claims verificados localmente a la transacción para auth.uid(). Para el portal establecer la identidad desde sesión válida en contexto local independiente. Sin contexto válido denegar datos privados. No aceptar claims del formulario ni conservar estado de sesión en el pool.
- Exigir USING y WITH CHECK por operación. Dueño limitado a su local, staff a su agenda activa y recursos asociados, portal a registros vinculados y público solo a proyecciones aprobadas y creación acotada. Impedir modificar roles, membresías, planes o moderación fuera de operaciones autorizadas. Probar con los roles reales, incluyendo reutilización de conexión tras commit y rollback.

---

## 7. Convenciones de migraciones

- Todas las migraciones viven versionadas en `src/db/migrations/` y se ejecutan de forma determinista en CI/staging antes de producción.
- Toda adición de constraints utiliza bloques idempotentes `DO $$ ... IF NOT EXISTS ... END $$` (PostgreSQL no soporta `ADD CONSTRAINT IF NOT EXISTS`).
- Prohibidos los cambios destructivos (`DROP TABLE`, `DROP COLUMN`) en una sola migración sin estrategia *expand-and-contract* y autorización explícita.
