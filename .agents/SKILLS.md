# Configuración de Skills del Proyecto — Turnos Bahía

Este documento registra las skills locales instaladas para **Turnos Bahía**, su origen exacto, versión/commit auditado, licencia y criterios de seguridad.

## Arquitectura de descubrimiento (Antigravity + Codex)

- **Ubicación exclusiva del proyecto:** `.agents/skills/<nombre>/SKILL.md`
- **Compatibilidad dual nativa:** Tanto **Antigravity (Gemini)** como **OpenAI Codex (GPT)** descubren automáticamente `.agents/skills/*/SKILL.md` y las reglas compartidas de `AGENTS.md` en la raíz del repositorio.
- **Sin instalaciones globales:** Todas las skills viven versionadas dentro del proyecto y no modifican la configuración global del sistema.
- **Sin scripts de terceros ejecutados:** Ninguna skill fue instalada mediante instaladores remotos (`npx skills` u otros). Todos los archivos fueron descargados desde commits SHA fijados a una carpeta temporal, auditados línea por línea (verificando ausencia de scripts ocultos, Unicode invisible/bidi y descargas remotas dinámicas) y recién luego copiados a `.agents/skills/`.

## Skills instaladas y verificadas

| Skill | Repositorio origen | Commit SHA fijado | Licencia | Archivos clave | Notas de auditoría y adaptación |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `frontend-design` | `anthropics/skills` (`skills/frontend-design`) | `c82f95bc9d46711013adb11f692bcd915f559ce0` | Apache-2.0 | `SKILL.md`, `LICENSE.txt` | 0 ejecutables, 0 Unicode oculto. Instalada verbatim. |
| `web-design-guidelines` | `vercel-labs/agent-skills` (`skills/web-design-guidelines`) + `vercel-labs/web-interface-guidelines` | `18e8440f8e9eebe072fe1617bf19af957e942a97` (ref: `434b7f91364665f2f733b310ec54809bf8f37937`) | MIT | `SKILL.md`, `references/command.md`, `UPSTREAM_LICENSE.txt` | v1.1.0 offline (prohíbe fetch de red). SHA-256 de `references/command.md` verificado: `d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234`. |
| `supabase-postgres-best-practices` | `supabase/agent-skills` (`skills/supabase-postgres-best-practices`) | `c9be0e931b7930f7d02126d04774d904c381e7d7` | MIT | `SKILL.md`, `CHANGELOG.md`, `references/*.md` (34 archivos), `UPSTREAM_LICENSE.txt` | v1.1.1. 0 ejecutables, solo referencias SQL/PostgreSQL aplicables a cualquier Postgres. |
| `insecure-defaults` | `trailofbits/skills` (`plugins/insecure-defaults`) | `c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5` | CC-BY-SA-4.0 | `SKILL.md` (adaptado), `references/*.md` (6), `references/*.json` (6), `UPSTREAM_LICENSE.txt` | **Adaptación de seguridad:** upstream contenía 4 archivos ejecutables JS/shell específicos de Claude Code (`workflows/audit.js`, `tests/*`) y `commands/audit.md` dependiente de `${CLAUDE_PLUGIN_ROOT}`. Todos los ejecutables fueron excluidos; se conservó el corpus verbatim de 6 categorías y se redactó `SKILL.md` portable para Antigravity y Codex respetando CC-BY-SA-4.0. |
| `differential-review` | `trailofbits/skills` (`plugins/differential-review/skills/differential-review`) | `c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5` | CC-BY-SA-4.0 | `SKILL.md`, `methodology.md`, `adversarial.md`, `patterns.md`, `reporting.md`, `agents/openai.yaml`, `assets/trail-of-bits-mark.svg`, `UPSTREAM_LICENSE.txt` | 0 ejecutables, 0 Unicode oculto. Instalada verbatim. En `AGENTS.md` se restringe la ubicación de reportes al proyecto (nunca Escritorio ni `~/.claude/`). |
| `test-driven-development` | `obra/superpowers` (`skills/test-driven-development`) | `522986dabe61efd8bee711a6ffe30df679cf6195` | MIT | `SKILL.md`, `writing-good-tests.md`, `UPSTREAM_LICENSE.txt` | 0 ejecutables, 0 Unicode oculto. Instalada aislada (sin hooks ni otras skills de `superpowers`). |
| `vercel-react-best-practices` | `vercel-labs/agent-skills` (`skills/react-best-practices`) | `18e8440f8e9eebe072fe1617bf19af957e942a97` | MIT *(declarada en frontmatter de `SKILL.md`; sin archivo `LICENSE` en raíz upstream)* | `SKILL.md`, `REFERENCE.md`, `README.md`, `metadata.json`, `rules/*.md` (72 archivos) | v1.0.0 verbatim (76 archivos: 75 `.md` + 1 `.json`). 0 ejecutables, 0 Unicode oculto, 0 descargas de red. Sujeta a restricciones de seguridad de Codex en `AGENTS.md` (prohibido caché global de datos privados, `after()` como reemplazo de outbox, almacenamiento de secretos/PII en `localStorage`/`sessionStorage`, instalación no aprobada de `swr`/`better-all`/`lru-cache` e inline scripts incompatibles con CSP). |

## Skills descartadas o diferidas intencionalmente

- **`next-best-practices`:** **Descartada** como instalación independiente debido a su discontinuación oficial.
- **Playwright:** **Diferida** hasta la preparación de pruebas E2E.
- **Mercado Pago (`mp-integrate`, `mp-webhooks`, `mp-review`):** **Diferida** hasta la Fase 6 (vertical de integración de pagos), previa auditoría y aprobación explícita.
- **Plugins globales del Marketplace de Antigravity:** **Descartados** para evitar instalaciones globales no compartidas con Codex.

## Política de mantenimiento y actualización

1. No actualizar ni agregar skills sin aprobación explícita del desarrollador humano.
2. Toda incorporación o actualización debe fijar un **commit SHA**, excluir ejecutables no auditados y superar inspección manual de contenido antes de guardarse en `.agents/skills/`.
3. Actualizar esta tabla ante cualquier cambio.

## Nota sobre `.skills.json`

El archivo previo `.skills.json` en la raíz del proyecto (referencia huérfana a `anthropic-frontend-design`) fue eliminado el `2026-12-15` con autorización explícita del desarrollador humano. Toda configuración de skills del proyecto reside exclusivamente en `.agents/skills/`.
