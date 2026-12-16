# Estado del Proyecto y Handoff — Turnos Bahía

Documento vivo de seguimiento de etapa actual, tareas completadas, bloqueos y coordinación entre **Antigravity (Gemini)** y **Codex (GPT)**.

- **Última actualización:** 2026-12-15
- **Etapa actual:** **Fase 0 — Documentación y Gobernanza completadas** (en espera de autorización para Fase 1 — Scaffolding e Infraestructura Base).
- **Código de aplicación / dependencias npm:** **No iniciados** (0 paquetes instalados).

---

## 1. Hitos completados

| Fecha | Hito | Agente | Evidencia / Archivos |
| :--- | :--- | :--- | :--- |
| 2026-12-15 | Discovery de producto, negocio, riesgos y MVP aprobado por humano. | Antigravity | [docs/PRODUCT.md](PRODUCT.md), [docs/REQUIREMENTS.md](REQUIREMENTS.md) |
| 2026-12-15 | Auditoría e instalación de 6 skills locales compartidas (0 ejecutables, commits SHA fijados) y eliminación autorizada de `.skills.json`. | Antigravity | [.agents/SKILLS.md](../.agents/SKILLS.md), [AGENTS.md](../AGENTS.md) |
| 2026-12-15 | Diseño y aprobación de arquitectura técnica, esquema PostgreSQL, seguridad, roadmap y ADRs. | Antigravity | [docs/ARCHITECTURE.md](ARCHITECTURE.md), [docs/DATABASE.md](DATABASE.md), [docs/SECURITY.md](SECURITY.md), [docs/ROADMAP.md](ROADMAP.md), [docs/DECISIONS.md](DECISIONS.md) |
| 2026-12-15 | Inicialización de repositorio Git (`main`) y `.gitignore`. | Antigravity | `.git/`, [.gitignore](../.gitignore) |

---

## 2. Decisiones recientes cerradas por el desarrollador humano

1. **Stack aprobado:** Next.js (App Router), TypeScript (`strict`), Tailwind CSS, shadcn/ui, PostgreSQL vía Supabase (DB + Auth + Storage), Drizzle ORM, Mercado Pago, Resend, Vitest y Playwright.
2. **Hosting inicial:** Vercel Hobby (plan gratuito) para etapa inicial, con portabilidad obligatoria (`output: 'standalone'`) para migrar a Vercel Pro o hosting alternativo antes de monetizar comercialmente.
3. **Códigos de crédito de seña:** Vigencia de **30 días corridos** y cobertura del **100% de la próxima seña** en el mismo establecimiento incluso ante aumentos de precio (con aceptación explícita en UI por profesional y cliente).
4. **Notificaciones:** Exclusivamente por email vía **Resend**; sin WhatsApp API paga por el momento.
5. **Repositorio:** Git inicializado y archivo obsoleto `.skills.json` eliminado.

---

## 3. Próximos pasos pendientes de autorización humana

1. **Commit inicial en Git:** Confirmar si deseás realizar el primer commit en `main` con la configuración de agentes y documentación base.
2. **Revisión independiente por Codex (opcional antes de Fase 1):** Auditar `docs/ARCHITECTURE.md`, `docs/DATABASE.md` y `docs/SECURITY.md` para detectar posibles vacíos de seguridad o concurrencia antes de escribir el primer archivo de código.
3. **Autorización de Fase 1 (Scaffolding):**
   - Evaluar e instalar (si aprobás) skills específicas del stack aprobado (ej. `react-best-practices` / Playwright).
   - Presentar y aprobar la lista exacta de dependencias npm antes de ejecutar cualquier instalación.
   - Crear scaffolding Next.js + TypeScript + Tailwind + shadcn/ui + Drizzle + Postgres local + Vitest + Playwright + CI.

---

## 4. Registro de riesgos activos (Watchlist)

| Riesgo | Severidad | Estado / Mitigación planificada |
| :--- | :---: | :--- |
| Restricción comercial de Vercel Hobby y pausa a los 7 días / falta de backups en Supabase Free | **Alta (al lanzar comercialmente)** | Documentado en `ADR-009`; build `standalone` portable y migración obligatoria a tier comercial o VPS antes de cobrar suscripciones. |
| Enumeración de DNI y robo de códigos de crédito | **Crítica** | Diseño DNI + OTP anti-enumeración especificado en `docs/SECURITY.md`; pruebas obligatorias en Fase 5. |
| Condiciones de carrera en reservas, cupos y canje de créditos | **Crítica** | `EXCLUDE USING gist` + `pg_advisory_xact_lock` especificados en `docs/DATABASE.md`; pruebas `Promise.all` contra Postgres real en Fases 4–5. |
| `node` en `/usr/local/bin/node` fuera del `PATH` por defecto del sandbox | **Baja (entorno local)** | Documentado en `AGENTS.md`; contemplar `/usr/local/bin` al ejecutar scripts Node en Fase 1. |

---

## 5. Registro de Handoff Antigravity ↔ Codex

| Fecha | Emisor → Receptor | Alcance | Estado |
| :--- | :--- | :--- | :--- |
| 2026-12-15 | Antigravity → Humano / Codex | Cierre de Fase 0: entorno de agentes, Git, `README.md` y suite completa `docs/*.md`. Listo para revisión de diseño y autorización de Fase 1. | Pendiente de revisión |
