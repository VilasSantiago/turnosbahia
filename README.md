# Turnos Bahía

Plataforma web comercial **SaaS B2B2C + Marketplace local** para la gestión y reserva online de turnos de servicios, con lanzamiento inicial en **Bahía Blanca, Argentina** y arquitectura geográficamente agnóstica preparada para expansión.

> **Estado actual:** **Fase 1 (`821bba4`), Fase 2.1 (`05bdbcd`) y Fase 2.2 cerradas.** **Fase 2.3** (multi-tenant, establecimientos, categorías, planes y moderación) autorizada en curso bajo Protocolo Autónomo V2. Ver [docs/STATUS.md](docs/STATUS.md).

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
| [docs/DECISIONS.md](docs/DECISIONS.md) | Registro cronológico de decisiones técnicas y de negocio (ADRs), incluyendo `ADR-014` validado en PostgreSQL 17 local (pendiente de validación en Supabase Cloud). |
| [docs/STATUS.md](docs/STATUS.md) | Estado vivo, dependencias/versiones instaladas, resultados de auditorías, alertas pendientes y handoff Antigravity ↔ Codex. |

---

## Requisitos del entorno local y puesta en marcha

- **Node.js:** `24.x` (`>=24.0.0 <25.0.0`; ver `.nvmrc`) y **npm** `11+`
- **Git:** `2.30+`
- **Docker (Colima en Apple Silicon) + Supabase CLI (`3.6+`) + `psql` (`libpq`):** proveen PostgreSQL 17 local (`127.0.0.1:54322`) con `auth.users`, `auth.uid()` y `btree_gist`, Supabase Auth / GoTrue (`127.0.0.1:54321`) y Mailpit local (`127.0.0.1:54324`, exclusivo de desarrollo/CI para confirmación de correo y recuperación).
- **Playwright Chromium:** requerido para `npm run test:e2e`.

### Instalación controlada de dependencias

```bash
npm ci --ignore-scripts
```

### Variables de entorno (separación estricta runtime vs. migrador)

- **Runtime web (`.env.local`):** copiar desde [.env.example](.env.example). Utiliza exclusivamente `DATABASE_URL` (rol `turnosbahia_app`, sin `BYPASSRLS`), `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_*`), `TRUSTED_PROXY_MODE` (`none` solo en loopback local, `vercel` automático con `VERCEL=1`, o `reverse_proxy` obligatorio en standalone público) y secretos CSPRNG. Rechaza fail-fast cualquier clave privilegiada (`sb_secret_*`, JWT `service_role`) en variables públicas, exige `https://` y un modo de proxy confiable en hosts no locales, y aborta el arranque si detecta `DATABASE_MIGRATION_URL`, `SUPABASE_ADMIN_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY` o `SUPABASE_SECRET_KEY`.
- **Migraciones CLI (`.env.migration.local`):** copiar desde [.env.migration.example](.env.migration.example) y ejecutar siempre dentro de una subshell para no contaminar el shell interactivo ni `.env.local`:

```bash
(set -a; source .env.migration.local; set +a; npm run db:migrate)
```

### Infraestructura local (Supabase Auth + PostgreSQL 17 + Mailpit y roles separados)

