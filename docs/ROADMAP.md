# Roadmap de Implementación — Turnos Bahía

Plan de ejecución incremental por verticales verificables. **No se avanza de fase sin autorización explícita del desarrollador humano**, evidencia de tests en verde y revisión correspondiente de **Codex (GPT)**.

---

## Fase 0 — Discovery, Gobernanza y Documentación Base *(Completada)*
- [x] Discovery de producto, negocio, riesgos y MVP.
- [x] Auditoría e instalación local de 6 skills en `.agents/skills/` (Antigravity + Codex) y `AGENTS.md`.
- [x] Definición y aprobación de arquitectura técnica y decisiones clave.
- [x] Inicialización de repositorio Git y creación de `README.md` y `docs/*.md`.

---

## Fase 1 — Scaffolding e Infraestructura Base *(Próxima — requiere autorización)*
- **Objetivo:** Preparar esqueleto ejecutable, tipado estricto, base de datos local, entorno de tests y CI sin escribir lógica de negocio prematura.
- **Entregables:**
  - Evaluar y solicitar aprobación individual de skills específicas del stack aprobado (ej. `react-best-practices` / Playwright) antes de instalarlas.
  - Aprobación explícita de lista de dependencias (`package.json`) e inicialización de Next.js (App Router, `output: 'standalone'`), TypeScript `strict`, Tailwind CSS, shadcn/ui, Drizzle ORM, Vitest y Playwright.
  - `src/lib/env.ts` (*fail-fast* con Zod), `src/lib/logger.ts` (con redacción PII), `src/lib/crypto.ts`, `src/lib/time.ts` y `/api/health`.
  - Setup de PostgreSQL local (Docker / Supabase CLI) + migración inicial con `btree_gist` y tablas base + pipeline CI en GitHub Actions.
- **Criterio de salida:** `tsc --noEmit`, `eslint`, test smoke de Vitest contra Postgres real y smoke test de Playwright en verde.

---

## Fase 2 — Vertical 1: Identidad, Multi-tenant, Planes y Moderación Admin
- **Objetivo:** Alta segura de establecimientos y control administrativo completo con aislamiento estricto de datos.
- **Entregables:**
  - Supabase Auth (`@supabase/ssr`, cookies `HttpOnly`), RBAC centralizado y MFA obligatorio para `platform_admin`.
  - Esquema completo + migraciones idempotentes + políticas RLS (`private` schema helpers) para `profiles`, `categories`, `plans`, `establishments`, `establishment_subscriptions`, `professionals`, `establishment_members`, `audit_logs`.
  - Flujo de registro de establecimiento (crea automáticamente profesional inicial en estado `pending_review`) + notificación automática al email del Admin vía **Resend** (`notification_outbox`).
  - Panel Admin mínimo: aprobación/rechazo/suspensión de establecimientos, CRUD categorías y asignación manual de plan (`Free`, `Pro`, `Ilimitado`).
- **Compuertas obligatorias:** Tests de integración anti-IDOR / RLS entre 2 tenants + auditoría **Codex** (`differential-review` + `insecure-defaults`).

---

## Fase 3 — Vertical 2: Catálogo, Horarios Cortados y Motor de Disponibilidad
- **Objetivo:** Configurar servicios y calcular disponibilidad real sin ambigüedades horarias.
- **Entregables:**
  - CRUD de servicios (duración, buffers, precio fijo o `"desde"`, configuración de seña), `service_addons` y `professional_services`.
  - Configuración de horarios laborales semanales con soporte de **horarios cortados**, `schedule_exceptions` (feriados y horarios especiales cortados) y `time_blocks`.
  - Motor puro de cálculo de disponibilidad (`src/modules/availability`) respetando zona horaria IANA (`America/Argentina/Buenos_Aires`), antelación mínima/máxima y `slot_interval_minutes`.
- **Compuertas obligatorias:** Cobertura TDD exhaustiva en Vitest (horarios cortados, bordes de medianoche, excepciones, add-ons, buffers y zonas horarias).

---

## Fase 4 — Vertical 3: Directorio Público, Reservas Transaccionales y Cupos (MVP 1A)
- **Objetivo:** Recibir reservas reales sin superposiciones, aplicando cupos mensuales por plan y permitiendo carga manual de turnos.
- **Entregables:**
  - Directorio público SSR (`/`) con búsqueda y filtros (categoría, servicio, barrio/zona de Bahía Blanca) y prioridad por plan.
  - Perfil comercial público (`/<slug>`) *mobile-first* con enlace opcional `wa.me` y flujo de reserva paso a paso.
  - Motor transaccional de reservas (`EXCLUDE USING gist` + `pg_advisory_xact_lock` + snapshots inmutables + enforcement de cupo mensual `Free`/`Pro`).
  - Calendario del profesional, carga manual de turnos (*walk-ins*/WhatsApp), estados (`completed`/`no_show`), cartera básica de clientes y emails transaccionales + recordatorios programados vía **Resend** (`notification_outbox` + cron).
