# Estado del Proyecto y Handoff — Turnos Bahía

## Estado vigente

- **Última actualización:** 2026-12-27
- **Responsabilidades del 27/12/2026.** Codex implementa las correcciones y la preparación comercial local. Gemini realiza la auditoría independiente del diferencial. Santiago conserva la aprobación y las decisiones de producto.
- **[Correcciones de la auditoría conjunta](#correcciones-de-la-auditoría-conjunta)** · `READY_FOR_GEMINI_REVIEW` · `NOT_READY_FOR_PUBLIC_LAUNCH`. Santiago solicitó la revisión a Codex y autorizó las correcciones de CONJ-H01, CONJ-M01 y CONJ-L01. Pendiente dictamen independiente del conjunto y validación completa en navegador. Sin autorización de publicación.
- **[Rendimiento de los paneles](#rendimiento-de-los-paneles)** · `READY_FOR_GEMINI_REVIEW`. Revisar el conjunto desde `170fcba`, incluido `5af1ed6` y todo el árbol actual. Santiago pidió auditar antes de publicar. No desplegar ni migrar Cloud.
- **[Métricas de administración](#métricas-de-administración)** · `READY_FOR_GEMINI_REVIEW` con [pruebas locales](#validación-local-con-colima) de RF-26. Pendiente E2E en Chromium.
- **[Entrega local de suscripciones y correcciones](#suscripciones-y-correcciones-del-piloto)** · `READY_FOR_GEMINI_REVIEW` · `BLOCKED_EXTERNAL` · `NOT_READY_FOR_PUBLIC_LAUNCH`. Base `170fcba`. SQL e integración locales verificados. Cron y E2E en Chromium pendientes. Sin despliegue.
- **Producción privada verificada (`ae289fd`, CI [#52024115532](https://github.com/VilasSantiago/turnosbahia/actions/runs/52024115532) `345/345` OK):** desplegada en `https://turnosbahia-rho.vercel.app` (Vercel Hobby, HTTP Basic Auth `piloto`, TLS verificado con `DATABASE_CA_BASE64`, `EMAIL_TRANSPORT_MODE=disabled`, Mercado Pago desactivado). Supabase Cloud (`vwxurlhgmhvnieyqswnd`, PostgreSQL 17) inicializado hasta `0022` (`23` migraciones, `25` tablas con `FORCE RLS`, roles separados, `ADR-014` verificado en Cloud, `7` categorías activas, `3` planes, `0` filas en `notification_outbox`). Cuenta única de Santiago promovida a `platform_admin` (`cli.admin.promoted`) y **MFA TOTP principal + respaldo completados y verificados en producción** (`mfa.enroll_initial.verified` 26/12/2026 23:58 UTC y `mfa.enroll_backup.verified` 27/12/2026 00:09 UTC).
- **Fases 2.5, 3 y 4 · Cerradas localmente el 22/12/2026.** [Entrega de Codex](#7-correcciones-de-fases-3-y-4) y [reauditoría favorable de Gemini](REVIEW.md#re-auditoría-focalizada-de-fases-25-3-y-4--22-de-diciembre-de-2026). Sin hallazgos críticos, altos ni medios abiertos. Deuda opcional de esta revisión en `2.5-L02` y `F4-L01` a `F4-L03`.
- **Fase 5A y MVP 1A cerrados el 23/12/2026 por aprobación del responsable.** [Entrega de Codex](#fase-5a--portal-de-clientes) y [dictamen favorable de Gemini](REVIEW.md). Gemini completó la validación en Chromium y la auditoría de seguridad. Solo quedan dos observaciones opcionales, `5A-L01` y `5A-L02`.
- **Fases 5B y 6 cerradas localmente.** Gemini confirmó `5B-L03` en ambos perfiles de Chromium en el [dictamen de Fase 7](REVIEW.md).
- **Piloto privado.** [Entrega previa de Gemini](#continuidad-de-producción-y-piloto-privado--2627122026) y [guía operativa](PILOT.md). Dominio reclamado por Santiago, en autorización para delegar. Resend y SMTP diferidos. Cron aprobado, sin instalar. El [dictamen de Codex](REVIEW.md) originó las correcciones locales pendientes de revalidación.

**Para retomar.** Seguir [AGENTS.md §2.4](../AGENTS.md#24-entrega-y-auditoría-diferencial-por-fase). Actualizar esta cabecera y enlazar la última entrega y su dictamen. Los estados de entregas anteriores y del historial indican el momento en que se emitieron.

---

## 1. Hitos completados

| Fecha | Hito | Agente | Evidencia / Archivos |
| :--- | :--- | :--- | :--- |
| 2026-12-15 | Discovery de producto, negocio, riesgos y MVP aprobado por humano. | Antigravity | [docs/PRODUCT.md](PRODUCT.md), [docs/REQUIREMENTS.md](REQUIREMENTS.md) |
| 2026-12-15 | Auditoría e instalación de 6 skills locales compartidas (0 ejecutables, commits SHA fijados) y eliminación autorizada de `.skills.json`. | Antigravity | [.agents/SKILLS.md](../.agents/SKILLS.md), [AGENTS.md](../AGENTS.md) |
| 2026-12-15 | Diseño y aprobación de arquitectura técnica, esquema PostgreSQL, seguridad, roadmap y ADRs. | Antigravity | [docs/ARCHITECTURE.md](ARCHITECTURE.md), [docs/DATABASE.md](DATABASE.md), [docs/SECURITY.md](SECURITY.md), [docs/ROADMAP.md](ROADMAP.md), [docs/DECISIONS.md](DECISIONS.md) |
| 2026-12-15 | Inicialización de repositorio Git (`main`) y `.gitignore`. | Antigravity | `.git/`, [.gitignore](../.gitignore) |
| 2026-12-15 | Fase 0.1: Auditoría documental independiente (23 hallazgos trazados) y correcciones normativas. | Codex | [README.md](../README.md), `docs/*.md`, `ADR-013` |
| 2026-12-15 | Fase 1.1: Instalación auditada de `vercel-react-best-practices` (76 archivos verificados contra commit SHA `18e8440f...`) y propuesta de dependencias. | Antigravity / Codex | [.agents/SKILLS.md](../.agents/SKILLS.md), [AGENTS.md](../AGENTS.md) |
| 2026-12-16 | **Cierre y commit de Fase 1 (`821bba4`):** Scaffolding Next.js 16 standalone, TypeScript strict, Tailwind/shadcn, Drizzle, Vitest, Playwright, CI, Supabase local (PG 17 + Auth), utilidades core y cierre completo de auditorías (`HIGH-01..03`, `MEDIUM-01..06`, `LOW-01`). | Antigravity / Codex | Commit local `821bba4` (137 archivos) |
| 2026-12-16 | **Fase 2.1 — Dependencias y `ADR-014` local:** Instalación auditada de `@supabase/supabase-js@2.120.1` y `@supabase/ssr@0.12.7` (`--ignore-scripts`, 0 lifecycle scripts) y prueba empírica aprobada de `ADR-014` Opción A en PostgreSQL 17.12 local (`01-profiles-auth-fk.sql`). | Antigravity / Codex | [package.json](../package.json), [01-profiles-auth-fk.sql](../supabase/bootstrap/01-profiles-auth-fk.sql), [docs/DECISIONS.md](DECISIONS.md) |
| 2026-12-16 | **Fase 2.1 — Implementación y remediación completa (`05bdbcd`):** Registro, confirmación obligatoria (Mailpit local/CI), login, logout resiliente, renovación de sesión en `src/proxy.ts`, recuperación con consumo atómico irreversible (`0002_recovery_authorizations.sql`), cambio voluntario con reautenticación, perfil personal bajo `FORCE RLS` (`0001_profiles_and_rate_limits.sql`), rate limiting atómico en PostgreSQL, proxy trust fail-fast y cierre de `HIGH-01..03`, `MEDIUM-01..06` y `LOW-01..02`. | Antigravity / Codex | Commit local `05bdbcd` (57 archivos) |
| 2026-12-17 | **Fase 2.2 — Cierre y commit (`7a1bfef`):** MFA TOTP administrativo obligatorio (`AAL2`), RBAC *deny-by-default*, `public.audit_logs` (`0003`), coordinación MFA (`0004`, `ADR-017`), CLI fuera de banda, CI por capas (`MEDIUM-06`/`LOW-05`) y Protocolo Autónomo V2 (`AGENTS.md`). | Antigravity / Codex | Commit local `7a1bfef` (61 archivos) |
| 2026-12-17 | **Fase 2.3 — Cierre y commit (`743d3bc`):** Esquema multi-tenant core + remediación post-auditoría Codex (`2.3-H01..03`, `2.3-M01`): migraciones idempotentes `0005`–`0007` (6 tablas + FK `audit_logs.establishment_id`, FKs compuestas `H-03`, `CHECK`s `M-05`, slugs reservados `L-02`, aislamiento anti-IDOR `H-04`, auditoría atómica en la misma TX, exclusión mutua serializada `FOR SHARE`/`FOR UPDATE` entre promoción admin y membresías, protección de `deposit_policy_*` por columna + trigger, y validación estricta de `(establishment_id, professional_id)` en `can_access_professional`). `174/174` pruebas en verde. | Antigravity / Codex | Commit local `743d3bc` (24 archivos) |
| 2026-12-17 | **Fase 2.4 — Outbox transaccional de notificaciones + remediación post-auditoría Codex (`2.4-H01..H04`, `2.4-M01..M04`, `ADR-018`):** Migraciones idempotentes `0008`–`0010` (`public.notification_outbox`, `FORCE RLS`, cero acceso directo a tabla, sobres AES-256-GCM con AAD + garantía `CHECK`/trigger de purga OTP, reclamo fila a fila `FOR UPDATE SKIP LOCKED` + `renew_notification_lease` + fencing `claim_token`, barrido de reintentos `pending` >24 h, exclusión de filas con `expected_booking_version` sin validador, aislamiento de sobres corruptos), transporte Resend HTTP con clasificación `409`, `POST /api/internal/cron/notifications`, `GET /api/admin/notifications/dead-letter` y CLI con contrato estricto `200 JSON`. | Antigravity | `0008`–`0010`, `src/modules/notifications/`, `src/app/api/internal/cron/`, `src/app/api/admin/notifications/`, `src/db/run-notifications-worker.ts`, `tests/` |

---

## 2. Decisiones cerradas y decisiones pendientes

### Cerradas por el desarrollador humano
1. **Stack aprobado:** Next.js 16 (App Router, `output: 'standalone'`), TypeScript (`strict`), Tailwind CSS, shadcn/ui, PostgreSQL vía Supabase (DB + Auth + Storage), Drizzle ORM (`postgres.js`), Mercado Pago (MVP 1B), Resend, Vitest y Playwright.
2. **Hosting:** Vercel Hobby solo para validación no comercial. Programador y alojamiento comercial pendientes de selección antes de operar comercialmente.
3. **Códigos de crédito de seña:** Vigencia de **30 días corridos** y cobertura del **100% de la próxima seña** en el mismo establecimiento incluso ante aumentos de precio (con aceptación explícita en UI por profesional y cliente).
4. **Notificaciones:** Exclusivamente por email vía **Resend**; sin WhatsApp API paga por el momento. Mailpit habilitado solo en local y CI para pruebas de Auth.
5. **Fase 2.1 (`ADR-014` local, `ADR-015`, `ADR-016`):** FK física `profiles.id → auth.users(id)` en PostgreSQL 17 local/CI con restauración exacta de `pg_auth_members`, autorizaciones de recuperación de consumo atómico irreversible antes de `updateUser()` (`private.recovery_authorizations`) y rate limiting en PostgreSQL con frontera explícita de proxies (`TRUSTED_PROXY_MODE`).
6. **Fase 2.2 (`ADR-017` y Protocolo V2):** MFA TOTP obligatorio `AAL2` con respaldo (sin eliminación autónoma en UI), RBAC centralizado *deny-by-default*, `public.audit_logs` append-only (`0003`), coordinación persistente `private.mfa_operations` (`0004`), separación de workflows CI (`ci.yml` bloqueante + `provider-limitations.yml` manual) y adopción permanente del **Protocolo de Desarrollo Autónomo V2** en [AGENTS.md](../AGENTS.md). Se permite continuar el desarrollo local del MVP manteniendo **`R-01` abierto como riesgo conocido** hasta decisión definitiva previa al despliegue comercial.
7. **P2 aprobada el 2026-12-17.** La [política de reducción de plan](PRODUCT.md#32-p2-reducción-de-plan) establece el cierre del período, la elección de agenda por el dueño, la resolución previa de créditos y la conservación de turnos e historial. La Fase 2.5 cubre planes y agendas. Reservas y créditos aún no existen.
8. **Identidad visual aprobada el 2026-12-17.** Se adopta la propuesta D, [«Bahía»](IDENTIDAD_VISUAL.md), para las interfaces públicas y de gestión de Turnos Bahía. La maqueta del buscador es la referencia visual.

9. **P1 aprobada el 22/12/2026.** El mes y consumo de cada reserva se rigen por [Producto $3](PRODUCT.md) y [ADR-020](DECISIONS.md).

### Pendientes antes de fases posteriores / producción
- **Riesgo conocido `R-01` (abierto, decisión definitiva antes de despliegue comercial):** `gotrue:v2.199.0` no es atómico ante llamadas directas fuera de Turnos Bahía (`provider-gotrue-limitations.test.ts`). Mitigado dentro de la aplicación por `ADR-017`/`0004`, cookies `HttpOnly` server-only y CSP; monitoreado manualmente vía `.github/workflows/provider-limitations.yml`.
- **Validación remota de GitHub Actions:** **completada el 26/12/2026** sobre `ae289fd` (run `52024115532`: `345/345` pruebas en verde).
- **Validación en Supabase Cloud (`vwxurlhgmhvnieyqswnd`, PostgreSQL 17):** **completada para infraestructura base el 26/12/2026** (`ADR-014`, `23` migraciones `0000`–`0022`, `25` tablas con `FORCE RLS`, roles separados, `DATABASE_CA_BASE64` TLS `verify-full`, promoción única `cli.admin.promoted`). **Pendiente en Cloud:** contrastar/confirmar ajustes de Auth (`minimum_password_length = 10`, `letters_digits`, `max_enrolled_factors = 2`), enrolamiento MFA TOTP de Santiago, SMTP personalizado Resend y programador de tareas.
- **Inventario histórico de factores verificados:** diferido por decisión explícita (detección de sustitución externa 1-a-1 entre operaciones cerradas).
- **Antes de usar datos reales para créditos, activar el flujo público o realizar cobros.** Dictamen jurídico sobre créditos, cancelaciones, restitución y consentimiento. P3 ya fue ratificada en [ADR-022](DECISIONS.md).
- **SMTP Resend para Supabase Auth y programador/retención (antes de usuarios/datos reales):** Configurar SMTP Resend para correos externos de Auth (previa autorización), validar programador externo a Vercel Hobby y aprobar plazos de retención (Ley 25.326).
- **Deuda técnica `LOW` no bloqueante registrada en cierre de Fase 2.3 ([docs/REVIEW.md](REVIEW.md)):**
  - **`2.3-L01`:** En `src/db/promote-admin.ts`, distinguir el rechazo del trigger `profiles_prevent_admin_with_memberships` de otros errores PostgreSQL `42501` de permisos mediante un identificador específico para preservar diagnósticos distintos.
  - **`2.3-L02`:** En `tests/integration/multitenant-rls-and-isolation.test.ts`, sustituir la espera fija de `120 ms` en las pruebas de *interleaving* determinístico por comprobación acotada de espera en el bloqueo (`pg_locks`/`pg_stat_activity`) antes de liberar la primera transacción.

---

## 3. Resultados de auditorías independientes

| Ronda de auditoría | Alcance auditado | Hallazgos y resolución | Dictamen |
| :--- | :--- | :--- | :--- |
| **Fase 0.1 (2026-12-15)** | Arquitectura, BD, Seguridad, Requisitos y Producto | 23 hallazgos documentales (`H-01..11`, `M-01..09`, `L-01..03`) incorporados en `docs/*.md` y `ADR-013`. | Aprobada (documental) |
| **Fase 1.1 (2026-12-15)** | `vercel-react-best-practices` y propuesta de dependencias | 76 archivos verificados contra SHA; 27 dependencias aprobadas con ajustes. | Aprobada con condiciones |
| **Fase 1.2 → Cierre (2026-12-16)** | Infraestructura base, roles, migrador, fail-fast, logger y standalone | Cerrados `HIGH-01..03`, `MEDIUM-01..06`, `LOW-01`. Suite cierre Fase 1: `56/56` verde. Commit local `821bba4`. | **Fase 1 cerrada** |
| **Fase 2.1 — Auditoría 1 (2026-12-16)** | Implementación inicial Fase 2.1, `ADR-014` local y `package-lock.json` | `ADR-014` aprobado para PG local (Cloud pendiente). Detectados `HIGH-01` (consumo atómico en servidor de recuperación), `HIGH-02` (errores `signOut`), `HIGH-03` (redirecciones normalizadas y regex stateful), `MEDIUM-01..04`, `LOW-01..02` y justificación de lockfile. | Remediación controlada |
| **Fase 2.1 — Auditoría 2 (2026-12-16)** | Remediaciones sin cambio de esquema + propuesta de esquema `HIGH-01` | Aprobación del esquema simplificado `0002_recovery_authorizations.sql` (6 columnas, sin lease/reactivación, consumo irreversible antes de `updateUser()`). Observaciones pendientes: `MEDIUM-01` (`direct`), `MEDIUM-02` (cookies locales en logout), `MEDIUM-05` (cleanup en excepciones de callback), `LOW-02` (duplicación `DATABASE_URL` en README). | Aprobado con ajustes |
| **Fase 2.1 — Auditoría 3 y cierre `MEDIUM-06` (2026-12-16)** | `HIGH-01` + `0002`, `MEDIUM-01/02/05`, `LOW-02` y corrección puntual `MEDIUM-06` | Todos los `HIGH` resueltos y `0002` aprobada técnicamente. Corregido `MEDIUM-06` en `callback/route.ts` (preservar sesiones preexistentes ante enlaces inválidos y revocar solo sesiones nuevas vía cliente efímero). Suite final verificada: **98/98 pruebas en verde (`67` unit, `17` integración PG 17/GoTrue/Mailpit, `14` E2E desktop + mobile), `0` omitidas, `0` warnings**. Commit local `05bdbcd`. | **Dictamen favorable — Fase 2.1 cerrada y aprobada** |
| **Fase 2.2 — Auditorías Etapa A/B/C, remediación, CI y cierre (2026-12-17)** | MFA TOTP admin, RBAC, `audit_logs` (`0003`), coordinador MFA (`0004`/`ADR-017`), `MEDIUM-04`/`MEDIUM-05`, workflows CI (`MEDIUM-06`/`LOW-05`) y Protocolo V2 | Implementación funcional, `0003`–`0004`, `MEDIUM-04`, `MEDIUM-05` (`3/3` móvil + `18/18` E2E; `160/160` secuencia bloqueante local), `LOW-05` y `MEDIUM-06` (diagnósticos estáticos predefinidos, `18/18` simulaciones Codex sin fugas) verificados en [docs/REVIEW.md](REVIEW.md). | **Dictamen favorable — Fase 2.2 cerrada y aprobada** |
| **Fase 2.3 — Auditorías 1 y 2 + cierre (2026-12-17)** | Esquema multi-tenant (`0005`–`0007`), repositorios, `TenantContext`, `audit.repo.ts` y `promote-admin.ts` | Cerrados `2.3-H01` (auditoría atómica en la misma TX), `2.3-H02` (bloqueo y serialización `FOR SHARE`/`FOR UPDATE` en promoción admin), `2.3-H03` (protección por columna + trigger de `deposit_policy_*`) y `2.3-M01` (validación del par en `can_access_professional` + `0007`). Suite completa: **174/174 en verde** (`117` unit, `32` `integration-app`, `3` `provider-guarantees`, `4` `recovery`, `18` E2E). Observaciones `2.3-L01` y `2.3-L02` registradas como deuda técnica no bloqueante en §2. | **Dictamen favorable — Fase 2.3 cerrada y aprobada** |
| **Fase 2.4 — Auditoría 1 (2026-12-17)** | `notification_outbox` (`0008`–`0009`), despachador, Resend HTTP, endpoints cron/dead_letter y ejecutor CLI | Detectados `2.4-H01..H03` y `2.4-M01..M04` en [docs/REVIEW.md](REVIEW.md). Remediados con `0010_notification_outbox_audit_fixes.sql`, reclamo fila a fila + `renew_notification_lease`, purga `CHECK`/trigger OTP, aislamiento de sobres corruptos, bloqueo de `expected_booking_version` sin validador, clasificación oficial de `409` y contrato estricto del ejecutor CLI. | Revisada (Auditoría 2) |
| **Fase 2.4 — Auditoría 2 (2026-12-17)** | Re-auditoría tras `0010` (`2.4-H01..H03`, `2.4-M01..M04`) | Aprobados `2.4-H01`, `2.4-H03` y `2.4-M01..M04`. Pendientes únicamente **`2.4-H02`** (revalidación con reloj actualizado y `renewal.leaseUntil` tras esperar `renewNotificationLease`) y **`2.4-H04`** (`seenIds` cortando el lote tras confirmar un segundo reclamo en BD). Ambos remediados con pruebas unitarias e integración en PostgreSQL 17 real (`208/208` verde). | Revisada en auditoría 3 |
| **Fase 2.4 — Auditoría 3 (2026-12-17)** | Codex revisó `2.4-H02`, `2.4-H04` y las pruebas de regresión de Gemini. | Ocho hallazgos resueltos. El [dictamen](REVIEW.md) distingue las simulaciones y pruebas independientes de la suite completa informada por Gemini. | Favorable. Cierre aprobado el 2026-12-17 |
| **Fase 2.5 — Auditoría 1 (2026-12-17)** | Gemini revisó la entrega inicial y aplicó `0011` en pruebas. | [Dictamen](REVIEW.md) con un HIGH, tres MEDIUM y tres LOW. Correcciones y evidencia en §7. | No aprobada para cierre. Verificación conjunta pendiente. |

---

## 4. Dependencias y versiones instaladas (Fase 1 + Fase 2.1)

Instaladas con `npm ci --ignore-scripts` (versiones exactas en [package.json](../package.json) y [package-lock.json](../package-lock.json), `0` scripts de ciclo de vida de terceros ejecutados).

### Runtime (`dependencies` — 15 paquetes)
| Paquete | Versión | Paquete | Versión |
| :--- | :--- | :--- | :--- |
| `@date-fns/tz` | `1.5.0` | `lucide-react` | `1.92.0` |
| `@supabase/ssr` *(Fase 2.1)* | `0.12.7` | `next` | `16.5.2` |
| `@supabase/supabase-js` *(Fase 2.1)* | `2.120.1` | `postgres` | `3.4.11` |
| `class-variance-authority` | `0.7.1` | `react` | `19.3.1` |
| `clsx` | `2.1.1` | `react-dom` | `19.3.1` |
| `date-fns` | `4.4.0` | `server-only` | `0.0.1` |
| `drizzle-orm` | `0.45.4` | `tailwind-merge` | `3.7.3` |
| `zod` | `4.6.7` | — | — |

### Desarrollo y testing (`devDependencies` — 14 paquetes)
| Paquete | Versión | Paquete | Versión |
| :--- | :--- | :--- | :--- |
| `@playwright/test` | `1.66.0` | `eslint-config-next` | `16.5.2` |
| `@tailwindcss/postcss` | `4.3.5` | `postcss` | `8.5.35` |
| `@types/node` | `24.19.5` | `tailwindcss` | `4.3.5` |
| `@types/react` | `19.3.4` | `tsx` | `4.23.16` |
| `@types/react-dom` | `19.3.0` | `tw-animate-css` | `1.5.0` |
| `drizzle-kit` | `0.31.11` | `typescript` | `5.9.3` |
| `eslint` | `10.17.0` | `vitest` | `5.1.2` |

### Entorno local verificado (macOS Apple Silicon)
- **Node.js:** `24.13.0` (`>=24.0.0 <25.0.0`), **npm:** `11.x`
- **Colima:** `0.10.3` (Lima `2.2.1`, VM `vz` 2 CPU / 2 GiB RAM / 20 GiB disco) + **Docker CLI:** `29.9.2`
- **Supabase CLI:** `3.6.0` (`supabase/postgres:17.12.0.006`, `gotrue:v2.199.0`, `kong:2.8.1`, `supabase/mailpit:v1.31.3`)
- **libpq (`psql`):** `18.6_1` (keg-only) + **Playwright Chromium:** `160.0.8195.19`

---

## 5. Alertas de desarrollo pendientes (`npm audit`)

- **Producción (`npm audit --omit=dev`):** **0 vulnerabilidades**.
- **Desarrollo (`npm audit`):** **4 alertas de severidad `moderate`** provenientes de una única cadena transitiva de herramientas de desarrollo:
  - `drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader` → `@esbuild-kit/core-utils` → `esbuild@0.18.20` (`GHSA-67mh-4wv8-2f99`, dev server de `esbuild <=0.24.2`; no se empaqueta en runtime).
  - **Acción:** monitorear actualización estable de `drizzle-kit` sin ejecutar `npm audit fix --force`.

---

## 6. Trazabilidad de la auditoría documental del 15/12/2026

| Hallazgo | Documento principal | Estado / comprobación o decisión pendiente |
|---|---|---|
| H-01 | [Seguridad §3](SECURITY.md) | Historial por reserva, dos correos para un DNI y cambio con doble verificación probados en 5A. Pendiente auditoría. |
| H-02 | [Base de datos §6](DATABASE.md) | **Validado en Fases 1, 2.1, 2.2 y 2.3** (`profiles`, `audit_logs`, `categories`, `plans`, `establishments`, `establishment_subscriptions`, `professionals`, `establishment_members` con `FORCE RLS`, bloqueo Data API y limpieza tras `COMMIT`/`ROLLBACK` en `max: 1`). Continuar sobre tablas de agenda/reservas en Fase 3+. |
| H-03 | Base de datos §3.6 | **Validado en Fase 2.3** para `professionals (establishment_id, id)` y FK compuesta en `establishment_members` (`23503` ante cruce de local). Extender a catálogo, horarios y reservas en Fases 3–4. |
| H-04 | Seguridad §2 | **Validado en Fases 2.2 y 2.3** (RBAC centralizado, `validateActorContext`, aislamiento anti-IDOR entre 2 locales y entre 2 agendas `staff` del mismo local en BD + app, fail-closed al desactivar profesional). |
| H-05 | [Arquitectura §§7–8](ARCHITECTURE.md) | **Contrato y ejecutor local validados en Fase 2.4 (`ADR-018`)**: `POST /api/internal/cron/notifications` protegido con `CRON_SECRET` en tiempo constante + ejecutor CLI local `src/db/run-notifications-worker.ts` desacoplado de Vercel Hobby. **Pendiente antes de entrega real:** aprovisionar el programador externo (p. ej. Supabase Cron) y credenciales Resend autorizadas en staging/producción. |
| H-06 | Base de datos §4.2 | Pendiente (Fase 3/4): probar carreras entre modificaciones y reservas (`btree_gist` validado en Fase 1). |
| H-07 | Arquitectura §5.1 | 5B local. Dos créditos, canje concurrente y reversión completa verificados. |
| H-08 | Seguridad §3.2 | 5B local. Descifrado exclusivo del titular y purga verificados. |
| H-09 | Arquitectura §6 | Fase 6 local. Verificados duplicados, lease vencido, rollback y recuperación. |
| H-10 | Arquitectura §6 | Fase 6 local. Probados pago tardío con conflicto, doble pago y contracargo mediante API simulada. |
| H-11 | [Producto §4.3](PRODUCT.md) | Diferido el 23/12 para la simulación local. Revisión jurídica pendiente antes del uso real. |
| M-01 | Producto §3.1 | Pendiente (previo a Fase 4): ratificar P1. |
| M-02 | Producto §3.2 | P2 probada con turnos futuros, conservación de historial y desactivación. Pendientes señas y créditos en MVP 1B. |
| M-03 | Arquitectura §5.4 | Altas, cancelación profesional, asistencia, ausencia y expiración probadas. Portal sin seña probado en 5A. Las transiciones de pago siguen pendientes. |
| M-04 | Producto §3.1 | Ratificada el 22/12/2026 en ADR-022. La validación jurídica sigue pendiente. |
| M-05 | Base de datos §3.6 | **Validado en Fases 2.1, 2.2 y 2.3** para `profiles`, `rate_limit_buckets`, `recovery_authorizations`, `audit_logs`, `mfa_operations` y las 6 tablas multi-tenant (`0005`); continuar en catálogo/reservas en Fases 3–4. |
| M-06 | Arquitectura §7 | **Validado en Fase 2.4 (`notification-outbox.test.ts`, `ADR-018`)**: caída del proveedor (`503`/`500`) + reintento exponencial con misma `Idempotency-Key`, cuota agotada (`429` + `Retry-After` + alerta), pérdida de worker + fencing `claim_token`, descarte sin reenvío de OTP vencido/recordatorio obsoleto, abandono >24 h a `dead_letter` con revisión manual y exposición saneada solo para Admin AAL2. Extender con validaciones de versión de reserva real en Fase 4. |
| M-07 | Arquitectura §9 | Pendiente (previo a producción): verificar precios, margen y consumo real. |
| M-08 | Seguridad §5.1 | Pendiente (previo a datos reales): aprobar plazos de retención. |
| M-09 | Seguridad §2.1–2.2 | **Cerrado en local/CI y base Cloud (`vwxurlhgmhvnieyqswnd`):** confirmación obligatoria, recuperación atómica, logout resiliente, MFA TOTP `AAL2`, promoción única `cli.admin.promoted`. **Pendiente:** configurar SMTP Resend y verificar política de contraseñas/MFA en Cloud. |
| L-01 | Base de datos §5 | Revisadas las consultas de ocupación, cupo y calendario con `EXPLAIN (ANALYZE, BUFFERS)` en local. Repetir con carga del piloto. |
| L-02 | [Requisitos §3.13](REQUIREMENTS.md) | **Validado en Fase 2.3** (`RESERVED_ESTABLISHMENT_SLUGS` + `CHECK` en `public.establishments` + `UNIQUE (slug)` en PostgreSQL y Zod). Probado en CI (`ae289fd`). |
| L-03 | [Decisiones](DECISIONS.md) | **`ADR-014` verificado en Supabase Cloud (`vwxurlhgmhvnieyqswnd`)** con `DATABASE_CA_BASE64` TLS `verify-full`. Pendiente validar portabilidad y alojamiento comercial antes de monetizar. |

---

## Correcciones de la auditoría conjunta

**27/12/2026 · Codex implementa · Revisión independiente pendiente.** El [dictamen de Codex](REVIEW.md) corresponde al árbol anterior a estas correcciones. Revisar desde `170fcba`, incluido `5af1ed6` y todo el árbol local, con los siete archivos nuevos de rendimiento más `0026_billing_recovery.sql` y `tests/unit/billing-recovery.test.ts`. Sin cambios de dependencias, commit ni despliegue.

- **CONJ-H01.** Se contrasta la aprobación verificada con la baja. La liquidación serializa por local junto con P2, conserva el período abonado una vez y mantiene cancelada la renovación. Los casos ambiguos o con otro acuerdo quedan en `billing.review`. Se probaron ambas secuencias, primera cuota, renovación, simultaneidad, reenvíos y conflictos.
- **CONJ-M01.** El titular puede retomar un alta interrumpida desde el panel con la misma referencia y precio. El emulador devuelve el mismo checkout y el vínculo admite reintentos del mismo contrato. Se simularon caída previa, respuesta perdida y fallo de vinculación. Ver [límites del emulador](PILOT.md#laboratorio-local-de-suscripciones).
- **CONJ-L01.** Gráfico y tabla distinguen «Sin datos» de cero antes del primer registro y con captura apagada. Sin comparación al desactivar la captura. El histórico de pausas intermedias sigue sin estar disponible.

**Validación local.** Migración 0026 aplicada con Node y `--import tsx` en PostgreSQL de desarrollo. Reejecución idempotente, permisos comprobados y laboratorio desactivado al terminar. Typecheck, lint, build standalone sin credenciales y diff correctos. Integración 84/84, garantías de Auth 3/3, recuperación 4/4 y Playwright HTTP 15/15. Sondas con emulador en loopback y render del gráfico satisfactorias. Unitarias 273/276, con los tres fallos previos de IPC de tsx por EPERM. En una copia temporal, 4/4 del migrador con Node y `--import tsx`. Chromium no inició por MachPort en el caso de teclado de escritorio y móvil. Repetir comandos originales y E2E completo en un entorno compatible. Continúan pendientes Cron, comprobación del slug de prueba con agenda, latencia de Vercel y requisitos externos del piloto. Sin operaciones en Cloud ni cobros.

## Rendimiento de los paneles

**27/12/2026 · READY_FOR_GEMINI_REVIEW · NOT_READY_FOR_PUBLIC_LAUNCH.** Codex implementa, Gemini audita. Base inmediata `5af1ed6` en main y origin/main al comenzar, sin cambios previos en el árbol. Para la auditoría conjunta comparar con `170fcba` e incluir los archivos sin seguimiento con `git status --short -uall`. Conservar el dictamen anterior. Sin commit, cambios de dependencias, despliegue ni modificaciones en Cloud en este incremento.

- Identidad administrativa compartida por layout y página dentro de un render. Las acciones y los handlers siguen verificando la identidad en cada ejecución. El contexto de actor pasa de seis sentencias a una con parámetros locales a la transacción. El proxy, MFA, el aislamiento de lectura y los permisos de escritura se conservan.
- `0025_admin_read_path.sql` adelanta la comprobación de administrador AAL2 en dos políticas SELECT equivalentes, con RLS forzada. Solo en PostgreSQL local, dos ejecuciones del migrador, 26 migraciones. El plan de la consulta de conteo de locales y suscripciones redujo la mediana de tres ejecuciones de 46,65 a 1,98 ms. El resultado depende de la distribución de datos y del plan de ejecución.
- Las métricas agrupan cuatro lecturas y la detección de 0024 en una consulta. El espacio del negocio pide los datos de la pestaña activa. El calendario reutiliza el cupo ya consultado. La confirmación de reservas conserva los controles transaccionales.
- `PanelLink`, `NavigationStatus` y `PanelLoading` en `src/components/management`, dos archivos `loading.tsx` y formularios GET con navegación interna. Precarga automática limitada a accesos principales. `vercel.json` selecciona una sola región, pendiente de despliegue y comprobación según [PILOT.md](PILOT.md#rendimiento-del-piloto).

### Mediciones de navegación

Build standalone en loopback, Supabase local con datos sintéticos y sesiones de titular y administrador TOTP. Una carga de calentamiento y siete GET secuenciales por página, mediana hasta recibir el HTML completo. Sentencias por carga según diferencia de `pg_stat_statements` para el rol web, solo nivel superior. Los tiempos excluyen hidratación y red de producción. La primera pantalla del administrador no evidenció mejora de tiempo en la muestra. Las pruebas de regresión controlan el número de consultas del contexto y del resumen en lugar de fijar umbrales de milisegundos dependientes de la máquina.

| Pantalla | Antes (ms) | Después (ms) | SQL antes | SQL después |
| --- | ---: | ---: | ---: | ---: |
| Administración | 34 | 36 | 29 | 9 |
| Establecimientos del administrador | 121 | 37 | 30 | 10 |
| Métricas | 139 | 45 | 35 | 11 |
| Cuenta | 17 | 14 | 9 | 4 |
| Mis establecimientos | 32 | 22 | 18 | 8 |
| Servicios | 46 | 33 | 28 | 14 |
| Horarios | 35 | 29 | 28 | 14 |
| Calendario | 44 | 35 | 39 | 16 |
| Clientes | 39 | 31 | 37 | 15 |

**Validación.** Typecheck, lint, build standalone sin credenciales y diff --check correctos. Integración 79/79, garantías de Auth 3/3, recuperación 4/4 y Playwright HTTP 15/15. En el navegador integrado se probó con un titular sintético el ingreso, el listado, las cinco pestañas, el cambio de fecha, el filtro semanal y el cierre de sesión sin errores de consola. Acceso anónimo a cuatro rutas privadas redirigido con 307. Administración se midió por HTTP con MFA.

**Pendiente para cierre.** Unitarias originales 265/268 por EPERM de IPC en tres casos de tsx. En copia temporal los cuatro casos del migrador pasaron con Node y `--import tsx`. Chromium de Playwright se detuvo en el primer arranque por permisos MachPort. Repetir los comandos originales y los recorridos de escritorio y móvil en un entorno compatible. Auditar especialmente aislamiento tras reutilizar conexiones, AAL1 y AAL2, agendas inactivas, navegación entre profesionales y correspondencia de cupos. Los objetivos de latencia de Vercel quedan sin confirmar hasta un despliegue autorizado.

## Métricas de administración

**27/12/2026 · RF-26 · READY_FOR_GEMINI_REVIEW · NOT_READY_FOR_PUBLIC_LAUNCH.** Santiago autorizó el panel, la migración local y los gastos manuales. Codex implementa sobre el árbol sin commit de la entrega de suscripciones y correcciones. Base Git `170fcba`. Preservar el dictamen original de REVIEW.md e incluir archivos nuevos en el diferencial. Sin dependencias nuevas, publicación, ejecución en Cloud ni servicios pagos.

- Panel protegido en `/admin/metricas`, gráficos con tabla accesible, períodos comparables, canales de entrada con enlaces etiquetados, actividad y porcentajes por plan, valores de reserva y gastos. Nueva migración aditiva `0024_platform_metrics.sql`, `src/modules/metrics`, `src/components/metrics` y `/api/metrics/entry`. Consultar [activación, límites y pruebas](PILOT.md#métricas-de-administración). La medición se encuentra desactivada por defecto. Sin conexión real de cobros ni consulta a proveedores de costos.
- Typecheck, lint, diff --check y build standalone sin credenciales correctos. Drizzle descubre 25 migraciones. Unitarias 265/268, incluidas 14/14 nuevas. Tres fallos previos del IPC de tsx (EPERM). En copia aislada, 14 de métricas y 4 del migrador usando Node con `--import tsx` pasaron. Standalone sin sesión redirigió al login (307 sin caché) y la captura respondió 404 apagada, 403 para otro origen, 400 para un canal inválido, 204 con DNT y 503 al faltar PostgreSQL.
- Vista aislada con datos ficticios revisada a 1280 y 375 px sin desborde horizontal. Se probó modo oscuro, gráfico y conversión de gastos. Se corrigió una discrepancia de hidratación en las etiquetas SVG y se comprobó el cambio de serie sin errores. La ruta temporal con datos ficticios quedó fuera del repositorio y del build de entrega.
- Se unificó el rechazo asíncrono al registrar y anular gastos sin autorización. Acceso con MFA, desglose por plan, RLS, escrituras concurrentes, gastos en ARS y USD, anulación y valor de reservas verificados en local. Se conservó el texto de reducción pendiente para la prueba del catálogo.

### Validación local con Colima

**27/12/2026 · Codex · RF-25, RF-26 y correcciones del piloto sobre `170fcba`.** Supabase local con PostgreSQL 17, Auth y Mailpit. Datos sintéticos en la base local. Sin cambios en Cloud.

- Migraciones `0023` y `0024` ensayadas con rollback y luego aplicadas en local. Dos ejecuciones del migrador con Node y `--import tsx` mantuvieron 25 migraciones. Las seis tablas nuevas tienen RLS forzada. El laboratorio de pagos quedó apagado.
- Typecheck, lint, git diff --check y build standalone sin credenciales correctos. Unitarias originales 265/268. Tres casos de migrator.test.ts fallan al abrir el socket IPC de tsx por EPERM. Los cuatro casos del archivo pasaron en copia temporal con Node y `--import tsx`. Queda pendiente el comando original sin esa restricción.
- Integración de aplicación 77/77, garantías de GoTrue 3/3 y recuperación 4/4. Reservas con `F4_HTTP=1` 11/11, incluyendo casos repetidos de integración. Se comprobaron metadatos de un perfil real de prueba y diez solicitudes sobre un horario con una creación y nueve conflictos.
- Playwright HTTP 15/15 en el standalone local. La ejecución completa de 35 casos se interrumpió en el primer arranque de Chromium por permiso MachPort de macOS. Repetir la suite completa en un entorno con permisos antes del cierre.
- Sondas temporales fuera del repositorio. El servidor rechazó otro origen y canales inválidos, omitió DNT y GPC, y registró tres entradas simultáneas. Una cuenta sintética pasó de AAL1 con redirección a AAL2 mediante TOTP y consultó los cuatro períodos de `/admin/metricas` sin caché. El emulador local entregó un pago y su reenvío al manejador del webhook con PostgreSQL real. Ambos devolvieron 204, con una única factura, activación Pro y cancelación de renovación comprobada.
- Cron con dobles y rollback. El control original bloqueó la cola simulada por dos lectores globales de Supabase local. Solo la prueba simula después un catálogo sin esos lectores para verificar instalación repetida, pausas, rotación y rechazo de SELECT de encabezados y UPDATE de destino. Sin cambios de privilegios administrados. Ver [bloqueo de Cron](PILOT.md#instalación-pendiente-de-cron).

## Suscripciones y correcciones del piloto

**27/12/2026 · READY_FOR_GEMINI_REVIEW con validación incompleta · NOT_READY_FOR_PUBLIC_LAUNCH.** Codex implementa sobre `170fcba` y Gemini audita la entrega completa. El cambio previo sin commit en REVIEW.md es el dictamen original de Codex, conservado sin editar durante la remediación. Incluir archivos nuevos sin seguimiento al revisar. Sin cambios de dependencias, commit, push, despliegue ni operaciones en Cloud.

- **PP-H01 y PP-M01.** El bootstrap valida el único origen aprobado, clave, privilegios y tarea en cada ejecución. El Bearer atraviesa la cola de pg_net. La instalación conserva pausas y crea notificaciones en pausa. Nueva prueba de instalación repetida, ACL y rotación con dobles en `tests/integration/cron-bootstrap.test.ts`. Sin ejecutar SQL en Cloud. Mantener en espera.
- **PP-M02 y PP-M03.** Imagen genérica en `/api/og`, libre el slug `opengraph-image`. Metadatos de ejecución en perfil y páginas legales. Perfil verificado por HTTP con PostgreSQL local.
- **PP-L01 y PP-L02.** Documentación de MFA, Cron y bloqueo por defecto unificada. Avisos pendientes señalados y tarjeta neutra. El tema inicial es claro en cada carga, la elección manual persiste durante la navegación. Pasos para completar servicios y horarios en el panel del titular.
- **RF-25 y ADR-025.** [Laboratorio](PILOT.md#laboratorio-local-de-suscripciones) de suscripción mensual, precios ARS con revisión, aceptación, checkout, pago verificado, renovación y baja. Migración local `0023_monthly_billing.sql`, módulo en `src/modules/subscriptions`, paneles, `/api/billing/webhook` y `scripts/billing-simulator.mjs`. El proveedor simulado permite ensayar el primer pago y sus reenvíos. Segunda cuota, concurrencia y P2 verificados por integración. La simulación no acredita compatibilidad con el proveedor real.
- **Validación ejecutada.** Ver [resultados conjuntos](#validación-local-con-colima). El standalone con entorno sintético devolvió 401 sin credencial y 503 en Vercel sin clave. Robots bloqueado, sitemap vacío, PNG 1200 × 630 y dominio correcto en cuatro rutas. Navegador integrado sobre el build local, claro inicial, oscuro al alternar y navegar de términos a privacidad, claro al recargar.
- **Pendientes.** Repetir unitarias y E2E móvil/escritorio sin las restricciones del entorno. Validar Cron con extensiones reales en aislamiento antes de considerar su instalación. Mantener pagos y correo externos apagados. Para venta real faltan validación del proveedor y conciliación, infraestructura comercial, revisión jurídica y controles de [lanzamiento](PILOT.md). El dominio está reclamado y aún en autorización. Nadie ha autorizado retirar la barrera del piloto.

## Continuidad de producción y piloto privado · 26–27/12/2026

**`READY_FOR_CODEX_REVIEW` · `BLOCKED_EXTERNAL` (dominio `.com.ar` en `nic.ar` «en autorización» → Resend/SMTP Auth; ejecución SQL de `02-cron-jobs.sql` en Supabase Dashboard) · `NOT_READY_FOR_PUBLIC_LAUNCH`.** Base previa auditada: `ae289fd` (incluye `32afead` + entrega SEO/Open Graph/plantillas Auth del 27/12/2026). Implementa Gemini (rol temporal), audita Codex. Sin nuevas migraciones, sin dependencias nuevas, sin cambios destructivos ni pagos habilitados.

- **Inspección solo lectura de `turnosbahia-prod` (`vwxurlhgmhvnieyqswnd`, TLS `verify-full`):** `23` migraciones (`0000`–`0022`), `1` perfil (`1` `platform_admin`), `7` categorías activas, `3` planes (`free`/`pro`/`unlimited`), `0` establecimientos, `0` reservas, `0` filas en `notification_outbox` (cola limpia para activar Resend), `0` operaciones en `private.mfa_operations`, `1` `cli.admin.promoted`, **`1` `mfa.enroll_initial.verified` y `1` `mfa.enroll_backup.verified`** (26–27/12/2026 UTC; MFA admin completo con factor principal y respaldo).
- **Coherencia comercial (Etapa 6):** en `src/components/bookings/information.tsx`, `registro/page.tsx` y `nuevo/page.tsx` se marcaron explícitamente como `(próximamente)` el cobro automático de señas con Mercado Pago y el saldo a favor mientras `!paymentConfig()`, y se unificó el soporte del plan Free a «Soporte técnico por correo».
- **Advisors de Supabase (Etapa 7):** confirmados `btree_gist` en `public` (riesgo de seguridad nulo; no mover para preservar `0014`) y las exactamente `7` tablas de catálogo con `catalog_write (ALL)` + `catalog_read (SELECT)` para `turnosbahia_app` (sin ampliación de permisos; mejora de rendimiento diferible a `0023+`). Documentados en [SECURITY.md](SECURITY.md).
- **Operación, cron y costos (Etapas 4, 8, 9 y 10):** Santiago autorizó **Supabase Cron (`pg_cron` + `pg_net` + Vault, \$0)**; se preparó el script idempotente [02-cron-jobs.sql](../supabase/bootstrap/02-cron-jobs.sql) para ejecutar en Supabase SQL Editor con rol `postgres` (dado que `turnosbahia_migrator` carece de privilegios para habilitar extensiones), junto con el plan de backups/RPO/RTO/monitoreo/rollback en [PILOT.md](PILOT.md) y la proyección actualizada para 10/50/100/500 locales en [ARCHITECTURE.md](ARCHITECTURE.md).
- **Plantillas de Auth, SEO y Open Graph (27/12/2026, \$0, sin nuevas dependencias ni migraciones):** mientras `nic.ar` finaliza la autorización del dominio `.com.ar`, se dejaron listas las 3 plantillas HTML en español con identidad «Bahía» para Supabase Cloud Auth (`supabase/templates/{confirm-signup,reset-password,change-email}.html`), se incorporaron metadatos dinámicos por establecimiento con deduplicación por solicitud `React.cache` en `src/app/[slug]/page.tsx`, tarjeta Open Graph nativa `1200×630` (`src/app/opengraph-image.tsx`), y `src/app/robots.ts` + `src/app/sitemap.ts` dinámicos conscientes del bloqueo del piloto (`PILOT_PASSWORD` → `disallow: "/"` y sitemap vacío sin tocar BD; en Vercel producción quitar solo la clave da 503, la apertura exige un cambio explícito), junto con la guía `nic.ar → Cloudflare Free (\$0) → Vercel + Resend` en [PILOT.md](PILOT.md).
- **Validación del conjunto (`32afead` + entrega 27/12/2026):** `typecheck`, `lint`, `git diff --check` y `npm run build` standalone sin credenciales en verde (`○ /opengraph-image`, `ƒ /robots.txt`, `ƒ /sitemap.xml`, `ƒ /[slug]`). Unitarias: `240/240` (`35` archivos; `8/8` en `tests/unit/seo-and-auth-templates.test.ts`; un test de importación dinámica en `tests/unit/notifications.test.ts` superó `5 s` por contención paralela y pasó `8/8` al correr aislado). Integración/E2E local contra PostgreSQL no se repitieron en esta ronda por entorno Colima detenido; sin cambios de esquema ni lógica de reservas/auth.
- **Bloqueos externos pendientes de Santiago:** (1) aprobación del dominio `.com.ar` en `nic.ar` para delegar DNS en Cloudflare Free (\$0) y activar Vercel + Resend + SMTP Auth, y (2) ejecutar [02-cron-jobs.sql](../supabase/bootstrap/02-cron-jobs.sql) tras guardar `turnosbahia_app_url` y `turnosbahia_cron_secret` en Supabase Vault.
- **Relevo hacia Codex (autorizado por Santiago el 27/12/2026):** Codex audita primero de forma independiente `ae289fd..HEAD` y registra el dictamen en [REVIEW.md](REVIEW.md) sin modificar la implementación durante la auditoría; tras el dictamen (y con los roles que confirme Santiago), puede continuar el desarrollo del sistema.

---

## Aranceles y prueba manual

**24/12/2026 · Codex implementa, Gemini audita.** Diseño anterior aprobado por el responsable. Base limpia `db340e4`. Migración nueva `0022_commercial_plans.sql` aplicada en PostgreSQL local y segunda ejecución sin cambios. Sin dependencias nuevas ni servicios externos.

- [Planes de Producto](PRODUCT.md) en la portada y en el servidor. La capacidad de cobrar señas depende de la suscripción activa y del plan de un establecimiento aprobado. Se conservan los controles de propietario, aislamiento, consentimiento y simulación. La reducción a Pro conserva la configuración y exige una sola agenda. Al bajar a Free se limpia. Se mantiene la espera por créditos y pagos pendientes.
- Desplazamiento suave dentro de la portada, filtros conservados y movimiento reducido. Se suspendieron 142 locales sintéticos verificados por titular y ficha, y se desactivaron 20 rubros de prueba locales. La suspensión pasó dos créditos sintéticos a revisión e invalidó sus códigos. Sin borrar reservas ni cuentas. Los registros históricos siguen visibles en administración. Se ajustó la limpieza de las pruebas responsables.
- Typecheck, lint, build y diff correctos. Tres regresiones en rojo antes del cambio y 4/4 focalizadas en verde. Integración, garantías y recuperación 80/80. Unitarias 219/222, las tres bloqueadas por IPC de tsx pasaron aparte vía Node con `--import tsx`. Playwright 15 HTTP aprobadas y 18 bloqueadas al iniciar Chromium en macOS. Navegador integrado con desplazamiento gradual y foco en la sección de destino comprobados en escritorio y móvil a 360 px.
- **Revisión pendiente.** Contrastar migración y permisos con `0013` y `0018`, rechazos en Free, P2, elegibilidad Pro y casos E2E de navegación y limpieza. No hay cobros de suscripciones ni conversión automática. WhatsApp automático y API figuran como futuros.

## Directorio y calendario públicos

**24/12/2026 · Codex implementa y verifica.** El responsable autorizó esta etapa junto al cierre local de Fase 7. Base compartida `740b821`. Se conservaron los archivos anteriores de Fase 7 y el dictamen de Gemini. Sin cambios de paquetes, esquema ni cobros.

- Menú público adaptable, alta de negocio separada de ingreso, portada y buscador, guías de uso, aranceles desde los límites de la base, FAQ y transición de tema con movimiento reducido. Ver [criterios y cartografía](IDENTIDAD_VISUAL.md). Nuevos componentes en `src/components/bookings/`, `theme-choice.tsx` y `src/app/directory.css`.
- `neighborhood.ts` y `neighborhoods.json` permiten sugerir un barrio con ubicación opcional. El filtro se aplica al confirmar la búsqueda, conserva ranking y paginación y depende del nombre del barrio informado. No mide kilómetros. La entrega posterior de aranceles fija ambos importes.
- `month.ts`, `agendaMonth` y componente de calendario. Una consulta acotada a 31 días con la función de agenda publicada por profesional y el motor de disponibilidad existente. Incluye horas habituales, excepciones, bloqueos y adicionales. La consulta de agenda manual conserva su tratamiento diario. La reserva vuelve a verificarse en la transacción.
- Typecheck, lint, build standalone y diff correctos. Integración, garantías y recuperación 79/79. Unitarias 219/222, las tres de IPC de tsx bloqueadas por macOS pasaron por separado con Node y el cargador tsx. Playwright 15/33 por HTTP, los otros 18 casos bloqueados antes de iniciar Chromium. No se verificó GPS físico. Navegador integrado con datos sintéticos en 360, 390, 430, 540, 768, 960, 1120 y 1280 px sin desborde en portada y calendario. Comprobado un día sin cupo con horario de atención y otro con siete opciones. Se simplificó después el selector y se verificó el día sin cupo en desarrollo.
- **Para Gemini.** Reauditar `F7-M01`, `F7-M02` y `F7-L01` y la interfaz pública en una sola ronda. Repetir las pruebas nativas, en particular GPS simulado de `pilot.spec.ts`, navegación y calendario en `catalog-flow.ts`. Confirmar ambos temas, acceso al directorio desde el perfil, ausencia de coordenadas en URL y conservación de adicionales entre fechas. Registrar el resultado en [REVIEW.md](REVIEW.md).

## Correcciones de Fase 7

**23/12/2026.** Gemini aprobó de forma condicionada la entrega. Pasaron 217/217 unitarias, 78/78 de integración, 28/28 E2E y 2/2 en desarrollo para `5B-L03`. El responsable autorizó las correcciones, el cierre y el trabajo visual. Se registra el cierre del alcance local por decisión humana, sin atribuir aprobación posterior a Gemini.

- `F7-M01`. La política CSP y HSTS se calculan en el proxy al ejecutar el artefacto. Los recursos estáticos y salud evitan renovar sesiones. La prueba de standalone reprodujo la ausencia de HSTS y pasó tras el cambio con ambos orígenes en el mismo build.
- `F7-M02`. Las conexiones remotas exigen un solo modo seguro. El cliente fuerza validación del certificado incluso con `require`. Probar la cadena de confianza y el nombre del pooler antes de Cloud.
- `F7-L01`. Producción aborta si se activa el entorno de créditos. El ensayo de restauración reconoce solo una línea completa de terminación de COPY. Cuatro casos sintéticos correctos y restauración con 11.475 reservas, 574 fichas, 27 adicionales y 50 reservas retiradas de la copia.
- Validación de Codex antes de la etapa visual. Los dos casos unitarios nuevos fallaron antes de corregir y luego pasaron las 30 pruebas focalizadas. 3/3 del proxy y 7/7 de HTTP standalone, typecheck, lint, build y diff correctos. La evidencia anterior de Gemini corresponde al árbol previo a estas correcciones.

## Fase 7 — Preparación local del piloto

**23/12/2026 · Codex implementa y verifica. Gemini audita el conjunto desde `740b821`.** El responsable aprobó el cierre de Fase 6 y continuar con el roadmap. Se mantiene ADR-023. No hubo cambios de dependencias, esquema, permisos de DB, política comercial ni activaciones externas.

### Revisión de cambios y riesgos

- **Arranque y pagos.** Se revisaron las rutas de configuración y sus consumidores (27 archivos de `src` con `getRuntimeEnv` y 9 con `paymentConfig`, incluidas definiciones). En la base se aceptaban roles de migración y secretos compartidos. `src/lib/env.ts` ahora los rechaza. Revisar compatibilidad del pool y validar el rol efectivo antes de Cloud. `src/modules/credits/local.ts` y `src/modules/payments/config.ts` separan la configuración de las operaciones criptográficas del proveedor. Esto corrige un 500 de Webpack por `node:crypto` en la compilación de instrumentación. Se conservan los requisitos de entorno local.
- **Portal y navegación.** `5B-L03` se reprodujo en la reauditoría previa. `ShowCredit` se entrega desactivado en HTML hasta hidratar y evita mostrar respuestas recibidas con el documento oculto. El recorrido espera habilitación y respuesta HTTP sin esperas fijas. Incluye foco al pedir y corregir OTP, destino del salto principal, etiquetas, contraste, movimiento reducido, aviso de correo desactivado y recuperación de errores en `src/app/error.tsx` y `not-found.tsx`.
- **Revisión transversal.** Barrido de archivos versionados y nuevos no ignorados en seis categorías de depuración, credenciales, controles permisivos, secretos por defecto, acceso y criptografía. Se distinguieron ejemplos y fixtures de los caminos de ejecución. Queda riesgo residual de `unsafe-inline` en CSP para Next. Validar HSTS en el artefacto con HTTPS, proxy, rol en Cloud y `R-01` antes de producción. No se repitió la caracterización separada de las limitaciones de GoTrue.
- **Operación.** [Guía del piloto](PILOT.md), dos comandos y validación compartida de URL en `tests/ops/`. No se instalaron monitores. Los indicadores son agregados locales. Requieren un operador y una política de alertas antes del piloto.

### Evidencia del implementador

| Verificación | Resultado y límites |
| --- | --- |
| Estática | Typecheck, lint, build standalone y `git diff --check` OK. En desarrollo con Webpack, 200 en salud, registro y portal tras la corrección. `npm audit --omit=dev` sin hallazgos. Auditoría completa con cuatro moderados de desarrollo ya registrados |
| Vitest | 214/217 en unitarias, incluidos 6/6 de `tests/unit/pilot.test.ts`. Tres casos de `migrator.test.ts` bloqueados por `listen EPERM` al crear IPC de tsx. Sus comprobaciones separadas con `node --import tsx` pasaron 3/3. Repetir CLI nativa |
| Integración local | Corrida inicial 77/78 con 19 avisos pendientes. El aviso válido de `notification-outbox.test.ts` quedó fuera del lote. Se asignaron prioridades 1 y 2 solo a los datos de prueba de los dos lotes, sin modificar aserciones ni lógica productiva. Segunda corrida con 13 pendientes, 78/78 entre aplicación, garantías y recuperación. Adicionalmente 19/19 en las suites de reservas y portal con `F4_HTTP` y `F5_HTTP` |
| Playwright | 12/28 pasaron por HTTP. Los 16 casos de navegador y los dos optativos de `F5B_UI=1` no iniciaron Chromium por `bootstrap_check_in` de macOS. No equivalen a una validación del recorrido. Nuevos controles en `tests/e2e/pilot.spec.ts` y ajustes en `credits-flow.ts` y `portal.spec.ts` |
| Revisión interactiva complementaria | Navegador integrado sobre standalone. Directorio, portal, ingreso y registro en 360, 390, 430 y 1280 px sin desborde horizontal ni campos visibles sin etiqueta en la comprobación DOM. Salto al contenido con Enter en las cuatro pantallas. Cambio de tema en directorio y portal. Sin errores de consola observados. Pendientes flujos autenticados y tecnologías de asistencia |
| Disponibilidad | 100 locales de 50 reservas, concurrencia 20, 100 precalentamientos y 1000 consultas al handler en proceso. Fría 220,97 ms. p50 49,72 ms, p95 76,96 ms y p99 92,76 ms. El p95 cumple el objetivo local, sin red externa |
| Operación | `pg_dump` y `pg_restore` sobre instantánea de agenda. Segundo ensayo con 11.346 reservas, 546 fichas y 25 adicionales idénticos. Baja de 50 reservas en copia temporal y recuento original intacto. Métricas con código 2 por avisos e incidencias sintéticas. Ambos comandos rechazaron el rol web con código 1 |

**Para Gemini.** Revisar el diff y archivos nuevos, el límite de entorno web, las rutas de pagos deshabilitadas y las utilidades temporales. Repetir las unitarias nativas y la suite Chromium sin reintentos en ambos perfiles según [guía](PILOT.md). Confirmar `5B-L03` en desarrollo, incluida ocultación y canje. Registrar el dictamen en [REVIEW.md](REVIEW.md). No declarar cierre ni habilitación pública.

---

## Fase 6 — Mercado Pago en pruebas locales

**Cierre local aprobado el 23/12/2026.** [Reauditoría favorable](REVIEW.md) y aprobación humana. El historial de entregas que sigue corresponde al trabajo anterior al commit `740b821`.

### Correcciones de la auditoría conjunta

**READY_FOR_GEMINI_REVIEW · 23/12/2026.** Implementa Codex, reaudita Gemini. Base `bbc50de` con entregas de 5B y 6 sin commit. [Dictamen a contrastar](REVIEW.md). La migración nueva `0021_payment_review_guards.sql` conserva `0018` a `0020`. Revisar también los módulos y pruebas sin seguimiento.

- **F6-H01.** Identificar el intento por referencia y receptor permite reconocer contracargos, devoluciones y pagos adicionales al reconectar. Un cobro nuevo requiere coincidencia de ambas generaciones con la cuenta activa. Probados el bloqueo y la purga del crédito, el rechazo de su canje y de un cobro de la generación anterior, la alerta al dueño y la devolución sin referencia de un pago ya identificado. Tres eventos históricos de prueba quedaron en cola para verificar al reconectar, sin atribuirles un estado financiero por el webhook.
- **F6-M01.** La confirmación, el recordatorio y el crédito por conflicto tardío usan la identidad vigente bloqueada en la misma transacción. Verificados los destinatarios de los tres sobres cifrados tras cambiar el correo con doble OTP.
- **F6-M02.** Se resolvieron rechazos definitivos sin pagos, incluidos los históricos. Los abandonos tienen consultas espaciadas y ventana local de 24 horas desde el vencimiento según [ADR-024](DECISIONS.md#adr-024--mercado-pago-en-entorno-sintético). Se comprobaron rechazo sin búsqueda, recuperación de timeout, error frente a resultado vacío y webhook tardío después de resolver el abandono.
- **F6-M03 y F6-L01 a L03.** Nulos del proveedor normalizados. Auditoría de restitución según el estado persistido. Índice de incidencias abiertas y redacción de `verifier`. El rechazo definitivo de una renovación invalida solo su asignación vigente. Los webhooks firmados de cuentas conocidas desconectadas se guardan antes del HTTP 200 y se verifican al reconectar. Probados con proveedor simulado.
- **5B-L03.** En `admin-mfa.spec.ts` y `catalog-flow.ts` el mensaje de registro se selecciona por rol y texto para excluir el indicador de desarrollo. Espera validación interactiva con `F5B_UI=1` en ambos perfiles.
- **Validación.** PostgreSQL 17.12, SQL aplicado dos veces en transacción de ensayo y luego migrador local dos veces, 22 migraciones. Verificadas las ACL y `search_path` de 14 funciones. Typecheck, lint, build standalone y `git diff --check` correctos. Las cuatro rutas de pago devolvieron 404 sin caché en producción. Pagos y logger 16/16, portal con HTTP 9/9.
- **Integración, garantías de identidad y recuperación.** Primera corrida 77/78. Falló `notification-outbox.test.ts` en la comprobación de entrega del aviso sintético del lote mixto (línea 1526), con 7 avisos pendientes al inicio. Compatible con la interferencia conocida `F4-L03`. Aislada 7/7. Tras verificar que no quedaban avisos vencidos en espera, repetición conjunta 78/78 sin modificar la prueba ni sus límites.
- **Límites.** Global de unitarias 208/211. Tres pruebas del migrador bloqueadas por `listen EPERM` de tsx. Comprobaciones equivalentes con `node --import tsx` 3/3. Playwright standalone 10/24, recorrido adicional de 5B 0/2. En los 16 casos de navegador, macOS bloqueó Chromium antes de navegar (`bootstrap_check_in`). Repetir estas pruebas en el entorno de Gemini. Sin conexión real al proveedor, servicios externos, nuevos paquetes ni despliegue. Sigue pendiente la revisión jurídica antes de usar datos o fondos reales.

### Entrega original de Fase 6

**READY_FOR_GEMINI_REVIEW · 23/12/2026.** Codex implementa, Gemini audita y el responsable decide el cierre. Base `bbc50de`. La entrega anterior de 5B y el dictamen de Gemini estaban sin commit. Comparar el árbol completo con la base, incluidos los nuevos archivos de ambas fases. Mantener el informe de auditoría en [REVIEW.md](REVIEW.md).

- **Decisiones.** [ADR-024](DECISIONS.md#adr-024--mercado-pago-en-entorno-sintético). Exclusivamente documentación oficial, cuentas y pagos simulados, sin instalaciones. Siguen pendientes el dictamen jurídico y la autorización para usar el proveedor externo. El flujo requiere identidad OTP sintética previa. `LOCAL_MP_SANDBOX` queda apagado.
- **Alcance.** `0020_payment_sandbox.sql`, esquema Drizzle, contexto transaccional, `src/modules/payments/`, rutas de vinculación, callback, webhook y cron. Panel del dueño, reserva y portal. OAuth con PKCE, credenciales cifradas y renovación condicionada a la misma cuenta. Hold de 15 minutos, dos esperas por DNI o IP, preferencia sin ticket, idempotencia, verificación del pago por API, conciliación, incidencias y compensación por horario ocupado.
- **PostgreSQL 17.** El migrador repitió la ejecución sin cambios, 21 registros hasta `0020`. Las seis tablas nuevas fuerzan RLS y no conceden DML al runtime ni al portal. Las 12 funciones `mp_*` fijan `search_path` vacío y deniegan ejecución directa a portal, anon y authenticated.
- **Validación.** Typecheck, lint, build standalone y `git diff --check` correctos. Integración de aplicación, garantías del proveedor de identidad y recuperación 78/78 combinadas. Dos casos HTTP adicionales de reservas y portal 2/2. Tras ampliar las comprobaciones se repitieron portal 8/8 y unitarias de instrumentación, créditos y pagos 18/18. Se probaron firma, renovación, replay, lease vencido, reversión por fallo de outbox, error de preferencia, timeout, conciliación, monto insuficiente, conflicto tardío, pago doble, contracargo, límite concurrente y desvinculación. Las cuatro rutas devolvieron 404 y no-store en standalone. Forzar la activación en producción abortó el arranque con código 1.
- **Validaciones pendientes.** Unitarias globales 206/209. Tres fallos de `migrator.test.ts` por `listen EPERM` en el IPC de tsx. Las comprobaciones equivalentes pasaron 3/3 con `node --import tsx`. Playwright 10/24, los 14 casos de Chromium bloqueados por `bootstrap_check_in` antes de navegar. Repetir las suites originales y el recorrido optativo de 5B en un equipo con permisos. Sin pruebas reales de Mercado Pago, programación externa, entrega de correo ni medición de carga.
- **Riesgos de revisión.** Verificar cambios de cuenta durante la consulta, aviso al dueño en el panel, resolución manual de incidencias, rechazo de credenciales reales y costo de conciliación. Los límites de reintentos y de siete días son de prueba. No habilitar fondos, datos reales o Fase 7.

## Fase 5B — Créditos de seña

**Dictamen previo a las correcciones del 23/12/2026.** El responsable aprobó el cierre local. Gemini informó 0 hallazgos críticos, 0 altos, 2 medios y 3 bajos. Completó las pruebas antes bloqueadas en el entorno de Codex con 203/203 unitarias y 24/24 E2E en Chromium. Verificó 40/40 de integración y 7/7 del portal con HTTP. Los escenarios adicionales de PostgreSQL reprodujeron dos casos pendientes para el cierre técnico según [AGENTS.md §2.5](../AGENTS.md#25-severidad-y-cierre).

- **5B-M01.** Al cancelar una reserva cuando el local ya está suspendido, cerrado o sin señas se genera un aviso de crédito disponible para un saldo en revisión. El transporte de prueba descarta estos mensajes.
- **5B-M02.** Definir si se posterga la baja de plan con turnos que tienen una seña o crédito comprometido. La versión auditada permitía que una restitución posterior quedara inmovilizada.
- **Siguiente fase.** Integración de Mercado Pago autorizada el 23/12/2026, sin habilitar cobros. Las observaciones `5B-L01` a `5B-L03` son opcionales.

### Correcciones autorizadas del 23/12/2026

**READY_FOR_GEMINI_REVIEW** · Codex, base `bbc50de`. Auditar los cambios desde la primera entrega, incluidos los archivos nuevos. La autorización humana permite continuar con 6 en paralelo a la reauditoría de 5B.

- `5B-M01` y `5B-M02`. Migración aditiva `0019_credit_review_guards.sql`. Los saldos en revisión carecen de código recuperable y de aviso de disponibilidad. La cancelación avisa que el saldo está en revisión. La reducción espera también a reservas comprometidas. Probadas emisión, restitución y purga tras suspensión, retención con seña o canje y aplicación posterior en otro establecimiento.
- `5B-L01` y `5B-L02`. Pegado con espacios, protección ante traducción, respuesta 404 previa a la validación específica al desactivar el entorno e índice completo de FK. Migrador aplicado dos veces, 2/2 de integración focalizada y 11/11 unitarias de créditos y notificaciones. Typecheck y lint correctos.
- `5B-L03`. Recorrido de Playwright en `tests/e2e/credits-flow.ts` con alta, cancelación, revelado y ocultación, pegado, canje y confirmación de pérdida. Requiere desarrollo local con `LOCAL_CREDIT_SANDBOX=1 APP_URL=http://127.0.0.1:3156 npm run dev -- --hostname 127.0.0.1 --port 3156`. En otra terminal con las variables de pruebas locales, ejecutar `F5B_UI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3156 npm run test:e2e -- admin-mfa.spec.ts -g "flujo completo" --workers=1 --retries=0`. En el entorno de Codex falló FSEvents, se verificó el servidor con webpack y la ruta rechazó acceso sin sesión. Ambos Chromium quedaron bloqueados antes de navegar por `bootstrap_check_in`. Repetir en el equipo del auditor.

### Entrega original

**READY_FOR_GEMINI_REVIEW** · 23/12/2026 · Implementó Codex · Audita Gemini · Base `bbc50ded6f1439bb4436891d7aac0aec5951161f`. Incluir en la revisión los archivos nuevos de `src/modules/credits/`, `src/modules/portal/session.ts`, `0018_deposit_credits.sql` y `tests/unit/credits.test.ts`.

- **Decisión y alcance.** RF-03, RF-16 a RF-19 y RF-23 en simulación local ([ADR-023](DECISIONS.md)). P3 conserva el vencimiento original. Se necesita un local de prueba habilitado por migrador, plan Ilimitado activo, aceptación del dueño, sesión OTP previamente vinculada con correo `@example.com` y aceptación del cliente. No hay credenciales, llamadas de pago ni cambios de dependencias.
- **Control técnico.** Migración ensayada dos veces con rollback y migrador ejecutado dos veces en PostgreSQL 17 local, 19 migraciones. Comprobados RLS forzada, privilegios y `search_path`. La ruta de revelado devuelve 404 y `no-store` en standalone. Revisar la separación de la reserva común y la simulada, idempotencia, sellado diferido, conservación del saldo en revisión y exclusión de avisos sintéticos del transporte.
- **Pruebas.** TypeScript, lint, compilación standalone y `git diff --check` correctos. Unitarias 200/203. Las tres de CLI impedidas por `listen EPERM` en el IPC de `tsx` pasaron en comprobaciones equivalentes con `node --import tsx`. Playwright sin reintentos 10/24. Chromium no arrancó en 14 casos por `bootstrap_check_in` de macOS. Repetir las suites nativas y verificar la UI de 5B en desarrollo antes del cierre.
- **Integración.** Última corrida conjunta de aplicación, garantías de proveedor y recuperación con `F5_HTTP=1` en verde, 77/77 en 14 archivos. Pruebas específicas de 5B con la comprobación adicional del cierre de suscripción, 2/2. Verificación SQL sin avisos simulados enviados ni copias recuperables en estados terminales. La primera corrida tuvo 76/77 por un aviso faltante en un lote compartido (antecedente F4-L03). Outbox aislado 7/7. Otra corrida tuvo 76/77 por acumulación de intentos en la IP local (429). Se aisló la IP sintética por corrida sin alterar los límites y se verificó el rechazo del intento 41. Portal con `F5_HTTP=1` 7/7.
- **Límites.** Sin incorporación inicial de clientes con pago, resolución automática de saldo en revisión, recuperación con claves antiguas ni proveedor de pagos. El cambio de versión de clave rechaza el descifrado hasta disponer de la clave correcta. Se comprobó la inmovilización del saldo por cierre de suscripción dentro de una transacción revertida y la suspensión por moderación en el flujo completo. Sin activación pública hasta revisión jurídica. Fase 6 sin iniciar.

### Criterios para la auditoría

| Caso de prueba | Resultado exigido |
| --- | --- |
| Cancelación elegible y repetición | Un derecho por reserva de origen y un aviso transaccional. El profesional solo puede cancelar antes del inicio. Probar los dos lados del límite horario del cliente. |
| Dos créditos, cinco canjes concurrentes del mismo código | Solo una reserva confirmada con el elegido. El otro crédito sigue activo. Un fallo forzado tras el canje revierte reserva, crédito y avisos. |
| Cambio de servicio, profesional y precio | Cobertura íntegra de la nueva seña en el mismo establecimiento. Rechazo si cambian el titular o el local, aunque coincida el DNI. |
| Reprogramación, restitución y vencimiento | Reprogramar conserva la cobertura. Restituir mantiene el vencimiento original. Fuera de ventana no se restituye. Al cumplirse 30 días desde la emisión no se admite canje. |
| Suspensión, cierre y reducción de plan | Preservar saldo para revisión ante suspensión o cierre. Reemplazar el bloqueo global de `0015` por una comprobación de derechos pendientes bajo el lock de cada local. Un local ajeno puede bajar de plan. |
| Privacidad y recuperación | Exigir sesión válida y pertenencia para mostrar o canjear. Verificar copia cifrada, separación entre locales, rotación de claves, purga y reintentos sin duplicar derechos ni exponer códigos. |

## Fase 5A — Portal de clientes

**Cierre del 23/12/2026.** El responsable aprobó el MVP 1A. Se verificó el inventario de la entrega respecto de `012addd`, incluidas las migraciones `0016` y `0017`, el portal y las pruebas. Se conservan las dos observaciones opcionales de Gemini. Mensaje de commit propuesto para 5A, `feat(portal): vincular y gestionar turnos sin seña mediante DNI y OTP`. El cierre funcional es independiente del commit pendiente.

**Resultado de la revisión del 22/12/2026.** Gemini verificó 200/200 unitarias, 5/5 pruebas del portal por HTTP y 24/24 E2E sin reintentos en Chromium de escritorio y móvil. El [dictamen independiente](REVIEW.md) resuelve las limitaciones de ejecución indicadas en la entrega original. Sin hallazgos bloqueantes.

### Entrega original

**READY_FOR_GEMINI_REVIEW** · 22/12/2026 · Implementó Codex · Audita Gemini · Base de comparación `012addd`. Revisar también los archivos nuevos sin seguimiento. Mientras `main` esté en `d3f024b`, el cierre anterior está en la copia local temporal `/tmp/turnos-cierre.KLU0mX2O/repo` y el paquete verificado `/tmp/turnos-cierre.KLU0mX2O/cierre.bundle`. Se ensayó su incorporación en otra copia sin alterar el trabajo de 5A.

- **Alcance.** RF-03, RF-16 y RF-23 sin pagos. `/mi-turno`, `/api/portal`, módulo y formularios de portal, proxy, comprobante y plantillas de correo. Migraciones `0016` y `0017`, esquema Drizzle y pruebas. Sin nuevas dependencias. [P3](DECISIONS.md) solo se documentó.
- **Revisar.** Verificación separada de cada reserva web o manual, denegación de acceso entre pares, límites de reenvío y respuesta uniforme. Probar uso único, dos buzones, aislamiento por rol y sesión, revocación, competencia por un horario, conservación de P1, precio y margen, invalidación de avisos y rollback. Las reservas previas sin referencia en su email requieren el código del comprobante. No hay transferencia automática si falta acceso a un buzón.
- **Base local.** Migraciones ensayadas por duplicado en transacciones revertidas y reaplicación del migrador sin cambios, 18 entradas. RLS forzada en las tres tablas privadas. Ocho funciones con `search_path` vacío y sin ejecución para `anon` ni `authenticated`. Solo el rol de portal ejecuta historial y gestión. Se comprobó la eliminación de correos legibles en los desafíos y el rechazo de un destino sustituido.
- **Pruebas.** TypeScript, lint, build standalone y `git diff --check` correctos. Unitarias 197/200. Tres casos del CLI de migración bloqueados por IPC de `tsx` con `EPERM`, controles equivalentes 3/3 con `node --import tsx`. Primera ejecución combinada 74/75 con la intermitencia conocida `F4-L03` en `notification-outbox.test.ts`, línea 1526. Cola aislada 7/7. Garantías del proveedor 3/3 y recuperación 4/4. Regresión final de aplicación 68/68, incluidas 5/5 de portal con `F5_HTTP=1`, standalone en `http://127.0.0.1:3155`, mismo entorno de aplicación y transporte externo desactivado. La prueba HTTP verifica cookies, CSRF, historial, dos verificaciones simultáneas, reprogramación, cancelación y logout.
- **Interfaz.** Playwright sin reintentos 10/24. El entorno bloqueó los 14 arranques de Chromium en `bootstrap_check_in`. El navegador integrado mostró el acceso sin desbordamiento a 360, 390 y 1280 px, respuesta uniforme y rechazo del OTP inválido. Repetir las unitarias originales y `npm run test:e2e -- --retries=0`, incluidos `portal.spec.ts` y el recorrido autenticado de `catalog-flow.ts`, antes del cierre. No se verificó envío externo ni se habilitó un modo de acceso sin OTP.

## 7. Correcciones de Fases 3 y 4

**READY_FOR_GEMINI_REVIEW** · 22/12/2026 · Implementó Codex · Audita Gemini · Base `d3f024b`. Revisión diferencial sobre el [dictamen previo](REVIEW.md). El árbol de trabajo incluye archivos nuevos sin seguimiento. Las dos decisiones de producto constan en [ADR-021](DECISIONS.md). Sin cierre, commit ni despliegue.

| ID | Cambio y evidencia para revisar |
| --- | --- |
| F4-H01 | `0015_booking_and_plan_guards.sql` exige inicio futuro en la función y en el trigger. El control de vigencia descarta avisos retroactivos. El calendario usa `canCancel`. Dos casos en `bookings.test.ts` verifican el rechazo por RPC y SQL, estado, versión, cupo y ausencia de avisos durante y después del turno. Se conserva la cancelación futura. |
| F4-H02 | `tests/e2e/catalog-flow.ts` espera la URL del cliente y la visibilidad de Notas privadas antes de recargar. Sin pausas fijas, más reintentos ni cambios de timeout. Falta validar el recorrido completo en Chromium. |
| F3-M01 | `0015` limpia las señas al aplicar la reducción P2 y corrige residuos anteriores. Dos casos en `management.test.ts` cubren Free y Pro, edición de precio y vuelta a Ilimitado sin reactivación. |
| F4-M01 | `market.ts` y `reservation.tsx` respetan el canal al listar horarios. `reserve_slot` conserva la antelación online y prohíbe el pasado en ambos canales. Pruebas en `bookings.test.ts` de unidad e integración con titular, personal, tercero y solape. |

### Verificaciones de la remediación

- PostgreSQL 17 local. Se reprodujeron los fallos antes del cambio y pasaron las cinco regresiones de integración y la unitaria nueva. Se ejecutó `0015` dos veces en una transacción revertida y se corrió el migrador dos veces en la base local, con 16 entradas. Se verificaron permisos y `search_path` de las cinco funciones. Se corrigió un servicio residual. Sin editar `0012` a `0014`.
- `typecheck`, `lint`, build standalone y `git diff --check` correctos. Sin cambios de dependencias. Vitest con configuración nativa, 195/198 unitarias. El entorno impidió abrir el socket IPC del CLI `tsx` en tres casos del migrador. Pasaron los tres controles equivalentes mediante `node --import tsx`.
- Primera ejecución combinada con `F4_HTTP=1`, 70/71. En `notification-outbox.test.ts` el aviso esperado no apareció en el lote mixto de cinco. La causa no quedó aislada. La repetición completa de aplicación pasó 64/64, incluido HTTP concurrente. Garantías del proveedor 3/3 y recuperación 4/4 en la primera ejecución.
- Playwright sin reintentos, 10 casos sin navegador aprobados y 12 bloqueados al lanzar Chromium por `bootstrap_check_in`. En navegador integrado con datos sintéticos se comprobó la nota y el bloqueo tras volver al listado, reabrir y recargar la ficha a 1280×850 y 390×844. El calendario mostró el turno en curso sin opción de cancelación.
- **Auditoría solicitada.** Verificar estos cuatro hallazgos, repetir las unitarias originales y `npm run test:e2e -- --retries=0` en standalone hasta comprobar el resultado de los 22 casos, incluyendo recuperación MFA. Revisar el lote mixto en una base de pruebas aislada. Siguen fuera del alcance las observaciones LOW y la fase siguiente.

## Entrega original de Fase 4 — Directorio y reservas sin seña

22/12/2026 · Implementó Codex · Audita Gemini · Base `d3f024b`. El árbol incluye trabajo anterior de 2.5 y 3. Revisar también los archivos nuevos sin seguimiento. Esta entrega no cierra ninguna fase.

### Alcance

- Directorio SSR en `/` con filtros combinables, prioridad del plan, paginación y acceso por horario. Perfil en `/[slug]` con contacto opcional, política, servicio por profesional, adicionales y reserva. La confirmación requiere los datos de contacto y DNI, sin alta de cuenta.
- `0014_market_and_bookings.sql`, modelos de Drizzle y módulo `bookings`. P1 por creación, idempotencia, restricciones de solape y pertenencia, validación de cambios en agenda, historial por turno y avisos cifrados dentro de la transacción. El recordatorio a 24 h es una decisión de implementación revisable. No se habilitaron cobros, créditos, acceso por DNI ni envío externo.
- El panel permite elegir día o semana, cargar turnos manuales, cancelar y registrar asistencia o ausencia. El dueño gestiona la cartera, las notas y los bloqueos, y conserva el calendario de agendas desactivadas. El personal solo accede a su agenda.
- El alcance exacto del modelo, los controles y el flujo se documentan en [DATABASE.md](DATABASE.md), [SECURITY.md](SECURITY.md), [ARCHITECTURE.md](ARCHITECTURE.md) y [ADR-020](DECISIONS.md). No hay dependencias nuevas.

### Validación local con PostgreSQL 17, Supabase Auth y Mailpit

| Comprobación | Evidencia |
| --- | --- |
| Migración y permisos | Migración probada dos veces en una transacción revertida. Aplicación local y segunda ejecución sin reaplicar, 15 entradas hasta `0014`. RLS forzada en las tres tablas. Pruebas sin contexto, dueño ajeno, personal y escritura directa. |
| Compilación y calidad | `npm run typecheck`, `npm run lint`, `npm run build` y `git diff --check` correctos. Portada y salud 200. Panel sin sesión 307. |
| Vitest | 58/58 de aplicación, 3/3 garantías de proveedor y 4/4 recuperación. Las dos caracterizaciones de limitaciones de GoTrue fallaron al reproducir R-01, concurrencia entre descarte y verificación y exceso de factores. No se modificaron las garantías ni las pruebas del proveedor. |
| Unitarias | 194/197, incluidas 17/17 nuevas. Las tres pruebas del migrador fallan al abrir el socket IPC de `tsx` con `EPERM`. Las comprobaciones equivalentes de importación y errores seguros pasaron 3/3 con `node --import tsx`. Repetir el CLI original en CI. |
| Reservas | Con barrera observada en `pg_locks` y pool de 20 conexiones, 100 intentos produjeron un alta y 99 conflictos. Al disputar el cupo 15 del plan Free entre web y recepción se aceptó uno de cinco. Las fechas de turno eran del mes siguiente. Se verificaron estado persistido, reintento, agenda en paralelo, buffer, adicionales, bloqueo, excepción, suspensión, cambio de plan, P2 y expiración sin cron. |
| HTTP real | Con `npm run dev` en `http://localhost:3000` y `F4_HTTP=1` solo en integración, 7/7 en `bookings.test.ts`. Diez POST simultáneos produjeron un 201 y nueve 409, reintento 200, origen ajeno y carga manual anónima 403. |
| Rendimiento | macOS local, Node 24.13, PostgreSQL 17.12, pool de aplicación de 10. Para repetir en la base de pruebas, usar `F4_BENCHMARK=1 TRUSTED_PROXY_MODE=reverse_proxy TRUSTED_PROXY_HOPS=1` solo en el proceso de integración y seleccionar `bookings.test.ts`. 100 locales sintéticos, 50 turnos por local, 100 consultas de calentamiento y 1.000 medidas, concurrencia 20. Entrada al handler GET hasta respuesta, con validación, limitador, SQL y cálculo de horarios, sin red exterior ni compilación de Next. Primera consulta 67,54 ms, p50 44,32 ms, p95 56,11 ms y p99 61,35 ms. Objetivo p95 inferior a 150 ms. Se suspendieron los locales de ensayo. |
| Índices | `EXPLAIN (ANALYZE, BUFFERS)` utilizó `bookings_no_overlap` y `bookings_offer_idx` para ocupación, `bookings_month_idx` para el recuento y `bookings_agenda_idx` para calendario. |
| Interfaz | Reserva pública registrada con datos sintéticos desde el navegador integrado, verificada en PostgreSQL y cancelada al finalizar. Portada y formulario sin desbordamiento horizontal a 360, 390, 430 y 1280 px. Se comprobó selección por teclado, foco visible y ambos temas en portada. Playwright detectó 22 casos y pasaron los 10 ejecutables sin navegador. Chromium abortó con `bootstrap_check_in` al abrirlo. Quedan 12 casos de navegador, incluido el recorrido privado ampliado, y la revisión completa de accesibilidad. |

### Solicitud original de revisión independiente

1. Comprobar que ni el directorio ni las rutas de confirmación revelen PII privada, que los permisos SQL se mantengan al cambiar de agenda y que las solicitudes repetidas no dupliquen avisos. Revisar la matriz de estados, RLS y los bloqueos de P1 y P2. Se hizo la comprobación interna de los seis grupos de valores inseguros por defecto. La revisión diferencial independiente corresponde a Gemini.
2. La FK compuesta de avisos controla las nuevas referencias. En esta base se detectaron 38 avisos históricos con identificadores sintéticos previos a reservas. No se eliminaron ni reasignaron. `notification_booking_fk` queda sin validar para ese histórico. Verificar la validación automática en base limpia y acordar el tratamiento de los datos locales antes de validar aquí.
3. Repetir CLI y E2E en un entorno compatible. Probar alta manual desde el panel y la cartera privada con navegador. Revisar los límites de abuso y la anticipación del recordatorio antes del piloto. R-01 sigue abierto. Quedan pendientes restauración, retención, SMTP, programador y pruebas con servicios externos antes de utilizar datos reales.
4. Mantener el alcance de revisión anterior indicado debajo. Registrar hallazgos en `docs/REVIEW.md`. Esperar autorización humana para corregirlos, cerrar, hacer commit o iniciar 5A.

---

## Entrega anterior de Fases 2.5 y 3

**READY_FOR_GEMINI_REVIEW** · 17/12/2026 · Implementó Codex · Audita Gemini · Base `d3f024b`. Se entrega la fase completa por autorización humana. La aprobación de cierre queda pendiente de las comprobaciones indicadas, del dictamen y de la decisión del desarrollador.

### Correcciones sobre el [informe de Gemini](REVIEW.md)

| ID | Cambio y verificación pendiente |
| --- | --- |
| 2.5-H01 | Playwright busca la alerta dentro del formulario de alta. Conserva la comprobación de foco, el enlace reservado, la corrección y el alta. Repetir escritorio y móvil. |
| 2.5-M01 | `0012_management_guards.sql` exige contexto de lote exclusivo, sin actor ni portal. El repositorio usa `runWithPlanReductionContext` y timeout local de 5 s. Hay pruebas de rechazo, aplicación y limpieza tras confirmar o revertir. |
| 2.5-M02 | El administrador debe informar un cierre futuro cuando falte o haya vencido. Una fecha futura vigente se conserva. La base y el panel usan el reloj de PostgreSQL. |
| 2.5-M03 | Se conserva la categoría inactiva cuando no cambia. Altas y reasignaciones validan categoría activa bajo bloqueo. |
| 2.5-L01 | Correo del destinatario normalizado y detección de loopback compartida. |
| 2.5-L02, L03 | Pendiente opcional desacoplar Geist de la ruta privada de Next. Se amplió el recorrido E2E de moderación, plan, agenda y elección de profesional. `0012` comprueba qué roles existen, pero la instalación inicial de `0011` sigue requiriendo los roles de Supabase. Se preservó intacta la migración aplicada. |

### Fase 3 · RF-06 a RF-10

- Panel protegido `/cuenta/establecimientos/[local]`. El dueño administra servicios, adicionales, asignaciones, precios y duraciones por profesional, reglas del local y nuevas agendas según el plan. Crear un servicio lo asigna a la agenda seleccionada. Desactivarlo conserva el registro. Solo un local aprobado con Ilimitado activo puede configurar una seña. Queda constancia de la confirmación en la auditoría, sin cobro ni activación de la política legal futura.
- El personal gestiona sus franjas, excepciones y bloqueos según [SECURITY.md §2](SECURITY.md). El dueño puede gestionar todas las agendas del local. `0013_catalog_and_schedule.sql` añade siete tablas con RLS forzada, claves compuestas y exclusiones de solapamiento. El repositorio revalida el alcance después de adquirir los bloqueos, controla versiones, limita los reintentos y registra los cambios en la misma transacción. Ver [DATABASE.md](DATABASE.md).
- La consulta privada usa una instantánea consistente y el motor de [ARCHITECTURE.md §4](ARCHITECTURE.md). Incluye precio, seña estimada, margen, adicionales, jornadas cortadas, excepciones, bloqueos, antelación y zona IANA. El motor acepta reservas y retenciones como entrada. La persistencia y revalidación al reservar corresponden a Fase 4.
- Sin dependencias nuevas, commits, push ni despliegues. Revisar los nuevos archivos con `git status --short --untracked-files=all` además de `git diff`. Las propuestas anteriores en `generated_images/` quedan fuera de la entrega.

### Validación del implementador y límites

| Control | Resultado |
| --- | --- |
| TypeScript estricto, ESLint, build standalone, `git diff --check` | Pasaron localmente. |
| Vitest unitario con configuración nativa | **177/180**. **28/28** en catálogo y motor. Incluye el criterio 3, medianoche, cambios de huso, corte, duplicación de ocupaciones, vigencia de retenciones y comparación con un barrido minuto a minuto. Tres lanzamientos del CLI en `migrator.test.ts` fallaron por `listen EPERM` en el socket de `tsx`. Las tres comprobaciones equivalentes con `node --import tsx` pasaron, sin modificar la suite. |
| PostgreSQL 17.12 local | `0012` y `0013` ejecutadas dos veces en una transacción revertida. Pruebas con datos sintéticos y `SET LOCAL ROLE` para migrador y app, en sesión local de administración. Se comprobaron M01–M03, aislamiento entre dos locales y dos agendas, edición del personal, rechazo de FK cruzada, franjas solapadas, reglas de seña, horarios especiales, bloqueos y vista previa. Se verificó también la transacción de lectura repetible. Sin cambios persistentes de esquema ni de permisos. Las pruebas con roles de conexión independientes y concurrencia siguen pendientes. |
| Interfaz | Se inspeccionaron los componentes renderizados con datos sintéticos en escritorio y a 360, 390 y 430 px, ambos temas, foco de teclado y consulta con un adicional. El adicional pasó el servicio de 45 a 55 min y descartó el último inicio de cada franja. Esta inspección no cubrió la sesión real ni las acciones de escritura en navegador. |
| Rendimiento | Medición orientativa de 1.000 consultas en memoria con una agenda, dos franjas especiales, un adicional y un bloqueo. p95 de 0,111 ms. Pendiente el criterio 12 con SQL, 100 locales, reservas y concurrencia cuando exista la persistencia de Fase 4. |
| Integración y E2E | La validación del entorno detuvo las 10 suites de aplicación antes de los **52 casos**. Playwright enumeró **22 casos**. El arranque real quedó bloqueado por ausencia de `DATABASE_URL`. Esta sesión carece de variables locales de runtime, credenciales separadas de los roles y acceso al socket de Docker. No se cambiaron contraseñas ni se omitieron controles. |

### Actualización del entorno local del 17/12/2026 · previa a la auditoría

Se resolvió `startup.runtime_env_invalid` en la máquina del desarrollador. Las credenciales locales de los roles de app y migración se regeneraron y guardaron separadas en los archivos ignorados por Git, con permisos 0600. El transporte externo sigue deshabilitado. Se aplicaron `0012` y `0013` con el migrador aislado mediante `node --env-file=.env.migration.local --import tsx src/db/migrate.ts`. La segunda ejecución conservó las 14 migraciones. Evitar regenerar estos secretos en cada prueba.

Next.js arrancó en desarrollo con Turbopack y la opción de sondeo para entornos sin FSEvents. Portada, login, registro y salud respondieron 200. Cuenta y establecimientos sin sesión redirigieron a login. Pasaron **5/5** casos de `tests/integration/catalog.test.ts` con los roles locales, Auth y Mailpit. La limitación de variables de la tabla anterior corresponde al ensayo inicial. Sigue pendiente la validación integral independiente.

### Solicitud de auditoría única a Gemini

1. Verificar las correcciones de 2.5 y su impacto, y auditar en conjunto toda la Fase 3. Priorizar RLS de agenda y rangos, permisos de personal, versiones obsoletas, carreras de plan, horas y excepciones, cálculo de precio y fronteras horarias.
2. En la base local de pruebas con credenciales separadas según [README.md](../README.md), aplicar las migraciones desde `0011` con `npm run db:migrate` y repetir. Verificar las 14 entradas, la ausencia de privilegios residuales, `npm run test:unit`, `npm run test:integration:app` y `npm run test:e2e` en ambos perfiles. Mantener el transporte externo deshabilitado. No introducir secretos de migración en el servidor web.
3. Emitir el dictamen sin editar la implementación. Registrar el resultado de las correcciones y cualquier hallazgo en `docs/REVIEW.md`. No cerrar, hacer commits ni iniciar Fase 4.

### Entrega inicial de Fase 2.5 · histórico previo a la auditoría

#### Alcance y decisiones

- En `/cuenta/establecimientos/nuevo`, el titular confirmado registra la primera agenda y un establecimiento Free en revisión. El alta web, la membresía, la suscripción, la auditoría y el aviso cifrado al Admin comparten transacción. Límite técnico de 10 intentos por hora y cuenta. Sin destinatario se rechaza el alta. Con transporte deshabilitado solo se permite la prueba local.
- `/admin/establecimientos` requiere MFA AAL2 y permite consultar métricas por estado, buscar, moderar, suspender, reactivar y asignar planes. `/admin/categorias` permite alta, edición y desactivación reversible. Las mutaciones controlan la versión de la fila y registran auditoría atómica.
- P2 usa `0011_establishment_management.sql`. El dueño elige agenda en `/cuenta/establecimientos`. La reducción se efectúa tras el cierre con el primer lote elegible de `POST /api/internal/cron/plan-reductions` o por acción de Admin AAL2. Los detalles de bloqueo y la protección previa a créditos están en [DATABASE.md](DATABASE.md). Sin ventas, turnos, señas, directorio ni servicios de la Fase 3.
- Interfaces «Bahía» en ambos temas. Sin nuevas dependencias. Para revisar también los archivos nuevos consultar `git status --short --untracked-files=all` además del diff. Las cuatro propuestas anteriores de `generated_images/` quedan fuera del alcance.

#### Evidencia local y limitaciones

- Pasaron TypeScript estricto, ESLint, `next build` standalone sin secretos y `git diff --check`.
- Vitest unitario con configuración nativa, **148/151**, incluidas las **11/11** pruebas nuevas. Las tres fallas de `tests/unit/migrator.test.ts` se originan en `listen EPERM` del socket de `tsx`. Las tres comprobaciones equivalentes con `node --import tsx` pasaron por separado.
- PostgreSQL 17.12 local. Se ensayó `0011` dos veces dentro de una transacción revertida. Se comprobaron permisos, índices de FK, alta y rollback por aviso inválido, aislamiento entre dos titulares, MFA, moderación con versión desactualizada, métricas, baja de categoría, elección de agenda, control de cupo, aplicación manual e interna, repetición y bloqueo ante una tabla de créditos simulada. Se usó `SET LOCAL ROLE` en transacciones de prueba con permisos transitorios y `session_user=postgres`. No se persistieron la migración, los registros de prueba ni los permisos. Falta verificar con las conexiones independientes del runtime y el migrador.
- Servidor standalone con configuración sintética. Las cuatro páginas privadas dieron 307 al login sin caché, el cron sin autorización dio 401 y con BD indisponible dio 503 sin exponer información. Revisión visual con HTML de los componentes y datos simulados a 360, 390, 430 px y escritorio en ambos temas. Se verificó el foco de teclado del selector de plan.
- **Bloqueos de entorno.** Las nueve suites de integración de aplicación se detuvieron en la validación de entorno antes de ejecutar los 44 casos, incluidos cinco nuevos. Faltan variables locales de runtime y migrador. Se enumeraron 22 pruebas E2E con pasos nuevos en los dos flujos de MFA. Chromium de Playwright fue bloqueado por macOS al abrir el puerto Mach. Sin validación E2E autenticada ni ensayos de concurrencia entre conexiones. No se habilitaron Resend ni un programador externo.

### Entrega anterior de la Fase 2.4 — cerrada

- **Fase:** `Fase 2.4` (Remediación focalizada de `2.4-H02` y `2.4-H04` de la segunda auditoría en [docs/REVIEW.md](REVIEW.md); los otros 6 hallazgos están aprobados)
- **Estado.** Cierre aprobado por el desarrollador humano tras el dictamen favorable de Codex. Los ocho hallazgos quedaron resueltos. Se conserva la evidencia de la última entrega de Gemini.
- **Commit base:** `743d3bc` (Fase 2.3 cerrada y commiteada localmente sin push; `0008`–`0010` intactas sin nuevas migraciones ni dependencias)
- **Alcance implementado en esta ronda (exclusivamente `2.4-H02` y `2.4-H04`):**
  - **`2.4-H02` (revalidación post-renovación en `src/modules/notifications/dispatcher.ts`):** Tras `await renewNotificationLease(...)` con respuesta `renewed: true`, el despachador vuelve a consultar `nowFn()` (sin `await` intermedio antes de HTTP) y comprueba los tres límites: (a) caducidad (`expiresAt <= postRenewalNowMs + safetyMarginMs` → `cancelled` condicionado a `claimToken`), (b) ventana de 24 h en reintentos (`RETRY_PAST_IDEMPOTENCY_WINDOW` → `dead_letter` + `requiresManualReview: true` condicionado a `claimToken`) y (c) margen efectivo devuelto en `renewal.leaseUntil` (incluyendo `null`/inválido → `retry` seguro con `PRE_HTTP_LEASE_MARGIN_INSUFFICIENT`, `retryAfterSeconds: 5` y fencing por `claimToken`, sin sobrescribir a otro trabajador si `applied: false`). Con margen suficiente en los tres límites, sale exactamente un envío HTTP.
  - **`2.4-H04` (eliminación de abandono por `seenIds` en `src/modules/notifications/dispatcher.ts`):** Se eliminó el corte post-reclamo por `seenIds`, de modo que cada reclamo confirmado por PostgreSQL dentro del límite `maxItems` se procesa y finaliza completamente (incluyendo reintentos habilitados nuevamente dentro de un lote lento, preservando `Idempotency-Key`, evitando filas abandonadas en `processing` y manteniendo exactitud de contadores).
  - **Ajuste auxiliar detectado en integración (`src/modules/notifications/outbox.repo.ts`):** Al omitirse `scheduledFor` en `enqueueNotificationInTransaction`, se envía `NULL` para usar `COALESCE(p_scheduled_for, now())` de PostgreSQL en lugar de `new Date()` de Node, evitando que un desfase de milisegundos entre reloj de Node y PostgreSQL impida reclamar de inmediato filas recién encoladas.
- **Pruebas ejecutadas y cantidades (local, PostgreSQL 17.12 + GoTrue `v2.199.0` + Mailpit + stub HTTP Resend en `127.0.0.1`):**
  - `typecheck`, `lint`, `db:migrate` (×2, `11` migraciones idempotentes), `ADR-014` (×2), `build` standalone limpio sin credenciales y `git diff --check`: **OK**.
  - **208/208 pruebas automatizadas en verde (`0` fallidas, `0` omitidas, `0` fugas de secretos):**
    - `140` `test:unit` (`21` archivos; `+9` en `tests/unit/notifications-dispatcher.test.ts` cubriendo renovación demorada cruzando por separado `leaseUntil`, `leaseUntil` con otro worker ganando por fencing, `expiresAt`, ventana de 24 h a 62/63 s, escenario combinado 15 s/14 s/18 s, `leaseUntil: null`, margen suficiente con 1 envío único, y el escenario `2.4-H04` de 32 s con `maxAttempts = 2` y mensaje posterior en `limit: 10` y `limit: 6`).
    - `39` `test:integration:app` (`8` archivos; `+1` test en `tests/integration/notification-outbox.test.ts` validando `2.4-H02` y `2.4-H04` contra PostgreSQL 17 real: recuperación post-renovación a `pending`, cancelación + purga OTP por `expiresAt`, `dead_letter` + revisión manual por ventana de 24 h, renovación real con espera de 2,2 s y 1 envío único, y escenario de 32 s con re-reclamo real, 2 intentos HTTP con misma `Idempotency-Key` y despacho del mensaje posterior).
    - `3` `test:provider:guarantees`, `4` `test:recovery` y `22` `test:e2e` desktop + mobile.
- **Limitaciones y riesgos pendientes:**
  - Sin cambios respecto a la ronda anterior: entrega real externa y programador externo (`H-05`) permanecen deshabilitados (`EMAIL_TRANSPORT_MODE=disabled`), validador real de reserva en Fase 4, y pendientes arrastrados (`R-01`, GitHub Actions remoto, Supabase Cloud, inventario MFA diferido, `2.3-L01`/`2.3-L02` y 4 avisos `moderate` solo en dev).
- **Áreas revisadas por Codex en la última ronda:** `src/modules/notifications/dispatcher.ts`, `src/modules/notifications/outbox.repo.ts`, `tests/unit/notifications-dispatcher.test.ts` y `tests/integration/notification-outbox.test.ts`.

---

## 8. Historial de handoff

| Fecha | Emisor → Receptor | Alcance | Estado |
| :--- | :--- | :--- | :--- |
| 2026-12-15 | Antigravity → Humano / Codex | Planificación original de Fase 0 | Revisada |
| 2026-12-15 | Codex → Humano / Antigravity | Fase 0.1 sobre base Git `39ccbe9`. Correcciones documentales y criterios de aceptación. | Aprobada |
| 2026-12-16 | Codex → Humano / Antigravity | Auditoría final de Fase 1. Dictamen técnico favorable; commit local `821bba4`. | Cerrada |
| 2026-12-16 | Codex → Humano / Antigravity | Auditoría final de Fase 2.1 (`05bdbcd`) y análisis de Fase 2.2. | Fase 2.1 cerrada |
| 2026-12-17 | Codex → Humano / Antigravity | Dictamen favorable de cierre local de Fase 2.2 (`MEDIUM-06` resuelto en `docs/REVIEW.md`, commit local `7a1bfef`). | **Fase 2.2 cerrada y aprobada** |
| 2026-12-17 | Antigravity → Codex / Humano | Fase 2.3 sobre base `7a1bfef`: migración `0005` multi-tenant + `FORCE RLS` + FKs compuestas + repositorios/contexto (`168/168` pruebas en verde). | Revisada (`4` hallazgos en `docs/REVIEW.md`) |
| 2026-12-17 | Codex → Humano / Antigravity | Auditoría 1 Fase 2.3 (`2.3-H01..03`, `2.3-M01` registrados en `docs/REVIEW.md`). | Pendiente de correcciones |
| 2026-12-17 | Antigravity → Codex / Humano | Remediación Fase 2.3 (`0006`–`0007`, auditoría atómica en TX, serialización `FOR SHARE`/`FOR UPDATE` + CLI, protección `deposit_policy_*`, `can_access_professional` estricto; `174/174` pruebas en verde). | Revisada |
| 2026-12-17 | Codex → Humano / Antigravity | Dictamen favorable de cierre local de Fase 2.3 (`2.3-H01..03` y `2.3-M01` verificados; `2.3-L01..02` como deuda técnica no bloqueante; commit local `743d3bc`). | **Fase 2.3 cerrada y aprobada** |
| 2026-12-17 | Antigravity → Codex / Humano | Fase 2.4 sobre base `743d3bc`: migraciones `0008`–`0009` (`notification_outbox`), transporte Resend HTTP nativo (`ADR-018`), despachador recuperable, endpoints cron/dead_letter (`192/192` pruebas en verde). | Revisada (`7` hallazgos en `docs/REVIEW.md`) |
| 2026-12-17 | Codex → Humano / Antigravity | Auditoría 1 Fase 2.4 (`2.4-H01..H03`, `2.4-M01..M04` registrados en `docs/REVIEW.md`). | Pendiente de correcciones |
| 2026-12-17 | Antigravity → Codex / Humano | Remediación 1 Fase 2.4 (`0010`, reclamo fila a fila + `renew_notification_lease`, purga `CHECK`/trigger OTP, aislamiento sobres corruptos, bloqueo versión sin validador, clasificación `409`, contrato estricto CLI; `198/198` pruebas en verde). | Revisada (`2` hallazgos abiertos) |
| 2026-12-17 | Codex → Humano / Antigravity | Auditoría 2 Fase 2.4 (6 hallazgos aprobados; abiertos `2.4-H02` y `2.4-H04` en `docs/REVIEW.md`). | Pendiente de correcciones |
| 2026-12-17 | Antigravity → Codex / Humano | Remediación 2 Fase 2.4 (`2.4-H02` revalidación post-renovación con reloj fresco y `renewal.leaseUntil`; `2.4-H04` proceso completo de reclamos válidos sin corte `seenIds`; `outbox.repo.ts` `scheduled_for` vía `now()` de PG; `208/208` pruebas en verde). | **`READY_FOR_CODEX_REVIEW`** |
| 2026-12-17 | Codex → Humano | Dictamen favorable de la tercera auditoría de Fase 2.4. Ocho hallazgos resueltos. | Cierre aprobado |
| 2026-12-17 | Humano → Codex y Gemini | Intercambio de roles aprobado bajo el protocolo V2. Codex asume dirección técnica e implementación y Gemini asume la auditoría independiente en las próximas entregas. | Vigente |
| 2026-12-17 | Humano → Codex | Aprobación del cierre de Fase 2.4 y autorización del commit local sin push. La Fase 2.5 queda pendiente de autorización. | **Fase 2.4 cerrada** |
| 2026-12-17 | Humano → Codex | Inicio autorizado de la Fase 2.5, con P2 y la identidad visual «Bahía» aprobadas. | En desarrollo |
| 2026-12-17 | Codex → Gemini | Alta, moderación, categorías y planes en la base `d3f024b`. Validación parcial y pruebas pendientes detalladas en §7. | `READY_FOR_GEMINI_REVIEW` |
| 2026-12-17 | Gemini → Codex / Humano | Auditoría de la Fase 2.5 registrada en [REVIEW.md](REVIEW.md). | Cierre no aprobado |
| 2026-12-17 | Humano → Codex | Correcciones de 2.5 y desarrollo completo de Fase 3 sin revisiones intermedias. | Autorizado |
| 2026-12-17 | Codex → Gemini | Revisión conjunta de remediación 2.5 y Fase 3, con evidencia y límites registrados en §7. | READY_FOR_GEMINI_REVIEW |
| 2026-12-22 | Gemini → Humano | Reauditoría de las correcciones de 2.5, 3 y 4. Dictamen en [REVIEW.md](REVIEW.md). | Favorable, pendiente de aprobación humana |
| 2026-12-22 | Humano → Codex y Gemini | Aprobada la operación por fase con revisión diferencial, reauditoría dirigida y entregas por repositorio. | Vigente según [AGENTS.md](../AGENTS.md) |
| 2026-12-22 | Humano → Codex | Cierre local de 2.5, 3 y 4 y autorización de Fase 5 con sus requisitos previos. | Commit local autorizado |
| 2026-12-22 | Codex → Gemini | Portal 5A sin seña y política P3 documentada. 5B queda pendiente por decisión del responsable. | READY_FOR_GEMINI_REVIEW |
| 2026-12-22 | Gemini → Humano | Auditoría favorable de 5A y verificación del paquete de cierre de 2.5 a 4. | Pendiente de aprobación humana |
| 2026-12-23 | Humano → Codex | Cierre aprobado del MVP 1A y continuidad hacia créditos de seña. | 5A cerrada |
| 2026-12-23 | Humano → Codex | Revisión jurídica diferida para desarrollo sintético local según ADR-023. | Sin habilitación pública |
| 2026-12-23 | Codex → Gemini | Créditos, reservas y cancelaciones de 5B contra `bbc50de`. | READY_FOR_GEMINI_REVIEW |
| 2026-12-23 | Gemini → Humano | Auditoría independiente de 5B en [REVIEW.md](REVIEW.md). | Condicionada a 5B-M01 y 5B-M02 |
| 2026-12-23 | Humano → Codex | Aprobación humana del cierre local de 5B. | Registrada, con condiciones técnicas pendientes |
| 2026-12-23 | Humano → Codex | Autoriza corregir 5B e iniciar Fase 6 solo con documentación oficial de la API. | Entorno sintético |
| 2026-12-23 | Codex → Gemini | Correcciones 5B-M01, M02, L01 a L03 y circuito de pagos local. Base `bbc50de`. | READY_FOR_GEMINI_REVIEW |
| 2026-12-23 | Gemini → Humano | [Dictamen conjunto](REVIEW.md) favorable en 5B y condicionado en 6. | 5B cerrada localmente |
| 2026-12-23 | Codex → Gemini | Correcciones autorizadas F6-H01, F6-M01 a M03, F6-L01 a L03 y 5B-L03. | READY_FOR_GEMINI_REVIEW |
| 2026-12-23 | Gemini → Humano | Reauditoría de Fase 6 favorable. `5B-L03` opcional sigue abierto. | [Dictamen](REVIEW.md) |
| 2026-12-23 | Humano → Codex | Aprueba el cierre local de Fase 6 y la continuación con Fase 7. | Base `740b821` |
| 2026-12-23 | Codex → Gemini | Preparación local de Fase 7. Repetir pruebas bloqueadas por el entorno. | READY_FOR_GEMINI_REVIEW |
| 2026-12-23 | Humano → Codex | Autoriza corregir el dictamen condicionado de la Fase 7, su cierre local y la mejora de interfaz pública. | Sin autorización de despliegue |
| 2026-12-24 | Codex → Gemini | Remediación de Fase 7 y [directorio y calendario públicos](#directorio-y-calendario-públicos). | READY_FOR_GEMINI_REVIEW |
| 2026-12-27 | Gemini → Codex / Humano | Continuidad de producción y piloto privado desde `ae289fd` (`32afead` + entrega SEO/Open Graph/plantillas Auth en español, `02-cron-jobs.sql`, coherencia comercial, auditoría solo lectura de `turnosbahia-prod` y guía `nic.ar → Cloudflare Free`). | **`READY_FOR_CODEX_REVIEW`** |
