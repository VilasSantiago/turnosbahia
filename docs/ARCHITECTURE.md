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
| **Base de datos y ORM** | PostgreSQL (Supabase) + Drizzle ORM (postgres.js) | Transacciones, rangos y locks. Roles y contexto por transacción según [DATABASE.md](DATABASE.md) §6. |
| **Auth y Storage** | Supabase Auth (`@supabase/ssr`) + Supabase Storage | Cuentas de Profesionales/Admin/Clientes, MFA Admin y almacenamiento de imágenes. **Prohibido** exponer mutaciones de negocio vía PostgREST directo desde el navegador. |
| **Pagos de señas (MVP 1B)** | Mercado Pago (OAuth 2.0 + Checkout Pro) | Cobro 100% directo a la cuenta MP del profesional (cero intermediación de fondos). |
| **Notificaciones** | **Resend** (Email transaccional) | Alta entregabilidad hacia Gmail; 3.000 emails/mes gratis. **WhatsApp API paga diferida.** |
| **Testing** | Vitest + Playwright | Unit + integración contra PostgreSQL real (concurrencia/RLS) + E2E móvil y desktop. |
| **Hosting inicial** | Vercel Hobby solo para validación no comercial | Build standalone. Antes de uso comercial elegir alojamiento compatible y validar tareas programadas. |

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
│   │   ├── mi-turno/                # Portal DNI + OTP, historial y reprogramación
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
| **`portal`** | Acceso por DNI y OTP, sesión de cliente y gestión de turnos vinculados. | Identidad por par verificado y reserva, sin mezcla con permisos comerciales. |
| **`identity`** | Sesión Supabase Auth y reglas RBAC centralizadas. | No contiene reglas de agenda ni pagos. |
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

En la Fase 3, `src/modules/catalog/preview.ts` transforma la configuración privada de una agenda en una consulta al motor `src/modules/availability/engine.ts`. Solo admite servicios activos asignados y adicionales activos globales o del servicio elegido, sin repeticiones. Los importes se calculan en centavos. La seña porcentual se redondea una vez sobre el total efectivo con adicionales. Su configuración requiere confirmación explícita y no activa pagos ni reemplaza la aceptación legal futura.

El motor recibe instantes UTC en milisegundos. El día de la semana usa domingo = 0. En cambios de hora se omiten los minutos inexistentes y se distinguen las horas repetidas por su desplazamiento UTC. Un bloqueo manual ambiguo se rechaza. La consulta privada y la pública descuentan bloqueos, reservas confirmadas y retenciones vigentes. La confirmación revalida el estado en PostgreSQL tras adquirir los bloqueos.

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
   - Para el canal online calcular `earliest = now_utc + min_booking_notice_minutes`. Para carga manual autorizada usar `earliest = now_utc`.
   - Dentro de cada `[free_start, free_end)`, iterar candidatos alineados a `slot_interval_minutes` desde el inicio de la franja laboral original, con `t >= max(free_start, earliest)` y `t + total_occupied <= free_end`.
   - Retornar lista de slots con `starts_at_utc`, `ends_at_utc`, hora local formateada, duración total y desglose de precio/seña.

---

## 5. Flujos transaccionales de reservas, cancelaciones y reprogramaciones

### 5.1 Creación de reserva (online o manual)

En Fase 4, `/` y `/[slug]` consultan la proyección pública en el servidor. `GET /api/bookings` admite solo la selección de agenda, servicio, fecha y extras. `POST /api/bookings` confirma con datos en JSON. La confirmación exige un origen válido, limita intentos y devuelve 201 al crear, 200 al repetir la misma solicitud o 409 si hay conflicto. Una reserva web no vincula identidades. La opción manual exige sesión y autorización sobre esa agenda. Ver [ADR-020](DECISIONS.md).

Hasta MVP 1B solo se crea `confirmed` sin seña. Las reglas de créditos, cobro y conciliación que siguen son el diseño para las fases posteriores.

