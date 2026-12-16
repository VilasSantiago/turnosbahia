# Estado del Proyecto y Handoff — Turnos Bahía

Documento vivo de seguimiento de etapa actual, tareas completadas, auditorías, dependencias, riesgos y coordinación entre **Antigravity (Gemini)** y **Codex (GPT)**.

- **Última actualización:** 2026-12-16
- **Etapa actual:** **Fase 1 cerrada** (aprobación humana tras dictamen favorable de Codex). **Fase 2.1 (Identidad y autenticación) en análisis**, pendiente de auditoría de Codex y autorización humana antes de implementar.
- **Estado de Git:** Cambios de Fase 0.1 + Fase 1 listos en working tree sobre `main` (`39ccbe9`); **commit pendiente de autorización explícita** (sin despliegues).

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
| 2026-12-16 | Fase 1.2 + Finalización + Remediación: Scaffolding Next.js 16 standalone, TypeScript strict, Tailwind/shadcn base, Drizzle ORM, Vitest, Playwright, CI, Supabase local (PG 17 + Auth), utilidades core (`env`, `logger`, `crypto`, `time`, `health`, `instrumentation`, `db/context`, `migrator`), bootstrap de roles y cierre de hallazgos de auditoría (`HIGH-01..03`, `MEDIUM-01..06`, `LOW-01`). | Antigravity | `package.json`, `src/`, `supabase/`, `tests/`, `.github/workflows/ci.yml`, `ADR-014` |
| 2026-12-16 | **Cierre de Fase 1:** Dictamen técnico favorable de Codex, ajustes finales (`MEDIUM-06`, `LOW-01`) verificados sin regresiones (`56/56` pruebas en verde) y aprobación humana de cierre. | Codex / Antigravity | Este documento, [README.md](../README.md) |

---

## 2. Decisiones cerradas y decisiones pendientes

### Cerradas por el desarrollador humano
1. **Stack aprobado:** Next.js 16 (App Router, `output: 'standalone'`), TypeScript (`strict`), Tailwind CSS, shadcn/ui, PostgreSQL vía Supabase (DB + Auth + Storage), Drizzle ORM (`postgres.js`), Mercado Pago (MVP 1B), Resend, Vitest y Playwright.
2. **Hosting:** Vercel Hobby solo para validación no comercial. Programador y alojamiento comercial pendientes de selección antes de operar comercialmente.
3. **Códigos de crédito de seña:** Vigencia de **30 días corridos** y cobertura del **100% de la próxima seña** en el mismo establecimiento incluso ante aumentos de precio (con aceptación explícita en UI por profesional y cliente).
4. **Notificaciones:** Exclusivamente por email vía **Resend**; sin WhatsApp API paga por el momento.
5. **Repositorio e infraestructura local:** Git inicializado, `.skills.json` eliminado, Docker vía Colima + Supabase CLI + `libpq` + Playwright Chromium operativos localmente en Apple Silicon.

### Pendientes antes de implementar fases posteriores
- **`ADR-014` (pendiente para Fase 2, sin implementar):** Estrategia de clave foránea `REFERENCES auth.users(id)` bajo rol migrador separado `turnosbahia_migrator` en Supabase PostgreSQL 17 (ver [docs/DECISIONS.md](DECISIONS.md)).
- **`P1` (antes de Fase 4):** Ratificación de criterio de cómputo de cupo mensual (ver [docs/PRODUCT.md](PRODUCT.md) §3.1).
- **`P2` (antes de cambios de plan en Fase 2):** Ratificación de política de downgrade de planes y agendas activas.
- **`P3` + revisión jurídica (antes de Fase 5B):** Ratificación comercial y dictamen legal sobre créditos y cancelaciones con seña.
- **Programador / Cron y retención de datos (antes de datos reales / avisos reales):** Validación de programador autorizado externo a Vercel Hobby y política de plazos de retención (Ley 25.326).

---

## 3. Resultados de auditorías independientes (Codex)

