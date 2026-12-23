<!-- Formato para el auditor según AGENTS.md §2.4. Anteponer cada dictamen y conservar el historial.
Fase, fecha, auditor, base y enlace a la entrega de STATUS.md.
Dictamen, alcance e impacto revisados, pruebas con resultados y limitaciones.
Hallazgos nuevos por ID con severidad, evidencia, impacto, corrección y criterio de aceptación.
En reauditoría citar cada ID, su estado y la evidencia nueva, incluidos efectos secundarios.
-->

# Auditoría de Fase 5A (Portal de clientes DNI + OTP) y verificación de commit `012addd` · 22 de diciembre de 2026

Base de comparación `012addd` (entrega de Codex en `READY_FOR_GEMINI_REVIEW`, migraciones `0016_dni_portal.sql` y `0017_portal_email_privacy.sql`, `ADR-022`). **Dictamen: APROBACIÓN TÉCNICA FAVORABLE PARA EL CIERRE LOCAL DE LA FASE 5A, SUJETO A APROBACIÓN HUMANA.** Cero hallazgos `CRITICAL`, `HIGH` o `MEDIUM` abiertos (2 observaciones `LOW` opcionales). Revisión independiente con `differential-review`, `insecure-defaults`, `supabase-postgres-best-practices`, `vercel-react-best-practices` y `web-design-guidelines`, más pruebas reales en PostgreSQL 17.12, standalone (`F5_HTTP=1`) y Chromium Playwright (desktop y mobile). No se modificó la implementación ni `.git/`.

## Verificación del commit local pendiente (`012addd`)

- **Estado en el repositorio principal:** **PENDIENTE DE INCORPORAR.** `main` continúa en `d3f024be02be28997e4a639af2b268367b2a7e01`; el objeto `012addd` todavía no existe en `.git/`.
- **Integridad del paquete `/tmp/turnos-cierre.KLU0mX2O/cierre.bundle`:** `git bundle verify` **OK** (`012addd2c716ed8611f2326550706540c5d236b6`, padre exacto `d3f024b`, autor `Santiago Vilas`, mensaje `feat: gestionar establecimientos, catálogo, agendas y reservas sin seña (fases 2.5 a 4)`).
- **Auditoría de inventario de `012addd`:** contiene exactamente **77 archivos** de las Fases 2.5–4 (`0011`–`0015`), con **0** secretos (`.env.local`/`.env.migration.local`), **0** archivos de `generated_images/`, **0** resúmenes `docs/REVIEW_*.txt` y **0** archivos de Fase 5A (`0016`/`0017`/`mi-turno`/`portal`).
- **Incorporación segura recomendada (requiere autorización humana):** `git fetch /tmp/turnos-cierre.KLU0mX2O/cierre.bundle HEAD && git reset --mixed 012addd` avanza `main` en *fast-forward* sin tocar ningún archivo de Fase 5A en el árbol de trabajo (luego verificar `git status --short` y el cierre de 5A por separado).

## Alcance verificado de Fase 5A (`RF-03`, `RF-16`, `RF-23`, `H-01`, `H-02`, `H-04`, `M-03`, `ADR-022`)

- **Anti-enumeración, OTP y privacidad:** `POST /api/portal` (`request`) devuelve siempre HTTP `200`, `no-store`, cuerpo uniforme, cookie aleatoria `tb_dni_challenge` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`) y piso de `300 ms` tanto ante coincidencias como ante datos desconocidos o límites de tasa (IP/DNI/par/correo/destinatario en PostgreSQL). `verify` usa `timingSafeEqual` sobre compromiso SHA-256 del HMAC (`OTP_PEPPER`), bloqueo `FOR UPDATE`, tope de 5 intentos, TTL de 10 min, consumo único atómico y cancelación del desafío y avisos previos al reenviar. `0017` eliminó correos legibles de `private.dni_verification_challenges` (`0` filas con `@` verificadas en BD).
- **Aislamiento de identidades, roles y sesiones:** identidades separadas por par `(dni_hash, email_normalized)` sin fusión automática; vinculación individual por reserva; sesión opaca de 256 bits almacenada solo como HMAC (`PORTAL_SESSION_SECRET`, TTL 30 min); cambio de correo con doble OTP, validación de `new_email_hash`, revocación de todas las sesiones anteriores y auditoría `portal.email_changed`; bloqueo de `platform_admin` (`403`) en `/mi-turno` y `/api/portal` (conservando `logout` de limpieza) mientras un profesional `user` opera en contexto separado. En PostgreSQL 17: `ENABLE` + `FORCE RLS` y cero acceso directo en `private.client_identities`, `private.portal_sessions` y `private.dni_verification_challenges`; solo `turnosbahia_portal` ejecuta `portal_history`/`portal_manage` y solo `turnosbahia_app` ejecuta `portal_start`/`portal_attempt`/`portal_consume`/`portal_identity`/`portal_logout`.
- **Reprogramación, cancelación, concurrencia y snapshots:** `private.portal_manage` sigue el orden global de locks (`tb:est` → `tb:quota` → `tb:agenda`), valida versión/idempotencia, ventana de cancelación, límite de reprogramaciones, moderación/suscripción/agenda/servicio/asignación activos, bloqueo del cliente, antelación, horizonte, `slot_fits` y GiST; conserva `counts_toward_quota = true` (`P1`), `quota_month`, `snapshot_*` y `booking_addons`; cancela avisos obsoletos y encola `booking_cancelled` o `booking_rescheduled` + `booking_reminder` al correo vigente de la identidad dentro de la misma transacción. Sin señas ni créditos habilitados (5B en espera tras ratificar P3 en `ADR-022`).

## Observaciones opcionales (`LOW`, no bloqueantes)

- **5A-L01 · LOW · Índice exacto de `booking_verified_pair` y defensa en profundidad del trigger para `cancelled_by_client`.** `booking_verified_pair (client_identity_id, client_dni_hash)` se respalda hoy en `portal_bookings (client_identity_id, ...)` (suficiente porque `client_identities` no muta `dni_hash` ni se borra, aunque figura en auditorías de FKs por columna compuesta). Asimismo, `guard_booking_snapshot` exige `starts_at > clock_timestamp()` para `cancelled_by_professional`, delegando ese chequeo para `cancelled_by_client` en `portal_manage` (seguro porque runtime no tiene `UPDATE` directo en `bookings`; conveniente igualarlo en una migración futura).
- **5A-L02 · LOW · Cookie `Secure` en entornos HTTP sin TLS no-Chromium y sufijo DST en reprogramación.** `src/app/api/portal/route.ts` (28) fija `secure: true` (conforme a `SECURITY.md` §3.1; en pruebas locales funciona en Chromium sobre `127.0.0.1`/`localhost`, pero Safari/WebKit en `http://localhost` la omitiría). En `src/app/mi-turno/page.tsx` (47), las opciones de reprogramación no agregan sufijo UTC para horas repetidas en husos con DST (sin impacto en `America/Argentina/Buenos_Aires`).

## Validación independiente ejecutada (Gemini)

- **Estática, dependencias y unitarias:** `package.json` y `package-lock.json` sin cambios; `npm run typecheck`, `npm run lint`, `git diff --check` y `npm run test:unit` **200/200** (27 archivos, incluidas `migrator.test.ts` y `portal.test.ts`): **OK**.
- **PostgreSQL 17.12 (`0016`–`0017`):** `npm run db:migrate` ×2 (**18** migraciones, idempotente); auditoría de las 3 tablas privadas (`FORCE RLS`, `0` permisos a roles runtime) y las 9 funciones (`owner = turnosbahia_migrator`, `search_path=""`, ACLs exactas entre `turnosbahia_app` y `turnosbahia_portal`); `0` correos legibles en `private.dni_verification_challenges`.
- **Sondas adversarias PostgreSQL 17:** comprobados `42501` en 6 cruces directos `turnosbahia_app` ↔ `turnosbahia_portal`; limpieza exacta de `CURRENT_USER = turnosbahia_app` y `app.portal_identity_id = ''` tras `COMMIT` y `ROLLBACK` en pool `max: 1` pese a `RESET ROLE`; reprogramación tras cambio de correo preservando `booking_addons`/`snapshot_*`/`P1` y despachando al nuevo correo (`validateNotice` `proceed: true`); rechazo `TB409` en 2.ª reprogramación, cliente bloqueado al reprogramar (permitiendo cancelar futuro), cancelación cliente de turno pasado y reprogramación fuera de ventana; rechazo de cambio de correo con sesión revocada y de `app.portal_identity_id` forjado (`42501`).
- **Integración HTTP real y Playwright E2E:** `tests/integration/portal.test.ts` con `F5_HTTP=1` sobre servidor standalone en `http://127.0.0.1:3155`: **5/5 OK**. `npm run build` standalone + `.next/static`: **OK**. `npm run test:e2e -- --retries=0`: **24/24 OK** (desktop y mobile Chromium, incluidos `portal.spec.ts`, `exercisePortal` dentro de `catalog-flow.ts` y recuperación MFA, `52.4 s`).