1. Validar entrada con Zod y permisos/tenant en servidor.
2. Ejecutar transacción SQL breve (objetivo a medir < 50 ms, `SET LOCAL statement_timeout = '5s'`), sin llamadas HTTP:
   - Aplicar [protocolo SQL §4.2](DATABASE.md), expirar holds vencidos en el rango y revalidar moderación, plan, cupo, bloqueo del cliente, asignación, precio, adicionales, franjas, excepciones y ocupación. Evaluar el tiempo después de adquirir locks. Rechazar inicios pasados. La antelación mínima rige solo para `online`, tanto al listar horarios como al reservar. La carga `manual_walkin` requiere autorización sobre la agenda. Aplicar el criterio de cupo aprobado en Producto antes de habilitar reservas limitadas.
   - Para señas exigir identidad vinculada, plan habilitado y aceptación vigente. Si se presenta crédito, buscar y bloquear exactamente una fila por code_hash, identidad de sesión, DNI y establecimiento, activa y vigente. Si falla, rechazar sin generar cobro alternativo automático.
   - Insertar una reserva con snapshots inmutables y rango que incluya el margen. Un conflicto de exclusión revierte la operación y devuelve 409. Si hay crédito, actualizar esa misma fila condicionalmente a redeemed con el ID recién creado y fecha de canje, revalidando vigencia y titularidad. Exigir exactamente una fila actualizada o revertir todo. Registrar covered_by_credit y encolar avisos en la misma transacción.
   - Si no requiere seña o quedó cubierta 100% por crédito, usar estado `confirmed` en la inserción anterior y encolar confirmación + recordatorio en `notification_outbox`.
   - Para Checkout registrar reserva pending_payment por 15 minutos e intento con referencia única antes de salir de la transacción. Vincular la identidad al flujo de reserva antes del hold mediante un desafío de alta ligado a la solicitud, sin crear reservas ficticias.
3. Crear la preferencia fuera de la TX. Ante rechazo definitivo liberar únicamente el hold aún pendiente del mismo intento. Ante timeout ambiguo registrar resultado incierto, conciliar antes de repetir y respetar la expiración del horario. No sobrescribir una confirmación concurrente.

### Acceso al portal de clientes (5A)

`/mi-turno` renderiza el historial en el servidor. `POST /api/portal` admite solicitar acceso o cambio de correo, verificar, gestionar y cerrar sesión. El módulo `portal` usa la identidad verificada independientemente de la sesión Supabase. Tras comprobar el token, la transacción cambia al rol `turnosbahia_portal`. Las funciones de lectura y gestión vuelven a comprobar que el token corresponde a la identidad local. Al encolar avisos se recupera el rol de aplicación dentro de la misma transacción.

En una reprogramación la interfaz calcula los horarios con la duración y el margen originales. Descuenta el intervalo actual y evita mostrar el mismo inicio. La operación final toma los locks de establecimiento, cupo y agenda y bloquea la reserva. Revalida permisos, sesión, versión, ventana, plan, agenda, servicio, cliente y bloqueos. La exclusión GiST decide los solapes. La operación conserva el consumo original y reemplaza los avisos pendientes en la misma transacción. Si falla, se mantiene el turno previo.

### Créditos en la simulación de 5B

El formulario de reserva muestra la seña solo si el servicio de prueba está habilitado. Usa `POST /api/portal` con sesión verificada, consentimiento versionado y monto cotizado en centavos. La base compara la cotización con el servicio, el precio del profesional y los adicionales bajo los locks de agenda. El canal común `reserve_slot` rechaza el intento de omitir la seña en esa oferta online. El canal de portal exige DNI y buzón de la sesión y una solicitud idempotente. Solo un pedido explícito sin código simula el pago. Un código inválido aborta. La cancelación se confirma junto al sobre cifrado y los avisos. Se descartan envíos de prueba al proveedor. Ver [ADR-023](DECISIONS.md).

### 5.2 Cancelaciones y emisión de códigos de crédito de seña
- **Ventana de cancelación:** `cutoff = booking.starts_at - booking.snapshot_cancellation_window_hours`.
- **Cliente cancela dentro de ventana con seña pagada (`now() <= cutoff`):**
  - En una sola transacción ACID: marcar `cancelled_by_client`, generar exactamente 1 `deposit_credit` (`origin_booking_id UNIQUE`) con vigencia **`created_at + interval '30 days'`**, cobertura del **100% de la próxima seña** en el mismo establecimiento (aunque el profesional aumente precios) y encolar email con el código + recordatorio de los 30 días de vigencia.
- **Cliente cancela fuera de ventana con seña pagada (`now() > cutoff`):** Advertencia explícita previa en UI; cancela sin emitir crédito.
- **Cancelación profesional.** Solo se permite antes del inicio. Libera el cupo del mes original y encola el aviso en la misma transacción. Desde el inicio se rechaza sin cambiar el consumo ni generar avisos. Con seña pagada se prevé emitir crédito por 30 días sin depender de la ventana del cliente.
- **Acuerdo explícito:** Aceptación obligatoria de la política de no reembolso, vigencia de 30 días y cobertura total ante aumentos tanto para el establecimiento (al habilitar señas) como para el cliente (al reservar con seña).

