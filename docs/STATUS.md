# Estado del Proyecto y Handoff — Turnos Bahía

Documento vivo de seguimiento de etapa actual, tareas completadas, auditorías, dependencias, riesgos y coordinación entre **Antigravity (Gemini)** y **Codex (GPT)**.

- **Última actualización:** 2026-12-17
- **Responsabilidades vigentes desde el 2026-12-17.** Codex dirige la arquitectura, implementa, prueba y documenta. Gemini en Antigravity audita de forma independiente. El desarrollador humano decide el alcance y aprueba cada fase. La próxima entrega de Codex se marcará `READY_FOR_GEMINI_REVIEW`.
- **Etapa actual.** Fase 2.4 cerrada y aprobada el 17 de diciembre de 2026. Gemini implementó las notificaciones y Codex completó la auditoría independiente antes del intercambio de roles. Fase 2.5 pendiente de autorización.
- **Estado de Git.** Cierre local de Fase 2.4 sobre la base `743d3bc`. Sin push ni despliegue.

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

### Pendientes antes de fases posteriores / producción
- **Riesgo conocido `R-01` (abierto, decisión definitiva antes de despliegue comercial):** `gotrue:v2.199.0` no es atómico ante llamadas directas fuera de Turnos Bahía (`provider-gotrue-limitations.test.ts`). Mitigado dentro de la aplicación por `ADR-017`/`0004`, cookies `HttpOnly` server-only y CSP; monitoreado manualmente vía `.github/workflows/provider-limitations.yml`.
- **Validación remota de GitHub Actions:** pendiente de primer push/ejecución remota autorizada sobre runners `ubuntu-latest`.
- **Validación en Supabase Cloud (pendiente antes de despliegue productivo):** verificar `ADR-014`, migraciones `0003`–`0010` y replicar `supabase/config.toml` (`max_enrolled_factors = 2`, política de contraseñas) en Supabase Cloud; **no se afirma compatibilidad Cloud sin prueba directa previa a producción** (ver [docs/DECISIONS.md](DECISIONS.md)).
- **Inventario histórico de factores verificados:** diferido por decisión explícita (detección de sustitución externa 1-a-1 entre operaciones cerradas).
- **`P1` (antes de Fase 4):** Ratificación de criterio de cómputo de cupo mensual (ver [docs/PRODUCT.md](PRODUCT.md) §3.1).
- **`P2` (antes de cambios de plan en Fase 2.3+):** Ratificación de política de downgrade de planes y agendas activas.
- **`P3` + revisión jurídica (antes de Fase 5B):** Ratificación comercial y dictamen legal sobre créditos y cancelaciones con seña.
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
| H-01 | [Seguridad §3](SECURITY.md) | Pendiente (Fase 5A): probar historiales separados y recuperación. |
| H-02 | [Base de datos §6](DATABASE.md) | **Validado en Fases 1, 2.1, 2.2 y 2.3** (`profiles`, `audit_logs`, `categories`, `plans`, `establishments`, `establishment_subscriptions`, `professionals`, `establishment_members` con `FORCE RLS`, bloqueo Data API y limpieza tras `COMMIT`/`ROLLBACK` en `max: 1`). Continuar sobre tablas de agenda/reservas en Fase 3+. |
| H-03 | Base de datos §3.6 | **Validado en Fase 2.3** para `professionals (establishment_id, id)` y FK compuesta en `establishment_members` (`23503` ante cruce de local). Extender a catálogo, horarios y reservas en Fases 3–4. |
| H-04 | Seguridad §2 | **Validado en Fases 2.2 y 2.3** (RBAC centralizado, `validateActorContext`, aislamiento anti-IDOR entre 2 locales y entre 2 agendas `staff` del mismo local en BD + app, fail-closed al desactivar profesional). |
| H-05 | [Arquitectura §§7–8](ARCHITECTURE.md) | **Contrato y ejecutor local validados en Fase 2.4 (`ADR-018`)**: `POST /api/internal/cron/notifications` protegido con `CRON_SECRET` en tiempo constante + ejecutor CLI local `src/db/run-notifications-worker.ts` desacoplado de Vercel Hobby. **Pendiente antes de entrega real:** aprovisionar el programador externo (p. ej. Supabase Cron) y credenciales Resend autorizadas en staging/producción. |
| H-06 | Base de datos §4.2 | Pendiente (Fase 3/4): probar carreras entre modificaciones y reservas (`btree_gist` validado en Fase 1). |
| H-07 | Arquitectura §5.1 | Pendiente (Fase 5B): probar dos créditos y reversión completa. |
| H-08 | Seguridad §3.2 | Pendiente (Fase 5B): verificar descifrado autorizado y purga. |
| H-09 | Arquitectura §6 | Pendiente (Fase 6): simular eventos interrumpidos y repetidos. |
| H-10 | Arquitectura §6 | Pendiente (Fase 6): conciliar pagos tardíos, dobles y reversos. |
| H-11 | [Producto §4.3](PRODUCT.md) | Pendiente (previo a Fase 5B): revisión jurídica. |
| M-01 | Producto §3.1 | Pendiente (previo a Fase 4): ratificar P1. |
| M-02 | Producto §3.1 | Pendiente (previo a cambios de plan en Fase 2.3+): ratificar P2. |
| M-03 | Arquitectura §5.4 | Pendiente (Fase 4): probar transiciones válidas y denegadas. |
| M-04 | Producto §3.1 | Pendiente (previo a Fase 5B): ratificar P3. |
| M-05 | Base de datos §3.6 | **Validado en Fases 2.1, 2.2 y 2.3** para `profiles`, `rate_limit_buckets`, `recovery_authorizations`, `audit_logs`, `mfa_operations` y las 6 tablas multi-tenant (`0005`); continuar en catálogo/reservas en Fases 3–4. |
| M-06 | Arquitectura §7 | **Validado en Fase 2.4 (`notification-outbox.test.ts`, `ADR-018`)**: caída del proveedor (`503`/`500`) + reintento exponencial con misma `Idempotency-Key`, cuota agotada (`429` + `Retry-After` + alerta), pérdida de worker + fencing `claim_token`, descarte sin reenvío de OTP vencido/recordatorio obsoleto, abandono >24 h a `dead_letter` con revisión manual y exposición saneada solo para Admin AAL2. Extender con validaciones de versión de reserva real en Fase 4. |
| M-07 | Arquitectura §9 | Pendiente (previo a producción): verificar precios, margen y consumo real. |
| M-08 | Seguridad §5.1 | Pendiente (previo a datos reales): aprobar plazos de retención. |
| M-09 | Seguridad §2.1–2.2 | **Cerrado en entorno local/CI (Fases 2.1 y 2.2):** confirmación obligatoria (Mailpit), renovación concurrente, recuperación atómica irreversible, logout resiliente, MFA TOTP obligatorio `AAL2` + respaldo y coordinación MFA (`0004`). **Pendiente:** SMTP Resend y validación Cloud previos a usuarios externos. |
| L-01 | Base de datos §5 | Pendiente (Fase 2.3–4): revisar índices con planes de ejecución (`EXPLAIN`). |
| L-02 | [Requisitos §3.13](REQUIREMENTS.md) | **Validado en Fase 2.3** (`RESERVED_ESTABLISHMENT_SLUGS` + `CHECK` en `public.establishments` + `UNIQUE (slug)` en PostgreSQL y Zod). Extender a E2E de alta en Fase 2.5. |
| L-03 | [Decisiones](DECISIONS.md) | Pendiente (previo a producción): verificar límites de portabilidad y rendimiento (incluye validación Cloud de `ADR-014`). |

---

## 7. Entrega técnica de la Fase 2.4 — cerrada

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
  - Sin cambios respecto a la ronda anterior: entrega real externa y programador externo (`H-05`) permanecen deshabilitados (`EMAIL_TRANSPORT_MODE=disabled`), validador real de reserva en Fase 4, y pendientes arrastrados (`P2`, `R-01`, GitHub Actions remoto, Supabase Cloud, inventario MFA diferido, `2.3-L01`/`2.3-L02` y 4 avisos `moderate` solo en dev).
- **Áreas revisadas por Codex en la última ronda:** `src/modules/notifications/dispatcher.ts`, `src/modules/notifications/outbox.repo.ts`, `tests/unit/notifications-dispatcher.test.ts` y `tests/integration/notification-outbox.test.ts`.
- **Siguiente fase.** Fase 2.5 pendiente de autorización. Incluye la interfaz de alta de establecimientos y el panel administrativo de moderación, categorías y planes. Ratificar [P2](PRODUCT.md) antes de implementar cambios de plan.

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
