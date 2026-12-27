# Roadmap de Implementación — Turnos Bahía

Plan de ejecución incremental por verticales verificables. **No se avanza de fase sin autorización explícita del desarrollador humano**, evidencia de tests en verde y dictamen favorable del auditor independiente asignado en [STATUS.md](STATUS.md).

---

## Fase 0 — Discovery, Gobernanza y Documentación Base *(Completada)*
- [x] Discovery de producto, negocio, riesgos y MVP.
- [x] Auditoría e instalación local de 6 skills en `.agents/skills/` (Antigravity + Codex) y `AGENTS.md`.
- [x] Definición y aprobación de arquitectura técnica y decisiones clave.
- [x] Inicialización de repositorio Git y creación de `README.md` y `docs/*.md`.

---
## Fase 0.1 — Corrección documental
- Revisión de los 23 hallazgos y trazabilidad en [STATUS.md](STATUS.md). Las propuestas comerciales de [Producto §3.1](PRODUCT.md) y la revisión jurídica tienen plazos propios. Cerrar esta etapa no autoriza implementación.

## Fase 1 — Scaffolding e Infraestructura Base (requiere autorización)
- **Objetivo:** Preparar esqueleto ejecutable, tipado estricto, base de datos local, entorno de tests y CI sin escribir lógica de negocio prematura.
- **Entregables:**
  - Evaluar y solicitar aprobación individual de skills específicas del stack aprobado (ej. `react-best-practices` / Playwright) antes de instalarlas.
  - Aprobación explícita de lista de dependencias (`package.json`) e inicialización de Next.js (App Router, `output: 'standalone'`), TypeScript `strict`, Tailwind CSS, shadcn/ui, Drizzle ORM, Vitest y Playwright.
  - `src/lib/env.ts` (*fail-fast* con Zod), `src/lib/logger.ts` (con redacción PII), `src/lib/crypto.ts`, `src/lib/time.ts` y `/api/health`.
  - Preparar PostgreSQL local con soporte de auth.users y auth.uid() mediante Supabase local o equivalente verificable. Separar roles de migración y ejecución. Probar btree_gist, contexto transaccional y CI en GitHub Actions. Diferir tablas de negocio a su vertical.
- **Criterio de salida:** tsc --noEmit, eslint, build standalone, smoke de Vitest con Postgres real y Playwright en verde. Revisar env.ts y roles como alto riesgo. Usar configuración local aislada sin secretos productivos.

---

## Fase 2 — Vertical 1: Identidad, Multi-tenant, Planes y Moderación Admin
- **Objetivo:** Alta segura de establecimientos y control administrativo completo con aislamiento estricto de datos.
- **Entregables:**
  - Supabase Auth (`@supabase/ssr`, cookies `HttpOnly`), RBAC centralizado y MFA obligatorio para `platform_admin`.
  - Esquema completo + migraciones idempotentes + políticas RLS (`private` schema helpers) para `profiles`, `categories`, `plans`, `establishments`, `establishment_subscriptions`, `professionals`, `establishment_members`, `audit_logs`.
  - Aplicar la política P2 aprobada (Producto §3.2) al implementar las reducciones de plan. Configurar identidad de cliente y vinculación por reserva, MFA por operación, pruebas de aislamiento entre agendas y correo de Auth. Validar programador y outbox recuperable para avisos al Admin antes de probar altas reales. Crear establecimiento pending_review con profesional inicial.
  - Panel Admin mínimo: aprobación/rechazo/suspensión de establecimientos, CRUD categorías y asignación manual de plan (`Free`, `Pro`, `Ilimitado`).
  - **Fase 2.5 cerrada el 22/12/2026.** Ver [estado de las entregas](STATUS.md).
- **Compuertas obligatorias:** Tests de integración anti-IDOR / RLS entre 2 tenants + auditoría independiente (`differential-review` + `insecure-defaults`).

---