### 5.3 Reprogramación
- Permitida dentro de la ventana de cancelación y hasta `max_reschedules_per_booking` (default 1).
- Revalidar agenda y ventana bajo el protocolo común, excluir la propia reserva en la comprobación y conservar snapshots y condición de pago original (none, paid o covered_by_credit). Incrementar contador y versión, cancelar recordatorios anteriores y crear los nuevos en la misma transacción.

### 5.4 Transiciones permitidas

| Origen | Destino | Autorización y efectos |
|---|---|---|
| Nueva solicitud | confirmed / pending_payment | Alta online o manual autorizada según §5.1. Aplicar idempotencia por solicitud y ámbito. |
| pending_payment | confirmed / expired | Pago validado o vencimiento y liberación. La lectura de disponibilidad ignora holds vencidos y la escritura los expira antes de insertar. |
| confirmed | confirmed | Reprogramación autorizada según §5.3. |
| confirmed | cancelled_by_client / cancelled_by_professional | Titular verificado o profesional autorizado. El profesional solo puede cancelar antes del inicio. Aplicar §5.2, cancelar recordatorios y resolver crédito según Producto. |
| confirmed | completed / no_show | Profesional autorizado una vez transcurrido el turno. |
| expired | confirmed | Solo conciliación tardía aprobada bajo §6. |

Rechazar las demás transiciones. Comparar estado y versión al escribir. Una repetición idéntica devuelve el resultado anterior. Nunca reactivar una cancelación. Para reservas sin seña, cancelar sin efecto financiero. La revisión jurídica sigue pendiente antes de la activación real según [Producto](PRODUCT.md).

---

## 6. Arquitectura de pagos y webhooks idempotentes (Mercado Pago — MVP 1B)

