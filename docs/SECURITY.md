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

### 2.1 Sesiones de cuenta
Usar Supabase Auth mediante servidor, con cookies Secure, HttpOnly y SameSite=Lax. El servidor mantiene y renueva la sesión, verifica autenticidad y vigencia y protege mutaciones contra CSRF. No depender de un cliente de navegador que deba leer el refresh token. Verificar rol vigente y MFA de nivel AAL2 en cada operación administrativa, incluidas acciones directas y API. Impedir autoasignación de roles. Probar renovación, recuperación y cierre de sesión. Configurar Resend como SMTP para correos de Auth antes de probar con destinatarios externos, previa autorización. Las notificaciones de negocio siguen el outbox.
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
