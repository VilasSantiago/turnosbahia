# Registro de Decisiones de Arquitectura y Producto (ADRs) — Turnos Bahía

Registro cronológico de las decisiones técnicas y comerciales aprobadas por el desarrollador humano.

---

## ADR-001 — Arquitectura Monolito Modular *Server-First* en Next.js + TypeScript
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Turnos Bahía requiere SEO/SSR para el directorio público local, paneles autenticados, webhooks y lógica transaccional compleja, con equipo lean y bajos costos operativos.
- **Decisión:** Adoptar **Next.js (App Router) + TypeScript (`strict`) + Tailwind CSS + shadcn/ui** como monolito modular con módulos de dominio desacoplados en `src/modules/`, evitando microservicios en el MVP.
- **Alternativas descartadas:** Arquitectura de microservicios (sobreingeniería y costo operativo) y SPA + backend separado en NestJS (duplica despliegues y complejidad de auth/CORS).
- **Consecuencias:** Un único despliegue, tipado compartido end-to-end y posibilidad futura de extraer workers si el volumen lo justificara.

---

## ADR-002 — PostgreSQL (vía Supabase) + Drizzle ORM en lugar de PostgREST directo
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El dominio exige transacciones ACID multi-sentencia (reservas, cupos mensuales, canje de créditos), rangos temporales (`tstzrange`) y locks explícitos.
- **Decisión:** Utilizar **PostgreSQL en Supabase** (junto con **Supabase Auth** y **Supabase Storage**) accedido exclusivamente desde el servidor mediante **Drizzle ORM** (`postgres.js` sobre Transaction Pooler con `prepare: false`), manteniendo RLS como segunda capa de defensa en profundidad.
- **Alternativas descartadas:** Mutaciones desde el navegador vía `@supabase/supabase-js` (sin transacciones multi-sentencia en TS y lógica dispersa); MySQL/NoSQL (carecen de `EXCLUDE USING gist` sobre `tstzrange`); Neon + Better Auth (mayor esfuerzo inicial de setup).
- **Consecuencias:** El SQL es portable con extensiones equivalentes. La migración de Auth, Storage y contexto RLS requiere adaptación y pruebas.

---

## ADR-003 — Modelo Multi-Profesional (Establecimiento → Profesionales 1:N) desde Día 1
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El producto atiende tanto profesionales independientes como locales (peluquerías/barberías) que a futuro operarán múltiples agendas simultáneas bajo un mismo establecimiento (Plan Ilimitado).
- **Decisión:** Modelar desde el esquema inicial `establishments` 1:N `professionals`, operando con 1 profesional automático en planes Free/Pro y habilitando N profesionales (5 incluidos, adicional >5) en Plan Ilimitado.
- **Consecuencias:** Evita una migración traumática del motor de reservas, horarios y RLS cuando se active la UI multi-staff.

---

## ADR-004 — Prevención de *Double-Booking* y Cupos mediante `EXCLUDE USING gist` + `pg_advisory_xact_lock`
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El riesgo operativo más crítico es el solapamiento de turnos o el exceso de cupo mensual por condiciones de carrera en un entorno serverless concurrente.
- **Decisión:** Combinar constraint `EXCLUDE USING gist (professional_id WITH =, time_range WITH &&) WHERE (status IN ('pending_payment', 'confirmed'))`, locks transaccionales `pg_advisory_xact_lock` en orden determinista y transacciones ultracortas sin llamadas HTTP externas.
- **Consecuencias:** Exclusión de reservas activas por profesional. Los bloqueos de agenda y cambios de horario dependen del protocolo común, con reintentos acotados.

---

## ADR-005 — Señas 100% Directas (Mercado Pago OAuth 2.0 + Checkout Pro) sin Intermediación
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Intermediar fondos de señas en Argentina conlleva retenciones impositivas (SIRCREB/IIBB), complejidad de facturación y riesgo de contracargos.
- **Decisión:** Acreditar las señas **100% directamente en la cuenta de Mercado Pago del establecimiento** (vinculada por OAuth 2.0, tokens cifrados AES-256-GCM), excluyendo medios de pago offline (`ticket`) y sin cobrar comisión sobre señas. Monetización exclusiva vía suscripciones de planes.
- **Consecuencias:** Verificar obligaciones fiscales sin presumir exenciones. Aplicar conciliación, verificación de receptor e idempotencia según Arquitectura §6.

---