- **Compuertas obligatorias:** Tests de concurrencia real (`Promise.all` sobre mismo slot y sobre último cupo del plan Free) + revisión UI (`web-design-guidelines`) + auditoría **Codex** (`differential-review`).

---

## Fase 5 — Vertical 4: Portal Cliente por DNI + OTP, Cancelaciones y Códigos de Crédito
- **Objetivo:** Permitir a clientes gestionar sus reservas y créditos de seña de forma segura sin fricción de contraseña obligatoria.
- **Entregables:**
  - Flujo `/mi-turno` (DNI → respuesta anti-enumeración → OTP 6 dígitos vía Resend → sesión efímera `HttpOnly` 30 min).
  - Historial de reservas, reprogramación atómica dentro de ventana y cancelación con emisión de código de crédito de seña (**vigencia 30 días corridos**, **cobertura 100% de la próxima seña** en el mismo establecimiento).
  - Pantallas de aceptación explícita del acuerdo de señas/créditos (para profesional y cliente) y canje atómico *single-use* de códigos al reservar.
- **Compuertas obligatorias:** Tests de anti-enumeración, expiración a 30 días, bloqueo inter-establecimiento y concurrencia de doble canje + auditoría **Codex** (`differential-review` + `insecure-defaults`).

---

## Fase 6 — Vertical 5 (MVP 1B): Señas con Mercado Pago (OAuth + Webhooks Idempotentes)
- **Objetivo:** Habilitar el cobro directo de señas profesional ↔ cliente en Plan Ilimitado con tolerancia total a fallos de red y pagos tardíos.
- **Entregables:**
  - Evaluar y solicitar aprobación explícita de skills de referencia de Mercado Pago (`mp-webhooks`, `mp-integrate`) antes de implementar.
  - Vinculación OAuth 2.0 por establecimiento con tokens cifrados **AES-256-GCM** (`key_version`) y renovación segura.
  - Checkout Pro con holds de 15 min y exclusión de medios offline (`ticket`).
  - Endpoint de webhooks HMAC-SHA256 (`timingSafeEqual`), `webhook_events` idempotente, verificación server-to-server contra API de Mercado Pago, manejo automático de pagos tardíos (emisión de crédito por 30 días si el slot se ocupó) y cron de reconciliación.
- **Compuertas obligatorias:** Tests de firma HMAC inválida/expirada, replay de webhooks, monto insuficiente, fallo HTTP de MP con compensación y pago tardío + auditoría **Codex** completa.

---

## Fase 7 — Hardening, Pruebas E2E y Lanzamiento Piloto en Bahía Blanca
- **Objetivo:** Validar calidad integral de producción y preparar despliegue controlado.
- **Entregables:**
  - Suite Playwright E2E completa en viewport móvil (`390×844`) y desktop.
  - Auditoría integral de accesibilidad/UX (`web-design-guidelines`) y seguridad (`insecure-defaults` sobre todo el repo).
  - Revisión de términos legales/privacidad (Ley 25.326 y acuerdo de señas) y configuración de monitoreo/healthcheck.
  - Despliegue inicial en Vercel (validación) **solo tras autorización explícita**, con plan de migración a tier comercial (Vercel Pro / VPS + Supabase Pro) antes de cobrar suscripciones.

---

## Post-MVP (Iteraciones futuras)
1. **UI multi-profesional completa en Plan Ilimitado:** Alta y gestión de múltiples profesionales/sillas y cuentas `staff` desde el panel *(modelo de BD ya listo desde Fase 2)*.
2. **Cobro recurrente automático de suscripciones:** Integración de Mercado Pago Preapproval para automatizar upgrades `Free → Pro → Ilimitado`.
3. **Widget embebible (`iframe`/script)** para sitios web externos de establecimientos.
4. **Estadísticas avanzadas y reportes** para dueños de establecimientos y panel Admin.
5. **WhatsApp Cloud API oficial (Meta):** Evaluación condicional si la rentabilidad de los planes pagos justifica el costo por mensaje (`USD 0.026`/Utility en Argentina).
6. **Expansión geográfica:** Alta de nuevas ciudades/provincias aprovechando el modelo geográfico normalizado.