---

# Re-auditoría focalizada de Fases 2.5, 3 y 4 · 22 de diciembre de 2026

Base `d3f024b` (remediación de Codex sobre `F4-H01`, `F4-H02`, `F3-M01` y `F4-M01`, incluida `0015_booking_and_plan_guards.sql` y `ADR-021`). **Dictamen de cierre: APROBACIÓN TÉCNICA FAVORABLE PARA EL CIERRE LOCAL DE LAS FASES 2.5, 3 Y 4, SUJETO A APROBACIÓN HUMANA.** Cero hallazgos `CRITICAL`, `HIGH` o `MEDIUM` abiertos. No se modificó la implementación.

## Verificación de remediaciones

- **F4-H01 (HIGH) — RESUELTO.** `0015_booking_and_plan_guards.sql` exige inicio futuro (`starts_at > clock_timestamp()`) en `private.finish_booking` (`TB409`) y en `private.guard_booking_snapshot` (`23514`, comprobando también `NEW.cancelled_at < OLD.starts_at`); `private.notice_is_current` descarta `booking_cancelled` retroactivos (`b.cancelled_at < b.starts_at`). `src/modules/bookings/calendar.ts` (`canCancel`) y `src/components/bookings/calendar.tsx` ocultan «Cancelar turno» una vez iniciado el turno y muestran aviso de turno en curso. Verificado en `tests/integration/bookings.test.ts` (turnos en curso y finalizados, dueño, personal, SQL directo, cupo y 0 avisos).
- **F4-H02 (HIGH) — RESUELTO.** `tests/e2e/catalog-flow.ts` (100–104) espera explícitamente `[?&]cliente=[a-f0-9-]+` y la visibilidad de «Notas privadas» antes de `owner.reload()`, sin pausas fijas ni cambios de timeout. `npm run test:e2e -- --retries=0` aprobó **22/22** en servidor standalone (`desktop-chromium` y `mobile-chromium`), completando el recorrido de catálogo/clientes/agenda retenida y la recuperación MFA de `admin-mfa.spec.ts`.
- **F3-M01 (MEDIUM) — RESUELTO.** `0015_booking_and_plan_guards.sql` limpia `deposit_enabled = false, deposit_type = NULL, deposit_value = NULL` en `public.services` dentro de `private.apply_due_plan_reductions` (bajo `tb:est`) y saneó el residuo previo en BD local (`0` servicios residuales en planes sin seña). Verificado en `tests/integration/management.test.ts` para `free` y `pro` (edición de `price_override` y re-ascenso a `unlimited` sin reactivación silenciosa).
- **F4-M01 (MEDIUM) — RESUELTO.** `0015_booking_and_plan_guards.sql` (`private.reserve_slot`) aplica `min_booking_notice_minutes` solo a `source = 'online'`, exige `t >= stamp` en ambos canales y conserva permisos, horarios, bloqueos, GiST y cupo `P1`. `src/modules/bookings/market.ts` y `src/components/bookings/reservation.tsx` distinguen el canal (`notice: 0` en carga manual). Verificado en `tests/unit/bookings.test.ts` y `tests/integration/bookings.test.ts`.

## Diagnóstico de la intermitencia del outbox (sin defecto de producción)