## ADR-006 — Política de Cancelación con Seña: Código de Crédito (30 Días, Cobertura 100%)
- **Fecha:** 2026-12-15 | **Estado:** P3 ratificada en ADR-022. Revisión jurídica diferida según ADR-023.
- **Contexto:** Evitar reembolsos bancarios/movimientos impositivos en cancelaciones en término, ofreciendo a la vez una regla justa y predecible para clientes en un contexto inflacionario.
- **Decisión:** Al cancelar dentro de la ventana del profesional (o si cancela el profesional), **no hay reembolso monetario**; se emite un código de crédito utilizable solo en el **mismo establecimiento**, válido durante **30 días corridos**, que **cubre el 100% del valor total de la próxima seña aunque el profesional haya aumentado el monto**.
- **Requisitos obligatorios:** Aceptación explícita de este acuerdo tanto del profesional (al habilitar señas) como del cliente (al reservar con seña y en la emisión del código).

---

## ADR-007 — Acceso del Cliente por DNI Protegido con Verificación OTP Anti-Enumeración
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El cliente consulta su historial y códigos de crédito con su DNI, pero en Argentina el DNI es público/enumerable y exponer códigos sin validación permitiría robo de señas y fuga de PII (Ley 25.326).
- **Decisión:** Vincular cada reserva al par DNI y correo verificado. Solicitar ambos datos en /mi-turno y aplicar [Seguridad §3](SECURITY.md). El OTP demuestra control del buzón. No permite consolidar por DNI historiales de correos distintos.

---

## ADR-008 — Notificaciones Exclusivamente por Email (Resend + Outbox en PostgreSQL), Sin WhatsApp API Paga
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** La WhatsApp Cloud API de Meta cobra por mensaje Utility en Argentina (`USD 0.026`/msg), lo que erosionaría el margen en etapas tempranas y en el plan Free.
- **Decisión:** Usar **Resend** (tier gratuito de 3.000 emails/mes, alta entregabilidad hacia Gmail) respaldado por una tabla `notification_outbox` en PostgreSQL para avisos al Admin, confirmaciones, OTP, códigos de crédito y recordatorios. Diferir WhatsApp Business API; ofrecer solo enlace gratuito `wa.me` en el perfil comercial.
- **Gatillo de revisión:** Evaluar WhatsApp Cloud API solo en post-MVP, acotado a planes pagos, cuando el volumen de suscripciones lo autofinancie.

---

## ADR-009 — Hosting Inicial en Vercel (Plan Hobby) con Portabilidad Obligatoria
- **Fecha:** 2026-12-15 | **Estado:** Aprobada *(con gatillo obligatorio de migración)*
- **Contexto:** Minimizar costos fijos iniciales durante desarrollo y validación temprana en Bahía Blanca.
- **Decisión:** Limitar Hobby a validación no comercial. Mantener build standalone y separar la ejecución periódica del cron de Hobby. Validar alojamiento, programador y presupuesto antes de uso comercial según [Arquitectura §§7–9](ARCHITECTURE.md).

---

## ADR-010 — Estrategia de Testing (Vitest + Playwright) y Gobernanza Multi-Agente
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Las áreas de concurrencia, horarios cortados, aislamiento multi-tenant, DNI/créditos y webhooks no toleran regresiones silenciosas.
- **Decisión:** Adoptar **Vitest** (unit + integración contra PostgreSQL real) + **Playwright** (E2E móvil/desktop), disciplina TDD (`test-driven-development`) y auditoría independiente de **Codex (GPT)** (`differential-review`, `insecure-defaults`) al cierre de cada vertical de alto riesgo.
- **Actualización del 2026-12-17.** Se aprobó el intercambio de responsabilidades. A partir de la próxima implementación, el auditor es el agente independiente designado en [STATUS.md](STATUS.md) según el protocolo V2. Se mantienen todos los controles anteriores.

---

## ADR-011 — División del MVP en MVP 1A (Reservas/Directorio/DNI) y MVP 1B (Mercado Pago)
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El desarrollador delegó el timing técnico de la pasarela de pagos al criterio de arquitectura.
- **Decisión:** MVP 1A termina con portal y reservas sin señas (5A). MVP 1B incluye créditos (5B) y Mercado Pago (6).

---

## ADR-012 — Skills Locales Auditadas Compartidas en `.agents/skills/`
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Tanto Antigravity (Gemini) como Codex (GPT) operan sobre el mismo repositorio y descubren nativamente `.agents/skills/*/SKILL.md` y `AGENTS.md`.
- **Decisión:** Instalar 6 skills auditadas exclusivamente en el repositorio desde commits SHA fijados (excluyendo ejecutables no auditados de `insecure-defaults`), eliminar el `.skills.json` obsoleto y diferir skills de framework (Next.js/Playwright) y Mercado Pago hasta sus respectivas fases.

