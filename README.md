# Turnos Bahía

Plataforma web comercial **SaaS B2B2C + Marketplace local** para la gestión y reserva online de turnos de servicios, con lanzamiento inicial en **Bahía Blanca, Argentina** y arquitectura geográficamente agnóstica preparada para expansión.

> **Cierre local de Fase 7 autorizado.** Revisión de correcciones pendiente. Ver [directorio y calendario](docs/STATUS.md#directorio-y-calendario-públicos). Fases 5B y 6 cerradas con datos simulados. Para pruebas de rendimiento, restauración de la agenda, métricas y condiciones de lanzamiento, ver [guía del piloto](docs/PILOT.md). No se habilitaron pagos ni servicios externos.

> **MVP 1A cerrado el 23/12/2026.** Incluye directorio, agenda profesional, reservas web y manuales y gestión de turnos sin seña en `/mi-turno`. El envío externo de correos y el programador externo siguen pendientes. Ver [estado del proyecto](docs/STATUS.md).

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
| [docs/IDENTIDAD_VISUAL.md](docs/IDENTIDAD_VISUAL.md) | Identidad «Bahía», maqueta de referencia y criterios de diseño en modo claro y oscuro. |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Requisitos funcionales (`RF-*`), no funcionales (`RNF-*`) y criterios de aceptación. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Arquitectura modular, estructura de carpetas, algoritmo de disponibilidad, pagos, testing y despliegue. |
| [docs/DATABASE.md](docs/DATABASE.md) | Modelo ER en PostgreSQL, constraints anti-*double-booking*, locks, índices y RLS multi-tenant. |
| [docs/SECURITY.md](docs/SECURITY.md) | Modelo de amenazas, RBAC, protección del acceso por DNI + OTP, cifrado, privacidad (Ley 25.326) y auditoría. |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Fases verticales iterativas, controles de TDD y auditoría independiente y criterio de salida a producción. |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Registro cronológico de decisiones técnicas y de negocio (ADRs), incluyendo `ADR-014` validado en PostgreSQL 17 local (pendiente de validación en Supabase Cloud). |
| [docs/STATUS.md](docs/STATUS.md) | Estado vivo, dependencias/versiones instaladas, resultados de auditorías, alertas pendientes y handoff Antigravity ↔ Codex. |

---

## Requisitos del entorno local y puesta en marcha

- **Node.js:** `24.x` (`>=24.0.0 <25.0.0`; ver `.nvmrc`) y **npm** `11+`
- **Git:** `2.30+`
- **Docker (Colima en Apple Silicon) + Supabase CLI (`3.6+`) + `psql` (`libpq`):** proveen PostgreSQL 17 local (`127.0.0.1:54322`) con `auth.users`, `auth.uid()` y `btree_gist`, Supabase Auth / GoTrue (`127.0.0.1:54321`) y Mailpit local (`127.0.0.1:54324`, exclusivo de desarrollo/CI para confirmación de correo y recuperación).
- **Playwright Chromium:** requerido para `npm run test:e2e`.

### Abrir una instalación local ya configurada

Con Colima y Supabase activos, ejecutá `npm run dev` desde la raíz y abrí [http://localhost:3000](http://localhost:3000). Si ya hay un servidor de este proyecto en ese puerto, usá esa pestaña. Verificá la conexión a la base en [/api/health](http://localhost:3000/api/health).

Para probar el panel, creá una cuenta con un correo de prueba y abrí el enlace de confirmación en [Mailpit local](http://127.0.0.1:54324) desde el mismo navegador. Mantené el mismo host que `APP_URL` durante el flujo.

- Si aparece `startup.runtime_env_invalid`, revisá los nombres de los campos indicados en `.env.local`. El mensaje `Ready` puede aparecer antes de la validación. Conservá las claves entre reinicios y evitá repetir el bootstrap de roles, que cambia las contraseñas locales.
- Si macOS rechaza el monitor nativo con `unable to start FSEvent stream`, usá `WATCHPACK_POLLING=true npm run dev` en esa terminal. Esta opción de desarrollo consume más recursos y está desactivada por defecto.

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

# 3. Aplicar migraciones Drizzle idempotentes (0000..0017, incluidos RLS, la cola, la gestión de planes, el catálogo y la agenda)
#    y bootstrap ADR-014 (FK física profiles.id -> auth.users.id en local)
(set -a; source .env.migration.local; set +a; npm run db:migrate)
psql -q "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -f supabase/bootstrap/01-profiles-auth-fk.sql

# 4. Consultar URL de Auth, clave publicable (`sb_publishable_*`) y Mailpit local (http://127.0.0.1:54324)
supabase status

# 5. Con la configuración completa, iniciar la web y mantener abierta la terminal
npm run dev

# 6. Solo al terminar, detener Next con Ctrl+C y liberar recursos locales
supabase stop && colima stop
```

### Alta y administración de establecimientos

**Fase 6 en local.** Las pruebas usan respuestas de Mercado Pago simuladas. Con la base local de integración migrada hasta `0021`, ejecutá `npm run test:unit -- tests/unit/payments.test.ts` y `npm run test:integration:app -- tests/integration/portal.test.ts -t '6 ·'`. No cargues credenciales de Mercado Pago en estos tests. El proveedor externo y el programador permanecen desactivados. Ver [condiciones de prueba](docs/DECISIONS.md#adr-024--mercado-pago-en-entorno-sintético).

**Fase 5B en local.** Los créditos de seña están desactivados por defecto. Para reproducir el flujo completo con datos sintéticos, ejecutá `npm run test:integration:app -- tests/integration/portal.test.ts -t 5B` con el entorno de integración local y todas las migraciones aplicadas. La prueba crea sus propios locales, verifica el OTP en la cola y activa la simulación solo durante el caso. No precisa credenciales de pago ni correos externos. Ver [ADR-023](docs/DECISIONS.md).

**Portal de clientes.** Abrí `/mi-turno` desde **Mis turnos**. Para vincular una reserva, ingresá DNI, correo de origen y el código de reserva del comprobante. Para consultar el historial ya vinculado, omití el código de reserva. El OTP se encola cifrado. Con el transporte desactivado no llega correo real y Mailpit solo cubre Supabase Auth. Las pruebas de 5A verifican la cola con datos sintéticos sin exponer códigos en la interfaz.

Con las variables locales configuradas y las migraciones hasta `0021` aplicadas, iniciá sesión con una cuenta confirmada. En **Mi cuenta → Mis establecimientos → Sumá tu negocio** cargá la ficha y el nombre de la primera agenda. El alta crea un establecimiento en revisión con plan Free y encola el aviso en la misma transacción. El titular puede seguir el estado desde esa sección.

Para pruebas locales, usá `ADMIN_NOTIFICATION_EMAIL=admin@example.test` y `EMAIL_TRANSPORT_MODE=disabled`. El aviso queda en la cola. En un entorno público, el alta requiere un destinatario operativo y transporte Resend. No habilitar altas reales antes de validar entrega y recuperación del programador.

En **Panel de administración → Gestionar establecimientos**, un administrador con MFA puede filtrar, revisar fichas, aprobar, rechazar, suspender, reactivar y asignar planes. Desde **Categorías** puede modificar el catálogo y desactivar rubros sin perder referencias.

Los ascensos son inmediatos. Para reducir el plan se respeta el fin del período vigente. Si falta o ya venció, el administrador debe ingresar un cierre futuro en hora argentina. Cuando hay varias agendas activas, el titular elige una en **Mis establecimientos**. Al vencer el período, el administrador puede usar **Aplicar si venció el período**. El proceso automático independiente usa `POST /api/internal/cron/plan-reductions` sin cuerpo, con `Authorization: Bearer <CRON_SECRET>`. Procesa hasta 20 solicitudes elegibles por ejecución. El programador externo sigue pendiente.

### Configurar y consultar una agenda

1. Desde **Mis establecimientos → Servicios y agenda**, elegí un profesional. Creá un servicio y, si corresponde, sus adicionales. El servicio se asigna a esa agenda. Para ofrecerlo en otra, seleccioná al profesional y editá la asignación. Los precios se expresan en ARS. Una seña configurada en un local aprobado con plan Ilimitado activo solo se muestra como estimación fuera del entorno de pruebas.
2. En **Horarios**, agregá una franja por cada tramo de atención. Para trabajar de 9 a 13 y de 16 a 20, cargá dos franjas. Un horario especial reemplaza al semanal para esa fecha. Un bloqueo resta únicamente el tramo indicado. El personal accede por **Mi agenda** y gestiona sus propios horarios, excepciones y bloqueos.
3. En **Disponibilidad**, elegí fecha, servicio y adicionales. La consulta muestra precio, duración, margen y horas de inicio posibles en la zona del establecimiento. La vista previa es privada y no genera reservas ni cobros.

### Reservar sin seña

1. Usá un establecimiento aprobado con plan activo, un servicio asignado y al menos una franja futura. Abrí `/` o `/<slug>` en el mismo origen configurado en `APP_URL`. En desarrollo podés usar [localhost](http://localhost:3000).
2. Elegí un servicio, profesional, fecha y adicionales. Consultá horarios y completá el turno con datos de prueba. Si dos personas eligen el mismo horario, solo una obtiene la confirmación. Ante un corte de conexión repetí la solicitud sin cambiar los datos.
3. En **Servicios y agenda → Calendario** podés consultar el día o los siete días desde la fecha elegida, registrar un turno manual, cancelar y marcar asistencia o ausencia tras su finalización. El dueño también dispone de **Clientes** para historial, notas y bloqueo de nuevas reservas.
4. El correo queda en la cola cifrada con el transporte local deshabilitado. Las cuentas y locales de las pruebas no son un catálogo de demostración. Los ensayos de Fase 4 suspenden sus locales al terminar.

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

El proyecto opera bajo el **Protocolo de Desarrollo Autónomo V2** definido en [AGENTS.md](AGENTS.md), con autoridad final del desarrollador humano. La cabecera de [docs/STATUS.md](docs/STATUS.md) indica qué agente ocupa cada rol.

- **Implementación.** El agente responsable desarrolla, prueba, corrige y documenta cada fase autorizada.
- **Auditoría independiente.** El otro agente revisa arquitectura, seguridad, concurrencia y pruebas al cierre de la fase. Registra los hallazgos en [docs/REVIEW.md](docs/REVIEW.md) cuando corresponda.
- **Aprobación.** El desarrollador humano autoriza el cierre y el inicio de la siguiente fase.
