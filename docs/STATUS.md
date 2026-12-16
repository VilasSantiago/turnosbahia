# Estado del Proyecto y Handoff — Turnos Bahía

Documento vivo de seguimiento de etapa actual, tareas completadas, auditorías, dependencias, riesgos y coordinación entre **Antigravity (Gemini)** y **Codex (GPT)**.

- **Última actualización:** 2026-12-16
- **Etapa actual:** **Fase 2.1 (Identidad y autenticación con Supabase Auth) cerrada y aprobada** tras auditoría independiente de Codex (commit local autorizado). **Fase 2.2 (MFA TOTP Admin + RBAC centralizado)** aprobada para implementación controlada.
- **Estado de Git:** Commit local consolidado de Fase 2.1 sobre `main` (sin push ni despliegues).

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
| 2026-12-16 | **Fase 2.1 — Implementación y remediación completa:** Registro, confirmación obligatoria (Mailpit local/CI), login, logout resiliente, renovación de sesión en `src/proxy.ts`, recuperación con consumo atómico irreversible (`0002_recovery_authorizations.sql`), cambio voluntario con reautenticación, perfil personal bajo `FORCE RLS` (`0001_profiles_and_rate_limits.sql`), rate limiting atómico en PostgreSQL, proxy trust fail-fast y cierre de `HIGH-01..03`, `MEDIUM-01..06` y `LOW-01..02`. | Antigravity / Codex | `src/db/migrations/0001..0002`, `src/modules/identity/`, `src/proxy.ts`, `src/app/api/auth/`, `src/app/(public)/`, `src/app/(dashboard)/cuenta/`, `tests/`, `ADR-015`, `ADR-016` |

---

## 2. Decisiones cerradas y decisiones pendientes

### Cerradas por el desarrollador humano
1. **Stack aprobado:** Next.js 16 (App Router, `output: 'standalone'`), TypeScript (`strict`), Tailwind CSS, shadcn/ui, PostgreSQL vía Supabase (DB + Auth + Storage), Drizzle ORM (`postgres.js`), Mercado Pago (MVP 1B), Resend, Vitest y Playwright.
2. **Hosting:** Vercel Hobby solo para validación no comercial. Programador y alojamiento comercial pendientes de selección antes de operar comercialmente.
3. **Códigos de crédito de seña:** Vigencia de **30 días corridos** y cobertura del **100% de la próxima seña** en el mismo establecimiento incluso ante aumentos de precio (con aceptación explícita en UI por profesional y cliente).
4. **Notificaciones:** Exclusivamente por email vía **Resend**; sin WhatsApp API paga por el momento. Mailpit habilitado solo en local y CI para pruebas de Auth.
5. **Fase 2.1 (`ADR-014` local, `ADR-015`, `ADR-016`):** FK física `profiles.id → auth.users(id)` en PostgreSQL 17 local/CI con restauración exacta de `pg_auth_members`, autorizaciones de recuperación de consumo atómico irreversible antes de `updateUser()` (`private.recovery_authorizations`) y rate limiting en PostgreSQL con frontera explícita de proxies (`TRUSTED_PROXY_MODE`).

### Pendientes antes de fases posteriores / producción
- **Validación de `ADR-014` en Supabase Cloud (pendiente antes de despliegue productivo):** La Opción A está verificada empíricamente solo en PostgreSQL 17.12 local/CI; **no se afirma compatibilidad con Supabase Cloud sin prueba directa previa a producción** (ver [docs/DECISIONS.md](DECISIONS.md)).
- **`P1` (antes de Fase 4):** Ratificación de criterio de cómputo de cupo mensual (ver [docs/PRODUCT.md](PRODUCT.md) §3.1).
- **`P2` (antes de cambios de plan en Fase 2.3+):** Ratificación de política de downgrade de planes y agendas activas.
- **`P3` + revisión jurídica (antes de Fase 5B):** Ratificación comercial y dictamen legal sobre créditos y cancelaciones con seña.
- **SMTP Resend para Supabase Auth y programador/retención (antes de usuarios/datos reales):** Configurar SMTP Resend para correos externos de Auth (previa autorización), validar programador externo a Vercel Hobby y aprobar plazos de retención (Ley 25.326).

---

## 3. Resultados de auditorías independientes (Codex)