---

## ADR-013 — Correcciones de la auditoría independiente
- **Fecha:** 2026-12-15 | **Estado:** Corrección documental autorizada. No habilita implementación.
- **Motivo:** Evitar asociaciones de identidad inferidas, cruces entre locales, carreras en cambios de agenda y efectos financieros duplicados.
- **Decisión:** Mantener stack y monolito. Aplicar roles transaccionales, restricciones compuestas y autorización por agenda. Conservar visualización completa de créditos con cifrado recuperable y HMAC de búsqueda. Separar recepción de eventos, aplicación de pagos y recuperación de tareas. Los detalles normativos están en [Base de datos](DATABASE.md), [Seguridad](SECURITY.md) y [Arquitectura](ARCHITECTURE.md).
- **Consecuencias:** En pruebas de integración se necesitan roles reales y varias conexiones. La copia cifrada exige rotación y purga. Los puntos P1–P3 y los plazos de retención siguen pendientes. Ver [estado](STATUS.md).

---

## ADR-014 — Resolución en PostgreSQL 17 local/CI: Clave foránea `profiles.id → auth.users(id)` bajo rol migrador separado (Opción A)
- **Fecha:** 2026-12-16 *(validado en Supabase Cloud el 2026-12-26)* | **Estado:** Aprobada y verificada en PostgreSQL 17 local/CI y en Supabase Cloud (`vwxurlhgmhvnieyqswnd`, 23 migraciones `0000`–`0022`, roles separados y `DATABASE_CA_BASE64` con TLS `verify-full`).
- **Contexto:** En `supabase/postgres:17.12.0.006`, `auth.users` pertenece a `supabase_auth_admin` y el rol administrativo `postgres` posee `REFERENCES` sobre `auth.users` **sin** `WITH GRANT OPTION` (`postgres=ar*wdDxtm/supabase_auth_admin`), además de `ADMIN OPTION` sobre `turnosbahia_migrator` sin `INHERIT` ni `SET`. Por ello, `turnosbahia_migrator` no puede declarar directamente `REFERENCES auth.users(id)` en `public.profiles`.
- **Decisión (Opción A validada en local y Supabase Cloud):**
  1. La migración Drizzle `0001_profiles_and_rate_limits.sql` (ejecutada por `turnosbahia_migrator`) crea `public.profiles` con `id uuid PRIMARY KEY`, RLS (`FORCE ROW LEVEL SECURITY`), privilegios mínimos por columna y trigger anti-autoescalamiento, quedando `turnosbahia_migrator` como propietario definitivo.
  2. El script idempotente `supabase/bootstrap/01-profiles-auth-fk.sql` (ejecutado únicamente como `postgres` en bootstrap/deploy de BD, nunca en el runtime web) abre una única transacción `BEGIN ... COMMIT` que otorga temporalmente `GRANT turnosbahia_migrator TO postgres WITH INHERIT TRUE, SET FALSE`, crea `profiles_id_auth_users_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE RESTRICT` y revoca la membresía temporal mediante `REVOKE turnosbahia_migrator FROM postgres GRANTED BY postgres` antes del `COMMIT`. Ante cualquier error, el `ROLLBACK` atómico restaura los permisos automáticamente.
  3. Todas las demás tablas futuras de negocio referenciarán `public.profiles(id)` (propiedad de `turnosbahia_migrator`), acotando el enlace con `auth.users` exclusivamente a `public.profiles`.
- **Alternativas descartadas:** Opción B (sin FK física a `auth.users`, no autorizada) y otorgar `postgres`/`BYPASSRLS` al rol migrador (viola `H-02`).
- **Nota operativa Cloud (2026-12-26):** Verificada en `turnosbahia-prod` (`vwxurlhgmhvnieyqswnd`) con el pooler transaccional (`turnosbahia_app.<ref>`) y CA explícita (`DATABASE_CA_BASE64`). Mantener verificación TLS estricta (`rejectUnauthorized: true`) y renovar el certificado CA antes de su vencimiento.

---