```bash
# 1. Iniciar runtime Docker (ej. Colima en macOS Apple Silicon) y Supabase local (PostgreSQL 17 + Auth + Mailpit)
colima start --arch aarch64 --cpu 2 --memory 2 --disk 20 --vm-type vz
supabase start --exclude realtime,storage-api,imgproxy,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor

# 2. Generar contraseñas locales en subshell (umask 077, sin eco en consola),
#    aplicar bootstrap de roles y actualizar cada URL en su archivo local no versionado
#    reemplazando cualquier línea DATABASE_URL previa en .env.local sin duplicarla:
(
  umask 077
  MIGRATOR_PWD="$(openssl rand -hex 24)"
  APP_PWD="$(openssl rand -hex 24)"
  psql -q "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
    -v migrator_password="$MIGRATOR_PWD" \
    -v app_password="$APP_PWD" \
    -f supabase/bootstrap/00-roles.sql
  touch .env.local
  grep -v '^DATABASE_URL=' .env.local > .env.local.tmp || true
  printf 'DATABASE_URL=postgresql://turnosbahia_app:%s@127.0.0.1:54322/postgres\n' "$APP_PWD" >> .env.local.tmp
  mv .env.local.tmp .env.local
  printf 'DATABASE_MIGRATION_URL=postgresql://turnosbahia_migrator:%s@127.0.0.1:54322/postgres\n' "$MIGRATOR_PWD" > .env.migration.local
)

# 3. Aplicar migraciones Drizzle idempotentes (0000..0007: esquemas, profiles, rate limiting, recovery, audit_logs, coordinación MFA y núcleo multi-tenant + RLS)
#    y bootstrap ADR-014 (FK física profiles.id -> auth.users.id en local)
(set -a; source .env.migration.local; set +a; npm run db:migrate)
psql -q "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -f supabase/bootstrap/01-profiles-auth-fk.sql

# 4. Consultar URL de Auth, clave publicable (`sb_publishable_*`) y Mailpit local (http://127.0.0.1:54324)
supabase status

# 5. Al terminar, liberar recursos locales
supabase stop && colima stop
```

### Comandos principales

| Comando | Propósito |
| :--- | :--- |
| `npm run typecheck` | Verificación TypeScript en modo `strict` (`tsc --noEmit`). |
| `npm run lint` | ESLint 10 + reglas de frontera de módulos (`no-restricted-imports`). |
| `npm run test:unit` | Pruebas unitarias Vitest (`tests/unit/`). |
| `npm run db:migrate` | Migraciones Drizzle idempotentes (requiere `DATABASE_MIGRATION_URL` en subshell). |
| `npm run test:integration:app` | Integración de aplicación, BD, RLS y concurrencia del coordinador MFA (`ADR-017`). |
| `npm run test:provider:guarantees` | Garantías documentadas de Supabase Auth (`gotrue:v2.199.0`). |
| `npm run test:recovery` | Recuperación ante fallos, fencing tokens, cuarentena y resolución CLI. |
| `npm run test:provider:limitations` | Caracterización manual de limitaciones upstream de GoTrue (`R-01`; workflow separado). |
| `npm run build` | Build portable `standalone` sin credenciales productivas. |
| `npm run test:e2e` | Playwright Chromium desktop y mobile sobre `.next/standalone/server.js` con lanzador aislado. |
| `npm audit --omit=dev` | Auditoría de dependencias de producción (ver inventario y alertas de dev en [docs/STATUS.md](docs/STATUS.md)). |

Procedimientos administrativos CLI aislados del runtime web (requieren subshell controlada con `DATABASE_MIGRATION_URL` / `SUPABASE_ADMIN_DB_URL` según [docs/SECURITY.md](docs/SECURITY.md) §2.2): `src/db/promote-admin.ts` (promoción por UUID confirmado) y `src/db/resolve-mfa-operation.ts` (cuarentena y resolución auditada de operaciones MFA).

---

## Metodología de desarrollo

El proyecto opera bajo el **Protocolo de Desarrollo Autónomo V2** definido en [AGENTS.md](AGENTS.md), con autoridad final del desarrollador humano:
- **Antigravity (Gemini):** ejecución autónoma de extremo a extremo dentro de cada fase autorizada (análisis, implementación, pruebas, corrección y documentación).
- **Codex (GPT):** auditoría independiente al cierre de fase sobre arquitectura, seguridad (`differential-review`, `insecure-defaults`), concurrencia y pruebas; comunica hallazgos accionables mediante `docs/REVIEW.md` cuando corresponda.
- **Handoff:** coordinado a través del repositorio en [docs/STATUS.md](docs/STATUS.md).