| Ronda de auditoría | Alcance auditado | Hallazgos y resolución | Dictamen |
| :--- | :--- | :--- | :--- |
| **Fase 0.1 (2026-12-15)** | Arquitectura, BD, Seguridad, Requisitos y Producto | 23 hallazgos documentales (`H-01..11`, `M-01..09`, `L-01..03`) incorporados en `docs/*.md` y `ADR-013`. | Aprobada (documental) |
| **Fase 1.1 (2026-12-15)** | `vercel-react-best-practices` y propuesta de dependencias | 76 archivos verificados contra SHA; 27 dependencias aprobadas con ajustes. | Aprobada con condiciones |
| **Fase 1.2 → Cierre (2026-12-16)** | Infraestructura base, roles, migrador, fail-fast, logger y standalone | Cerrados `HIGH-01..03`, `MEDIUM-01..06`, `LOW-01`. Suite cierre Fase 1: `56/56` verde. Commit local `821bba4`. | **Fase 1 cerrada** |
| **Fase 2.1 — Auditoría 1 (2026-12-16)** | Implementación inicial Fase 2.1, `ADR-014` local y `package-lock.json` | `ADR-014` aprobado para PG local (Cloud pendiente). Detectados `HIGH-01` (consumo atómico en servidor de recuperación), `HIGH-02` (errores `signOut`), `HIGH-03` (redirecciones normalizadas y regex stateful), `MEDIUM-01..04`, `LOW-01..02` y justificación de lockfile. | Remediación controlada |
| **Fase 2.1 — Auditoría 2 (2026-12-16)** | Remediaciones sin cambio de esquema + propuesta de esquema `HIGH-01` | Aprobación del esquema simplificado `0002_recovery_authorizations.sql` (6 columnas, sin lease/reactivación, consumo irreversible antes de `updateUser()`). Observaciones pendientes: `MEDIUM-01` (`direct`), `MEDIUM-02` (cookies locales en logout), `MEDIUM-05` (cleanup en excepciones de callback), `LOW-02` (duplicación `DATABASE_URL` en README). | Aprobado con ajustes |
| **Fase 2.1 — Auditoría 3 y cierre `MEDIUM-06` (2026-12-16)** | `HIGH-01` + `0002`, `MEDIUM-01/02/05`, `LOW-02` y corrección puntual `MEDIUM-06` | Todos los `HIGH` resueltos y `0002` aprobada técnicamente. Corregido `MEDIUM-06` en `callback/route.ts` (preservar sesiones preexistentes ante enlaces inválidos y revocar solo sesiones nuevas vía cliente efímero). Suite final verificada: **98/98 pruebas en verde (`67` unit, `17` integración PG 17/GoTrue/Mailpit, `14` E2E desktop + mobile), `0` omitidas, `0` warnings**. | **Dictamen favorable — Fase 2.1 cerrada y aprobada** |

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
| H-02 | [Base de datos §6](DATABASE.md) | **Validado en Fase 1 y Fase 2.1** (`public.profiles` con `FORCE RLS`, `GRANT UPDATE` por columna, trigger anti-autoescalamiento y tablas `private.*` sin acceso directo). Continuar sobre tablas multi-tenant en Fase 2.3+. |
| H-03 | Base de datos §3.6 | Pendiente (Fase 2.3+): rechazar relaciones cruzadas en migraciones. |
| H-04 | Seguridad §2 | Pendiente (Fase 2.2/2.3+): RBAC centralizado en 2.2 y aislamiento entre agendas en 2.3+. |
| H-05 | [Arquitectura §§7–8](ARCHITECTURE.md) | Pendiente (previo a avisos reales): validar programador antes de operar correo real. |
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
| M-05 | Base de datos §3.6 | **Validado en Fase 2.1 para `profiles`, `rate_limit_buckets` y `recovery_authorizations`**; continuar en tablas de negocio en Fase 2.3–4. |
| M-06 | Arquitectura §7 | Pendiente (Fase 2.4/4): simular caída del procesador y cuota agotada. |
| M-07 | Arquitectura §9 | Pendiente (previo a producción): verificar precios, margen y consumo real. |
| M-08 | Seguridad §5.1 | Pendiente (previo a datos reales): aprobar plazos de retención. |
| M-09 | Seguridad §2.1 | **Parcialmente cerrado en Fase 2.1** (confirmación obligatoria en Mailpit local/CI, renovación concurrente en `proxy.ts`, recuperación atómica irreversible y logout resiliente probados). **Pendiente:** MFA AAL2 en **Fase 2.2** y SMTP Resend previo a usuarios externos. |
| L-01 | Base de datos §5 | Pendiente (Fase 2.3–4): revisar índices con planes de ejecución (`EXPLAIN`). |
| L-02 | [Requisitos §3.13](REQUIREMENTS.md) | Pendiente (Fase 2.3/4): probar slugs reservados y duplicados. |
| L-03 | [Decisiones](DECISIONS.md) | Pendiente (previo a producción): verificar límites de portabilidad y rendimiento (incluye validación Cloud de `ADR-014`). |

---

## 7. Próximo paso

1. Ejecutar la implementación controlada de **Fase 2.2 (MFA TOTP obligatorio para `platform_admin`, RBAC centralizado *deny-by-default* y `public.audit_logs`)** incorporando todas las observaciones vinculantes de Codex (`HIGH-01..03`, `MEDIUM-01..03`).
2. Entregar evidencia completa de pruebas TDD (unit, integración PG 17/GoTrue y Playwright desktop + mobile) para auditoría independiente de Codex antes del cierre de Fase 2.2.

---

## 8. Handoff

| Fecha | Emisor → Receptor | Alcance | Estado |
| :--- | :--- | :--- | :--- |
| 2026-12-15 | Antigravity → Humano / Codex | Planificación original de Fase 0 | Revisada |
| 2026-12-15 | Codex → Humano / Antigravity | Fase 0.1 sobre base Git `39ccbe9`. Correcciones documentales y criterios de aceptación. | Aprobada |
| 2026-12-16 | Codex → Humano / Antigravity | Auditoría final de Fase 1. Dictamen técnico favorable; commit local `821bba4`. | Cerrada |
| 2026-12-16 | Codex → Humano / Antigravity | Auditorías de Fase 2.1 (`HIGH-01..03`, `MEDIUM-01..05`, `LOW-01..02` resueltos; `0002` aprobada; ajuste puntual `MEDIUM-06`). | Cerrada salvo verificación final de `MEDIUM-06` |
| 2026-12-16 | Codex → Humano / Antigravity | Auditoría final de Fase 2.1 (`MEDIUM-06` y documentación) + revisión de análisis de Fase 2.2 (`HIGH-01..03`, `MEDIUM-01..03`). | **Fase 2.1 aprobada; Fase 2.2 autorizada con condiciones** |