## ADR-015 — Autorizaciones de recuperación de contraseña de consumo único atómico e irreversible (`private.recovery_authorizations`)
- **Fecha:** 2026-12-16 | **Estado:** Aprobada e implementada (Fase 2.1 — `0002_recovery_authorizations.sql`)
- **Contexto:** La eliminación de una cookie en el navegador no impide replays ni carreras concurrentes al completar una recuperación de contraseña; a la vez, mantener transacciones SQL abiertas durante llamadas HTTP a Supabase Auth compromete el pool de conexiones y las garantías de `ADR-004`.
- **Decisión:** Persistir cada autorización emitida por `/api/auth/callback` en `private.recovery_authorizations` (`token_hash`, `user_id`, `session_id`, `expires_at`, `consumed_at`, `created_at`), ligada tanto al `user_id` (`getUser()`) como al `session_id` verificado del JWT (`getClaims()`), con vigencia de 10 minutos, índice único parcial `WHERE consumed_at IS NULL` por `user_id` (`pg_advisory_xact_lock` al emitir) y purga acotada de vencidos. El consumo (`private.consume_recovery_authorization`) es **atómico e irreversible ANTES de invocar `supabase.auth.updateUser()`**, finalizando la transacción SQL antes de cualquier llamada HTTP externa y sin mecanismos de lease ni reactivación. Ante timeout o error incierto tras el consumo, se informa de forma segura que el enlace quedó invalidado sin afirmar cambio ni intactitud.
- **Alternativas descartadas:** Validación stateless solo por cookie (vulnerable a replay); estado `in_progress` con lease de 30s y liberación automática (complejidad innecesaria y riesgo de re-ejecución ante resultados HTTP inciertos); reutilizar `private.rate_limit_buckets` (mezcla contadores efímeros con autorizaciones de seguridad).

---

## ADR-016 — Rate Limiting Atómico en PostgreSQL y Frontera Explícita de Proxies (`TRUSTED_PROXY_MODE`)
- **Fecha:** 2026-12-16 | **Estado:** Aprobada e implementada (Fase 2.1 — `0001_profiles_and_rate_limits.sql`)
- **Contexto:** El rate limiting en memoria no funciona en despliegues serverless/multi-instancia, y confiar en el primer elemento de `X-Forwarded-For` permite evadir límites falsificando headers, mientras que agrupar clientes remotos en un identificador compartido `"direct"` habilita DoS trivial.
- **Decisión:** Respaldar el rate limiting con `private.rate_limit_buckets` y `private.consume_rate_limit` (claves HMAC-SHA256 sin PII en claro, `INSERT ... ON CONFLICT DO UPDATE` atómico con `clock_timestamp()` y purga acotada), exigir `TRUSTED_PROXY_MODE` (`vercel` o `reverse_proxy`) de forma fail-fast en todo despliegue público (`APP_URL` no loopback), normalizar estrictamente IPv4/IPv6 e ignorar headers no confiables en loopback local (`none`). En `POST /api/auth/logout`, el rate limiting y los fallos de PG/Supabase afectan únicamente la revocación remota y jamás impiden limpiar las cookies locales de sesión.
- **Alternativas descartadas:** Redis/Upstash adicional en MVP (costo y dependencia innecesaria mientras PostgreSQL atiende con latencia de pocos milisegundos); confiar incondicionalmente en `X-Forwarded-For[0]`.

---

