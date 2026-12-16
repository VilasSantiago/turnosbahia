# Arquitectura de Seguridad y Privacidad — Turnos Bahía

Este documento establece el modelo de amenazas, control de acceso (RBAC), protección del acceso por DNI y códigos de crédito, estándares criptográficos, privacidad (Ley 25.326) y compuertas de auditoría para **Antigravity** y **Codex**.

---

## 1. Modelo de amenazas del dominio

| Amenaza | Vector de ataque | Impacto | Mitigación arquitectónica |
| :--- | :--- | :--- | :--- |
| **Exposición de historial y créditos** | Un DNI puede figurar en reservas con distintos correos. | Crítico | Vinculación verificada por reserva, OTP y sesión limitada a la identidad verificada según §3. |
| **Fuga multi-tenant (IDOR)** | Profesional A manipula `establishmentId` o `bookingId` para leer clientes o cancelar turnos del Profesional B. | **Crítico** (violación de aislamiento comercial y PII). | Defensa en 3 capas: `TenantContext` resuelto en servidor desde `establishment_members` + RLS PostgreSQL con `FORCE ROW LEVEL SECURITY` + tests anti-IDOR obligatorios. |
| **Double-booking por condición de carrera** | Dos clientes reservan el mismo horario al milisegundo, o el profesional bloquea mientras un cliente confirma. | **Alto** (solapamiento real en el local). | `pg_advisory_xact_lock` por profesional + constraint `EXCLUDE USING gist` en PostgreSQL (`23P01` → `409 Conflict`). |
| **Evasión de cupo mensual (Free/Pro)** | Solicitudes concurrentes superan el tope mensual (ej. turno #15). | **Alto** (evasión de monetización). | `pg_advisory_xact_lock` por establecimiento + conteo transaccional dentro de la misma TX de reserva. |
| **Bloqueo malicioso de agenda (*Hold DoS*)** | Bot/competidor inicia decenas de reservas con seña sin pagar para inmovilizar slots 15 min. | **Alto** (caída comercial del profesional). | Máx. 2 holds activos simultáneos por `dni_hash`/IP + rate limiting estricto + TTL corto (15 min) + limpieza perezosa y cron cada 5 min. |
| **Falsificación o replay de webhooks de Mercado Pago** | Atacante envía POST falso a `/api/webhooks/mercadopago` para confirmar turnos sin pagar. | **Crítico** (turnos gratis + fraude). | Validación `x-signature` HMAC-SHA256 con `crypto.timingSafeEqual` + ventana `ts` ≤ 5 min + consulta server-to-server obligatoria a `GET /v1/payments/{id}` + `webhook_events` idempotente. |
| **Compromiso de tokens OAuth de profesionales** | Acceso indebido a la BD o logs expone `access_token`/`refresh_token` de Mercado Pago. | **Crítico** (toma de cuentas MP de clientes B2B). | Cifrado en aplicación **AES-256-GCM** con `iv` único y `key_version` + redacción obligatoria en logs + `mp_accounts` bloqueada por RLS a roles cliente. |
| **Configuración *fail-open* / secretos de fallback** | Variable de entorno omitida en deploy hace caer la app en un secreto por defecto o desactiva auth. | **Crítico**. | Validación `src/lib/env.ts` *fail-fast* con Zod al arranque + auditoría `insecure-defaults` en cada vertical. |
| **Fraude de locales falsos cobrando señas** | Cuenta fraudulenta se registra para cobrar señas en Bahía Blanca sin existir. | **Alto** (daño reputacional). | Moderación previa obligatoria (`moderation_status = 'pending_review'`), notificación al Admin por Resend y habilitación de señas restringida a locales aprobados en Plan Ilimitado. |

---

## 2. Matriz RBAC (validada siempre en servidor)

Política **deny-by-default** ejecutada por `authorize(actor, action, resource)` antes de cualquier operación de negocio:

| Recurso / Acción | `public_guest` | `client_dni_session` / `client` | `staff` | `establishment_owner` | `platform_admin` *(MFA)* |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Ver directorio y perfiles `approved` | Sí | Sí | Sí | Sí | Sí |
| Consultar disponibilidad y crear reserva online | Sí | Sí | Sí | Sí | No |
| Solicitar OTP por DNI (`/mi-turno`) | Sí *(rate-limited)* | Sí | — | — | — |
| Ver historial, cancelar/reprogramar y ver/canjear créditos | No | Solo reservas y créditos vinculados a su identidad verificada | No | No | Soporte auditado con datos mínimos, sin códigos completos |
| Gestionar propia agenda, bloqueos y turnos manuales | No | No | **Solo propio `professional_id`** | **Todo su `establishment_id`** | No |
| CRUD general de servicios, horarios, profesionales y clientes del local | No | No | No | **Solo su `establishment_id`** | No |
| Vincular OAuth Mercado Pago y aceptar política de señas | No | No | No | **Solo su `establishment_id` (Plan Ilimitado)** | No *(ni ve tokens)* |
| Aprobar/suspender locales, categorías y asignar planes | No | No | No | No | **Sí *(auditado)*** |

El dueño y el staff pueden cancelar turnos como profesionales dentro de su ámbito. El staff solo gestiona bloques, excepciones, horarios y estados de su agenda. El CRUD general de horarios y la cartera completa corresponden al dueño. Negar el acceso si falta asignación activa o hay discrepancias. Para solicitudes privadas ajenas devolver una respuesta indistinguible de recurso inexistente.

### 2.1 Sesiones de cuenta, recuperación y logout *(implementado en Fase 2.1; MFA AAL2 en Fase 2.2)*
- **Sesiones server-side:** Supabase Auth (`@supabase/ssr`) exclusivamente en servidor, con cookies endurecidas `HttpOnly`, `SameSite=Lax` y `Secure` en HTTPS (`buildHardenedCookieOptions`). Prohibido almacenar tokens en `localStorage`/`sessionStorage` o exponer refresh tokens al navegador.
- **Validación y renovación (`src/proxy.ts`):** Toda verificación de sesión usa `supabase.auth.getUser()` (nunca `getSession()`) y, cuando se requiere `session_id` o `aal`, `supabase.auth.getClaims()`. `src/proxy.ts` (Next.js 16) renueva tokens expirados en servidor propagando cookies y encabezados anti-caché (`Cache-Control: private, no-cache, no-store, must-revalidate, max-age=0`, `CDN-Cache-Control: no-store`, `Pragma: no-cache`, `Expires: 0` y `Vary: Cookie` en redirects y Route Handlers; en páginas RSC Next.js 16.5.2 sobrescribe `Vary`, preservando intactos los encabezados no-store).
- **Confirmación de correo y PKCE:** Registro con confirmación obligatoria (`enable_confirmations = true`, Mailpit exclusivo en local y CI; SMTP Resend antes de usuarios externos previa autorización). `/api/auth/callback` detecta fallos PKCE entre dispositivos (`pkce_cross_device`), valida redirecciones sobre URLs normalizadas contra allowlist explícita (`sanitizeRedirectPath` / `buildAuthorizedRedirectUrl`), preserva sesiones legítimas preexistentes cuando falla la validación inicial del enlace y revoca únicamente sesiones nuevas incompletas vía cliente efímero si ocurre un fallo posterior al intercambio (`MEDIUM-05`/`MEDIUM-06`).
- **Recuperación olvidada vs. cambio voluntario de contraseña (`ADR-015`):**
  - *Recuperación olvidada:* el solicitante recibe `tb_recovery_intent` (HMAC-SHA256); el callback valida el enlace, extrae `(user_id, session_id)` vía `getClaims()`, emite `tb_recovery_proof` (`v2`, TTL 10 min) y registra su hash HMAC en `private.recovery_authorizations`. Al confirmar la nueva clave, `private.consume_recovery_authorization` ejecuta un consumo atómico e irreversible en PostgreSQL **antes** de `updateUser()` (sin transacciones SQL abiertas durante llamadas HTTP, sin lease ni reactivación). Ante fallo/timeout tras el consumo, se informa resultado incierto sin afirmar éxito ni intactitud. Tras confirmar el cambio, se revocan todas las sesiones (`signOut({ scope: "global" })`) comprobando explícitamente errores del SDK.
  - *Cambio voluntario (`/cuenta`):* exige reautenticación previa con contraseña actual mediante cliente efímero (`verifyCurrentPasswordCredential`) y revoca sesiones en otros dispositivos (`signOut({ scope: "others" })`), diferenciando advertencias si la revocación remota falla.
- **Logout resiliente (`POST /api/auth/logout` y `logoutAction`):** Protegido con verificación estricta CSRF (`Origin`/`Referer` contra `APP_URL`) y rate limiting en la revocación remota. Ante rate limit (`429`), fallo de PostgreSQL (`503`) o fallo de Supabase Auth (`502` / `logout_remote_incomplete`), siempre se eliminan las cookies locales de sesión (`sb-*`, `tb_recovery_proof`, `tb_recovery_intent`), diferenciando cierre local de revocación remota.
- **Autorización y MFA administrativo:** `public.profiles` impide autoasignación/escalamiento de `platform_role` con triple barrera (schema Zod, `GRANT UPDATE` por columna y trigger `BEFORE INSERT OR UPDATE` + `FORCE RLS`). El MFA TOTP obligatorio de nivel `AAL2` para `platform_admin` y `authorize()` centralizado se implementan en **Fase 2.2**.
---

## 3. Diseño de seguridad del acceso por DNI y códigos de crédito

### 3.1 Flujo DNI + OTP (`/mi-turno`)
1. Solicitar DNI y correo. Normalizar DNI (7–8 dígitos) y calcular HMAC con DNI_PEPPER. El correo ingresado o cargado por un profesional es solo un dato de contacto. Verificar un correo demuestra control del buzón, no titularidad civil del DNI.
2. En el alta o reclamo de una reserva, emitir un desafío de vinculación para esa reserva y su correo de origen. Para señas, ligar el desafío a un identificador de solicitud de un solo uso antes del hold y transferir el vínculo a la reserva al crearla. Tras validarlo, asociar solo esa reserva a la identidad del par DNI y correo verificado. Las reservas manuales requieren la misma prueba. No agrupar registros previos por coincidencia de DNI ni cambiar el destinatario desde una reserva posterior. Una cuenta Supabase tampoco hereda historial por declarar un DNI.
3. Para entrar al portal enviar el OTP exclusivamente al correo ya vinculado al par. Responder siempre 200 con mensaje y tiempos comparables, sin indicar existencia de DNI, correo ni combinación. Aplicar límites compartidos entre instancias por IP, par y DNI, también al reenviar.
4. Generar seis dígitos con CSPRNG. Guardar HMAC con OTP_PEPPER que incluya desafío, propósito, par y reserva cuando corresponda. Encolar el secreto cifrado con prioridad y caducidad. Invalidar desafíos anteriores del mismo ámbito al reenviar. TTL 10 minutos. Comparar en tiempo constante y actualizar intentos o consumir una sola vez en operación atómica, incluso bajo concurrencia. Invalidar al quinto fallo.
5. Solo tras verificar, emitir sesión opaca revocable de 30 minutos, cookie HttpOnly, Secure, SameSite=Lax, Path=/, ámbito dni_portal. Guardar únicamente el hash del token. Derivar del servidor la identidad para cada consulta, cancelación o canje. La sesión de cuenta opcional exige el mismo vínculo verificado.
6. Para cambiar correo probar ambos buzones, invalidar sesiones y auditar el cambio. Si falta acceso o existe conflicto, suspender la transferencia hasta recuperación asistida con verificación independiente. Nunca fusionar historiales automáticamente.

### 3.2 Seguridad de códigos de crédito de seña (`deposit_credits`)
- **Generación:** 8 caracteres alfanuméricos sin caracteres ambiguos (`0/O/1/I`) generados con `CSPRNG` (`TB-XXXX-XXXX`, ≥ 40 bits de entropía + ligadura obligatoria a `establishment_id` + `client_dni_hash` + sesión OTP/auth, con límites de intentos por identidad y origen).
- **Visualización (RF-03):** Conservar HMAC para búsqueda, últimos cuatro caracteres y copia cifrada autenticada con clave versionada y contexto de identidad, local y crédito. Descifrar solo para entrega y visualización por el titular verificado. Excluir el código de logs, soporte y métricas. Eliminar la copia recuperable al terminar su uso y purgar los payloads de entrega.
- **Canje:** Aplicar exclusivamente la secuencia de [Arquitectura §5.1](ARCHITECTURE.md). El DNI por sí solo nunca concede permiso.

---

## 4. Estándares criptográficos y gestión de secretos

- **Fail-fast al arranque (`src/lib/env.ts` y `src/instrumentation.ts`):** Todas las variables críticas son obligatorias sin valores por defecto:
  - `APP_URL`, `DATABASE_URL` (rol `turnosbahia_app`, sin `BYPASSRLS`), `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_*`, con compatibilidad controlada para `NEXT_PUBLIC_SUPABASE_ANON_KEY`).
  - Rechazo fail-fast de cualquier clave privilegiada (`sb_secret_*` o JWT cuyo `role` no sea `anon`) en variables públicas; el arranque web también aborta si detecta `DATABASE_MIGRATION_URL`, `SUPABASE_ADMIN_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY` o `SUPABASE_SECRET_KEY`.
  - Exigencia de `https://` en `APP_URL` y `NEXT_PUBLIC_SUPABASE_URL` y de `TRUSTED_PROXY_MODE` (`vercel` o `reverse_proxy`) para todo host no loopback (`MEDIUM-01`/`MEDIUM-04`).
  - `ENCRYPTION_KEY` (64 hex chars / 32 bytes para AES-256-GCM) y `ENCRYPTION_KEY_VERSION`
  - `DNI_PEPPER`, `OTP_PEPPER`, `CREDIT_PEPPER`, `PORTAL_SESSION_SECRET`, `CRON_SECRET` (mín. 32 caracteres de entropía cada uno)
  - Diferidas a sus respectivas fases: `RESEND_API_KEY`, `ADMIN_NOTIFICATION_EMAIL` (Fase 2.4+); `MP_CLIENT_ID`, `MP_CLIENT_SECRET`, `MP_WEBHOOK_SECRET` (MVP 1B).
