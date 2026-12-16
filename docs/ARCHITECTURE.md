# Arquitectura Técnica — Turnos Bahía

Este documento define la arquitectura del sistema, el stack aprobado, los módulos de dominio, los algoritmos y flujos clave, la estrategia de testing, despliegue y proyección de costos.

- Esquema SQL, locks, índices y RLS: ver [docs/DATABASE.md](DATABASE.md).
- Modelo de amenazas, RBAC, DNI + OTP y criptografía: ver [docs/SECURITY.md](SECURITY.md).
- Registro de decisiones y alternativas evaluadas: ver [docs/DECISIONS.md](DECISIONS.md).

---

## 1. Estilo arquitectónico y stack aprobado

**Estilo:** **Monolito Modular *Server-First*** (cero microservicios en MVP). Toda lógica crítica de negocio, validación (`Zod`), control de acceso (RBAC) y transacciones residen en módulos de servidor desacoplados del framework HTTP.

| Capa | Tecnología aprobada | Rol en la arquitectura |
| :--- | :--- | :--- |
| **Framework full-stack** | Next.js (App Router) + TypeScript (`strict`) | SSR/SEO del directorio público, paneles autenticados, Server Actions y Route Handlers (webhooks/cron). |
| **Estilos y UI** | Tailwind CSS + shadcn/ui (Radix UI) | Diseño *mobile-first*, responsive, WCAG 2.1 AA, código fuente de componentes propio en el repo. |
| **Base de datos y ORM** | PostgreSQL (Supabase) + **Drizzle ORM** (`postgres.js`) | Transacciones ACID reales en TypeScript, `tstzrange` + `EXCLUDE USING gist`, `pg_advisory_xact_lock`, sin *vendor lock-in*. |
| **Auth y Storage** | Supabase Auth (`@supabase/ssr`) + Supabase Storage | Cuentas de Profesionales/Admin/Clientes, MFA Admin y almacenamiento de imágenes. **Prohibido** exponer mutaciones de negocio vía PostgREST directo desde el navegador. |
| **Pagos de señas (MVP 1B)** | Mercado Pago (OAuth 2.0 + Checkout Pro) | Cobro 100% directo a la cuenta MP del profesional (cero intermediación de fondos). |
| **Notificaciones** | **Resend** (Email transaccional) | Alta entregabilidad hacia Gmail; 3.000 emails/mes gratis. **WhatsApp API paga diferida.** |
| **Testing** | Vitest + Playwright | Unit + integración contra PostgreSQL real (concurrencia/RLS) + E2E móvil y desktop. |
| **Hosting inicial** | **Vercel (plan Hobby)** → portable (`standalone`) | Validación inicial sin costo fijo; build sin acoplamiento propietario para migrar a Vercel Pro o VPS/Railway antes de monetizar comercialmente. |

### Vista general de componentes

```text
                Clientes (Móvil/Web) · Profesionales · Admin
                                     │ HTTPS
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│             Next.js App Router (Monolito Modular - Server)              │
│  ┌───────────────────┐  ┌───────────────────────┐  ┌─────────────────┐  │
│  │ UI / RSC / Forms  │  │ Server Actions & API  │  │ Cron Endpoints  │  │
│  │ Tailwind+shadcn   │  │ Auth, Booking, Admin, │  │ - expire-holds  │  │
│  │                   │  │ Portal DNI, Webhooks  │  │ - send-outbox   │  │
│  └─────────┬─────────┘  └──────────┬────────────┘  │ - reconcile-mp  │  │
│            └───────────────────────┤               └────────┬────────┘  │
│                                    ▼                        │           │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │         Módulos de Dominio (src/modules/* — TypeScript + Zod)     │  │
│  │  identity · establishments · catalog · availability · bookings    │  │
│  │  credits · payments · subscriptions · notifications · admin       │  │
│  └────────────────────────┬──────────────────────────┬───────────────┘  │
└───────────────────────────┼──────────────────────────┼──────────────────┘
                            │ Drizzle ORM (Pooler)     │ HTTP (fuera de TX)
                            ▼                          ▼
        ┌─────────────────────────────────┐  ┌──────────────────────────┐
        │   PostgreSQL (Supabase) + Auth  │  │  Resend · Mercado Pago   │
        │   Storage · RLS · GiST · Outbox │  │  (sin WhatsApp API paga) │
        └─────────────────────────────────┘  └──────────────────────────┘
```