## Fase 3 — Vertical 2: Catálogo, Horarios Cortados y Motor de Disponibilidad
- **Cerrada el 22/12/2026.** La vista previa privada usa el catálogo, las reglas y los bloqueos de cada agenda. La Fase 4 conectó las reservas y retenciones persistidas al motor.
- **Objetivo:** Configurar servicios y calcular disponibilidad real sin ambigüedades horarias.
- **Entregables:**
  - CRUD de servicios (duración, buffers, precio fijo o `"desde"`, configuración de seña), `service_addons` y `professional_services`.
  - Configuración de horarios laborales semanales con soporte de **horarios cortados**, `schedule_exceptions` (feriados y horarios especiales cortados) y `time_blocks`.
  - Motor puro de cálculo de disponibilidad (`src/modules/availability`) respetando zona horaria IANA (`America/Argentina/Buenos_Aires`), antelación mínima/máxima y `slot_interval_minutes`.
- **Compuertas obligatorias:** Cobertura TDD exhaustiva en Vitest (horarios cortados, bordes de medianoche, excepciones, add-ons, buffers y zonas horarias).

---

## Fase 4 — Vertical 3: Directorio Público, Reservas Transaccionales y Cupos (MVP 1A)
- **Cerrada el 22/12/2026.** Ver [dictamen independiente](REVIEW.md).
- **Objetivo:** Recibir reservas reales sin superposiciones, aplicando cupos mensuales por plan y permitiendo carga manual de turnos.
- **Entregables:**
  - Directorio público SSR (`/`) con búsqueda y filtros (categoría, servicio, barrio/zona de Bahía Blanca) y prioridad por plan.
  - Perfil comercial público (`/<slug>`) *mobile-first* con enlace opcional `wa.me` y flujo de reserva paso a paso.
  - Motor transaccional de reservas (`EXCLUDE USING gist` + `pg_advisory_xact_lock` + snapshots inmutables + enforcement de cupo mensual `Free`/`Pro`).
  - P1 ratificada el 22/12/2026. Calendario, carga manual, estados, historial, notas operativas, bloqueo de clientes y avisos con recordatorios. Mantener deshabilitadas señas y créditos hasta MVP 1B.
