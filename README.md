# Turnos Bahía

Plataforma web comercial **SaaS B2B2C + Marketplace local** para la gestión y reserva online de turnos de servicios, con lanzamiento inicial en **Bahía Blanca, Argentina** y arquitectura geográficamente agnóstica preparada para expansión.

> **Estado actual:** **Fase 1 cerrada** (aprobada tras auditoría independiente de Codex). **Fase 2.1 (Identidad y autenticación)** en análisis previo a autorización. Ver [docs/STATUS.md](docs/STATUS.md).

---

## Stack tecnológico aprobado

- **Aplicación full-stack:** Next.js 16 (App Router, `output: 'standalone'`) + TypeScript (`strict`)
- **UI y accesibilidad:** Tailwind CSS 4 + shadcn/ui (WCAG 2.1 AA, *mobile-first*)
- **Base de datos y plataforma:** PostgreSQL 17 vía Supabase (DB + Auth + Storage) + Drizzle ORM (`postgres.js`)
- **Pagos de señas (MVP 1B):** Mercado Pago (OAuth 2.0 + Checkout Pro, directo profesional ↔ cliente)
- **Notificaciones:** Resend (email transaccional; WhatsApp API diferido por costos)
- **Testing:** Vitest (unit + integración contra PostgreSQL real) + Playwright (E2E móvil/desktop sobre standalone real)
- **Hosting inicial:** Vercel Hobby solo para validación no comercial. Build portable `standalone` y alojamiento compatible antes de cualquier uso comercial.

---

## Mapa documental

Cada documento tiene responsabilidad única (sin duplicar definiciones):

| Documento | Responsabilidad |
| :--- | :--- |
| [AGENTS.md](AGENTS.md) | Reglas persistentes, gobernanza y protocolo compartido entre Antigravity (Gemini) y Codex (GPT). |
| [.agents/SKILLS.md](.agents/SKILLS.md) | Inventario auditado de skills locales (commits SHA, licencias y mitigaciones). |
| [docs/PRODUCT.md](docs/PRODUCT.md) | Visión de producto, actores, planes comerciales, reglas de señas/créditos y alcance del MVP. |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Requisitos funcionales (`RF-*`), no funcionales (`RNF-*`) y criterios de aceptación. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Arquitectura modular, estructura de carpetas, algoritmo de disponibilidad, pagos, testing y despliegue. |
| [docs/DATABASE.md](docs/DATABASE.md) | Modelo ER en PostgreSQL, constraints anti-*double-booking*, locks, índices y RLS multi-tenant. |
| [docs/SECURITY.md](docs/SECURITY.md) | Modelo de amenazas, RBAC, protección del acceso por DNI + OTP, cifrado, privacidad (Ley 25.326) y auditoría. |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Fases verticales iterativas, compuertas TDD/Codex y criterio de salida a producción. |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Registro cronológico de decisiones técnicas y de negocio (ADRs), incluyendo `ADR-014` pendiente de Fase 2. |
| [docs/STATUS.md](docs/STATUS.md) | Estado vivo, dependencias/versiones instaladas, resultados de auditorías, alertas pendientes y handoff Antigravity ↔ Codex. |

---

## Requisitos del entorno local y puesta en marcha

- **Node.js:** `24.x` (`>=24.0.0 <25.0.0`; ver `.nvmrc`) y **npm** `11+`
- **Git:** `2.30+`
- **Docker (Colima en Apple Silicon) + Supabase CLI (`3.6+`) + `psql` (`libpq`):** proveen PostgreSQL 17 local con `auth.users`, `auth.uid()` y `btree_gist`.
- **Playwright Chromium:** requerido para `npm run test:e2e`.

### Instalación controlada de dependencias

```bash
npm ci --ignore-scripts
```

### Variables de entorno (separación estricta runtime vs. migrador)

- **Runtime web (`.env.local`):** copiar desde [.env.example](.env.example). Utiliza exclusivamente `DATABASE_URL` (rol `turnosbahia_app`, sin `BYPASSRLS`) y rechaza arrancar si detecta `DATABASE_MIGRATION_URL` o `SUPABASE_ADMIN_DB_URL`.
- **Migraciones CLI (`.env.migration.local`):** copiar desde [.env.migration.example](.env.migration.example) y ejecutar siempre dentro de una subshell para no contaminar el shell interactivo ni `.env.local`:

```bash
(set -a; source .env.migration.local; set +a; npm run db:migrate)
```

### Infraestructura local (Supabase mínimo + roles separados)

```bash
# 1. Iniciar runtime Docker (ej. Colima en macOS Apple Silicon) y Supabase local (PostgreSQL 17 + Auth)
colima start --arch aarch64 --cpu 2 --memory 2 --disk 20 --vm-type vz
supabase start --exclude realtime,storage-api,imgproxy,mailpit,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor

# 2. Generar contraseñas locales en subshell (umask 077, sin eco en consola),
#    aplicar bootstrap de roles y guardar cada URL en su archivo local no versionado
#    (evitando duplicar DATABASE_URL si ya estaba definida en .env.local):
(
  umask 077
  MIGRATOR_PWD="$(openssl rand -hex 24)"
  APP_PWD="$(openssl rand -hex 24)"
  psql -q "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
    -v migrator_password="$MIGRATOR_PWD" \
    -v app_password="$APP_PWD" \
    -f supabase/bootstrap/00-roles.sql
  printf 'DATABASE_URL=postgresql://turnosbahia_app:%s@127.0.0.1:54322/postgres\n' "$APP_PWD" >> .env.local
  printf 'DATABASE_MIGRATION_URL=postgresql://turnosbahia_migrator:%s@127.0.0.1:54322/postgres\n' "$MIGRATOR_PWD" > .env.migration.local
)

# 3. Al terminar, liberar recursos locales
supabase stop && colima stop
```

### Comandos principales

| Comando | Propósito |
| :--- | :--- |
| `npm run typecheck` | Verificación TypeScript en modo `strict` (`tsc --noEmit`). |
| `npm run lint` | ESLint 10 + reglas de frontera de módulos (`no-restricted-imports`). |
| `npm run test:unit` | Pruebas unitarias Vitest (`tests/unit/`). |
| `npm run db:migrate` | Migraciones Drizzle idempotentes (requiere `DATABASE_MIGRATION_URL` en subshell). |
| `npm run test:integration` | Pruebas obligatorias de integración contra PostgreSQL real (`tests/integration/`). |
| `npm test` | Suite completa de Vitest (unit + integración). |
| `npm run build` | Build portable `standalone` sin credenciales productivas. |
| `npm run test:e2e` | Playwright Chromium desktop y mobile sobre `.next/standalone/server.js` con lanzador aislado. |
| `npm audit --omit=dev` | Auditoría de dependencias de producción (ver inventario y alertas de dev en [docs/STATUS.md](docs/STATUS.md)). |

---

## Metodología de desarrollo

El proyecto utiliza colaboración multi-agente bajo autoridad final del desarrollador humano:
- **Antigravity (Gemini):** planificación, arquitectura, documentación e implementación iterativa.
- **Codex (GPT):** auditoría independiente, seguridad (`differential-review`, `insecure-defaults`), testing y control de regresiones.

Consultar [AGENTS.md](AGENTS.md) antes de iniciar cualquier tarea.