---

## 2. Estructura de directorios prevista (para Fase 1)

```text
turnosbahia/
├── AGENTS.md
├── .agents/                         # Skills locales auditadas (Antigravity + Codex)
├── docs/                            # Documentación técnica y de producto
├── src/
│   ├── app/
│   │   ├── (public)/                # Home, directorio, búsqueda, /[slug] perfil comercial
│   │   ├── (client)/                # Flujo de reserva, /mi-turno (portal DNI + OTP)
│   │   ├── (dashboard)/             # Panel profesional: agenda, servicios, horarios, señas, clientes
│   │   ├── (admin)/                 # Panel admin: moderación, categorías, planes, auditoría
│   │   └── api/
│   │       ├── auth/                # Callbacks Supabase Auth y OAuth Mercado Pago
│   │       ├── webhooks/mercadopago/# Receptor HMAC-SHA256 idempotente
│   │       ├── cron/                # Endpoints autenticados por CRON_SECRET
│   │       └── health/              # Healthcheck sin exposición de detalles internos
│   ├── modules/                     # Dominios desacoplados de Next.js
│   │   ├── identity/
│   │   ├── establishments/
│   │   ├── catalog/
│   │   ├── availability/
│   │   ├── bookings/
│   │   ├── credits/
│   │   ├── payments/
│   │   ├── subscriptions/
│   │   ├── notifications/
│   │   └── admin/
│   ├── db/
│   │   ├── index.ts                 # postgres.js + Drizzle (prepare: false en Transaction Pooler)
│   │   ├── schema/                  # Tablas Drizzle agrupadas por dominio
│   │   └── migrations/              # Migraciones SQL versionadas e idempotentes
│   ├── components/
│   │   ├── ui/                      # Primitivas shadcn/ui
│   │   └── shared/                  # Componentes transversales
│   └── lib/
│       ├── env.ts                   # Validación fail-fast con Zod (cero fallbacks)
│       ├── crypto.ts                # AES-256-GCM, HMAC-SHA256, CSPRNG
│       ├── time.ts                  # Utilidades IANA timezone ↔ UTC
│       ├── rate-limit.ts            # Rate limiting por IP / identidad / DNI hash
│       └── logger.ts                # Logging estructurado con redacción de PII y secretos
└── tests/
    ├── unit/
    ├── integration/
    └── e2e/
```

---

## 3. Responsabilidades de cada módulo

| Módulo | Responsabilidad | Restricción de frontera |
| :--- | :--- | :--- |
| **`identity`** | Sesión Supabase Auth, emisión/validación de OTP por DNI y *policy guards* RBAC centralizados. | No contiene reglas de agenda ni pagos. |
| **`establishments`** | Perfiles comerciales, ubicación normalizada, moderación y búsqueda pública del directorio. | No calcula disponibilidad ni gestiona turnos. |
| **`catalog`** | Servicios (duración, buffers, precio fijo/orientativo, seña), add-ons y overrides por profesional. | Nunca muta snapshots de reservas pasadas. |
| **`availability`** | Horarios cortados, excepciones por fecha, bloqueos ad-hoc y **cálculo puro de slots**. | Función determinista sin I/O ni side effects. |
| **`bookings`** | Creación transaccional de reservas online y manuales, holds, cancelaciones y reprogramaciones. | Nunca ejecuta llamadas HTTP dentro de transacciones SQL. |
| **`credits`** | Emisión, consulta protegida y canje atómico *single-use* de códigos de crédito de seña (vigencia 30 días, cobertura 100%). | No realiza reembolsos monetarios ni traslados entre locales. |
| **`payments`** | OAuth 2.0 MP por establecimiento, cifrado de tokens, Checkout Pro y webhooks idempotentes. | No retiene fondos ni cobra comisiones. |
| **`subscriptions`** | Definición de planes (`free`/`pro`/`unlimited`), cupos mensuales, límite de profesionales y visibilidad. | No aprueba ni suspende locales (eso pertenece a `admin`). |
| **`notifications`** | Encolado transaccional en `notification_outbox`, plantillas email y despacho resiliente vía Resend. | Un fallo de email nunca revierte una reserva confirmada. |
| **`admin`** | Moderación de altas, gestión de categorías, asignación de planes, métricas globales e incidencias. | Nunca accede a tokens OAuth descifrados. |