**Alcance local de `0020`.** Se implementa el circuito de prueba descrito en [ADR-024](DECISIONS.md#adr-024--mercado-pago-en-entorno-sintético). El servidor queda deshabilitado para pagos en producción. La interfaz de prueba muestra el estado al titular en Mis turnos y un resumen de conflictos y casos a revisar al dueño. Los avisos a clientes se verifican en la cola local. La activación pública requiere validar el circuito completo con el proveedor.

- **Flujo de fondos:** 100% directo profesional ↔ cliente (Turnos Bahía no intermedia dinero ni cobra comisiones). Elegible para Pro e Ilimitado (`plans.deposits_enabled = true`).
- **OAuth:** Validar dueño, plan, local y sesión al inicio y al retorno. Usar state firmado con nonce de un uso y expiración. Cifrar tokens con AES-256-GCM versionado. Reclamar renovación en TX breve, llamar a MP fuera de TX y persistir solo si sigue vigente la misma versión de cuenta. Ante desvinculación bloquear nuevos cobros y conservar trazabilidad de pendientes. Las reversiones se cotejan también después de reconectar al mismo receptor. Solo se permite acreditar si el intento y la conexión vigente tienen la misma generación.
- **Checkout Pro:** Usar token del establecimiento, external_reference única por intento asociada al public_id de reserva, vencimiento del hold y exclusión de ticket. Conservar ID de preferencia y receptor esperado aun si el local cambia de cuenta.
- **Recepción:** Validar x-signature HMAC-SHA256 en tiempo constante según el formato oficial y tolerancia de 5 minutos. Persistir evento y referencia de recurso antes de acusar recibo. La ruta del local no demuestra titularidad. Un duplicado procesado no repite efectos y uno pendiente o fallido sigue recuperable.
- **Procesamiento:** Reclamar eventos con asignación temporal. Consultar el pago en MP fuera de TX. Verificar entorno, collector_id, cuenta, referencia, reserva, estado approved, ARS e importe exacto del snapshot. Una discrepancia exige incidencia sin confirmación. Persistir resultado, transición, notificaciones y cierre del evento de forma atómica. Recuperar asignaciones vencidas. Conciliar por referencia cada 10 minutos durante la primera hora. Espaciar los intentos vencidos según ADR-024. El rechazo definitivo de la preferencia resuelve la conciliación de inmediato. Registrar origen de conciliación y verificar por API aunque falte webhook.
- **Pago tardío:** Bajo los mismos locks verificar que la reserva expiró por tiempo, sigue siendo futura y admisible, sin cancelación ni pago aplicado. Validar nuevamente horario, bloqueos, asignación, plan, cupo y moderación. Confirmar solo si todo sigue válido. Si el horario fue ocupado, mantener la reserva expirada, registrar late_conflict, emitir un único crédito por 30 días y avisar a ambos. Ante 23P01 recuperar un SAVEPOINT o revertir y reevaluar en TX nueva antes de emitir. En otros conflictos abrir incidencia sin confirmar automáticamente.

| Entidad | Evolución y recuperación |
|---|---|
| Evento | received → processing → processed o ignored. Fallo recuperable → failed → processing con espera y límite, luego revisión. |
| Intento | created → pending, uncertain, rejected o expired. Conciliar hasta approved o late_conflict si corresponde. Un rechazo de un pago individual no cierra otros pagos posibles. |
| Pago | Registrar por ID externo único. pending → approved o rejected. Registrar refunded, devoluciones parciales y charged_back incluso posteriores. Releer estado actual ante eventos desordenados. |
| Aplicación | Una sola acreditación efectiva por reserva. Un segundo pago distinto, reversión o contracargo abre incidencia, inmoviliza créditos afectados aún activos y evita nuevos efectos automáticos. |
| Crédito | active → redeemed, expired o voided. Un crédito en revisión no es canjeable. Resolver reemisión según decisión comercial previa. |
| Incidencia | open → in_review → resolved, con actor, evidencia y resultado auditado. Sin devolución automática ni intermediación de fondos. |

---

## 7. Notificaciones transaccionales (Outbox en PostgreSQL + Resend)

- Toda notificación (alta de establecimiento al Admin, confirmación, cancelación, reprogramación, código de crédito, OTP por DNI y recordatorios `X` horas antes) se escribe en `notification_outbox` con `idempotency_key UNIQUE` y `scheduled_for`.
- **Ventaja operativa:** Cero infraestructura de colas externa (sin Redis/BullMQ en MVP) y consistencia transaccional garantizada.
- **Ejecución:** Un programador independiente del cron de Vercel Hobby (que solo admite 1 ejecución diaria y rechaza despliegues con frecuencia menor) invoca `POST /api/internal/cron/notifications` (cada 1 min) y `POST /api/internal/cron/plan-reductions` (diario) con `Authorization: Bearer CRON_SECRET`. **Alternativa autorizada el 26/12/2026, instalación y validación pendientes.** **Supabase Cron (`pg_cron` + `pg_net` + Supabase Vault)**, disponible en Free y Pro a costo \$0, con el Bearer temporal en la cola de pg_net, validación del origen y ACL por ejecución y trazabilidad en `cron.job_run_details` y `net._http_response`. Priorizar OTP y despachar tras commit sin esperar al siguiente ciclo cuando sea posible.
- **Recuperación:** Reclamar lotes pendientes vencidos o abandonados con FOR UPDATE SKIP LOCKED, asignar token y plazo y confirmar TX. Antes del envío comprobar vigencia, versión y cancelación. Enviar fuera de TX con clave estable de Resend. Actualizar solo si coincide el token. Reintentar con espera exponencial hasta 5 veces dentro de la vigencia y de la ventana de idempotencia del proveedor (24 h). Si el resultado sigue incierto, revisar antes de reenviar. Exponer dead_letter saneado y alertar por antigüedad y cuota.
- **WhatsApp:** Sin API paga en esta etapa; enlace gratuito `wa.me` opcional en el perfil público del profesional.

---

## 8. Estrategia de testing y despliegue

### Testing (TDD + auditoría independiente)
- **Vitest (Unit):** Motor de disponibilidad (horarios cortados, excepciones, buffers, add-ons, zonas horarias IANA), cálculo de señas/ventanas y criptografía.
- **Vitest (Integración contra PostgreSQL real):** Concurrencia real con `Promise.all` (slots, cupo mensual Free y doble canje de crédito), aislamiento multi-tenant / RLS anti-IDOR, idempotencia de webhooks y pagos tardíos.
- **Playwright (E2E móvil 390×844 + desktop):** Recorrido completo de alta, moderación, configuración de agenda, reserva, portal DNI + OTP, cancelación con código de 30 días y canje en nueva reserva.

### Despliegue, entornos y portabilidad
- **Entornos:** `local` (Docker Postgres / Supabase CLI) → `staging/preview` (Vercel Preview + BD staging + MP sandbox) → `production` (`main` protegida, despliegue solo tras CI verde y autorización humana).
- **CI (GitHub Actions):** `tsc --noEmit` → `eslint` → `vitest` (unit + integration) → `playwright` smoke → auditoría independiente en verticales de alto riesgo.
- **Portabilidad y gatillo de migración comercial:**
  - Next.js configurado con `output: 'standalone'` (compatible con Docker) y Drizzle sobre PostgreSQL estándar.
  - Hobby solo para uso personal o no comercial. Antes de uso comercial, incluso sin suscripciones cobradas, elegir hosting compatible. Antes de datos reales validar backups, restauración, monitoreo y tratamiento de PII. El build portable no migra Supabase Auth, Storage ni la planificación de tareas.

---

## 9. Proyección de costos operativos (tarifas oficiales vigentes, USD/mes)

**Supuestos explícitos de volumen por establecimiento activo promedio:** `150` turnos/mes (mezcla de Free, Pro e Ilimitado), `2,5` correos transaccionales por turno (confirmación + recordatorio + promedio de OTP/cancelaciones/altas) = **`375` emails/local/mes**, `~3 KB` de datos/índices por turno, `~15.000` solicitudes HTTP/local/mes y `~50 MB` de transferencia/local/mes. **Vercel Hobby** queda restringido por sus términos a validación no comercial; al iniciar operación comercial corresponde **Vercel Pro** (o hosting portable `standalone` equivalente).

| Escala | Turnos/mes est. | Correos/mes est. | Vercel | Supabase | Resend | Dominio + Cron + Monitor | **Total sin WhatsApp** | WhatsApp opcional *(Ilimitado, ~25 % locales, 2 Utility/turno × USD 0,0260)* |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **10 locales** *(piloto comercial inicial)* | 1.500 | 3.750 *(~125/día)* | Pro: USD 20 *(Hobby \$0 solo no comercial)* | Pro: USD 25 *(Micro, backups diarios, sin pausa)* | Pro: USD 20 *(supera tope Free de 100/día y 3.000/mes)* | ~USD 2 *(dominio; `pg_cron`+monitor \$0)* | **~USD 67/mes** *(piloto no comercial con <=3 locales y <100 mails/día: ~USD 1/mes)* | +USD 20/mes *(750 msgs)* |
| **50 locales** | 7.500 | 18.750 | Pro: USD 20 | Pro: USD 25 *(Micro, <500 MB DB)* | Pro: USD 20 *(50k incluidos)* | ~USD 2 | **~USD 67/mes** | +USD 98/mes *(3.750 msgs)* |
| **100 locales** | 15.000 | 37.500 | Pro: USD 20 | Pro: USD 25 *(Micro; monitorear CPU pico)* | Pro: USD 20 *(50k incluidos)* | ~USD 2–10 *(monitor pago opcional)* | **~USD 67–75/mes** | +USD 195/mes *(7.500 msgs)* |
| **500 locales** | 75.000 | 187.500 | Pro: USD 20–40 *(posible sobreconsumo CPU/egress)* | Pro + Compute Medium (~USD 25 + USD 50 = USD 75) + Storage/egress (~USD 10) | Scale/Pro 200k (~USD 90–145 o migración a SES ~USD 19) | ~USD 15 *(monitor/alertas + backup externo)* | **~USD 210–285/mes** | +USD 975/mes *(37.500 msgs; exige tope por local o tarifa adicional)* |

**Gatillos exactos de salida de planes gratuitos:**
1. **Vercel Hobby → Vercel Pro (USD 20) o VPS `standalone`:** obligatorio **antes de cualquier uso comercial o marketing de negocio** (regla contractual de Vercel Hobby).
2. **Supabase Free → Supabase Pro (USD 25):** obligatorio **antes de clientes reales** (evita auto-pausa a los 7 días de inactividad, habilita backups diarios de 7 días y sube a 8 GB DB / 250 GB egress).
3. **Resend Free → Resend Pro (USD 20):** al superar **100 correos/día** o **3.000/mes** (~5–8 locales activos con confirmaciones, recordatorios y OTP).
4. **WhatsApp Cloud API (post-MVP):** a `USD 0,0260` por mensaje Utility en Argentina, 2 mensajes en 300 turnos cuestan `USD 15,60`/local/mes; en Plan Ilimitado (`USD 35/mes`) solo es rentable con un tope mensual incluido por establecimiento o como adicional medido.

Referencias oficiales — [Vercel Pricing](https://vercel.com/pricing), [Vercel Terms](https://vercel.com/legal/terms), [Vercel Cron](https://vercel.com/docs/cron-jobs/usage-and-pricing), [Supabase Pricing](https://supabase.com/pricing), [Resend Pricing](https://resend.com/pricing), [Resend Idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys) y [Meta WhatsApp Cloud API Pricing](https://developers.facebook.com/docs/whatsapp/pricing).