| Ronda de auditoría | Alcance auditado | Hallazgos y resolución | Dictamen |
| :--- | :--- | :--- | :--- |
| **Fase 0.1 (2026-12-15)** | Arquitectura, BD, Seguridad, Requisitos y Producto | 23 hallazgos documentales (`H-01..11`, `M-01..09`, `L-01..03`) incorporados en `docs/*.md` y `ADR-013`. | Aprobada (documental) |
| **Fase 1.1 (2026-12-15)** | Instalación de `vercel-react-best-practices` y propuesta de dependencias | 76 archivos verificados contra SHA oficial; 27 dependencias aprobadas con ajustes (`postcss`, ESLint 10, versiones exactas, instalación controlada sin lifecycle scripts). | Aprobada con condiciones |
| **Fase 1.2 (2026-12-15/16)** | Scaffolding base, env, logger, migrador, SQL bootstrap y CI | Detectados `HIGH-01` (incompatibilidad `server-only` en `tsx`), `HIGH-02` (validación diferida), `HIGH-03` (redacción de secretos/errores), `MEDIUM-01` (omisión silenciosa en integración), `MEDIUM-02` (E2E healthcheck 200 vs 503), `MEDIUM-03` (eco SQL y scope CI). | Remediación requerida |
| **Finalización Fase 1 (2026-12-16)** | Remediación de `HIGH-01..03` y `MEDIUM-01..03` + infra local | Cerrados `HIGH-01`, `HIGH-02`, `MEDIUM-01`, `MEDIUM-02`, `MEDIUM-03`. Detectados pendientes de endurecimiento: `HIGH-03` (JSON serializado, errores anidados y migrador), `MEDIUM-04` (herencia de `DATABASE_MIGRATION_URL` en Playwright/local), `MEDIUM-05` (`INHERIT FALSE, SET TRUE` en `turnosbahia_portal`), temporales de Supabase y registro de `ADR-014`. | Remediación puntual requerida |
| **Cierre Fase 1 (2026-12-16)** | Remediación final + pruebas completas sobre PG 17 y standalone | Cerrados `HIGH-03`, `MEDIUM-04`, `MEDIUM-05` + ajustes finales `MEDIUM-06` (exclusión de `SUPABASE_SERVICE_ROLE_KEY` en lanzador aislado Playwright con test TDD) y `LOW-01` (subshell en `.env.migration.example`). Suite final: **56/56 pruebas en verde (`42` unit, `6` integración, `8` E2E), `0` omitidas, `0` warnings**. | **Dictamen favorable — Fase 1 cerrada** |

---

## 4. Dependencias y versiones instaladas (Fase 1)

Instaladas con `npm ci --ignore-scripts` (versiones exactas en [package.json](../package.json) y [package-lock.json](../package-lock.json), `0` scripts de ciclo de vida de terceros ejecutados).

### Runtime (`dependencies` — 13 paquetes)
| Paquete | Versión | Paquete | Versión |
| :--- | :--- | :--- | :--- |
| `@date-fns/tz` | `1.5.0` | `next` | `16.5.2` |
| `class-variance-authority` | `0.7.1` | `postgres` | `3.4.11` |
| `clsx` | `2.1.1` | `react` | `19.3.1` |
| `date-fns` | `4.4.0` | `react-dom` | `19.3.1` |
| `drizzle-orm` | `0.45.4` | `server-only` | `0.0.1` |
| `lucide-react` | `1.92.0` | `tailwind-merge` | `3.7.3` |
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
- **Supabase CLI:** `3.6.0` (`supabase/postgres:17.12.0.006`, `gotrue:v2.199.0`, `kong:2.8.1`)
- **libpq (`psql`):** `18.6_1` (keg-only) + **Playwright Chromium:** `160.0.8195.19`

---

## 5. Alertas de desarrollo pendientes (`npm audit`)

- **Producción (`npm audit --omit=dev`):** **0 vulnerabilidades**.
- **Desarrollo (`npm audit`):** **4 alertas de severidad `moderate`** provenientes de una única cadena transitiva de herramientas de desarrollo:
  - `drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader` → `@esbuild-kit/core-utils` → `esbuild@0.18.20` (`GHSA-67mh-4wv8-2f99`, dev server de `esbuild <=0.24.2`; no se expone ni se empaqueta en el build de runtime).
  - **Acción:** monitorear actualización estable de `drizzle-kit` (sin ejecutar `npm audit fix --force`, que degradaría destructivamente a `drizzle-kit@0.18.1`).

---

## 6. Trazabilidad de la auditoría documental del 15/12/2026