---

## 4. Algoritmo de cálculo de disponibilidad (`src/modules/availability`)

Función pura y determinista evaluada en servidor para un `(professional_id, service_id, addon_ids[], target_local_dates[])`:

1. **Cálculo de duración efectiva:**
   - `service_duration = coalesce(professional_service.duration_override, service.duration_minutes)`
   - `effective_duration = service_duration + sum(addons.extra_duration_minutes)`
   - `total_occupied = effective_duration + service.buffer_after_minutes`
2. **Ventana comercial:** Descartar fechas locales anteriores a hoy o posteriores a `max_booking_advance_days` (evaluadas en `establishment.timezone`, por defecto `America/Argentina/Buenos_Aires`).
3. **Resolución de franjas laborales por fecha local `D` (horarios cortados + excepciones):**
   - Si existe `schedule_exceptions` para `(professional_id, D)` con `is_closed = true` → franjas abiertas = `[]`.
   - Si existe con `is_closed = false` → usar sus filas ordenadas de `schedule_exception_ranges`.
   - Si no existe excepción → usar todas las filas activas de `working_hours` para `(professional_id, day_of_week(D))` (soporta N franjas cortadas, ej. `09:00–13:00` y `16:00–20:00`).
4. **Proyección a UTC:** Convertir cada franja local `(D, start_time..end_time)` a intervalos UTC `[start_utc, end_utc)` usando la zona horaria IANA del establecimiento.
5. **Fusión de intervalos ocupados (`busy[]`):**
   - Cargar reservas del profesional que intersecten el día con `status = 'confirmed'` o (`status = 'pending_payment' AND hold_expires_at > now()`).
   - Cargar `time_blocks` del profesional que intersecten el día.
   - Ordenar y fusionar intervalos solapados o contiguos en una lista disjunta `busy[]`.
6. **Resta de intervalos:** Restar `busy[]` a las franjas laborales abiertas → produce intervalos libres exactos `free[]`.
7. **Emisión de slots:**
   - Calcular `earliest = now_utc + min_booking_notice_minutes`.
   - Dentro de cada `[free_start, free_end)`, iterar candidatos alineados a `slot_interval_minutes` desde el inicio de la franja laboral original, con `t >= max(free_start, earliest)` y `t + total_occupied <= free_end`.
   - Retornar lista de slots con `starts_at_utc`, `ends_at_utc`, hora local formateada, duración total y desglose de precio/seña.

---

## 5. Flujos transaccionales de reservas, cancelaciones y reprogramaciones

### 5.1 Creación de reserva (online o manual)
1. Validar entrada con Zod y permisos/tenant en servidor.
2. Ejecutar transacción SQL ultracorta (< 50 ms, `SET LOCAL statement_timeout = '5s'`), sin llamadas HTTP:
   - Adquirir `pg_advisory_xact_lock` en orden determinista (cuota del establecimiento si el plan es limitado → agenda del profesional).
   - Expirar perezosamente holds vencidos (`hold_expires_at <= now()`) sobre el mismo rango.
   - Verificar cupo mensual del plan (`counts_toward_quota = true` en mes calendario local del establecimiento).
   - Re-validar franjas laborales, excepciones y `time_blocks`.
   - Si aplica código de crédito de seña: ejecutar `UPDATE deposit_credits ... WHERE status = 'active' AND expires_at > now() AND establishment_id = $1 AND client_dni_hash = $2 RETURNING id`.
   - Insertar en `bookings` con todos los **snapshots inmutables** (respaldado por `EXCLUDE USING gist`, que lanza SQLSTATE `23P01` ante cualquier colisión → HTTP `409 Conflict`).
   - Si no requiere seña o quedó cubierta 100% por crédito: insertar como `confirmed` y encolar confirmación + recordatorio en `notification_outbox`.
   - Si requiere pago en Mercado Pago: insertar como `pending_payment` con `hold_expires_at = now() + interval '15 minutes'`.