## ADR-017 — Coordinación persistente de operaciones MFA en PostgreSQL (`private.mfa_operations`, enfoque A + B + C2)
- **Fecha:** 2026-12-17 | **Estado:** Aprobada e implementada en Etapa B (`0004_mfa_operations_coordination.sql` preparada; ejecución y validación en vivo diferidas a Etapa C tras auditoría de Codex)
- **Contexto:** La validación experimental contra `supabase/gotrue:v2.199.0` (última versión estable oficial) demostró dos ventanas TOCTOU no atómicas internas en el proveedor: (a) `POST /factors/{id}/verify` vs `DELETE /factors/{id}` (`AAL1`) concurrentes pueden devolver HTTP 200 ambos dejando el factor recién verificado eliminado (`5/6` rondas HTTP ajustadas), y (b) `4` llamadas simultáneas a `POST /factors` superan `max_enrolled_factors = 2` (`5/5` rondas: `3–4` factores creados). No es posible modificar `auth.*` ni asumir atomicidad del proveedor, ni mantener transacciones SQL abiertas durante llamadas HTTP (`ADR-004`).
- **Decisión (Enfoque A + B + C2):**
  1. **Tabla privada `private.mfa_operations` (`0004_mfa_operations_coordination.sql`):** propietaria `turnosbahia_migrator`, `REVOKE ALL` para `PUBLIC`, `anon`, `authenticated`, `turnosbahia_app` y `turnosbahia_portal`; cero secretos TOTP, cero QR y cero códigos persistidos. Preserva `ADR-014` (`REFERENCES public.profiles(id) ON DELETE RESTRICT`) y `ADR-015` (`private.recovery_authorizations` sin cambios).
  2. **Exclusión atómica y transacciones cortas (~2 ms):** `pg_advisory_xact_lock(hashtextextended(user_id::text, 2204))` + índice único parcial `mfa_operations_one_active_per_user_uidx` (incluye `blocked_inconsistent`, `MEDIUM-01`). Cero locks de sesión y cero llamadas HTTP dentro de transacciones SQL (100% compatible con Supavisor Transaction Mode y múltiples instancias).
  3. **Máquina de estados, invariantes SQL y resultados remotos inciertos (`HIGH-01`, `HIGH-02`, `MEDIUM-01`):** 6 funciones `SECURITY DEFINER` (`SET search_path = ''`) más el trigger `BEFORE UPDATE` `mfa_operations_immutable_fields` que impide modificar identidad/baseline o sustituir un `factor_id` ya vinculado (`22023`): 4 funciones otorgadas a `turnosbahia_app` (`get_active_mfa_operation`, `begin_mfa_enroll_operation`, `claim_mfa_operation_step`, `finalize_mfa_operation_step`, exigiendo `p_session_id` y matriz de transiciones estricta por `(status, last_phase)`) y 2 exclusivas de `turnosbahia_migrator` (`quarantine_mfa_operation` y `resolve_blocked_mfa_operation`). Toda mutación remota usa timeout cliente (`10 s`) y fencing token `attempt_token` rotado en cada transición; ante timeout o error 5xx/red pasa a `uncertain_remote` (exclusión persistente, sin reejecución automática y sin liberación por lectura sin cambios). Durante la reconciliación de `starting_enroll` (`factor_id IS NULL`), la aparición de un factor `unverified` nuevo **no demuestra su procedencia**, por lo que jamás se adopta ni habilita descarte autónomo (`UNCERTAIN_ENROLL_UNPROVEN_FACTOR`, escalando a `blocked_inconsistent` al 3.° intento). La resolución administrativa es estrictamente en dos pasos: `quarantine` (rechaza pasos in-flight activos, preserva exclusión en `blocked_inconsistent` y audita `cli.mfa_operation.quarantined`) → regularización en Supabase Auth → `resolve` (exclusivamente desde `blocked_inconsistent`, audita `cli.mfa_operation.resolved`).
  4. **Vinculación estricta a `session_id` y descarte verificado (`HIGH-02`, `HIGH-03`):** `session_id` se deriva exclusivamente de `getClaims()` en servidor (nunca del frontend); ninguna otra sesión puede continuar, verificar, descartar, finalizar ni reconciliar una operación abierta en otra sesión. El descarte explícito exige conjuntamente `discardPendingOperationId` y `discardPendingFactorId` y revalida post-claim / pre-unenroll usuario, sesión, tipo de operación, identificadores exactos, baseline de verificados y único factor pendiente esperado, conservando además el post-check obligatorio.
  5. **Modificaciones externas, recuperación UI y política de bloqueos (`HIGH-03`, `MEDIUM-02`, `MEDIUM-03`):** se comparan conjuntos exactos de IDs (`baseline_verified_ids`, `baseline_unverified_ids`, `factor_id`), rechazando factores huérfanos externos (`EXTERNAL_ORPHAN_FACTOR`) sin adopción ni borrado automático y sin revocar arbitrariamente el acceso `AAL2` al panel `/admin` por factores `unverified` externos ni por operaciones abandonadas en otra sesión. La recuperación/reconciliación desde UI (`MfaOperationRecoveryCard` + acción RBAC `admin.mfa.reconcile`) está desacoplada del límite de 2 factores verificados para poder cerrar operaciones pendientes incluso si GoTrue ya reporta 2 verificados. El estado `inconsistent` (`MFA_STATE_INCONSISTENT`, HTTP `409 no-store` en `/api/admin/session`) se reserva a `blocked_inconsistent` y `> 2` factores verificados, bloqueando fail-closed hasta el procedimiento CLI en dos pasos (`src/db/resolve-mfa-operation.ts`).
  6. **Separación de suites de pruebas (`MEDIUM-03`):** 6 categorías independientes (`unit`, `integration-app`, `provider-guarantees`, `provider-limitations`, `fault-recovery`, `e2e`) preservando íntegras las aserciones de caracterización del proveedor sin ocultarlas ni modificar `.github/workflows/ci.yml`.
