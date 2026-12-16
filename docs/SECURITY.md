# Arquitectura de Seguridad y Privacidad — Turnos Bahía

Este documento establece el modelo de amenazas, control de acceso (RBAC), protección del acceso por DNI y códigos de crédito, estándares criptográficos, privacidad (Ley 25.326) y compuertas de auditoría para **Antigravity** y **Codex**.

---

## 1. Modelo de amenazas del dominio

| Amenaza | Vector de ataque | Impacto | Mitigación arquitectónica |
| :--- | :--- | :--- | :--- |
| **Enumeración de DNI y robo de códigos de crédito** | Atacante prueba DNIs de Bahía Blanca en `/mi-turno` para ver reservas ajenas y robar códigos de seña. | **Crítico** (fuga PII + pérdida económica directa). | Respuesta genérica sin revelar existencia del DNI + **OTP de 6 dígitos** por email (TTL 10 min, máx. 5 intentos, rate limit) + sesión efímera `HttpOnly` + canje atómico vinculado a `(establishment_id, client_dni_hash)`. |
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
| Ver historial, cancelar/reprogramar y ver/canjear créditos | No | **Solo propio `dni_hash`** | No | No | Solo lectura soporte *(auditado)* |
| Gestionar propia agenda, bloqueos y turnos manuales | No | No | **Solo propio `professional_id`** | **Todo su `establishment_id`** | No |
| CRUD servicios, horarios, profesionales, clientes del local | No | No | No | **Solo su `establishment_id`** | No |
| Vincular OAuth Mercado Pago y aceptar política de señas | No | No | No | **Solo su `establishment_id` (Plan Ilimitado)** | No *(ni ve tokens)* |
| Aprobar/suspender locales, categorías y asignar planes | No | No | No | No | **Sí *(auditado)*** |

---

## 3. Diseño de seguridad del acceso por DNI y códigos de crédito

### 3.1 Flujo DNI + OTP (`/mi-turno`)
1. Cliente ingresa su DNI (normalizado a 7–8 dígitos numéricos).
2. Servidor calcula `dni_hash = HMAC-SHA256(dni_normalized, DNI_PEPPER)`.
3. **Anti-enumeración:** Independientemente de si el `dni_hash` tiene reservas o no, el endpoint responde en tiempo similar con `200 OK` y mensaje genérico (*"Si existen reservas asociadas a este DNI, enviamos un código de verificación a tu email registrado"*).
4. Si existen reservas asociadas con email válido:
   - Generar OTP de 6 dígitos con `crypto.randomInt(0, 1_000_000)` (`CSPRNG`).
   - Guardar `otp_hash = HMAC-SHA256(dni_hash + ':' + otp, OTP_PEPPER)` en `dni_verification_challenges` con `expires_at = now() + 10 min`, `attempts = 0`.
   - Encolar envío vía Resend.
5. **Validación:** Máximo 5 intentos por desafío; tras 5 fallos, invalidar el desafío inmediatamente. Comparación en tiempo constante (`crypto.timingSafeEqual`).
6. **Sesión efímera:** Emitir token firmado (JWT HS256 o token opaco en BD) en cookie `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, TTL **30 minutos**, con scope estricto `dni_portal` vinculado al `dni_hash`.

### 3.2 Seguridad de códigos de crédito de seña (`deposit_credits`)
- **Generación:** 8 caracteres alfanuméricos sin caracteres ambiguos (`0/O/1/I`) generados con `CSPRNG` (`TB-XXXX-XXXX`, ≥ 40 bits de entropía + ligadura obligatoria a `establishment_id` + `client_dni_hash` + sesión OTP/auth, por lo que no es explotable por fuerza bruta).
- **Almacenamiento:** Se guarda `code_hash = HMAC-SHA256(code, CREDIT_PEPPER)` y `code_last4` para referencia visual; el código completo se envía por email al emitirse y se muestra únicamente dentro de la sesión verificada del dueño.
- **Canje irrepetible:** Dentro de la transacción de reserva, el `UPDATE ... WHERE code_hash = $1 AND establishment_id = $2 AND client_dni_hash = $3 AND status = 'active' AND expires_at > now() RETURNING id` garantiza que el código solo pueda usarse **una vez**, **dentro de los 30 días corridos**, por el **mismo DNI** y en el **mismo establecimiento**.

---

## 4. Estándares criptográficos y gestión de secretos

- **Fail-fast al arranque (`src/lib/env.ts`):** Todas las variables críticas son obligatorias sin valores por defecto:
  - `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  - `ENCRYPTION_KEY` (32 bytes en hex/base64 para AES-256-GCM)
  - `DNI_PEPPER`, `OTP_PEPPER`, `CREDIT_PEPPER`, `PORTAL_SESSION_SECRET` (mín. 32 bytes de entropía cada uno)
  - `RESEND_API_KEY`, `ADMIN_NOTIFICATION_EMAIL`, `CRON_SECRET`
  - En MVP 1B: `MP_CLIENT_ID`, `MP_CLIENT_SECRET`, `MP_WEBHOOK_SECRET`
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
- **Rate Limiting:** Aplicado en `/api/auth/*`, solicitud y verificación de OTP (`/mi-turno`), creación de reservas/holds y búsqueda pública.

---

## 6. Compuertas de auditoría de seguridad (Antigravity ↔ Codex)

Todo cambio que toque `identity/`, `bookings/`, `credits/`, `payments/`, `subscriptions/`, migraciones RLS o `env.ts` se clasifica como **ALTO RIESGO** y requiere obligatoriamente antes de cerrar la vertical:
1. Revisión con `.agents/skills/insecure-defaults/SKILL.md` (6 categorías + filtro de refutación en 5 pasos).
2. Revisión diferencial independiente por **Codex (GPT)** aplicando `.agents/skills/differential-review/SKILL.md`.
3. Evidencia verde de los tests de seguridad/concurrencia en Vitest (anti-IDOR, RLS, concurrencia de slots/cupos/créditos, firmas HMAC).
4. Los reportes de auditoría se guardan únicamente en rutas aprobadas dentro del repositorio o se entregan en respuesta (nunca en Escritorio ni `~/.claude/`).