| Hallazgo | Documento principal | Estado / comprobación o decisión pendiente |
|---|---|---|
| H-01 | [Seguridad §3](SECURITY.md) | Pendiente (Fase 5A): probar historiales separados y recuperación. |
| H-02 | [Base de datos §6](DATABASE.md) | **Base validada en Fase 1** (roles separados sin `BYPASSRLS`, `INHERIT FALSE, SET TRUE` en `turnosbahia_portal`, limpieza de contexto tras `COMMIT`/`ROLLBACK` en misma conexión física). Continuar pruebas RLS sobre tablas de negocio en Fase 2+. |
| H-03 | Base de datos §3.6 | Pendiente (Fase 2+): rechazar relaciones cruzadas en migraciones. |
| H-04 | Seguridad §2 | Pendiente (Fase 2+): probar dos agendas dentro del mismo local. |
| H-05 | [Arquitectura §§7–8](ARCHITECTURE.md) | Pendiente (previo a avisos reales): validar programador antes de operar correo real. |
| H-06 | Base de datos §4.2 | Pendiente (Fase 3/4): probar carreras entre modificaciones y reservas (`btree_gist` base validado en Fase 1). |
| H-07 | Arquitectura §5.1 | Pendiente (Fase 5B): probar dos créditos y reversión completa. |
| H-08 | Seguridad §3.2 | Pendiente (Fase 5B): verificar descifrado autorizado y purga. |
| H-09 | Arquitectura §6 | Pendiente (Fase 6): simular eventos interrumpidos y repetidos. |
| H-10 | Arquitectura §6 | Pendiente (Fase 6): conciliar pagos tardíos, dobles y reversos. |
| H-11 | [Producto §4.3](PRODUCT.md) | Pendiente (previo a Fase 5B): revisión jurídica. |
| M-01 | Producto §3.1 | Pendiente (previo a Fase 4): ratificar P1. |
| M-02 | Producto §3.1 | Pendiente (previo a cambios de plan en Fase 2): ratificar P2. |
| M-03 | Arquitectura §5.4 | Pendiente (Fase 4): probar transiciones válidas y denegadas. |
| M-04 | Producto §3.1 | Pendiente (previo a Fase 5B): ratificar P3. |
| M-05 | Base de datos §3.6 | Pendiente (Fase 2–4): probar límites, nulos e inmutabilidad. |
| M-06 | Arquitectura §7 | Pendiente (Fase 2/4): simular caída del procesador y cuota agotada. |
| M-07 | Arquitectura §9 | Pendiente (previo a producción): verificar precios, margen y consumo real. |
| M-08 | Seguridad §5.1 | Pendiente (previo a datos reales): aprobar plazos de retención. |
| M-09 | Seguridad §2.1 | Pendiente (**Fase 2.1**): probar SMTP, renovación, recuperación y MFA. |
| L-01 | Base de datos §5 | Pendiente (Fase 2–4): revisar índices con planes de ejecución (`EXPLAIN`). |
| L-02 | [Requisitos §3.13](REQUIREMENTS.md) | Pendiente (Fase 2/4): probar slugs reservados y duplicados. |
| L-03 | [Decisiones](DECISIONS.md) | Pendiente (previo a producción): verificar límites de portabilidad y rendimiento. |

---

## 7. Próximo paso

1. Aprobación explícita del desarrollador humano para ejecutar el commit local de cierre de Fase 1 (propuesto aparte; sin push ni despliegue).
2. Auditoría independiente de Codex y aprobación humana del análisis de **Fase 2** y **Fase 2.1 (Identidad y autenticación con Supabase Auth)**, incluyendo la resolución de **`ADR-014`** y las dependencias propuestas (`@supabase/supabase-js`, `@supabase/ssr`), antes de iniciar cualquier implementación.

---

## 8. Handoff

| Fecha | Emisor → Receptor | Alcance | Estado |
| :--- | :--- | :--- | :--- |
| 2026-12-15 | Antigravity → Humano / Codex | Planificación original de Fase 0 | Revisada |
| 2026-12-15 | Codex → Humano / Antigravity | Fase 0.1 sobre base Git `39ccbe9`. Correcciones documentales y criterios de aceptación. | Aprobada |
| 2026-12-16 | Codex → Humano / Antigravity | Auditoría final de Fase 1 (`HIGH-01..03`, `MEDIUM-01..06`, `LOW-01`). Dictamen técnico favorable. | Aprobada |
| 2026-12-16 | Antigravity → Humano / Codex | Cierre de Fase 1 (`MEDIUM-06`, `LOW-01`, `STATUS.md`, `README.md`, propuesta de commit) + Análisis de descomposición de Fase 2 y diseño detallado de **Fase 2.1**. | **Pendiente de auditoría de Codex y aprobación humana** |