3. **Fuera de la transacción (solo si requiere Mercado Pago):** Crear preferencia Checkout Pro. Si la API de Mercado Pago falla, ejecutar compensación inmediata pasando el hold a `expired` (`counts_toward_quota = false`).

### 5.2 Cancelaciones y emisión de códigos de crédito de seña
- **Ventana de cancelación:** `cutoff = booking.starts_at - booking.snapshot_cancellation_window_hours`.
- **Cliente cancela dentro de ventana con seña pagada (`now() <= cutoff`):**
  - En una sola transacción ACID: marcar `cancelled_by_client`, generar exactamente 1 `deposit_credit` (`origin_booking_id UNIQUE`) con vigencia **`created_at + interval '30 days'`**, cobertura del **100% de la próxima seña** en el mismo establecimiento (aunque el profesional aumente precios) y encolar email con el código + recordatorio de los 30 días de vigencia.
- **Cliente cancela fuera de ventana con seña pagada (`now() > cutoff`):** Advertencia explícita previa en UI; cancela sin emitir crédito.
- **Profesional cancela turno con seña pagada:** Emite siempre el crédito por 30 días sin importar ventana, marca `counts_toward_quota = false` y notifica al cliente.
- **Acuerdo explícito:** Aceptación obligatoria de la política de no reembolso, vigencia de 30 días y cobertura total ante aumentos tanto para el establecimiento (al habilitar señas) como para el cliente (al reservar con seña).

### 5.3 Reprogramación
- Permitida dentro de la ventana de cancelación y hasta `max_reschedules_per_booking` (default 1).
- Transacción atómica con `pg_advisory_xact_lock`, validación del nuevo slot, conservación de `payment_status = 'paid'` y reprogramación de recordatorios en `notification_outbox` (cancelando los pendientes previos).

---

## 6. Arquitectura de pagos y webhooks idempotentes (Mercado Pago — MVP 1B)

- **Flujo de fondos:** 100% directo profesional ↔ cliente (Turnos Bahía no intermedia dinero ni cobra comisiones). Habilitado únicamente para Plan Ilimitado (`plans.deposits_enabled = true`).
- **Vinculación OAuth 2.0:** `state` firmado anti-CSRF con nonce en cookie `HttpOnly`; `access_token` y `refresh_token` cifrados en reposo con **AES-256-GCM** (`key_version` para rotación). Renovación automática protegida por lock corto cuando `expires_at < now() + 10 min`.
- **Checkout Pro:** Preferencia generada con el token del establecimiento, `external_reference = booking.public_id`, `expires = true`, `expiration_date_to = booking.hold_expires_at`, y **`excluded_payment_types: [{ id: "ticket" }]`** (excluye Rapipago/Pago Fácil para evitar pagos tardíos incompatibles con holds de 15 min).
- **Webhooks idempotentes (`/api/webhooks/mercadopago/[establishmentPublicId]`):**
  1. Verificar firma `x-signature` (HMAC-SHA256) con `crypto.timingSafeEqual` y tolerancia temporal `ts` ≤ 5 min.
  2. Registrar `(provider, external_event_id)` en `webhook_events` (`UNIQUE`, `ON CONFLICT DO NOTHING`) → idempotencia ante reintentos.
  3. **Verificación server-to-server obligatoria:** consultar `GET /v1/payments/{id}` con el token del establecimiento y verificar `status === 'approved'`, `currency_id === 'ARS'`, `external_reference === booking.public_id` y `transaction_amount >= booking.snapshot_deposit_amount`.
  4. **Confirmación / Pago tardío:** Si el hold expiró y el slot sigue libre, se confirma normalmente; si otro cliente ocupó ese slot (`23P01`), se marca `payment_attempts.status = 'late_conflict'`, se **emite automáticamente un `deposit_credit` vigente por 30 días** y se notifica a cliente y profesional para re-agendar sin volver a pagar.
  5. **Reconciliación periódica:** Cron cada 10 min consulta pagos pendientes cuya notificación pudo perderse.