- **Alternativas descartadas:** Descartar completamente el descarte de QR (Option C1, bloquea UX legítima ante QR abandonado); lease simple de 20 s sin fencing token ni `uncertain_remote` (inseguro ante operaciones HTTP lentas); esperar actualización inexistente de GoTrue; columnas redundantes `version`, `verify_attempts` e `idempotency_key` (simplificadas según `MEDIUM-02`).
- **Limitaciones y riesgos residuales:** Las llamadas directas al proveedor fuera de Turnos Bahía quedan fuera de la coordinación (`R-01` abierto hasta aceptación humana explícita). La detección de una sustitución externa 1-a-1 de factores verificados *entre* operaciones cerradas requeriría una tabla adicional de inventario de factores verificados (no implementada en `0004`, diferida a autorización separada si se requiere).

---

## ADR-018 — Outbox Transaccional Cifrado (`notification_outbox`), Transporte Resend HTTP Nativo y Programador Independiente (`H-05` / `M-06`)
- **Fecha:** 2026-12-17 | **Estado:** Implementada en Fase 2.4 (`0008`–`0010`)
- **Contexto:** La plataforma requiere entrega confiable y recuperable de correos transaccionales vía Resend (avisos al Admin, confirmaciones, cancelaciones, reprogramaciones, recordatorios, créditos y OTP) sin dependencias externas de colas ni acoplamiento al cron diario de Vercel Hobby (`H-05`), protegiendo destinatarios y códigos sensibles en reposo (`DATABASE.md` §3.6) y tolerando caídas de workers, caídas del proveedor y agotamiento de cuota (`M-06`).
- **Decisión:**
  1. **Cero dependencias npm nuevas:** implementar `createResendHttpTransport` directamente sobre `fetch` nativo de Node.js 24 (`POST /emails`, header `Idempotency-Key`, `AbortSignal.timeout`), con clasificación oficial de conflictos HTTP `409` (`concurrent_idempotent_requests` reintentable vs. `invalid_idempotent_request` / desconocidos a revisión manual sin rotar clave) y validación fail-fast en `src/lib/env.ts` (`EMAIL_TRANSPORT_MODE=disabled` por defecto con rechazo `503` fail-closed; `RESEND_API_BASE_URL` fijada a `https://api.resend.com` en producción y loopback permitido únicamente en desarrollo/pruebas locales).
  2. **Protección de datos sensibles en reposo:** cifrar `{ recipient, payload }` mediante `encryptAes256Gcm` con AAD ligado a `(idempotency_key, type)` en `encrypted_envelope` (con validación estricta de tipos al encolar y aislamiento por fila de sobres corruptos), almacenar únicamente `recipient_masked` para observabilidad y `dead_letter`, revocar todo acceso directo a `public.notification_outbox` incluso para `turnosbahia_app` (acceso exclusivo vía funciones `SECURITY DEFINER` con ámbito transaccional `app.worker_scope`), y garantizar mediante `CHECK` + trigger la purga `encrypted_envelope = NULL` al alcanzar `sent`, `cancelled` o cualquier estado terminal (`dead_letter` incluido) de `client_dni_otp`.
  3. **Recuperación, reclamo fila a fila, fencing y ventana de 24 h:** reclamar de a una fila justo antes de enviarla con `FOR UPDATE SKIP LOCKED` priorizando OTP (`priority ASC`), rotar `claim_token` + `lease_until` y confirmar la TX antes de cualquier llamada HTTP; excluir fail-closed filas con `expected_booking_version` si no hay validador de reserva; revalidar caducidad, margen de ventana de 24 h y titularidad (`private.renew_notification_lease`) antes de iniciar HTTP; descartar sin reenviar OTP vencidos y recordatorios obsoletos (`expires_at <= now()`); y escalar a `dead_letter` con `requires_manual_review = true` todo trabajo abandonado (`processing`) o reintento (`pending`) fuera de la ventana de 24 h o tras agotar intentos.
  4. **Contrato de programador independiente (`H-05`):** exponer `POST /api/internal/cron/notifications` protegido con `CRON_SECRET` en tiempo constante (`SHA-256` + `timingSafeEqual`, `GET` → `405`, `no-store`) e incluir el ejecutor CLI local `src/db/run-notifications-worker.ts` (restringido fuera del runtime web por ESLint, `redirect: "manual"` y validación estricta de HTTP `200` + `application/json` + `ok: true` + contadores) para pruebas locales y como contrato idéntico para un programador externo o Supabase Cron (`pg_cron` + `pg_net`) en staging/producción, junto con `GET /api/admin/notifications/dead-letter` (solo `platform_admin` AAL2, respuesta saneada + métricas de antigüedad y cuota).