- **Algoritmos permitidos:**
  - Cifrado simétrico en reposo (tokens OAuth MP, DNI cifrado): **AES-256-GCM** con IV aleatorio de 96 bits por operación + `auth_tag` + `key_version`.
  - Hashing indexado / firmas / webhooks: **HMAC-SHA256** verificado con `crypto.timingSafeEqual`.
  - Aleatoriedad: exclusivamente `node:crypto` (`randomBytes` / `randomInt`); prohibido `Math.random()`.
  - Contraseñas: delegadas a Supabase Auth (bcrypt/Argon2). Prohibido MD5/SHA-1/DES/ECB.

---

## 5. Privacidad (Ley 25.326), headers HTTP y logging seguro

- **Minimización y redacción de PII:**
  - Nunca incluir DNI, email, teléfono, tokens ni códigos de crédito en query params de URL ni en logs.
  - El logger central (`src/lib/logger.ts`) redacta automáticamente campos sensibles (`authorization`, `cookie`, `dni`, `otp`, `access_token`, `refresh_token`, `code`, `password`).
  - Enmascarado en UI del profesional donde corresponda y soporte previsto para solicitudes de acceso/supresión de datos personales.
- **Errores seguros:** Todo error no controlado devuelve mensaje genérico en español + `requestId` para correlación interna; nunca devuelve stack traces, queries SQL ni nombres de tablas/constraints al cliente.
- **Headers de seguridad (Next.js `next.config`):**
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY` *(excepto ruta futura de widget embebible con `CSP frame-ancestors` controlado)*
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `Content-Security-Policy` restrictiva evitando `unsafe-eval`.
- **Rate Limiting (`ADR-016`):** Respaldado atómicamente por PostgreSQL (`private.rate_limit_buckets` + `private.consume_rate_limit`, claves HMAC-SHA256 sin PII en claro) y frontera explícita de proxies (`TRUSTED_PROXY_MODE`: `none` exclusivo loopback local sin confiar en headers del cliente, `vercel` priorizando `x-vercel-forwarded-for`, o `reverse_proxy` leyendo `x-forwarded-for` desde la derecha según `TRUSTED_PROXY_HOPS`, con normalización estricta IPv4/IPv6). Aplicado en Server Actions de autenticación, `/api/auth/callback` y revocación remota en `/api/auth/logout` (y se extenderá a `/mi-turno`, reservas/holds y búsqueda pública en sus fases).

### 5.1 Retención y minimización
- No persistir DNI reversible salvo finalidad justificada y autorizada. Limitar las notas del MVP a información operativa, sin datos clínicos. Restringir su lectura a dueños autorizados.
- Purgar desafíos y sesiones vencidos o consumidos al siguiente ciclo de limpieza. Retirar secretos de mensajes enviados, vencidos o abandonados, incluso en errores definitivos. Mostrar al administrador solo metadatos saneados.
- Antes de admitir datos reales, documentar finalidad, responsable, plazo aprobado y mecanismo de borrado o anonimización por categoría (reservas, cartera, pagos, auditoría, proveedores y backups). Separar conservación obligatoria de datos operativos. Probar solicitudes de acceso, rectificación y supresión, y reaplicar bajas tras una restauración.
---

## 6. Compuertas de auditoría de seguridad (Antigravity ↔ Codex)

Todo cambio que toque `identity/`, `bookings/`, `credits/`, `payments/`, `subscriptions/`, migraciones RLS o `env.ts` se clasifica como **ALTO RIESGO** y requiere obligatoriamente antes de cerrar la vertical:
1. Revisión con `.agents/skills/insecure-defaults/SKILL.md` (6 categorías + filtro de refutación en 5 pasos).
2. Revisión diferencial independiente por **Codex (GPT)** aplicando `.agents/skills/differential-review/SKILL.md`.
3. Evidencia verde de los tests de seguridad/concurrencia en Vitest (anti-IDOR, RLS, concurrencia de slots/cupos/créditos, firmas HMAC).
4. Los reportes de auditoría se guardan únicamente en rutas aprobadas dentro del repositorio o se entregan en respuesta (nunca en Escritorio ni `~/.claude/`).