---

## 7. Notificaciones transaccionales (Outbox en PostgreSQL + Resend)

- Toda notificación (alta de establecimiento al Admin, confirmación, cancelación, reprogramación, código de crédito, OTP por DNI y recordatorios `X` horas antes) se escribe en `notification_outbox` con `idempotency_key UNIQUE` y `scheduled_for`.
- **Ventaja operativa:** Cero infraestructura de colas externa (sin Redis/BullMQ en MVP) y consistencia transaccional garantizada.
- **Despacho:** Un endpoint cron autenticado por `CRON_SECRET` procesa lotes con `SELECT ... FOR UPDATE SKIP LOCKED`, envía vía **Resend**, aplica *exponential backoff* (hasta 5 intentos) y marca fallos persistentes como `dead_letter` visibles en panel Admin.
- **WhatsApp:** Sin API paga en esta etapa; enlace gratuito `wa.me` opcional en el perfil público del profesional.

---

## 8. Estrategia de testing y despliegue

### Testing (TDD + Auditoría Codex)
- **Vitest (Unit):** Motor de disponibilidad (horarios cortados, excepciones, buffers, add-ons, zonas horarias IANA), cálculo de señas/ventanas y criptografía.
- **Vitest (Integración contra PostgreSQL real):** Concurrencia real con `Promise.all` (slots, cupo mensual Free y doble canje de crédito), aislamiento multi-tenant / RLS anti-IDOR, idempotencia de webhooks y pagos tardíos.
- **Playwright (E2E móvil 390×844 + desktop):** Recorrido completo de alta, moderación, configuración de agenda, reserva, portal DNI + OTP, cancelación con código de 30 días y canje en nueva reserva.

### Despliegue, entornos y portabilidad
- **Entornos:** `local` (Docker Postgres / Supabase CLI) → `staging/preview` (Vercel Preview + BD staging + MP sandbox) → `production` (`main` protegida, despliegue solo tras CI verde y autorización humana).
- **CI (GitHub Actions):** `tsc --noEmit` → `eslint` → `vitest` (unit + integration) → `playwright` smoke → auditoría Codex en verticales de alto riesgo.
- **Portabilidad y gatillo de migración comercial:**
  - Next.js configurado con `output: 'standalone'` (compatible con Docker) y Drizzle sobre PostgreSQL estándar.
  - **Nota contractual obligatoria:** El plan **Vercel Hobby (USD 0)** prohíbe uso comercial/monetización en sus ToS y **Supabase Free** pausa la BD tras 7 días de inactividad sin backups. **Antes de iniciar cobro real de suscripciones o tráfico productivo continuo**, se deberá migrar a **Vercel Pro (USD 20/mes) o VPS/Railway (USD 7–12/mes)** y **Supabase Pro (USD 25/mes)** (o Postgres gestionado con backups).

---

## 9. Proyección de costos operativos (sin WhatsApp API)

| Etapa | Hosting App | Base de datos + Auth + Storage | Email (Resend) | Monitoreo (Sentry) | Total mensual estimado |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Desarrollo / Validación inicial (no comercial)** | Vercel Hobby: USD 0 | Supabase Free: USD 0 *(solo dev/validación)* | Resend Free (3k/mes): USD 0 | Sentry Free: USD 0 | **USD 0/mes** |
| **Producción comercial Bahía Blanca (30–100 locales)** | Vercel Pro: USD 20 *(o VPS/Railway: USD 7–12)* | Supabase Pro: USD 25 *(sin pausas + backups diarios)* | Resend Free: USD 0 *(hasta 3k/mes)* | Sentry Free: USD 0 | **USD 45/mes** *(o USD 32–37/mes en VPS/Railway)* |
| **Escala regional (300–500 locales)** | Vercel Pro: USD 20–30 | Supabase Pro (Small): USD 40–60 | Resend Pro (50k/mes): USD 20 | Sentry Team: USD 0–26 | **USD 80–136/mes** |

> Al diferir WhatsApp API paga, la estructura de costos fijos se mantiene muy baja y predecible: en producción comercial, la infraestructura se autofinancia con aproximadamente **5 a 8 establecimientos en planes pagos**.