- **Alternativas descartadas:** Instalar el SDK `resend` sin autorización previa; usar `after()` de Next.js en reemplazo del outbox (viola `AGENTS.md` §5); depender del cron de Vercel Hobby (limitado a 1 ejecución diaria).
- **Limitaciones pendientes:** La entrega real de correos externos y la activación del programador externo (p. ej. Supabase Cron) permanecen deshabilitadas (`EMAIL_TRANSPORT_MODE=disabled`) hasta contar con credenciales autorizadas y entorno staging/productivo.

---

## ADR-019 — Identidad visual de Turnos Bahía

**Aprobada el 2026-12-17.** Se adopta la propuesta D, «Bahía», para las interfaces públicas y de gestión. Combina la identidad local de Marea con la presentación de fechas y horarios de Pulso. La [guía visual](IDENTIDAD_VISUAL.md) conserva la maqueta y los criterios de aplicación. El alcance funcional de cada fase se mantiene.

## ADR-020 — Cupo por creación y confirmación de turnos sin seña

**P1 ratificada por el responsable del producto el 22/12/2026.** Cada alta online o manual consume una unidad del mes calendario de creación en el huso del local. Una ausencia o cancelación del cliente mantiene ese consumo. La cancelación profesional o expiración lo libera en el período original. Una reprogramación conservará ese mes cuando se habilite en 5A.

El mes se persiste en la reserva. Para planes con límite se serializa el recuento por establecimiento y se consulta un índice parcial dentro de la misma transacción. Así se evita sincronizar un contador separado. La exclusión GiST impide solapes incluso entre solicitudes con distintas horas de inicio. Reintentar con el mismo origen, identificador y contenido devuelve el comprobante original sin volver a encolar avisos.

La confirmación y el recordatorio comparten la transacción de alta. Como valor inicial de implementación, el recordatorio se programa 24 horas antes si todavía queda más de un día. En los demás casos se encola solo la confirmación. La cancelación profesional invalida avisos pendientes y genera su propio aviso. La entrega externa sigue deshabilitada en desarrollo.

## ADR-021 — Límites de cancelación profesional y de carga manual

**Aprobadas el 22/12/2026.** La cancelación profesional solo es válida antes del inicio programado. Desde el inicio, el turno conserva su consumo P1 y al terminar se puede registrar asistencia o ausencia. Así se evita recuperar cupo por prestaciones ya iniciadas y emitir avisos retroactivos.

La carga manual autorizada permite tomar el próximo horario libre aunque esté dentro de la antelación mínima online. No admite horarios pasados. Conserva las demás validaciones de disponibilidad, cupo y permisos. El servidor decide el canal y PostgreSQL vuelve a comprobar la regla al confirmar.

## ADR-022 — Créditos P3 y límite de la Fase 5A