- **Cerrada localmente el 22/12/2026.** [Correcciones y cierre](STATUS.md#7-correcciones-de-fases-3-y-4).
- **Compuertas obligatorias:** Criterios 1–4, 7–8, 11–13 aplicables de [Requisitos](REQUIREMENTS.md), revisión de UI y ambas auditorías de seguridad.

---

## Fase 5A — Portal y gestión de reservas sin seña (cierre MVP 1A)

**Cerrada el 23/12/2026.** [Dictamen favorable de Gemini](REVIEW.md) y aprobación humana registrados en [STATUS.md](STATUS.md).

- DNI, correo verificado y OTP, sesión efímera, recuperación, historial vinculado, reprogramación y cancelación sin seña.
- **Salida:** Verificar anti-enumeración, consumo concurrente de OTP, aislamiento, E2E sin pagos y auditoría de seguridad.

## Fase 5B — Créditos (inicio MVP 1B)

**Cerrada localmente el 23/12/2026.** Aprobación humana y reauditoría técnica favorable de [Gemini](REVIEW.md). Ver [estado y pruebas](STATUS.md#fase-5b--créditos-de-seña).

- **Alcance autorizado el 23/12/2026.** P3 ratificada con vencimiento original. El responsable difirió la revisión jurídica solo para desarrollo local con datos sintéticos ([ADR-023](DECISIONS.md)). El dictamen sigue pendiente antes del uso público, datos reales o fondos.
- Modelar emisión, visualización cifrada, vencimiento y canje en transacción. Usar datos de prueba de señas sin habilitar cobros reales.
- **Salida:** Criterios 5 y 9, pruebas de recuperación y ambas auditorías de seguridad.

---

## Fase 6 — Vertical 5 (MVP 1B): Señas con Mercado Pago (OAuth + Webhooks Idempotentes)
**Cerrada localmente el 23/12/2026.** [Reauditoría favorable](REVIEW.md) de las correcciones de `0021` y aprobación del responsable. [Alcance de pruebas](STATUS.md#fase-6--mercado-pago-en-pruebas-locales) con la API oficial como única referencia y sin herramientas adicionales. Siguen pendientes la validación externa y el dictamen jurídico antes de cualquier uso real.

- **Objetivo:** Habilitar el cobro directo de señas profesional ↔ cliente en Pro e Ilimitado con tolerancia total a fallos de red y pagos tardíos.
- **Entregables:**
  - Evaluar y solicitar aprobación explícita de skills de referencia de Mercado Pago (`mp-webhooks`, `mp-integrate`) antes de implementar.
  - Vinculación OAuth 2.0 por establecimiento con tokens cifrados **AES-256-GCM** (`key_version`) y renovación segura.
  - Checkout Pro con holds de 15 min y exclusión de medios offline (`ticket`).
  - Endpoint de webhooks HMAC-SHA256 (`timingSafeEqual`), `webhook_events` idempotente, verificación server-to-server contra API de Mercado Pago, manejo automático de pagos tardíos (emisión de crédito por 30 días si el slot se ocupó) y cron de reconciliación.
- **Compuertas obligatorias:** Tests de firma HMAC inválida/expirada, replay de webhooks, monto insuficiente, fallo HTTP de MP con compensación y pago tardío + auditoría independiente completa.

---

## Fase 7 — Hardening, Pruebas E2E y Lanzamiento Piloto en Bahía Blanca

**Cierre local autorizado el 23/12/2026.** [Correcciones y verificación pendiente](STATUS.md#correcciones-de-fase-7). [Entrega local](STATUS.md#fase-7--preparación-local-del-piloto) y [condiciones del piloto](PILOT.md). Lanzamiento, fondos y datos reales sin habilitar.

- **Objetivo:** Validar calidad integral de producción y preparar despliegue controlado.
- **Entregables:**
  - Suite Playwright E2E completa en viewport móvil (`390×844`) y desktop.
  - Auditoría integral de accesibilidad/UX (`web-design-guidelines`) y seguridad (`insecure-defaults` sobre todo el repo).
  - Verificar dictamen previo, política de privacidad y retención, restauración, alertas y métricas del piloto. Confirmar que las prestaciones publicadas coincidan con las habilitadas.
  - Desplegar solo con autorización y alojamiento apto para el uso previsto. Hobby queda limitado a validación no comercial. Verificar previamente programador, presupuesto y backups.

---

## Interfaz pública, calendario y piloto privado

**Piloto privado desplegado el 26/12/2026 (`ae289fd`) en `https://turnosbahia-rho.vercel.app` (protegido por HTTP Basic Auth, sin monetización ni cobros reales).** Incluye directorio con sugerencia de barrio, calendario mensual, planes comerciales (`0022`), logo oficial, páginas legales base (`/privacidad`, `/terminos`), descarga `.ics`, QR del local y barra de cupo. **En curso (`BLOCKED_EXTERNAL`):** configuración de dominio/Resend, SMTP de Supabase Auth, ejecución pendiente del programador aprobado (`pg_cron` + `pg_net`), MFA principal y respaldo ya verificados, validación funcional privada (Etapa 5) y auditoría de Gemini sobre las correcciones y las suscripciones locales (ADR-025). La venta pública requiere resolver los pendientes de PILOT.md.

## Post-MVP (Iteraciones futuras)
1. **UI multi-profesional completa en Plan Ilimitado:** Alta y gestión de múltiples profesionales/sillas y cuentas `staff` desde el panel *(modelo de BD ya listo desde Fase 2)*.
2. **Cobro recurrente automático de suscripciones:** Integración de Mercado Pago Preapproval para automatizar upgrades `Free → Pro → Ilimitado`.
3. **API de integración del turnero** del plan Ilimitado para sitios web externos de establecimientos.
4. **Estadísticas avanzadas y reportes** para dueños de establecimientos y panel Admin.
5. **WhatsApp Cloud API oficial (Meta) para Ilimitado:** Evaluación condicional si la rentabilidad de los planes pagos justifica el costo por mensaje (`USD 0.026`/Utility en Argentina).
6. **Expansión geográfica:** Alta de nuevas ciudades/provincias aprovechando el modelo geográfico normalizado.