- **Causa comprobada en PostgreSQL 17:** contaminación de estado entre corridas sobre la BD local persistente compartida. Las ejecuciones de Playwright E2E registran locales con `EMAIL_TRANSPORT_MODE=disabled`, dejando filas `pending` de `admin_establishment_pending` (`priority = 30`, `expected_booking_version IS NULL`) cifradas con la clave de E2E (se observaron `6` filas en `dead_letter` con `ENVELOPE_DECRYPTION_FAILED`, más `1` fila `pending` `PROVIDER_QUOTA_EXCEEDED` de una corrida previa de `m06:quota:429`). Cuando `tests/integration/notification-outbox.test.ts` (1516) reclama `limit: 5` sin `onlyId`, `corruptOtp` (`priority = 10`) y 4 filas antiguas de E2E (`priority = 30`) ocupan los 5 cupos antes que `validInMixed` (#6). Al repetirse, esas filas ya quedaron en `dead_letter` y la suite pasa.
- **Impacto:** Nulo en producción y en CI (`.github/workflows/ci.yml` parte de BD efímera limpia y ejecuta integración antes que E2E). Se registra como deuda menor no bloqueante (**`F4-L03` · LOW**: limpiar/cancelar avisos sintéticos pendientes en el cierre de E2E y de `m06:quota:429` o acotar el lote de prueba), junto con `2.5-L02`, `F4-L01` y `F4-L02`.

## Validación independiente ejecutada (Gemini)

- **Estática, dependencias y unitarias:** `package.json` y `package-lock.json` sin cambios; `0012`–`0014` sin modificaciones; `npm run typecheck`, `npm run lint`, `git diff --check` y `npm run test:unit` **198/198** (26 archivos, incluida `migrator.test.ts`): **OK**.
- **Migración `0015` y PostgreSQL 17:** `npm run db:migrate` (×2, idempotente, `16` migraciones); auditoría de las 5 funciones actualizadas (`owner = turnosbahia_migrator`, `search_path=""`, `SECURITY DEFINER` y ACLs preservados sin privilegios para `PUBLIC`/`anon`/`authenticated`/`turnosbahia_portal`); `0` servicios con `deposit_enabled = true` en planes sin seña.
- **Integración focalizada:** `tests/integration/notification-outbox.test.ts` (**7/7**), `tests/integration/bookings.test.ts` (**9/9**) y `tests/integration/management.test.ts` (**10/10**) — **26/26 OK**.
- **Standalone y Playwright E2E:** `npm run build` standalone + `.next/static`: **OK**; `npm run test:e2e -- --retries=0`: **22/22 OK** (desktop y mobile, 1.0 min).
- **Nota para cierre/commit:** Excluir `generated_images/` (4 PNG fuera de alcance) y definir si los resúmenes `.txt` en `docs/` se versionan o se ignoran antes del commit local.

---

# Auditoría conjunta de Fases 2.5 (remediación), 3 y 4 · 22 de diciembre de 2026

Base `d3f024b` (entregas acumuladas de Codex en `READY_FOR_GEMINI_REVIEW`, incluidas `0012_management_guards.sql`, `0013_catalog_and_schedule.sql` y `0014_market_and_bookings.sql`). **Dictamen: NO APROBADA PARA CIERRE (2 HIGH, 2 MEDIUM; 2 observaciones LOW opcionales).** Revisión independiente con `differential-review`, `insecure-defaults`, `supabase-postgres-best-practices`, `vercel-react-best-practices` y `web-design-guidelines`, más validación real sobre PostgreSQL 17.12, GoTrue `v2.199.0`, Mailpit, servidor standalone (`F4_HTTP=1`) y Chromium Playwright (desktop y mobile). No se modificó la implementación.

> **Nota operativa de migraciones:** Las migraciones `0000`–`0014` (`15` registros en `drizzle.__drizzle_migrations`) ya están aplicadas en la BD local. Las correcciones SQL de `F4-H01`, `F3-M01` y `F4-M01` deben entregarse en una migración posterior idempotente (`0015_*.sql`), sin editar `0012`–`0014` ni reiniciar la BD local.

## Verificación de remediaciones de Fase 2.5 (17/12/2026)

- **2.5-H01 (HIGH) — RESUELTO.** `tests/e2e/admin-mfa.spec.ts` (121) acota el selector a `page.locator("form").getByRole("alert")`. Verificado en verde en Chromium `desktop-chromium` y `mobile-chromium` (`tests` #4 y #15).
- **2.5-M01 (MEDIUM) — RESUELTO.** `0012_management_guards.sql` (78–83) exige `app.worker_scope = 'plan_reductions_cron'` y ausencia de `request.jwt.claim.sub`, `app.actor_aal` y `app.portal_identity_id`; `src/db/context.ts` (`runWithPlanReductionContext`) y `src/modules/establishments/management.repo.ts` (126–131) ejecutan bajo transacción con `SET LOCAL statement_timeout = '5s'`. Verificado en `tests/integration/management.test.ts` (126–159).
- **2.5-M02 (MEDIUM) — RESUELTO.** `0012_management_guards.sql` (43–49), `src/app/(admin)/admin/establecimientos/page.tsx` (36) y `src/components/management/forms.tsx` (133–137) permiten y exigen un cierre futuro cuando `current_period_end` ya venció, preservando el cierre vigente cuando aún es futuro. Verificado en `tests/integration/management.test.ts` (161–182).
- **2.5-M03 (MEDIUM) — RESUELTO.** `0012_management_guards.sql` (5–7) omite la validación cuando `category_id` no cambia en `UPDATE`. Verificado en `tests/integration/management.test.ts` (109–124).
- **2.5-L01 y 2.5-L03 (LOW) — RESUELTOS.** `src/lib/env.ts` (270) normaliza `ADMIN_NOTIFICATION_EMAIL` a minúsculas; `src/modules/establishments/actions.ts` (61) reutiliza `isLoopbackHostname`; `0012_management_guards.sql` (144–159) protege `REVOKE`/`GRANT` con consulta a `pg_roles`; la cobertura E2E de moderación/planes/agenda se incorporó en `tests/e2e/catalog-flow.ts` (actualmente interrumpida en línea 102 por `F4-H02`).
- **2.5-L02 (LOW) — ABIERTO (opcional, no bloqueante).** `src/components/management/bahia.css` (3) conserva la referencia a `node_modules/next/dist/next-devtools/server/font/geist-latin.woff2`.

## Hallazgos bloqueantes / a corregir antes del cierre (Fases 3 y 4)

### F4-H01 · HIGH · Evasión del cupo mensual P1 y avisos falsos mediante `cancelled_by_professional` sobre turnos ya iniciados o finalizados

**Evidencia.**
1. En `src/db/migrations/0014_market_and_bookings.sql` (33), `counts_toward_quota` es una columna generada `status NOT IN ('cancelled_by_professional','expired')`.
2. En `0014_market_and_bookings.sql` (123–128, `private.guard_booking_snapshot`) y (381–385, `private.finish_booking`), la condición `AND (p_status='cancelled_by_professional' OR ends_at<=clock_timestamp())` restringe `completed`/`no_show` a turnos finalizados, pero permite transicionar `confirmed → cancelled_by_professional` sin comprobar `starts_at > clock_timestamp()`.
3. En `src/components/bookings/calendar.tsx` (25–34), el panel privado muestra `Cancelar turno` → `Confirmar cancelación` para cualquier reserva `confirmed`, incluso cuando `b.finished` es `true` (junto a `Marcar atendido` y `Marcar ausente`).
4. **Reproducción en PostgreSQL 17.12 local:** sobre una reserva `confirmed` cuyo horario había finalizado 2 h 30 min antes (`counts_toward_quota = true`), `changeStatus(db, owner, { booking, status: "cancelled_by_professional" })` se ejecutó con éxito, cambió `status` a `cancelled_by_professional` y revirtió `counts_toward_quota` a `false`; además encoló `booking_cancelled` y `validateNotice` (`private.notice_is_current`, `0014`:404) devolvió `{ proceed: true }`.

**Impacto.** Permite a cualquier establecimiento en plan Free (15/mes) o Pro (50/mes) dejar turnos ya atendidos en `confirmed` y cancelarlos retroactivamente como `cancelled_by_professional` para recuperar indefinidamente su cupo mensual, vulnerando `RF-04`, `P1` y `ADR-020`. Además despacha correos falsos de cancelación a clientes ya atendidos y, al habilitar señas en Fase 6, habilitaría la emisión indebida de códigos de crédito de seña al 100 % por servicios ya prestados.

**Corrección requerida.** Mediante migración posterior idempotente (`0015_*.sql`), exigir `starts_at > clock_timestamp()` para `cancelled_by_professional` tanto en `private.finish_booking` como en el trigger `private.guard_booking_snapshot`. En `src/modules/bookings/calendar.ts` y `src/components/bookings/calendar.tsx`, ocultar la acción `Cancelar turno` cuando el turno ya haya iniciado (`starts_at <= statement_timestamp()`).

**Criterio de aceptación.** En `tests/integration/bookings.test.ts` (PostgreSQL 17): intentar pasar a `cancelled_by_professional` un turno ya iniciado o finalizado (`starts_at <= now()`) falla con `TB409` vía RPC y `23514` vía SQL directo, preserva `status = 'confirmed'` y `counts_toward_quota = true` y no encola `booking_cancelled`; cancelar un turno futuro (`starts_at > now()`) sigue liberando agenda y cupo en su mes original. La UI del calendario no muestra `Cancelar turno` para turnos ya iniciados.

### F4-H02 · HIGH · Compuerta Playwright E2E rota en desktop y mobile (`20/22`, 2 fallos) en `tests/e2e/catalog-flow.ts`

**Evidencia.** Al ejecutar `npm run test:e2e -- --retries=0` contra `.next/standalone/server.js` en Chromium real, fallaron **2/22** pruebas (`desktop-chromium` y `mobile-chromium` en `tests/e2e/admin-mfa.spec.ts:134` → `tests/e2e/catalog-flow.ts:100-102`). La línea 100 hace clic en `<Link>` hacia `?vista=clientes&agenda=...&cliente=<uuid>` y la línea 101 llama de inmediato a `await owner.reload()` sin esperar a que complete la navegación cliente de Next.js App Router. El árbol ARIA capturado (`test-results/.../error-context.md`) demuestra que la recarga ocurrió sobre el listado (`Clientes del local`, donde el vínculo `Invitado de prueba Bloqueado` sí refleja el guardado previo) y nunca llegó a la ficha, fallando `expect(owner.getByLabel(/Bloquear nuevas reservas/)).toBeChecked()`.

**Impacto.** Rompe el workflow bloqueante de CI (`.github/workflows/ci.yml`) en desktop y mobile y aborta la prueba antes de verificar el alta de un segundo profesional, la programación de baja `Ilimitado → Free`, la elección de agenda retenida (`catalog-flow.ts:103-119`) y la recuperación de contraseña con MFA activo (`admin-mfa.spec.ts:419-468`).

**Corrección requerida.** En `tests/e2e/catalog-flow.ts` (99–102), esperar explícitamente la navegación a la ficha (`await expect(owner).toHaveURL(/cliente=/);` y `await expect(owner.getByLabel("Notas privadas")).toBeVisible();`) tras el clic antes de invocar `await owner.reload()`, sin agregar `waitForTimeout` ni aumentar timeouts.

**Criterio de aceptación.** `npm run test:e2e -- --retries=0` aprueba **22/22** en desktop y mobile sobre servidor standalone, completando `catalog-flow.ts` y la recuperación MFA de `admin-mfa.spec.ts`.

### F3-M01 · MEDIUM · La reducción P2 conserva `services.deposit_enabled = true` residual y bloquea `price_override` en Free/Pro

**Evidencia.**
1. `private.apply_due_plan_reductions` (`0012_management_guards.sql`:76–142) desactiva agendas excedentes y aplica `plan_id` de destino (`free`/`pro`), pero no limpia `deposit_enabled`, `deposit_type` ni `deposit_value` en `public.services`.
2. En `0013_catalog_and_schedule.sql` (193–201), el trigger `validate_assignment` (`private.validate_service_configuration()`) sobre `public.professional_services` evalúa `v_service.deposit_enabled` sin verificar si el plan actual permite señas.
3. **Reproducción en PostgreSQL 17.12 local:** sobre un local aprobado en `unlimited` con un servicio de `$10.000` y seña fija de `$5.000`, tras ejecutar la reducción P2 a `free` (`applied = 1`), `public.services` conservó `deposit_enabled = true, deposit_type = 'fixed', deposit_value = 5000.00`; al actualizar `professional_services.price_override = 4000` ya en `free`, PostgreSQL rechazó la edición con `23514` (`Revisar valores por profesional`).

**Impacto.** Incumple la regla P2 (`docs/PRODUCT.md` §3.2: deshabilitar nuevos cobros de señas al bajar a planes que no las admiten) en el estado persistido de `services`, impide editar precios por profesional por debajo de la seña obsoleta tras un downgrade y reactivaría silenciosamente la seña anterior sin consentimiento renovado si el establecimiento vuelve a ascender a `unlimited`.

**Corrección requerida.** En la migración posterior (`0015_*.sql`), actualizar `private.apply_due_plan_reductions` para limpiar `deposit_enabled = false, deposit_type = NULL, deposit_value = NULL` en `public.services` del establecimiento cuando `NOT p.deposits_enabled` (bajo el lock exclusivo `tb:est` ya adquirido).

**Criterio de aceptación.** En pruebas de integración PostgreSQL 17, tras aplicar una reducción P2 de `unlimited` a `free` o `pro`, los servicios del establecimiento quedan con `deposit_enabled = false, deposit_type IS NULL, deposit_value IS NULL`, la actualización de `professional_services.price_override` prospera sin error y un posterior re-ascenso a `unlimited` no reactiva señas sin nueva configuración confirmada.

### F4-M01 · MEDIUM · La carga manual (`manual_walkin`, `RF-14`) queda bloqueada por `min_booking_notice_minutes` del flujo online

**Evidencia.**
1. En `0014_market_and_bookings.sql` (321–325), `private.reserve_slot` exige `t >= stamp + make_interval(mins => offer.min_booking_notice_minutes)` (60 min por defecto; configurable hasta 30 días) tanto para `source = 'online'` como para `source = 'manual_walkin'`.
2. En `src/components/bookings/calendar.tsx` (68–71) y `src/components/bookings/reservation.tsx` (20–43), «Cargar turno manual» invoca `available()` con `rules.notice = shop.notice`, ocultando horarios próximos dentro del aviso online.
3. **Reproducción en PostgreSQL 17.12 local:** con el valor por defecto (`60` min), el titular intentando registrar un turno `manual_walkin` a 39 min del momento actual dentro de su franja laboral fue rechazado con `TB409` (`Fuera de ventana`).

**Impacto.** Impide cumplir el objetivo operativo de `RF-14` (`docs/REQUIREMENTS.md`:29, `docs/PRODUCT.md`:111) —cargar clientes presenciales (*walk-ins*) o por WhatsApp para atención cercana— en cualquier establecimiento que mantenga una anticipación mínima online realista, forzando al dueño a desactivar el aviso mínimo también para la web pública.

**Corrección requerida.** En `private.reserve_slot` (`0015_*.sql`), aplicar `offer.min_booking_notice_minutes` únicamente a `source = 'online'` y exigir `t >= stamp` para `source = 'manual_walkin'` (manteniendo intactos `max_booking_advance_days`, `slot_fits`, bloqueos, exclusión GiST y cupo `P1`). En `src/components/bookings/reservation.tsx`, evaluar `available()` con `notice: 0` cuando `agenda` está presente (`manual = true`).

**Criterio de aceptación.** En integración PostgreSQL 17 y pruebas unitarias: con `min_booking_notice_minutes = 60` (o `1440`), una reserva `online` dentro de esa ventana se rechaza (`TB409`), mientras `manual_walkin` autorizado por titular o staff sobre su agenda acepta slots futuros (`t >= now()`) respetando horarios, bloqueos, GiST y cupo `P1`.

## Observaciones opcionales (`LOW`, no bloqueantes)

- **F4-L01 · LOW · `statement_timeout` en lecturas públicas y automatización E2E de carga manual.** `directory`, `profile`, `agendaDay` y `availability` (`src/modules/bookings/repo.ts`:30–57) no establecen `SET LOCAL statement_timeout = '5s'`. Además conviene agregar el alta manual («Cargar turno manual») al recorrido automatizado de `tests/e2e/catalog-flow.ts` (verificado por el auditor mediante sonda Chromium).
- **F4-L02 · LOW · Tamaño táctil del botón de tema y deuda heredada `2.5-L02`.** `.bh-theme` (`src/components/management/bahia.css`:63) mide `42×42 px` frente al estándar `44×44 px` del resto de controles; sigue abierta `2.5-L02` (`@font-face` hacia `next-devtools`).

## Validación independiente ejecutada (Gemini)

- **Estática, dependencias y unitarias:** `package.json` y `package-lock.json` sin cambios desde Fase 2.4 (cero dependencias nuevas). `npm run typecheck`, `npm run lint`, `git diff --check` y `npm run test:unit` **197/197** (26 archivos, incluidos los 4 de `migrator.test.ts` y las nuevas suites de 2.5/3/4): **OK**.
- **PostgreSQL 17.12 + GoTrue `v2.199.0` + Mailpit (roles separados `turnosbahia_migrator` y `turnosbahia_app`, sin regenerar contraseñas locales):**
  - `npm run db:migrate` (×2, `15` migraciones `0000`–`0014`, idempotente): **OK**.
  - Auditoría de metadatos SQL sobre las 10 tablas nuevas (`0013`–`0014`) y las 14 funciones `private.*` (`0011`–`0014`): `owner = turnosbahia_migrator`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, `0` FKs sin índice, `search_path=""`, cero privilegios para `PUBLIC`/`anon`/`authenticated`/`turnosbahia_portal`, sin `INSERT`/`UPDATE`/`DELETE` directos en `bookings`/`booking_addons`/`establishment_clients`, roles runtime sin `SUPERUSER` ni `BYPASSRLS`. Confirmado `notification_booking_fk` en estado `NOT VALID` por las 38 filas históricas de pruebas de Fase 2.4 ya informadas en `STATUS.md` §7.
  - `npm run test:integration:app`: **58/58** (11 archivos, incluidos `management.test.ts`, `catalog.test.ts` y `bookings.test.ts`).
  - `npm run test:provider:guarantees`: **3/3**; `npm run test:recovery`: **4/4**.
  - **Sondas adversarias PostgreSQL 17:** confirmados empíricamente `F4-H01`, `F3-M01` y `F4-M01`; refutada hipótesis de desfase DST con intervalo `45 min` (`America/New_York` 2026-03-08: `dailyAvailability` y `private.slot_fits` coinciden 3/3 en `01:00`, `01:45`, `03:15`).
- **Build standalone, `F4_HTTP=1` y Chromium real:**
  - `npm run build` standalone + copia de `.next/static`: **OK**.
  - `F4_HTTP=1` sobre servidor standalone real (`tests/integration/bookings.test.ts`): **7/7** (10 `POST /api/bookings` concurrentes → `1×201`, `9×409`, replay `200`, CSRF `403`, manual anónimo `403`, cero PII en `GET /api/bookings`).
  - `npm run test:e2e -- --retries=0`: **20/22** (**2 fallos** en `desktop-chromium` y `mobile-chromium` por `F4-H02`; `2.5-H01` confirmado en verde en ambos proyectos).
  - Sonda interactiva complementaria en Chromium real (`360 px` y `390 px`, temas claro y oscuro): verificados `/` (directorio), `/[slug]` (perfil + `https://wa.me/5492915551234` saneado con `rel="noreferrer"`), login titular → `Calendario` → «Cargar turno manual» (`Registrar turno` → `Actualizar calendario` → tarjeta `Manual` + `Confirmado`) → `Clientes` (listado, ficha e `Historial de turnos`), con **0 errores de consola, 0 errores CSP, 0 assets fallidos, 0 overflow horizontal y `localStorage`/`sessionStorage` vacíos**.
  - `F4_BENCHMARK=1` no re-ejecutada en esta auditoría; `generated_images/` mantiene 4 PNG fuera de alcance a excluir de eventuales commits.

---

# Auditoría de Fase 2.5 · 17 de diciembre de 2026

Base `d3f024b` (entrega de Codex en `READY_FOR_GEMINI_REVIEW`, incluida `0011_establishment_management.sql`). **Dictamen: NO APROBADA PARA CIERRE (1 HIGH, 3 MEDIUM; 3 observaciones LOW opcionales).** Revisión independiente con `differential-review`, `insecure-defaults`, `supabase-postgres-best-practices`, `web-design-guidelines`, ejecución real sobre PostgreSQL 17.12 + GoTrue `v2.199.0` + Chromium Playwright standalone y sondas adversarias con dos conexiones SQL concurrentes. No se modificó la implementación.

> **Nota operativa de migraciones:** Para ejecutar las validaciones solicitadas en `STATUS.md` §7, se aplicó `0011_establishment_management.sql` en la BD local de pruebas (`12` migraciones registradas en `drizzle.__drizzle_migrations`). Los ajustes SQL de `2.5-M01`, `2.5-M02` y `2.5-M03` deben incorporarse en una migración posterior idempotente (`0012_*.sql`), sin reescribir `0011` ni reiniciar la base local.

## Hallazgos bloqueantes / a corregir antes del cierre

### 2.5-H01 · HIGH · Compuerta Playwright E2E rota en desktop y mobile por selector `alert` ambiguo

**Evidencia.** Al ejecutar `npm run test:e2e` contra el servidor standalone real con Chromium, fallaron **2/22** pruebas (`desktop-chromium` y `mobile-chromium`) en `tests/e2e/admin-mfa.spec.ts` (120): `expect(page.getByRole("alert")).toContainText("reservado")`. Tras navegar a `/cuenta/establecimientos/nuevo` vía `<Link>`, Next.js monta `<div role="alert" aria-live="assertive" id="__next-route-announcer__">Sumá tu negocio — Turnos Bahía</div>` en simultáneo con `<p role="alert" id="bh-error" class="bh-error">Ese enlace está reservado…</p>`, produciendo una violación de *strict mode* (`resolved to 2 elements`).

**Impacto.** Rompe el workflow bloqueante de CI (`.github/workflows/ci.yml`) e interrumpe el paso E2E de Fase 2.5 antes de verificar el foco en `slug`, el cambio de tema, la ausencia de overflow horizontal, el envío exitoso y la redirección a `/cuenta/establecimientos`. (La sonda independiente en Chromium confirmó que la aplicación sí enfoca `slug`, rechaza el enlace reservado y completa el alta correctamente.)

**Corrección requerida.** Reemplazar `page.getByRole("alert")` en `tests/e2e/admin-mfa.spec.ts` (120) por un localizador inequívoco del error del formulario (p. ej. `page.locator("#bh-error")` o `page.locator("form").getByRole("alert")`) sin debilitar aserciones ni usar `first()` sobre alertas ajenas.

**Criterio de aceptación.** `npm run test:e2e` en servidor standalone aprueba **22/22** (desktop y mobile, `--retries=0`), verificando el rechazo del enlace `admin`, el foco automático en `slug`, el cambio de tema sin overflow y el alta en `/cuenta/establecimientos` como `En revisión` / `Plan Free`.

### 2.5-M01 · MEDIUM · `private.apply_due_plan_reductions()` sin ámbito explícito de worker ni aislamiento transaccional / `statement_timeout`

**Evidencia.**
1. En `src/db/migrations/0011_establishment_management.sql` (134–138), el modo lote (`p_est IS NULL AND p_request IS NULL`) únicamente verifica `private.current_actor_uid() IS NOT NULL`. No exige `app.worker_scope` dedicado ni rechaza `app.portal_identity_id`.
2. Reproducción en PostgreSQL 17.12 local como `turnosbahia_app`: con `request.jwt.claim.sub = ''`, `app.worker_scope = ''` y `app.portal_identity_id = '99999'`, `SELECT private.apply_due_plan_reductions()` ejecutó con éxito (`0`) en lugar de rechazar con `42501`.
3. En `src/modules/establishments/management.repo.ts` (125–129), `applyDueReductions(db)` ejecuta `db.execute(...)` fuera de una transacción, sin `SET LOCAL statement_timeout = '5s'` ni limpieza explícita de GUCs de sesión (`request.jwt.claim.sub`, `app.actor_aal`, `app.portal_identity_id`, `app.worker_scope`), apartándose del patrón *fail-closed* de `src/db/context.ts` (116–143) y `0008_notification_outbox.sql`.

**Impacto.** Permite que cualquier consulta anónima o sin ámbito sobre `turnosbahia_app` invoque una función `SECURITY DEFINER` que muta `public.professionals` y `public.establishment_subscriptions` entre múltiples tenants (`insecure-defaults`: permiso permisivo por omisión en el borde SQL) y deja el lote sin tope local de ejecución (`statement_timeout`). Mitigado parcialmente en capa HTTP porque `POST /api/internal/cron/plan-reductions` valida `CRON_SECRET` y `anon`/`authenticated`/`turnosbahia_portal` no tienen `EXECUTE`.

**Corrección requerida.** Mediante migración posterior idempotente (`0012`), exigir en el modo lote de `private.apply_due_plan_reductions()` un ámbito explícito (`app.worker_scope = 'plan_reductions_cron'`) junto con ausencia de `request.jwt.claim.sub`, `app.actor_aal` y `app.portal_identity_id`. Envolver `applyDueReductions(db)` en un helper transaccional en `src/db/context.ts` con `SET LOCAL statement_timeout = '5s'` y `set_config(..., true)`.

**Criterio de aceptación.** En PostgreSQL 17 como `turnosbahia_app`, invocar `private.apply_due_plan_reductions()` sin `app.worker_scope = 'plan_reductions_cron'`, con `app.portal_identity_id` no vacío o con `request.jwt.claim.sub` activo falla con `42501`; a través de `applyDueReductions(db)` aplica las reducciones vencidas y no deja GUCs residuales tras `COMMIT` ni `ROLLBACK`.

### 2.5-M02 · MEDIUM · Reducción P2 atrapada en `current_period_end` vencido sin poder informar el cierre del período vigente

**Evidencia.**
1. En `src/db/migrations/0011_establishment_management.sql` (77–87), `private.change_plan` rechaza con `22023` (`El período ya tiene cierre`) cualquier `p_end` si `sub.current_period_end IS NOT NULL`, sin distinguir si ese cierre ya venció (`<= clock_timestamp()`). Como `change_plan` tampoco permite reasignar el mismo plan (`dest = sub.plan_id`), no existe vía operativa para actualizar `current_period_end` tras renovaciones manuales.
2. En `src/app/(admin)/admin/establecimientos/page.tsx` (36) y `src/components/management/forms.tsx` (133–136), `PlanControl` oculta el campo `periodEnd` siempre que exista `shop.periodEnd`, aun cuando sea pasado.
3. Reproducción en PostgreSQL 17.12 local: sobre una suscripción `unlimited` con `current_period_end = now() - interval '7 days'` y 1 agenda activa, `private.change_plan(..., now() + interval '30 days')` falló con `22023`; con `p_end = NULL` programó la reducción usando el cierre vencido y `private.apply_due_plan_reductions()` ejecutó la baja a `free` de inmediato (`applied = 1`).

**Impacto.** En el modelo de suscripción manual del MVP 1A, cualquier establecimiento al que alguna vez se le asignó `Fin del nuevo período` al ascender queda impedido de programar una reducción para el cierre de un ciclo renovado posterior, aplicando la baja de inmediato contra la regla P2 (`docs/PRODUCT.md` §3.2).

**Corrección requerida.** En `private.change_plan` (vía `0012`), bloquear el envío de `p_end` únicamente cuando `sub.current_period_end > clock_timestamp()`. Si `sub.current_period_end` ya venció (`<= clock_timestamp()`), permitir especificar un nuevo cierre futuro (`p_end > clock_timestamp()`) y ajustar `PlanControl` / `admin/establecimientos/page.tsx` para habilitar el selector de fecha cuando `shop.periodEnd` esté vencido (informando al administrador la situación).

**Criterio de aceptación.** En integración PostgreSQL 17: (a) con `current_period_end` futuro vigente, enviar `p_end` sigue fallando con `22023` y se respeta el cierre existente; (b) con `current_period_end` vencido, enviar un `p_end` futuro actualiza el cierre, `apply_due_plan_reductions` devuelve `0` antes de esa fecha y solo aplica al vencer.

### 2.5-M03 · MEDIUM · El trigger `establishments_lock_category` rechaza `UPDATE` con el mismo `category_id` inactivo

**Evidencia.** En `src/db/migrations/0011_establishment_management.sql` (36–48), `private.lock_registration_category()` se ejecuta `BEFORE INSERT OR UPDATE OF category_id ON public.establishments` exigiendo `categories.active = true`, pero omite comprobar `TG_OP = 'INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id` (a diferencia de `0006`, línea 511). En PostgreSQL 17.12 local, tras desactivar la categoría `v_cat` de un establecimiento existente, `UPDATE public.establishments SET category_id = v_cat, name = name WHERE id = v_est` falló con `Categoría no disponible (22023)`. Además, `updateEstablishmentProfile` (`src/modules/establishments/establishments.repo.ts`, 284–286) escribe `categoryId` siempre que llegue en el payload, aunque no cambie.

**Impacto.** Incumple la garantía de desactivación reversible («las categorías inactivas se conservan en las fichas existentes»): cualquier edición de perfil que incluya `categoryId` sin modificarlo fallará en establecimientos con rubro desactivado.

**Corrección requerida.** Incorporar `IF TG_OP = 'UPDATE' AND NEW.category_id IS NOT DISTINCT FROM OLD.category_id THEN RETURN NEW; END IF;` al inicio de `private.lock_registration_category()` en la migración posterior (`0012`), manteniendo el bloqueo `FOR SHARE` en altas nuevas y cambios reales de categoría.

**Criterio de aceptación.** En PostgreSQL 17, tras desactivar la categoría de un establecimiento: (a) crear un nuevo local o cambiar otro local hacia esa categoría inactiva sigue fallando con `22023` (y serializado contra desactivación concurrente), y (b) un `UPDATE` sobre el local existente que reenvía su mismo `category_id` inactivo prospera sin error.

## Observaciones opcionales (`LOW`, no bloqueantes)

- **2.5-L01 · LOW · Normalización de `.test` en `ADMIN_NOTIFICATION_EMAIL`.** `src/lib/env.ts` (156) no normaliza `ADMIN_NOTIFICATION_EMAIL` a minúsculas, y `src/modules/establishments/actions.ts` (61–63) compara `.endsWith(".test")` sensible a mayúsculas (un valor `admin@example.TEST` evadiría la guarda) además de duplicar la comprobación de loopback de `isLoopbackHostname`. Conviene normalizar a minúsculas y reutilizar `isLoopbackHostname`.
- **2.5-L02 · LOW · Fuente acoplada a ruta interna de `next-devtools`.** `src/components/management/bahia.css` (3) referencia `../../../node_modules/next/dist/next-devtools/server/font/geist-latin.woff2`. Aunque hoy Turbopack la empaqueta en `.next/standalone/.next/static/media/`, depende de una ruta interna privada de Next.js sujeta a cambios entre parches.
- **2.5-L03 · LOW · Cobertura E2E y portabilidad de `REVOKE`.** Conviene ampliar `tests/e2e/admin-mfa.spec.ts` para automatizar moderación (`Aprobar`/`Suspender`/`Reactivar`), asignación/programación de plan y elección de agenda en UI (probados manualmente por el auditor en Chromium), y envolver los `REVOKE`/`GRANT` sobre roles de Supabase en `0011` (192–197) con `IF EXISTS (SELECT 1 FROM pg_roles …)` como en `0005`–`0010`.

## Validación independiente ejecutada (Gemini)

- **Estática y unitarias:** `npm run typecheck`, `npm run lint`, `git diff --check` y `npm run test:unit` **151/151** (23 archivos, incluidos los 4 de `migrator.test.ts` y los 11 nuevos de Fase 2.5) en verde. `npm audit` bloqueado por red del sandbox (sin nuevas dependencias en `package.json`).
- **Base de datos y pruebas de integración reales (PostgreSQL 17.12 + GoTrue `v2.199.0` + Mailpit, roles separados `turnosbahia_migrator` y `turnosbahia_app`):**
  - `npm run db:migrate` (×2, `0011` aplicada e idempotente, `12` migraciones), `01-profiles-auth-fk.sql` (×2): **OK**.
  - `npm run test:integration:app`: **44/44** (9 archivos, incluidos los 5 de `tests/integration/management.test.ts`).
  - `npm run test:provider:guarantees`: **3/3**; `npm run test:recovery`: **4/4**.
  - **Sondas adversarias con dos conexiones independientes:** `0` violaciones en 6 rondas concurrentes `apply_due_plan_reductions` vs alta de profesional (`RACE_A`); `0` violaciones en 6 rondas `choose_retained_agenda` vs baja de la agenda elegida (`RACE_D`); serialización limpia en 6 rondas baja de categoría vs alta de establecimiento (`RACE_C`); rechazo `42501` de `staff` en `choose_retained_agenda` y pérdida automática de visibilidad RLS de `staff` tras desactivar su agenda; verificación de `owner = turnosbahia_migrator`, `SECURITY DEFINER`, `search_path=""` y ACLs en las 4 funciones de `0011`.
- **Build standalone y Chromium real:** `npm run build` sin credenciales: **OK** (`0` errores). `npm run test:e2e`: **20/22** (**2 fallos** en `admin-mfa.spec.ts:120` por `2.5-H01`). Sonda interactiva complementaria en Chromium real (360 px y 390 px, servidor standalone con transporte deshabilitado): verificado extremo a extremo alta de establecimiento, rechazo de slug reservado con foco, cambio de tema sin overflow horizontal, moderación (`Aprobar` → `Suspender` → `Reactivar`), ascenso `Free → Ilimitado`, programación `Ilimitado → Free` en hora argentina, elección de agenda por el titular y vista de categorías con **0 errores de consola, 0 errores CSP y 0 assets fallidos**.
- **Nota de inventario Git:** Confirmado que `generated_images/` contiene 4 archivos sin seguimiento declarados fuera de alcance en `STATUS.md` §7; excluirlos antes de un eventual commit.

---

# Auditoría de Fase 2.4 · 17 de diciembre de 2026

Base `743d3bc`, incluidas las correcciones y la migración `0010`. **Dictamen técnico favorable para el cierre local de la Fase 2.4, sujeto a aprobación humana.** Ocho hallazgos resueltos. Sin bloqueos técnicos abiertos en el alcance revisado.

## Tercera revisión · 17 de diciembre de 2026

- **2.4-H02 resuelto.** El despachador vuelve a comprobar la vigencia del mensaje, la ventana de idempotencia y el plazo efectivo tras renovar. En las simulaciones de 18 y 63 segundos no inició HTTP y derivó el reintento a revisión. También pasaron los casos de caducidad, plazo insuficiente, pérdida de titularidad y envío único con margen suficiente.
- **2.4-H04 resuelto.** Se eliminó el corte posterior al reclamo. En la simulación de 32 segundos el segundo intento conservó la clave de idempotencia. Con límite 6 quedó pendiente el mensaje siguiente sin reclamar y con límite 7 también se envió. Cada reclamo tuvo su finalización y los contadores coincidieron.
- **Programación.** Se verificaron los parámetros SQL de encolado. Una fecha explícita se conserva y la omisión deja que PostgreSQL asigne la hora mediante la función de `0010`.

**Validación independiente.** Pasaron TypeScript, ESLint, `git diff --check` y 137 de 140 pruebas unitarias, incluidas las nueve nuevas. El entorno bloqueó el canal IPC de `tsx` en tres pruebas del migrador. Las tres comprobaciones equivalentes pasaron con `node --import tsx`. Se revisó la nueva prueba de integración y se repitieron los escenarios con el despachador real y reloj, SQL y transporte simulados. Sin acceso al socket de Colima ni configuración local de integración, no se reprodujeron las 208 pruebas informadas por Gemini. Siguen pendientes el programador externo y la entrega real antes de habilitar correos externos.

Las revisiones siguientes se conservan como historial.

## Segunda revisión · 17 de diciembre de 2026

### 2.4-H02 · HIGH · Corrección parcial. El plazo puede vencer mientras se espera la renovación

**Evidencia.** El reclamo individual corrigió el lote lento original. En `src/modules/notifications/dispatcher.ts` (317, 363 y 416), tras esperar `renewNotificationLease`, una respuesta positiva llega al transporte sin volver a consultar el reloj ni usar `renewal.leaseUntil`. Reproducción con el despachador real, reloj, SQL y transporte simulados. Con plazo de 15 s y margen de 14 s, la validación terminó en el segundo 2. La renovación estableció el plazo hasta el segundo 17 y su respuesta se procesó en el segundo 18. El despachador inició HTTP en el 18, cuando también había vencido la ventana de idempotencia. Con plazo de 60 s y una ventana que terminaba en el segundo 62 se inició HTTP en el 63.

**Impacto.** Una demora después de la renovación puede dejar el envío fuera del plazo, de la vigencia del mensaje o de las 24 h de idempotencia. Existe riesgo de duplicado. No se observó una entrega real duplicada.

**Corrección y aceptación.** Tras la última espera y antes de HTTP, comprobar con un reloj actualizado la caducidad, el margen de idempotencia y el plazo efectivo devuelto. Si falta margen de titularidad, abstenerse de enviar y recuperar el trabajo de forma segura. Mantener la finalización condicionada al token. Probar renovación exitosa con respuesta demorada que cruce por separado cada límite. Exigir cero HTTP, sin sobrescribir a otro trabajador, cancelación por caducidad y revisión manual al agotarse la ventana. Con margen suficiente debe salir un único envío.

### 2.4-H04 · HIGH · Nuevo. Un reintento reclamado por segunda vez queda abandonado

**Evidencia.** En `dispatcher.ts` (131 y 144), el control `seenIds` corta el lote después de confirmar el reclamo. En `0010_notification_outbox_audit_fixes.sql` (412), la fila ya pasó a `processing`, rotó su token e incrementó `attempts`. Simulé un primer fallo temporal con espera de 30 s y cuatro envíos de 8 s. Al segundo 32 volvió a ser elegible la primera fila. Hubo seis reclamos, cinco finalizaciones y el resumen informó cinco reclamos. Quedó otro mensaje sin procesar.

**Impacto.** Se consume un intento sin enviar y se detiene el lote. Con dos intentos permitidos, el paso 1C de `0010` (364) deriva esa fila abandonada a `dead_letter` al vencer el plazo, aunque solo se realizó una petición al proveedor.

**Corrección y aceptación.** Procesar cada reclamo vigente dentro del límite del ciclo, incluso si es un reintento ya habilitado, o excluir los IDs procesados antes de modificar las filas. Probar el escenario de 32 s, con dos intentos máximos y un mensaje posterior. Comprobar que no haya intentos perdidos ni filas abandonadas, que los contadores coincidan con las transiciones y que el segundo intento real conserve la clave de idempotencia.

### Hallazgos resueltos y validación

- **H01 y H03.** La migración `0010` incluye los reintentos pendientes fuera de ventana y garantiza la purga terminal de OTP con saneamiento previo, trigger y restricción.
- **M01 y M02.** Los sobres malformados se aíslan por fila y el cron excluye trabajos con versión esperada si falta el validador. La comprobación contra reservas reales corresponde a Fase 4.
- **M03 y M04.** Se distinguen los conflictos de Resend y el ejecutor rechaza respuestas inválidas y redirecciones.
- **Verificación independiente.** Pasaron TypeScript, ESLint, `git diff --check` y 128 de 131 pruebas unitarias. Tres pruebas del migrador fallaron por `EPERM` del canal IPC de `tsx`. Sus comprobaciones equivalentes con `node --import tsx` pasaron. Se revisaron las pruebas de integración y se realizaron simulaciones en memoria sin enviar correos. Sin acceso al socket de Colima ni configuración de integración local, no se reprodujeron las 198 pruebas informadas por Gemini.

## Historial de la revisión inicial

Las referencias siguientes corresponden a la entrega previa a `0010`. Para el estado actual prevalece la segunda revisión.

## 2.4-H01 · HIGH · Reintentos pendientes fuera de la ventana de 24 horas

**Evidencia e impacto.** En `0009_notification_outbox_hardening.sql` (263), un fallo puede volver a `pending`. Si el programador se interrumpe durante más de 24 h, en `0008_notification_outbox.sql` (555) solo se recuperan como incidentes los registros `processing`. La selección (609) excluye cualquier fila fuera de ventana. Un aviso al administrador sin caducidad queda pendiente indefinidamente y nunca llega a revisión. La prueba de abandono vigente parte de `processing`.

**Corrección y aceptación.** Extender la transición a `dead_letter` con revisión manual a los reintentos vencidos en `pending`, preservando la cancelación por caducidad y la primera entrega de mensajes programados. Probar fallo temporal, vuelta a pendiente y reanudación tras 24 h en PostgreSQL. Exigir cero llamadas HTTP, una incidencia visible para Admin AAL2 y cero pendientes residuales al repetir el ciclo.

## 2.4-H02 · HIGH · Envíos iniciados fuera del plazo de procesamiento o idempotencia

**Evidencia e impacto.** En `dispatcher.ts` (81, 93, 95 y 213) se reclama todo el lote y se envía en serie. El cron pide 20 filas con plazo común de 60 s y el transporte admite 10 s por envío. El token se comprueba al guardar el resultado. Con reloj y transporte simulados, tres envíos de 8 s y plazo de 15 s, el tercero empezó en el segundo 16. Otro reintento empezó 3 s después de vencer la ventana de 24 h. Un segundo trabajador puede haber recuperado la fila y Resend ya podría admitir un duplicado. No se comprobó una entrega duplicada real.

**Corrección y aceptación.** Reclamar al estar listo para enviar o renovar condicionalmente el plazo por fila, verificando estado y token antes del HTTP. Comprobar de nuevo caducidad y ventana de 24 h tras cualquier espera, con margen suficiente para la petición. Mantener HTTP fuera de la transacción. Probar dos trabajadores, lote lento, pérdida de titularidad y cruce de ambos vencimientos. El trabajador desactualizado no debe iniciar el envío ni sobrescribir el resultado. Derivar a revisión los reintentos fuera de ventana.

## 2.4-H03 · HIGH · Retención del OTP cifrado después de un abandono

**Evidencia e impacto.** Los pasos 1B y 1C de `0008` (565 y 588) pasan directamente a `dead_letter` sin limpiar `encrypted_envelope`. Si el trabajador cae en el último intento y el plazo vence antes que el OTP, el paso 1C conserva el código cifrado. El barrido de vencidos ya no procesa esa fila. La purga de `0009` solo cubre la finalización explícita. Incumple ADR-018, sin evidencia de exposición en texto plano.

**Corrección y aceptación.** Aplicar la purga en toda transición terminal de OTP, preferentemente con una garantía de base de datos o en ambas ramas de recuperación. Contemplar filas previas afectadas sin borrar el historial operativo. Probar OTP aún vigente con un intento permitido, abandono, vencimiento del plazo y recuperación. Exigir `dead_letter`, revisión manual, sobre nulo y cero reenvíos. Cubrir también abandono fuera de ventana.

## 2.4-M01 · MEDIUM · Un sobre inválido bloquea el lote

**Evidencia e impacto.** `0009` (54) comprueba las claves del JSON. `outbox.repo.ts` (117, 308 y 318) valida sus tipos dentro de la transacción de reclamo. Con `keyVersion` como cadena y otra fila válida, la simulación falló antes del primer envío. La excepción revierte el reclamo completo, sin consumir intentos ni aislar la fila defectuosa.

**Corrección y aceptación.** Validar tipos al encolar y aislar la lectura inválida por elemento después de confirmar el reclamo, o apartarla en SQL. Probar lote mixto. Solo la fila defectuosa debe ir a revisión, con purga si es OTP, y la válida debe enviarse una vez.

## 2.4-M02 · MEDIUM · El cron omite la comprobación de versión de reserva

**Evidencia e impacto.** `dispatcher.ts` (116) permite omitir `preSendValidator` y el POST de `src/app/api/internal/cron/notifications/route.ts` lo omite. En una simulación, se envió un recordatorio con versión esperada sin validarla. `0008` (879) cancela solo pendientes. La prueba de integración (685) inyecta un validador ausente en el cron. El riesgo se materializa cuando se conecten reservas en Fase 4.

**Corrección y aceptación.** Hasta disponer del dominio, impedir el envío de trabajos que requieran esta comprobación si no hay validador. Se puede diferir su procesamiento o excluirlos explícitamente del despacho. Probar el recorrido del cron sin validador, versión obsoleta y versión vigente con validador simulado. Solo el último caso debe enviar. Preservar los avisos al administrador.

## 2.4-M03 · MEDIUM · Conflictos de Resend con acciones distintas

**Evidencia e impacto.** `resend-transport.ts` (177) clasifica cualquier 409 como reintentable. Las simulaciones de `concurrent_idempotent_requests` e `invalid_idempotent_request` devolvieron el mismo resultado. El segundo indica un cuerpo distinto para la misma clave. Repetirlo consume intentos sin resolver la discrepancia. Ver [errores de Resend](https://resend.com/docs/api-reference/errors).

**Corrección y aceptación.** Clasificar por nombre de error seguro. Reintentar la concurrencia con la misma clave y derivar el cuerpo divergente a revisión sin reenvío automático ni rotación de clave. Probar ambos casos y un 409 sin cuerpo interpretable. Evitar registrar respuestas crudas.

## 2.4-M04 · MEDIUM · El ejecutor puede informar éxito sin despacho

**Evidencia e impacto.** En `src/db/run-notifications-worker.ts`, `invokeNotificationsCronEndpoint` decide el éxito por `response.ok`. Una respuesta HTML 200 simulada produjo `ok: true` con `summary: null`. La CLI informaría éxito con contadores en cero. Esto puede ocultar un programador apuntando a una página equivocada.

**Corrección y aceptación.** Validar el contrato de éxito del endpoint, incluido `ok: true` y contadores válidos. Rechazar HTML, JSON inválido, respuesta negativa y redirección inesperada. Probar salida de error segura para esos casos y éxito para una cola vacía real. Verificar el recorrido CLI → POST habilitado → transporte simulado sin credenciales externas.

## Verificación independiente

Pasaron TypeScript, ESLint, `git diff --check` y 124 pruebas unitarias, incluidas las 10 nuevas. Tres casos de CLI del migrador se verificaron por separado con `node --import tsx` para evitar la restricción IPC del entorno. Se usaron simulaciones en memoria del despachador, SQL y transporte, sin correos reales. H01 y H03 se identificaron por revisión SQL. Sin acceso al socket Docker, no se reprodujeron las 192 pruebas informadas por Gemini. El programador externo y la entrega real siguen pendientes según STATUS.

---

# Auditoría de Fase 2.3 · 17 de diciembre de 2026

Base `7a1bfef`, incluidos los archivos nuevos sin seguimiento. **Dictamen favorable para el cierre local de la Fase 2.3, sujeto a aprobación humana.** Los cuatro hallazgos originales están resueltos. Sin bloqueos pendientes.

## Verificación de las correcciones · 17 de diciembre de 2026

- **2.3-H01 resuelto.** Las cuatro operaciones esperan a `recordAuditLogInTransaction(tx, …)` dentro de la transacción del actor. Las pruebas fuerzan el fallo de auditoría y comprueban la reversión desde otra conexión, además del evento único en éxito.
- **2.3-H02 resuelto.** La CLI y el trigger de `0006` rechazan la promoción con membresías, incluso inactivas. El alta y la asignación toman `FOR SHARE` sobre el perfil, incompatible con la actualización de rol. Se cubren ambos órdenes y seis carreras.
- **2.3-H03 resuelto.** Los permisos por columna y el trigger de `0006` protegen los tres campos de aceptación. Las pruebas incluyen alteraciones parciales, borrado y moderación legítima.
- **2.3-M01 resuelto.** El helper comprueba la pareja local y profesional. La política de `0007` usa la fila actual y conserva la restricción de agenda activa para el personal sin impedir `INSERT … RETURNING` del dueño.

**Validación independiente.** Pasaron TypeScript, ESLint, `git diff --check` y 114 de 117 pruebas unitarias. El entorno denegó la apertura del canal IPC de `tsx` en tres pruebas del migrador. Sus tres comprobaciones equivalentes pasaron por separado con `node --import tsx`. Se revisó el código de las pruebas de integración. Sin acceso a Docker ni configuración de integración, no se reprodujeron las 174 pruebas informadas por Gemini.

### Observaciones opcionales sin impacto en el cierre

- **2.3-L01 · LOW.** En `src/db/promote-admin.ts` (223), cualquier error PostgreSQL `42501` del UPDATE se informa como conflicto de membresía. Un fallo real de permisos podría diagnosticarse mal. Distinguir el rechazo del trigger mediante un identificador específico. Verificar que un error genérico de permisos conserve un diagnóstico seguro y distinto.
- **2.3-L02 · LOW.** En `tests/integration/multitenant-rls-and-isolation.test.ts` (1425 y 1502), esperar 120 ms permite que la segunda operación empiece después del commit en un entorno lento. Las aserciones comprueban el resultado final, pero no garantizan el solapamiento. Para demostrarlo, confirmar la espera del segundo proceso en el bloqueo del primero antes de liberarlo, con espera acotada y limpieza ante error.

## Historial de la revisión inicial · Hallazgos resueltos

## 2.3-H01 · HIGH · Cambios confirmados sin auditoría

**Evidencia e impacto.** En `src/modules/establishments/establishments.repo.ts` las operaciones sobre el perfil del local (240 y 288), alta de profesional (418 y 440), modificación de profesional (478 y 510) y asignación de personal (548 y 570) terminan su transacción antes de llamar a `recordAuditLog(db, …)`. En `src/modules/identity/audit.repo.ts` (65) se abre otra transacción. Un fallo al auditar deja el cambio confirmado aunque el método devuelva error. El personal puede conservar acceso sin registro de la asignación.

**Corrección y aceptación.** Registrar el evento en la misma transacción y con el mismo actor, conservando el saneamiento de metadatos. Puede usarse una función que reciba la transacción existente o un registro equivalente en SQL. En integración, forzar un fallo al insertar el evento de cada operación y comprobar desde otra conexión que se revirtió el cambio. En éxito debe persistir exactamente un evento con el actor y local correctos.

## 2.3-H02 · HIGH · Promoción de cuentas con membresía comercial

**Evidencia e impacto.** En `0005` (926 y 934) se rechaza asignar una membresía a un administrador. En sentido inverso, `src/db/promote-admin.ts` (126 y 151) bloquea el perfil y lo promueve sin comprobar membresías. El trigger de `0001_profiles_and_rate_limits.sql` (69) permite la operación al migrador. Como `is_establishment_owner` exige rol `user` en `0005` (576), promover al único dueño deja al local sin dueño habilitado. Requiere una operación administrativa legítima.

**Corrección y aceptación.** Rechazar en base de datos la promoción incompatible y comunicar el motivo en la CLI. Serializar ambas operaciones sobre el mismo perfil, por ejemplo mediante un bloqueo compartido al validar membresía que entre en conflicto con el de la promoción. Probar dueño único, personal activo, cuenta sin membresías y carreras de promoción frente a alta de local o asignación. Solo una operación incompatible puede confirmarse. Ante rechazo, preservar el rol y omitir el evento de promoción exitosa. El caso de integración de la línea 363 solo cubre el orden inverso.

## 2.3-H03 · HIGH · Aceptación de señas por un actor no autorizado

**Evidencia e impacto.** La matriz de `docs/SECURITY.md` (35) reserva la aceptación al dueño. En `0005` (1378 y 1448) el rol de aplicación puede actualizar toda la fila como dueño o administrador AAL2. El trigger (738) solo valida si cambia la fecha a un valor no nulo. Un administrador podría aceptar en un local aprobado con plan Ilimitado. También se puede alterar el firmante o la versión manteniendo la fecha. Esto afecta la evidencia de aceptación de RF-18 en la base de datos. No se identificó una ruta pública que lo exponga.

**Corrección y aceptación.** Hasta habilitar el flujo, restringir las columnas actualizables o bloquear en el trigger cualquier cambio de `deposit_policy_accepted_at`, `deposit_policy_accepted_by` y `deposit_policy_version` desde el rol de aplicación. Si se mantiene la escritura, validar el conjunto completo y exigir dueño, elegibilidad, identidad, fecha y versión confiables. Probar rechazo de administrador AAL2 en local elegible, cambio aislado de firmante o versión y borrado no autorizado. Verificar que se preserve el registro original y que la moderación legítima continúe funcionando.

## 2.3-M01 · MEDIUM · Validación del par local y profesional

**Evidencia e impacto.** En `0005` (607 y 620), `private.can_access_professional` devuelve verdadero al dueño de A aunque el profesional indicado pertenezca a B o no exista. Actualmente la política de lectura (1495) pasa ambas columnas de la misma fila. No se comprobó lectura cruzada. El riesgo aparece al reutilizar la función con identificadores independientes.

**Corrección y aceptación.** Verificar que el profesional pertenezca al local antes de conceder acceso, o restringir la interfaz para que derive el local del profesional. Probar la función directamente con par válido, cruzado e inexistente, preservando el acceso del personal solo a su propia agenda activa.

## Validación inicial previa a las correcciones

Pasaron TypeScript, ESLint, 112 pruebas unitarias con Vitest, tres comprobaciones equivalentes de CLI ejecutadas por separado y `git diff --check`. Los hallazgos provienen de revisión de código y SQL. Las 168 pruebas informadas por Gemini en STATUS no se reprodujeron en su totalidad. Quedan pendientes las pruebas de integración indicadas arriba. Tras la autorización humana, registrar resultados en STATUS para revisión focalizada.

---

# Auditoría de Fase 2.2 · 17 de diciembre de 2026

Base `05bdbcd`. Protocolo V2 y LOW-05 verificados. **Dictamen técnico favorable para el cierre local de la Fase 2.2.** Pendiente de aprobación humana.

## MEDIUM-06 · Salida de error de Supabase · Resuelto

**Verificación del 17 de diciembre de 2026.** Ambos workflows emiten únicamente mensajes predefinidos. Pasaron 9 simulaciones por workflow, 18 en total, con un sustituto local de Supabase. En todos los casos se preservó el código de salida, se eliminó el temporal y no apareció el marcador en ninguna salida. También pasaron los controles locales de YAML, Bash y referencias. La ejecución remota en GitHub Actions sigue pendiente.

**Evidencia original.** En `.github/workflows/ci.yml` y `.github/workflows/provider-limitations.yml`, el paso de arranque imprimía las últimas 40 líneas filtradas si fallaba. Los filtros originales ocultaron las claves estándar de Supabase, los JWT y las contraseñas PostgreSQL. En estos tres casos sintéticos conservaron el marcador `FAKESAMPLE`.

- `Authorization: Bearer FAKESAMPLE`
- `https://user:FAKESAMPLE@localhost/`
- `│ Secret Key │ FAKESAMPLE │`

**Impacto.** Si el proceso emite uno de esos formatos al fallar, el registro del runner puede conservar una credencial. No se observó una fuga real ni se ejecutó CI remoto.

**Corrección propuesta.** En ambos workflows, conservar el código de salida original y emitir solo diagnósticos predefinidos, por ejemplo puerto ocupado, Docker no disponible o fallo de salud. Ante un mensaje desconocido, informar un fallo genérico. Evitar reproducir líneas libres del proceso. Mantener la limpieza del temporal.

**Aceptación.** Simular éxito y fallo con los formatos indicados y los ya cubiertos. Comprobar que el marcador no aparece en stdout ni stderr, se conserva el código de salida, se borra el temporal y ambos archivos pasan YAML y Bash. No se requiere modificar la aplicación ni repetir las 160 pruebas.