**Decisión comercial del 22/12/2026.** El responsable ratificó P3 con alcance por establecimiento y vencimiento original. Ver [Producto $3.1](PRODUCT.md#31-p3--créditos-por-seña). Un canje cancelado con derecho a restitución no genera un nuevo período ni un segundo saldo. La suspensión o cierre requieren revisión y preservan el saldo.

La entrega 5A se limitó al portal sin señas, créditos ni pagos.

## ADR-023 — Simulación local de créditos de seña

**Decisión del responsable del 23/12/2026.** Se difiere la revisión jurídica para desarrollar 5B en local. Queda pendiente antes de aceptar datos reales para esta función, habilitarla al público o mover fondos. Revisar cancelaciones, restituciones, excepciones y consentimiento. Esta decisión no habilita Fase 6.

La simulación exige activación explícita, entorno local de desarrollo o prueba y un establecimiento sintético registrado por el migrador. Se usa una sesión OTP ya verificada con correo de prueba y se identifica la política como `p3-local-v1`. La aceptación del dueño al configurar el servicio y la del cliente al reservar quedan auditadas. Nunca se registra una aceptación real en `establishments.deposit_policy_*`. Los avisos quedan en la cola local y el validador descarta su envío. Una restitución rota el código y conserva el derecho y el vencimiento originales. La revisión de saldos inmovilizados requiere resolución humana posterior.

## ADR-024 — Mercado Pago en entorno sintético

**23/12/2026.** El responsable autorizó la implementación local de Fase 6 con documentación oficial de la API, sin herramientas adicionales. Sigue vigente [ADR-023](#adr-023--simulación-local-de-créditos-de-seña). En esta entrega se usaron respuestas simuladas. No hubo vinculación externa, envío de eventos reales, ni movimiento de fondos.

- La autorización usa el dueño, la sesión, una generación de cuenta, PKCE y un verificador de un uso. Los tokens se cifran juntos para reemplazarlos en una única escritura. La generación evita que una renovación o un evento anterior se aplique a una vinculación nueva.
- Un turno pendiente tiene un intento con referencia aleatoria única. Una preferencia rechazada de forma definitiva libera la espera. Ante un resultado incierto se conserva el intento para consultar la referencia y se evita un segundo POST. La sesión OTP sintética y P3 siguen siendo obligatorias.
- Se procesan los eventos y la conciliación con `POST /api/internal/cron/payments` protegido. En local se invoca manualmente. Se prevé ejecutar el cron al menos cada cinco minutos. La búsqueda comienza cada diez minutos y se espacia al vencer la espera. El procesador reclama el evento por 45 segundos, reintenta con espera creciente y deriva a revisión al octavo fallo. Tras siete días los intentos inciertos o los pagos todavía pendientes pasan a revisión. Esto no extingue obligaciones ni define la política de producción.
- El pago confirmado con conflicto de horario deja el turno vencido y emite un solo crédito por 720 horas. El cliente dispone del aviso en la cola sintética y del crédito en su portal. El dueño ve los conflictos acumulados en el panel. Las incidencias y la desvinculación no generan reembolsos automáticos.
- Antes de activar una prueba externa hay que validar credenciales de prueba, URL de retorno y recepción HTTPS admitidas por el proveedor, renovación, revocación y entrega real de avisos. El entorno actual rechaza hosts ajenos a loopback. El acceso público, el tratamiento de datos reales y los cobros requieren autorización y dictamen jurídico previos.

**Ajuste técnico tras la auditoría del 23/12/2026.** En pruebas, tras una hora, seis horas y un día desde la creación, las referencias vencidas pasan a consultarse cada 30 minutos, dos horas y seis horas respectivamente. Se priorizan los casos inciertos. Un intento vencido con preferencia identificada puede cerrarse 24 horas después del vencimiento si la última búsqueda se completó sin resultados y no hay pagos registrados. Un resultado tardío se descarta si la asignación cambió. Cerrar la conciliación no impide procesar un webhook tardío. Los incidentes y el plazo de un crédito son independientes de estas ventanas.

Referencias de diseño de Mercado Pago Argentina · [OAuth](https://www.mercadopago.com.ar/developers/es/docs/security/oauth/creation), [preferencias](https://www.mercadopago.com.ar/developers/es/reference/preferences/_checkout_preferences/post), [webhooks](https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/webhooks), [consulta de pago](https://www.mercadopago.com.ar/developers/es/reference/payments/_payments_id/get) y [búsqueda](https://www.mercadopago.com.ar/developers/es/reference/payments/_payments_search/get).

## ADR-025 — Suscripciones mensuales del establecimiento

**27/12/2026.** Santiago autorizó preparar en local una suscripción mensual con renovación automática, activación por cuota confirmada y publicación administrativa del precio en pesos antes de la aceptación por el titular. La aprobación del establecimiento sigue siendo independiente.

La migración aditiva 0023 mantiene habilitación, tarifas, acuerdos y cobros en tablas privadas con FORCE RLS. Mientras se ensaya el contrato, cada alta parte de Free, congela la revisión y los pesos aceptados, y reserva un único acuerdo abierto por local. Los cambios entre planes pagos se difieren hasta el fin del contrato anterior para evitar dos débitos. La aplicación verifica firma, antigüedad, factura, acuerdo y pago contra un emulador de las rutas de Mercado Pago, separado de las señas. La confirmación toma el mismo bloqueo de local que P2. Registra factura, pago y período únicos, actualiza el plan y deja preparado el retorno a Free si no llega otra cuota. Una nueva cuota desplaza ese cierre. La elección de agenda y los créditos pendientes siguen protegidos por P2.

Como criterio provisional de prueba se usa un mes calendario desde el débito en hora argentina. Los importes publicados solo aplican a nuevas aceptaciones. Un pago en disputa pasa a revisión. Antes de habilitar cobros hay que validar el contrato real de la API, los períodos y reintentos del proveedor, conciliar eventos perdidos, cancelaciones externas, altas ambiguas, reembolsos, contracargos y cambios de precio o plan. El laboratorio no incluye un interruptor para operar en vivo.
