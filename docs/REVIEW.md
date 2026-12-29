## Auditoría independiente pre-publicación en Vercel (suscripciones, métricas, piloto y rendimiento) · 28/12/2026

**Dictamen de Gemini (auditor independiente) — APROBADO CON CONDICIONES PARA PILOTO PRIVADO EN VERCEL · NO APROBADO PARA CIERRE DE `RF-25` NI LANZAMIENTO PÚBLICO (`0 CRITICAL`, `0 HIGH`, `1 MEDIUM`, `1 LOW`).**

- **Base y alcance verificados:** comparación completa contra `170fcba`, incluyendo el commit `5af1ed6` y el árbol de trabajo completo (82 archivos versionados con cambios + 9 archivos nuevos sin seguimiento: `0025_admin_read_path.sql`, `0026_billing_recovery.sql`, `vercel.json`, `loading.tsx` ×2, `navigation-status.tsx`, `panel-link.tsx`, `panel-loading.tsx` y `tests/unit/billing-recovery.test.ts`). Sin cambios en `package.json`/`package-lock.json`. Se aplicaron `differential-review`, `insecure-defaults` (barrido de 6 categorías con 0 hallazgos en runtime web), `supabase-postgres-best-practices` y `vercel-react-best-practices`. No se modificó la implementación ni se desplegó.
- **Compatibilidad para publicar en Vercel (piloto privado sobre Cloud `0022`):** **apta**, manteniendo `PILOT_PASSWORD` activo, `LOCAL_BILLING_SANDBOX` apagado (fallo fail-fast en `parseRuntimeEnv` y `billingConfig() === null` en Vercel/producción), `SITE_METRICS_ENABLED` apagado (`/api/metrics/entry` → `404`), `EMAIL_TRANSPORT_MODE=disabled` y sin ejecutar `02-cron-jobs.sql` ni migrar `0023`–`0026` en Cloud todavía. `/admin/metricas` detecta la ausencia de `0024` mediante `to_regprocedure(...)` y degrada de forma segura; `admin/establecimientos` y `cuenta/establecimientos` no consultan `private.billing_*` cuando `!billingConfig()`. El único hallazgo `MEDIUM` (`AUD-M01`) queda estrictamente confinado al laboratorio local `0026` y **no** es alcanzable en Vercel ni con fondos reales.

### Hallazgos nuevos

**AUD-M01 · MEDIUM · Cancelar un acuerdo en estado `review` elimina su cuarentena y permite liquidar cuotas posteriores (`0026_billing_recovery.sql` / `billing.tsx`).**

- **Evidencia:** en `src/db/migrations/0026_billing_recovery.sql:29-30` (`private.billing_link`) se admite transicionar `state IN ('pending','active','review')` hacia `'cancelled'`. Además, en `private.billing_reconcile` (`0026_billing_recovery.sql:60-63`), si llega un aviso con `p_cancelled IS NOT NULL` sobre un contrato en `'review'`, ejecuta `billing_link(..., true)` **antes** de verificar `a.state` (`linea 82`) o los registros previos en `audit_logs` (`lineas 66-69`). En PostgreSQL 17 local (sonda transaccional con `BEGIN ... ROLLBACK` sobre `turnosbahia_migrator`): (1) un primer llamado `billing_reconcile(..., p_invoice='9001', p_payment='9001', p_review=true)` dejó `res1=review` y `state1=review`; (2) un segundo llamado con `p_invoice='9002'`, `p_payment='9002'`, `p_review=false`, `p_approved=T-4m` y `p_cancelled=T-1m` devolvió **`res2=paid`**, cambió **`state2=cancelled`** y promovió la suscripción a **`plan_after=pro`**. El mismo paso `'review' → 'cancelled'` también es accesible al titular desde `src/components/management/billing.tsx:46` (`contract.provider_id && contract.state !== "cancelled"`).
- **Impacto:** rompe la cuarentena de acuerdos disputados (contracargo/reembolso/anomalía): borra el estado `'review'`, desbloquea el índice único `billing_one_agreement` (`WHERE state <> 'cancelled'`) permitiendo abrir otro contrato sin resolver la incidencia, y habilita liquidar otra factura del mismo acuerdo en disputa. No afecta al piloto privado en Vercel (`LOCAL_BILLING_SANDBOX` bloqueado en producción/Vercel), pero bloquea el cierre de `RF-25`.
- **Corrección:** impedir en `private.billing_link` y en `src/components/management/billing.tsx:46` pasar de `'review'` a `'cancelled'` sin resolución administrativa explícita; en `private.billing_reconcile`, rechazar cualquier acuerdo cuyo estado previo sea `'review'` antes de invocar `billing_link` (conservando `'review'` como estado terminal hasta intervención autorizada).
- **Aceptación:** prueba de integración en PostgreSQL 17 reproduciendo el orden `review` → aviso/cancelación con `p_cancelled` y segundo pago anterior a la baja: exigir que `state` permanezca `'review'`, la suscripción no cambie de plan y no pueda iniciarse un segundo acuerdo mientras exista una disputa abierta.

**AUD-L01 · LOW · `robots.ts` bloquea `/api/og` mediante `Disallow: /api/` cuando el sitio pase a modo público.**

- **Evidencia:** `src/lib/seo.ts:11,46` define `og:image`/`twitter:image` en `${origin}/api/og`, pero `src/app/robots.ts:24-25` publica `Allow: /` y `Disallow: /api/` (vía `PRIVATE_DISALLOW_PATHS`).
- **Impacto:** nulo durante el piloto privado (`Disallow: /`); al abrir el sitio al público, rastreadores que respetan `robots.txt` (`Twitterbot`, `Googlebot`, `LinkedInBot`) omitirán la imagen social.
- **Corrección y aceptación:** declarar `allow: ["/", "/api/og"]` en `src/app/robots.ts` y cubrirlo en `tests/unit/seo-and-auth-templates.test.ts`.

### Revalidación por ID (entregas de Codex sobre `170fcba`)

- **`CONJ-H01`:** **PARCIALMENTE RESUELTO (abrir `AUD-M01`).** La conciliación cronológica de cuotas aprobadas antes de la baja funciona correctamente para acuerdos en `pending`/`active` (probado en `management.test.ts` y `billing-webhook.test.ts`), pero la transición desde `'review'` introdujo la evasión de cuarentena registrada en `AUD-M01`.
- **`CONJ-M01`:** **RESUELTO.** `private.billing_resume`, `billing_link` idempotente, `billing.tsx` («Retomar alta») y `tests/unit/billing-recovery.test.ts` (`3/3`) cubren interrupciones previas, respuesta perdida y fallo de vinculación sin duplicar acuerdos ni activar plan sin pago.
- **`CONJ-L01`:** **RESUELTO.** `aggregate.ts` (`visits: number | null`), `dashboard.tsx` y `trend.tsx` distinguen «Sin datos» de `0` antes del primer registro y con captura desactivada (`metrics.test.ts` y `metrics-dashboard.test.ts` en verde).
- **`PP-H01`:** **RESUELTO EN CÓDIGO.** `02-cron-jobs.sql` fija el origen canónico exacto, valida formato de secreto con `COLLATE "C"` y comprueba tarea/rol en cada invocación.
- **`PP-M01`:** **MITIGADO EN CÓDIGO, PENDIENTE EN CLOUD.** La guarda de privilegios sobre `net.http_request_queue` falla cerrado si existen roles no autorizados con lectura; sigue pendiente verificar ACL reales de `pg_net` en Supabase Cloud antes de instalar Cron.
- **`PP-M02` y `PP-M03`:** **RESUELTOS** (`/api/og` libera el slug `opengraph-image`; `/privacidad` y `/terminos` con `force-dynamic` resuelven origen en ejecución; probado en `pilot.spec.ts` en ambos perfiles Chromium; ver detalle menor `AUD-L01` para apertura pública).
- **`PP-L01` y `PP-L02`:** **RESUELTOS** (documentación coherente, tarjeta social neutra, inicio claro con cambio manual persistente en navegación).
- **Rendimiento y aislamiento (`0025`, `src/db/context.ts`, `src/modules/identity/session.ts`, `src/modules/catalog/repo.ts`, `vercel.json`):** **APROBADOS SIN REGRESIONES.** `runWithActorContext` conserva `set_config(..., true)` local a la transacción y `READ ONLY REPEATABLE READ` en lecturas; `actorForRender = cache(getAuthenticatedActor)` se limita a renders de página admin mientras todas las Server Actions/Route Handlers llaman a `getAuthenticatedActor()` sin caché; `0025` usa `(SELECT private.is_platform_admin())` bajo `FORCE RLS` con semántica idéntica a `0005`; `loadWorkspace` revalida membresía/RBAC y solo omite lecturas de pestañas inactivas.

### Validación independiente ejecutada (entorno local completo)

- **Estática y build:** `npm run typecheck`, `npm run lint`, `git diff --check`, `npm run db:migrate` (×2 idempotente, 27 migraciones `0000`–`0026`) y `npm run build` standalone sin credenciales: **OK**.
- **Suite automatizada completa: `402/402` en verde (primera corrida, `0` reintentos, `0` omitidas):**
  - `npm run test:unit`: **276/276** (`42/42` archivos, incluyendo los `4/4` de `tests/unit/migrator.test.ts` bloqueados en el entorno de Codex).
  - `npm run test:integration:app`: **84/84** (`13/13` archivos contra PostgreSQL 17 + GoTrue + Mailpit reales).
  - `npm run test:provider:guarantees`: **3/3**.
  - `npm run test:recovery`: **4/4**.
  - `npm run test:e2e -- --workers=1 --retries=0`: **35/35** en **Chromium desktop y mobile** sobre el servidor standalone aislado (incluye MFA + `/admin/metricas`, teclado, GPS sintético, temas y metadatos).
- **Limitaciones:** no se accedió ni migró Supabase Cloud (`vwxurlhgmhvnieyqswnd`, continúa en `0022`), no se ejecutó `02-cron-jobs.sql` en Cloud, no se validó latencia real de `cle1` en Vercel, y siguen pendientes dominio/DNS (`nic.ar` en autorización), Resend/SMTP, dictamen jurídico (`H-11`) y `R-01` antes del lanzamiento público.

---

## Auditoría conjunta de suscripciones, métricas, piloto y rendimiento · 27/12/2026

**Dictamen de Codex — NO APROBADO PARA CIERRE NI PUBLICACIÓN.** 0 CRITICAL, 1 HIGH, 1 MEDIUM y 1 LOW nuevos. El bloqueo funcional es CONJ-H01. Se mantienen pendientes la validación de Cron en el entorno de destino y la ejecución completa de las pruebas. Los cobros son simulados. No hay evidencia de dinero real afectado.

Revisión solicitada a Codex, que también implementó la entrega. Es una autorrevisión técnica. Queda pendiente el dictamen independiente de §2.4. Base `170fcba`, único commit posterior `5af1ed6` en main y origin/main. Antes de este informe había 82 archivos versionados distintos de la base, incluidos 24 con cambios locales, y 7 nuevos sin seguimiento. Se incluyeron ambas pantallas de carga, tres componentes de navegación, `0025_admin_read_path.sql` y `vercel.json`. Sin cambios de dependencias ni lockfile. Se contrastaron RF-25, RF-26, P1, P2, ADR-025 y los criterios del dictamen anterior con el código, permisos, consumidores y pruebas.

### Hallazgos nuevos

**CONJ-H01 · HIGH · Una cancelación puede hacer que se pierda una cuota aprobada antes de la baja.**

- Evidencia. En `src/modules/subscriptions/billing.ts:81–99` se exige que el contrato siga autorizado al consultar la cuota. Probé el verificador con las mismas respuestas sintéticas de factura procesada y pago aprobado de ARS 12.500, variando solo el estado actual del contrato. Con `authorized` devolvió `paid` y con `cancelled` devolvió `waiting`. En el segundo caso un aviso firmado de prueba recibió HTTP 204 del handler real en `src/app/api/billing/webhook/route.ts:9–15`, que omite la liquidación. La baja está permitida incluso en estado pendiente. En `src/db/migrations/0023_monthly_billing.sql:98–105,117–123,177–194` un contrato cancelado sin período desaparece de la consulta del titular y tampoco admite la liquidación ordinaria.
- Impacto. Si se aprueba la primera cuota o una renovación, el titular cancela y después llega el aviso, puede perder el período abonado y quedar fuera de las métricas de cuotas. Se incumple RF-25. Los reenvíos siguen viendo el contrato cancelado.
- Corrección. Registrar de forma idempotente la cuota verificada y conciliar su momento efectivo de aprobación con la baja. Conservar el derecho anterior sin reactivar la renovación. Ante orden incierto o conflicto con otro contrato, guardar el caso para revisión antes de confirmar la recepción. Otra opción es conciliar las cuotas pendientes al confirmar la baja y mantener la misma protección ante avisos tardíos.
- Aceptación. Ensayar primera cuota y renovación, en ambos órdenes de entrega, con duplicados y concurrencia. Un pago anterior a la baja concede un solo período y un único asiento. Un pago posterior no reactiva el contrato. Una ambigüedad queda visible y recuperable.

**CONJ-M01 · MEDIUM · Un alta interrumpida puede bloquear al local de forma indefinida.**

- Evidencia. `src/modules/subscriptions/actions.ts:43–62` confirma el alta local antes de crear y vincular el contrato externo. Si falla cualquiera de esos dos pasos solo revalida la página. `src/components/management/billing.tsx:32–46` deriva a soporte y exige un identificador externo para cancelar. En PostgreSQL local reproduje el estado persistido `creating` sin identificador con datos sintéticos. El segundo intento de insertar devolvió `23505` por `billing_one_agreement` y la cancelación mediante `billing_link` devolvió `P0002`. La sonda terminó con rollback. Ver `0023_monthly_billing.sql:21–27,91–92,117–138`.
- Impacto. El local queda sin camino de recuperación en la aplicación y el guard también restringe cambios manuales de plan. ADR-025 ya difiere las altas ambiguas del proveedor real. Este caso también afecta al laboratorio si el emulador cae después del chequeo inicial.
- Corrección. Permitir reanudar por la misma referencia y reconciliar el resultado antes de habilitar otro contrato. Como alternativa local, habilitar una resolución administrativa auditada cuando se demuestre que no existe el alta externa. Evitar liberar el bloqueo solo por tiempo.
- Aceptación. Interrumpir antes de la creación, después de la aceptación externa y antes de la vinculación. Recuperar el alta o cerrarla con evidencia, sin duplicar contratos ni activar un plan sin pago.

**CONJ-L01 · LOW · La serie diaria muestra ceros antes de la primera medición.**

- Evidencia. Con primera entrada el 27/12 y cuatro visitas ese día, `src/modules/metrics/aggregate.ts:31–36` devolvió seis ceros y un cuatro para la semana. `src/components/metrics/dashboard.tsx:77–80` y `trend.tsx:24–49` presentan esos ceros en el gráfico y la tabla. El detalle inferior sí advierte desde cuándo hay registros y la tarjeta evita comparar si falta la base inicial.
- Impacto. La tabla confunde días sin cobertura con días sin visitas. El mínimo de fechas de `0024_platform_metrics.sql` tampoco prueba continuidad si se desactivó y reactivó la captura.
- Corrección y aceptación. Mostrar «Sin datos» antes del primer registro o recortar la serie y rotular el período parcial. Probar la primera semana, una semana medida con días en cero y la captura desactivada. Para detectar pausas intermedias se necesitaría conocer la cobertura efectiva.

### Revalidación del piloto

- **PP-H01 corregido en el código local.** El despachador verifica el origen exacto, la tarea y la credencial al ejecutar. La integración cubre cambios de configuración, rotación, reinstalación y pausas con dobles.
- **PP-M01 mitigado, verificación operativa pendiente.** El control de permisos sobre la cola bloquea el ensayo con lectores globales. El caso favorable usa una vista de prueba que excluye dos roles administrados. No acredita las ACL reales de Cloud ni el funcionamiento de las extensiones allí. El Bearer sigue transitando por la cola. Mantener Cron en espera sin excluir roles del control real.
- **PP-M02 corregido en rutas, aceptación parcial.** La tarjeta de `/api/og` devolvió PNG de 1200 × 630. Sin negocio con ese slug, `/opengraph-image` devolvió HTML 404. La validación del slug pasó. La comprobación de tipo HTML de `tests/e2e/pilot.spec.ts:99–100` también admite ese 404. Para cerrar la evidencia falta dar de alta un local sintético con el slug exacto y comprobar un 200 con su agenda.
- **PP-M03 verificado localmente.** El standalone compilado sin credenciales utilizó el origen HTTPS de ejecución y la ruta de la tarjeta en privacidad, términos, ingreso y registro. Con contraseña temporal del piloto, las rutas probadas respondieron 401 sin autenticación. Con acceso, robots desautorizó el rastreo y el sitemap tuvo cero ubicaciones. Métricas redirigió sin sesión de aplicación.
- **PP-L01 y PP-L02 atendidos.** Se contrastaron la documentación de MFA, Cron y apertura del piloto, los textos sobre prestaciones pendientes y la tarjeta genérica. Sin habilitar correo ni cobros.

### Rendimiento, aislamiento y validación

- Se revisaron el contexto transaccional agrupado, la identidad compartida solo durante el render administrativo, la validación de acciones, los filtros por pestaña y profesional, los cupos y las políticas SELECT de `0025`. Las pruebas locales de aislamiento, MFA, reutilización de conexión, agendas y cuotas pasaron. Sin regresión bloqueante identificada en estos recorridos. El recuento de consultas respalda la reducción de viajes a la base. Las medianas de la entrega no se volvieron a medir. La región `cle1` y la latencia real de Vercel siguen sin validar.
- Typecheck, lint, `git diff --check` y build standalone aislado sin credenciales correctos. Unitarias **265/268**. Tres casos de `tests/unit/migrator.test.ts` fallaron al abrir el IPC de tsx con `listen EPERM`. Repetir el comando original en un entorno compatible.
- PostgreSQL local, integración **79/79**, garantías del proveedor de Auth **3/3**, recuperación **4/4** y Playwright HTTP **15/15**. Los dos intentos del caso de teclado en escritorio y móvil se detuvieron al iniciar Chromium por MachPort de macOS, antes de las aserciones. Queda pendiente el E2E completo en navegador.
- Solo se modificó este informe en el repositorio. Sin instalación, commit, push, despliegue, migración de Cloud, ejecución de Cron real ni acceso a servicios de pago. Esperar autorización para corregir y revalidar.

---

## Continuidad de producción y piloto privado · 27/12/2026

**Dictamen de Codex — NO APROBADO PARA CIERRE.** 0 CRITICAL, 1 HIGH, 3 MEDIUM y 2 LOW. **Dejar pendiente la ejecución de `02-cron-jobs.sql`** hasta corregir y verificar el destino y la protección del Bearer. El piloto sigue privado, sin cobros. No se constató una filtración en producción.

Gemini implementó `32afead` y `170fcba` sobre `ae289fd`. Antes del dictamen, `HEAD = main = origin/main = 170fcba`, árbol limpio, 21 archivos. El diff completo del árbol contra la base coincidió con el del rango. Sin cambios de dependencias, migraciones, políticas RLS ni proxy. Se revisaron los cambios de textos y planes, SEO, plantillas, pruebas, bootstrap y documentación. Se tomaron como informados el estado de Cloud, los dos factores del administrador y los Advisors. No se accedió a producción ni se ejecutaron tareas externas.

### Hallazgos para corregir

**PP-H01 · HIGH — El destino del Bearer puede cambiar después de instalar Cron.**

- Evidencia. `supabase/bootstrap/02-cron-jobs.sql:28–44,60–69,78–87`. El bloque inicial acepta cualquier origen que coincida con `^https://[^/]+$`, incluso con usuario, consulta o fragmento. Ambos trabajos vuelven a leer la URL y la clave de Vault en cada ejecución sin repetir ninguna validación. Un cambio posterior a HTTP o a un host incorrecto llega directo a `net.http_post`.
- Impacto. Un error al actualizar el dominio en Vault puede enviar el secreto de los dos workers en claro o a un tercero. El acceso a Vault restringe quién puede introducir el cambio. No se demostró acceso de visitantes a Vault.
- Corrección. Validar el origen HTTPS canónico contra destinos expresamente autorizados en el momento de cada envío, sin credenciales, rutas, consultas ni fragmentos. Rechazar clave ausente, inválida o con caracteres de control. Otra opción es fijar el origen aprobado en cada trabajo y leer solo la clave en ejecución.
- Aceptación. En una base aislada, probar ambas tareas con valores sintéticos, incluida rotación posterior a la instalación. Un origen ajeno, HTTP o inválido y una clave inválida deben provocar cero solicitudes y un error sin datos sensibles. El destino válido recibe solo el POST previsto.

**PP-M01 · MEDIUM — La cola de pg_net queda fuera de la comprobación de permisos.**

- Evidencia. Las líneas 20–21 y 60–87 evitan guardar el valor literal en `cron.job.command` o en la URL. Sin embargo, el encabezado ya descifrado se materializa en `net.http_request_queue.headers` hasta el envío. El script no verifica permisos efectivos sobre esa cola. [Supabase documenta la cola y los permisos predeterminados](https://supabase.com/docs/guides/database/extensions/pg_net#permissions). El esquema no se publica de forma predeterminada por Data API. No se verificaron las ACL efectivas del proyecto.
- Impacto. Un rol SQL con lectura efectiva de la cola podría ver el Bearer. La garantía «nunca en texto plano» de `docs/PILOT.md` excede lo demostrado.
- Corrección. Comprobar los privilegios efectivos antes de programar y detener la instalación si hay lectura no autorizada. Limitar permisos a los necesarios para operar sin afectar otros usos de la extensión. Documentar el tránsito por memoria y cola. Si se exige evitar un secreto reutilizable en cola, evaluar firma de corta vigencia por petición.
- Aceptación. En aislamiento, verificar con un marcador ficticio que los roles web, portal, API y otros no autorizados carecen de lectura efectiva de los encabezados y que los trabajos funcionan. Verificar que no se registre el marcador en comandos, URL ni trazas.

**PP-M02 · MEDIUM — El nuevo recurso Open Graph ocupa un enlace de negocio válido.**

- Evidencia. En `170fcba`, `registrationSchema.safeParse` y `createEstablishmentSchema.safeParse` aceptan y conservan `opengraph-image` con nombre y categoría válidos. Como control, el primero rechaza `admin`. El standalone autenticado devuelve `200 image/png` para `/opengraph-image` por `src/app/opengraph-image.tsx`, antes de resolver `src/app/[slug]/page.tsx`.
- Impacto. Un local con ese enlace dirigiría a una imagen en lugar de su agenda. No se creó un local ni se afirmó que exista uno afectado.
- Corrección. Mover el recurso a un espacio ya reservado o reservar ese slug tanto al validar como en la restricción de base mediante migración aditiva, comprobando primero posibles colisiones.
- Aceptación. Cubrir el alta con ese slug, la respuesta de la imagen y un perfil público normal en integración y E2E. Todo enlace aceptado debe resolver la agenda correspondiente.

**PP-M03 · MEDIUM — El build portable fija localhost en las páginas legales.**

- Evidencia. Compilar sin `APP_URL` produce el aviso de `metadataBase`. Iniciar el mismo artefacto con `APP_URL=https://piloto.example.test` y consultar con acceso válido. `/privacidad` y `/terminos` conservan `og:image=http://localhost:3000/opengraph-image?…`, mientras `/login` y `/registro` usan el origen de ejecución. `src/app/layout.tsx:7–11` deja la resolución a Next al prerenderizar sin origen.
- Impacto. Las tarjetas de esas páginas apuntan al equipo del lector o del rastreador al distribuir el standalone. No afecta el control de acceso ni se comprobó en el despliegue Vercel.
- Corrección. Resolver la metadata que necesita origen en ejecución para esas rutas o definir explícitamente una estrategia de build con origen público válido que conserve la compilación sin secretos.
- Aceptación. Construir sin credenciales, iniciar con un dominio sintético y verificar que las URL de imágenes sociales de páginas estáticas y dinámicas no contengan loopback ni otro entorno.

### Observaciones opcionales

- **PP-L01 · LOW.** `docs/STATUS.md:12,150,157–168`, `docs/ROADMAP.md:109` y `docs/ARCHITECTURE.md:235` mezclan MFA ya completado con enrolamiento pendiente y autorización de Cron con ejecución pendiente. Además, retirar solo `PILOT_PASSWORD` en Vercel producción mantiene el bloqueo según `src/lib/seo.ts:16–24` y el standalone devolvió 503. Esta ambigüedad puede inducir una apertura fallida. Unificar el relevo y verificar que distinga aprobación, ejecución y futura apertura explícita, sin levantar la protección.
- **PP-L02 · LOW.** `src/app/opengraph-image.tsx` anuncia recordatorios por correo y `src/components/bookings/information.tsx` mantiene avisos entre los beneficios mientras el transporte está desactivado. Pueden provocar expectativas incorrectas en pruebas. Aclarar que son prestaciones pendientes del piloto o usar texto neutro. Verificar la tarjeta y los planes con el transporte deshabilitado.

### Validación independiente y límites

- Copia aislada de `git archive 170fcba`, Node 24, dependencias locales ya instaladas, sin archivos de entorno ni credenciales. `git diff --check` del rango y del árbol, typecheck, lint y build standalone pasaron. Vitest local con dos workers dio **237/240**, incluidos **8/8** nuevos. Las tres fallas de `migrator.test.ts` se produjeron al crear el socket IPC de tsx (`listen EPERM`). Docker/Colima y PostgreSQL local no disponibles.
- [CI existente de GitHub Actions para `170fcba`](https://github.com/VilasSantiago/turnosbahia/actions/runs/52061642801) finalizado en verde, **353/353**. Pasaron 240 unitarias, 73 de integración, 3 de garantías de Auth, 4 de recuperación y 33 E2E con Chromium. Se consultaron los resultados de ese commit sin lanzar otro workflow.
- Standalone con secretos sintéticos y un contador local de conexiones. Para robots, sitemap y Open Graph se obtuvo 401 sin autenticación, 503 simulando Vercel sin clave y 200 con credencial válida. Con acceso, `Disallow: /`, cero entradas XML, PNG genérico 1200 × 630 y cero conexiones a PostgreSQL. Se observaron CSP, `private, no-store` y `noindex, nofollow` en respuestas autorizadas. En modo abierto local con BD indisponible, el sitemap devolvió las tres rutas base.
- La página conserva `force-dynamic`, la consulta de perfil existente y la deduplicación por solicitud con `React.cache`. El layout solo conserva un origen de configuración. Sin indicios de caché privada global, cambios en autorización o debilitamiento de CSP o FORCE RLS en el diferencial. Las tres plantillas usan `ConfirmationURL` y la de cambio usa `NewEmail`. Validación estructural, sin envío ni renderizado por GoTrue Cloud.
- Cron se evaluó estáticamente. El reemplazo por nombre en el mismo bloque evita duplicados en una reinstalación secuencial bajo el mismo rol, pero recrea los trabajos. Falta ensayar dos ejecuciones aisladas, verificar exactamente dos tareas con sus horarios, permisos, rotación y resultado HTTP real. Un encolado exitoso no implica entrega. El propio script prevé 503 para notificaciones mientras siga desactivado el transporte. No se ejecutó el SQL en Cloud. DNS, SMTP, Resend y pagos siguen fuera de alcance.

---

<!-- Formato para el auditor según AGENTS.md §2.4. Anteponer cada dictamen y conservar el historial.
Fase, fecha, auditor, base y enlace a la entrega de STATUS.md.
Dictamen, alcance e impacto revisados, pruebas con resultados y limitaciones.
Hallazgos nuevos por ID con severidad, evidencia, impacto, corrección y criterio de aceptación.
En reauditoría citar cada ID, su estado y la evidencia nueva, incluidos efectos secundarios.
-->

# Auditoría independiente de Fase 7 (Preparación local del piloto) y cierre de `5B-L03` · 23 de diciembre de 2026

Base de comparación `740b821` (entrega completa de Fase 7 implementada por Codex en [STATUS.md — Fase 7](STATUS.md#fase-7--preparación-local-del-piloto): 23 archivos modificados y 10 nuevos sin seguimiento, `0` migraciones nuevas, `0` cambios en `package.json`/`package-lock.json`). Auditor independiente: **Gemini (Antigravity)** aplicando `differential-review`, `insecure-defaults` (barrido completo de 6 categorías con compuerta de refutación en 5 pasos), `web-design-guidelines` (referencia local) y `vercel-react-best-practices`. No se modificó la implementación, el esquema, las pruebas, `.git/` ni se desplegó.

- **Dictamen Fase 7:** **APROBACIÓN CONDICIONADA (`0 CRITICAL`, `0 HIGH`, `2 MEDIUM`, `1 LOW`).** Toda la preparación local, accesibilidad, recuperación de errores, separación de módulos de configuración, utilidades operativas y suites automatizadas —incluidas todas las pruebas bloqueadas en el entorno de Codex— pasaron al 100 % en primera ejecución sin reintentos. Sin embargo, el barrido `insecure-defaults` y la inspección del artefacto standalone confirmaron **dos hallazgos `MEDIUM` de seguridad de transporte** (`F7-M01` y `F7-M02`) que deben resolverse antes de cerrar el hardening de Fase 7 o habilitar el despliegue piloto, conforme a [AGENTS.md §2.5](../AGENTS.md#25-severidad-y-cierre).
- **Verificación de `5B-L03` (`LOW` anterior):** **RESUELTO.** El recorrido interactivo `F5B_UI=1` sobre `next dev` (`:3156`, `LOCAL_CREDIT_SANDBOX=1`) pasó **2/2 PASS** en escritorio (`48.2 s`) y móvil (`53.2 s`) Chromium con `--workers=1 --retries=0`. `ShowCredit` (`useSyncExternalStore` en `src/components/portal/forms.tsx:89-125`) mantiene el botón desactivado hasta hidratar, evita revelar códigos con el documento oculto y completa el flujo con un único clic y `POST /api/portal` `200`, seguido de ocultación, pegado con espacios, canje y cancelación tardía con confirmación de pérdida.

## Alcance e impacto revisados

- **Configuración, arranque y frontera de pagos:** `src/lib/env.ts`, `src/instrumentation.ts`, `src/modules/credits/local.ts`, `src/modules/credits/security.ts`, `src/modules/payments/config.ts`, `src/modules/payments/provider.ts`, `src/db/index.ts`, `next.config.ts`, `src/proxy.ts` y todos sus consumidores. Separar `local.ts` y `config.ts` elimina `node:crypto` del grafo de instrumentación sin romper consumidores ni exponer código servidor al cliente. `parseRuntimeEnv` rechaza correctamente roles distintos de `turnosbahia_app` (directo o pooler `turnosbahia_app.<ref>`), parámetros `user`/`username`/`role`/`options`, secretos en blanco y secretos repetidos entre funciones.
- **UI, accesibilidad y páginas de error:** `src/app/error.tsx` (confirmado el prop estable `retry` de Next.js `16.5.2` en `error-boundary.js:43`, sin filtrar `error.message`/`digest`/`stack`), `src/app/not-found.tsx` (HTTP `404` con mensaje accionable en español), `src/app/globals.css`, `src/components/management/bahia.css`, `bahia.tsx`, `src/components/ui/input.tsx`, `src/components/auth/auth-shell.tsx`, `src/components/bookings/confirm.tsx`, `src/components/portal/forms.tsx` y páginas `page.tsx`/`[slug]`/`mi-turno`/`cuenta`/`admin`. Cumplen foco visible, `prefers-reduced-motion`, `touch-action: manipulation`, `tabIndex={-1}` en `#main-content`, `spellCheck={false}` en correos/códigos, `translate="no"` en códigos y contraste `>= 4.5:1` / `>= 3:1` en ambos temas.
- **Operación y documentación del piloto:** `docs/PILOT.md`, `README.md`, `docs/ROADMAP.md`, `docs/SECURITY.md`, `tests/ops/{local-db,pilot-metrics,restore-local}.mjs` (inspeccionados línea por línea antes de ejecutar: confinados a loopback `54322` + `turnosbahia_migrator`, solo lectura en métricas y tablas `pg_temp ON COMMIT DROP` en restauración). `tests/integration/notification-outbox.test.ts` solo fija prioridades `1` y `2` en 4 filas de prueba para evitar el desplazamiento conocido (`F4-L03`), sin alterar aserciones ni lógica productiva.

## Hallazgos nuevos

### F7-M01 · MEDIUM · El artefacto standalone portable compilado sin `APP_URL=https://...` omite `Strict-Transport-Security` y `upgrade-insecure-requests` en producción

- **Categoría (`insecure-defaults`):** `fail-open-security` (configurable, evaluado en tiempo de build).
- **Evidencia:** En `next.config.ts:3-4,33-35,61-68`, `isHttpsAppUrl` se evalúa únicamente durante `next build`. Al compilar el artefacto portable sin credenciales productivas (regla vigente de `AGENTS.md`, `docs/PILOT.md` y `.github/workflows/ci.yml`), la inspección directa de `.next/routes-manifest.json` tras `npm run build` confirmó que los encabezados quedan fijados sin `Strict-Transport-Security` ni `upgrade-insecure-requests`. `src/proxy.ts` tampoco inyecta HSTS dinámicamente en runtime cuando el servidor arranca con `APP_URL=https://...`.
- **Impacto:** Un despliegue standalone compilado en CI y ejecutado con `APP_URL=https://...` omitirá HSTS y `upgrade-insecure-requests` desde la aplicación (degradación silenciosa de seguridad de transporte si el proxy frontal no los impone).
- **Corrección:** Emitir `Strict-Transport-Security` (y/o reforzar la política en `src/proxy.ts`) dinámicamente en runtime cuando `NODE_ENV === "production"` y `getRuntimeEnv().APP_URL` use `https://`, o bien exigir `APP_URL=https://...` en el build de release con verificación automatizada sobre `.next/routes-manifest.json` y el servidor standalone.
- **Criterio de aceptación:** Prueba automatizada verificando que el servidor standalone en producción con `APP_URL=https://...` (compilado sin credenciales productivas) responde con `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, preservando el funcionamiento local sobre `http://127.0.0.1`.

### F7-M02 · MEDIUM · `DATABASE_URL` no exige TLS (`sslmode`) en hosts no locales, mientras `postgres.js` utiliza `ssl: false` por defecto

- **Categoría (`insecure-defaults`):** `weak-crypto` / `fail-open-security` (configurable).
- **Evidencia:** En `src/lib/env.ts:4-23`, `postgresUrlSchema` valida esquema, usuario `turnosbahia_app` y ausencia de parámetros de rol, pero no comprueba TLS para hosts fuera de `LOOPBACK_HOSTS` (a diferencia de `createSafeHttpUrlSchema`, que exige `https:` en `APP_URL`, `NEXT_PUBLIC_SUPABASE_URL` y `RESEND_API_BASE_URL`). `src/db/index.ts:21-26` no establece `ssl`, y `node_modules/postgres/src/index.js:450` fija `ssl: false` por defecto si la URL omite `sslmode`.
- **Impacto:** Al desplegar en un PostgreSQL o pooler alternativo/portable que admita conexiones sin cifrar (o ante una URL remota sin `?sslmode=require` / con `sslmode=disable`), las credenciales de base de datos y las consultas/datos personales viajarían en texto plano.
- **Corrección:** En `postgresUrlSchema` (`src/lib/env.ts`), exigir para todo host no loopback `sslmode` en `require` | `verify-ca` | `verify-full` (o `ssl` habilitado explícitamente) y rechazar `sslmode=disable` / `allow` / `prefer` o `ssl=false` fuera de loopback.
- **Criterio de aceptación:** Pruebas unitarias en `tests/unit/pilot.test.ts` (o `env.test.ts`) comprobando que `parseRuntimeEnv` rechaza `DATABASE_URL` no local sin `sslmode` seguro o con `sslmode=disable`, y acepta loopback sin SSL y hosts remotos con `?sslmode=require` o `verify-full`.

### F7-L01 · LOW (opcional / no bloqueante) · Detalles menores en `restore-local.mjs` y simetría de arranque en producción

- **Evidencia:** (1) `tests/ops/restore-local.mjs:38-39` busca el terminador COPY con `body.indexOf("\\.\n")`; ante una fila sintética que contuviera la secuencia escapada `\\.\n`, el primer índice coincidiría con `\` previo y fallaría cerrado en `"fin de COPY"` en lugar de buscar `\n\\.\n`. (2) `src/instrumentation.ts:65` aborta el arranque con código `1` ante `LOCAL_MP_SANDBOX=1` en producción, mientras que `LOCAL_CREDIT_SANDBOX=1` por sí solo permanece fail-closed (`enabled() === false` → 404) sin abortar el inicio; unificar el fail-fast para `LOCAL_CREDIT_SANDBOX=1` en producción mejoraría la detección temprana de mala configuración.

## Resumen del barrido `insecure-defaults` (6 categorías)

- **Alcance y patrones derivados:** `src/`, `next.config.ts`, `tests/ops/`, `supabase/config.toml` y `.github/workflows/`; además de las 6 categorías base se trazaron `parseRuntimeEnv`, `paymentConfig`, `enabled`, `localMigrationUrl`, defaults de `postgres.js` (`ssl`, `PGUSER`, parámetros `connection`), lecturas directas de `process.env` y `error.tsx`/`not-found.tsx`.
- **Confirmados:** `F7-M01` y `F7-M02`.
- **Refutados (sin vulnerabilidad):** `src/db/context.ts:45` (`jwtRole ?? "authenticated"`, rol mínimo sin DML privado), `src/app/error.tsx` (sin fugas de traza ni `error.message`), `src/lib/crypto.ts:35` (`aes-256-gcm`), `src/components/portal/forms.tsx:14` y `src/modules/catalog/actions.ts:21` (mensajes de dominio controlados), `EMAIL_TRANSPORT_MODE` (`disabled` por defecto), `TRUSTED_PROXY_MODE` (rechaza `none` en `APP_URL` no local), `RESEND_API_BASE_URL` (restringido a `https://api.resend.com` en producción).
- **Riesgo residual ya documentado:** `script-src 'self' 'unsafe-inline'` en `next.config.ts:13` para bootstrap RSC de Next.js (sin `dangerouslySetInnerHTML` en `src/` ni `'unsafe-eval'` en producción).

## Validación independiente ejecutada (Gemini)

| Verificación | Resultado |
| --- | --- |
| Estática y dependencias | `npm run typecheck`, `npm run lint`, `git diff --check`: **OK**. `npm audit --omit=dev`: **0 vulnerabilidades**. `npm audit`: 4 moderadas solo de desarrollo (`drizzle-kit`/`esbuild`). `0` paquetes nuevos. |
| Unitarias nativas | `npm run test:unit`: **217/217 PASS** (30/30 archivos, incluidos **4/4 nativos** de `migrator.test.ts` y **6/6** de `pilot.test.ts`). |
| PostgreSQL 17.12 y migraciones | `npm run db:migrate` ×2: **OK** (22 migraciones `0000`–`0021`, idempotente, sin deriva de esquema). |
| Integración local | `test:integration:app` (**71/71**, 12 archivos) + `test:provider:guarantees` (**3/3**) + `test:recovery` (**4/4**) = **78/78 PASS** en la primera ejecución (incluido `notification-outbox.test.ts`). |
| Build standalone y fail-fast | `rm -rf .next` + `npm run build` sin credenciales + copia de `.next/static`: **OK**. `.next/standalone/server.js` en producción abortó con código `1` ante `LOCAL_MP_SANDBOX=1` y ante `DATABASE_URL` con rol `postgres` (sin filtrar contraseña). |
| Playwright E2E completo | `npm run test:e2e -- --workers=1 --retries=0`: **28/28 PASS** (`1.9 min`) en `desktop-chromium` y `mobile-chromium` (incluye `tests/e2e/pilot.spec.ts`: portal `no-store`, CSP sin `unsafe-eval`, 404 en las 4 rutas de pago, teclado/skip-link, etiquetas, light/dark, `prefers-reduced-motion`, 0 px de desborde en 360/390/430/1280 px). |
| `5B-L03` (`F5B_UI=1`) y `404` | Sobre `next dev` (`:3156`, `LOCAL_CREDIT_SANDBOX=1`): `GET /ruta-inexistente-f7-audit` devolvió **HTTP 404** (`No encontramos esta página`); `F5B_UI=1 ... admin-mfa.spec.ts -g "flujo completo" --workers=1 --retries=0` pasó **2/2 PASS** (`48.2 s` escritorio, `53.2 s` móvil). |
| Utilidades operativas (`tests/ops/`) | `pilot-metrics.mjs` devolvió agregados globales sin PII/IDs (`attention: true`, código `2`); `restore-local.mjs` devolvió `match: true` (`11.467` reservas, `570` fichas, `27` adicionales, `removedInCopy: 50`, código `0`). Ambos rechazaron el rol web `turnosbahia_app` con código `1`. |

## Limitaciones y compuertas externas pendientes antes del piloto real

No ejecutado ni habilitado en esta auditoría local (y obligatorio antes de exponer datos o usuarios reales según [docs/PILOT.md](PILOT.md)): revisión jurídica y política de privacidad/retención (`H-11`, `ADR-023`/`ADR-024`), validación en Supabase Cloud (`ADR-014`, rol efectivo `turnosbahia_app` y pooler), pruebas reales de SMTP de Auth, Resend y programador externo, ensayo de restauración completa en destino aislado, definición de guardia/alertas, aceptación o mitigación de `R-01` (GoTrue), validación de tecnologías de asistencia reales y plan de alojamiento comercial.

---

# Re-auditoría focalizada de Fase 6 (y `5B-L03`) · 23 de diciembre de 2026

Base de comparación `bbc50de` (remediación de Codex en [STATUS.md — Correcciones de la auditoría conjunta](STATUS.md#correcciones-de-la-auditoría-conjunta), migración aditiva `0021_payment_review_guards.sql` conservando `0018`–`0020`, `0` dependencias nuevas). **Dictamen de cierre: APROBACIÓN TÉCNICA FAVORABLE PARA EL CIERRE LOCAL DE LA FASE 6 (Y RATIFICACIÓN DE FASE 5B), SUJETO A APROBACIÓN HUMANA.** Cero hallazgos `CRITICAL`, `HIGH` o `MEDIUM` abiertos (`F6-H01`, `F6-M01`–`F6-M03` y `F6-L01`–`F6-L03` resueltos; permanece únicamente la observación opcional `LOW` `5B-L03`). Se completaron las validaciones nativas y de Chromium bloqueadas en el entorno de Codex. No se modificó la implementación ni `.git/`.

## Verificación por ID

- **F6-H01 (`HIGH`) — RESUELTO.** `0021_payment_review_guards.sql` (`private.mp_apply`, 180–288) localiza `payment_attempts` por `(external_reference, expected_collector_id)` sin filtrar `account_generation`, resuelve reversiones sin referencia solo sobre pagos ya aplicados (sin acreditar reservas nuevas), conserva `a.account_generation IS DISTINCT FROM gen → generation_mismatch` únicamente para cobros nuevos, toma `FOR UPDATE` sobre `deposit_credits` y purga el código al marcar `review_required = true`; además reencola con criterio seguro eventos históricos de pagos aplicados sin incidencia (7–14). **Evidencia nueva (Probe F6-1 en PostgreSQL 17.12 + `portal.test.ts`):** tras reconectar `G1 → G2` y procesar `charged_back`, `cbIncidents = [{ reason: "reversal" }]`, `deposit_credits = { status: "active", review_required: true, has_code: false }`, `accountSummary.review = 1` y el canje del código previo falló con `TB409`.
- **F6-M01 (`MEDIUM`) — RESUELTO.** `0021` (`private.mp_apply`, 233–234, 245, 268, 274) lee `private.client_identities.email_normalized` con `FOR SHARE` (serializado con `portal_consume`) y lo aplica a `booking_confirmed`, `booking_reminder` y `deposit_credit_issued`. **Evidencia nueva (Probe F6-2 en PostgreSQL 17.12 + `portal.test.ts`):** tras cambiar el correo del portal `old → new`, el sobre cifrado de `booking_confirmed` salió dirigido a `new` (`sentToStaleOldEmail = false`), y `portal.test.ts` validó los tres sobres.
- **F6-M02 (`MEDIUM`) — RESUELTO.** `0021` corrige rechazos históricos sin preferencia ni pagos (17–19; `14/14` en `resolved`), marca `reconciliation_status = 'resolved'` en `private.mp_preference` ante `outcome = 'rejected'` (35–38), prioriza intentos inciertos sobre abandonos `expired` con preferencia en `private.mp_due` con backoff progresivo (`10m → 30m → 2h → 6h`, 114–135) y cierra abandonos vacíos solo tras consulta exitosa a las 24 h mediante `private.mp_search_result` (`fence = next_check`, 137–157; ACLs exclusivas para `turnosbahia_app`). **Evidencia nueva (Probe F6-3 en PostgreSQL 17.12 + `portal.test.ts`):** `PreferenceRejected` nació `resolved`, `searchCallsForRejected = 0` y `accountSummary.review` no registró falsos positivos; se verificaron también timeout sin cierre prematuro y webhook tardío posterior al cierre.
- **F6-M03 (`MEDIUM`) — RESUELTO.** `src/modules/payments/provider.ts` (55–56) acepta `nullish()` en `external_reference` y `transaction_amount_refunded` (`""` y `0`). **Evidencia nueva (Probe F6-4 + `tests/unit/payments.test.ts` 8/8):** `nullRefunded = "OK"`, `nullExternalRef = "OK"`.
- **F6-L01, F6-L02 y F6-L03 (`LOW`) — RESUELTOS.** `0021` (327) audita `c.review_required` en `credit_after_cancel`; `0021` (2–3) crea `mp_unresolved_incidents` (`establishment_id WHERE status <> 'resolved'`); `src/lib/logger.ts` redacta `verifier` (`logger.test.ts` en verde); `provider.ts` + `accounts.ts` + `0021` (`mp_token 'invalidate'`) marcan `mp_accounts.status = 'error'` solo ante `400 invalid_grant` en `refresh_token`; `webhooks/mercadopago/route.ts` + `0021` (`mp_receive 'signed_webhook'` + `mp_claim`) persisten webhooks firmados de cuentas conocidas desconectadas devolviendo `200` y difieren su reclamo hasta reconexión.
- **5B-L03 (`LOW`, opcional / no bloqueante) — ABIERTO (avance parcial).** El filtro `getByRole('status').filter(...)` en `tests/e2e/admin-mfa.spec.ts` y `tests/e2e/catalog-flow.ts` eliminó la colisión con Next.js DevTools y permitió llegar hasta `exerciseCredits()` en desktop y mobile Chromium (alta del servicio con seña, reserva simulada, cancelación y renderizado de `/mi-turno?estado=cancelado` confirmados en el log de `next dev`). Sin embargo, en `tests/e2e/credits-flow.ts:60–62`, Playwright hace clic en `<button type="button">Ver código</button>` antes de completarse la hidratación de `ShowCredit` tras `window.location.replace("/mi-turno?estado=cancelado")` (`0` peticiones `POST /api/portal` en el log del servidor), agotando el timeout de 120 s (`0/2`). No refleja un defecto de la suite standalone ni bloquea el cierre local de 5B/6; para estabilizar el recorrido optativo en `next dev`, esperar hidratación o reintentar la revelación en `credits-flow.ts`.

## Validación independiente ejecutada (Gemini)

- **Estática, dependencias y unitarias nativas:** `package.json` y `package-lock.json` sin cambios (`0` dependencias nuevas); `0018`–`0020` intactas; `npm run typecheck`, `npm run lint`, `git diff --check` y `npm run test:unit` **211/211** (29 archivos, incluidos `4/4` nativos de `migrator.test.ts`, `8/8` de `payments.test.ts` y `logger.test.ts`): **OK**.
- **Migración `0021` y PostgreSQL 17.12:** `npm run db:migrate` ×2 (**22** migraciones `0000`–`0021`, idempotente); auditoría de 14 funciones (`owner = turnosbahia_migrator`, `SECURITY DEFINER`, `search_path = ""`, ACLs exactas para `mp_search_result` sin acceso a `PUBLIC`/`anon`/`authenticated`/`turnosbahia_portal`/`turnosbahia_worker`), índice `mp_unresolved_incidents` verificado y `14/14` intentos `rejected` históricos en `resolved`.
- **Integración focalizada y sondas independientes:** `portal.test.ts` (**8/8**), `bookings.test.ts` (**9/9**) y `management.test.ts` (**10/10**) — **27/27 OK** — más sondas independientes **F6-1 a F6-4** en PostgreSQL 17.12 (**4/4 OK**).
- **Build standalone y Playwright E2E:** `rm -rf .next` + `npm run build` standalone + copia de `.next/static`: **OK**. `npm run test:e2e -- --retries=0`: **24/24 OK** (desktop y mobile Chromium, `1.1 min`). Recorrido optativo `F5B_UI=1` sobre `next dev`: `0/2` por carrera previa a hidratación en `credits-flow.ts:60` (`5B-L03`).
- **Límites vigentes:** sin credenciales ni llamadas reales a Mercado Pago, sin despliegue y con la revisión jurídica (`H-11`, `ADR-023`/`ADR-024`) aún pendiente antes de habilitar datos/fondos reales o Fase 7.

---

# Auditoría conjunta: Re-auditoría de Fase 5B y Auditoría de Fase 6 (Mercado Pago en pruebas locales) · 23 de diciembre de 2026

Base de comparación `bbc50de` (entregas acumuladas de Codex en `READY_FOR_GEMINI_REVIEW` según [STATUS.md — Fase 6](STATUS.md#fase-6--mercado-pago-en-pruebas-locales) y [STATUS.md — Correcciones 5B](STATUS.md#correcciones-autorizadas-del-23122026), migraciones `0018_deposit_credits.sql`, `0019_credit_review_guards.sql` y `0020_payment_sandbox.sql`, `ADR-023` y `ADR-024`, `0` dependencias nuevas). Revisión independiente con `differential-review`, `insecure-defaults`, `supabase-postgres-best-practices`, `vercel-react-best-practices` y `web-design-guidelines`, completando todas las validaciones antes bloqueadas en el entorno de Codex sobre PostgreSQL 17.12, servidor standalone y Playwright Chromium (desktop y mobile). No se modificó la implementación ni `.git/`.

- **Dictamen Fase 5B (re-auditoría):** **APROBACIÓN TÉCNICA FAVORABLE PARA EL CIERRE LOCAL DE FASE 5B** (`0 CRITICAL`, `0 HIGH`, `0 MEDIUM`; `5B-M01`, `5B-M02`, `5B-L01` y `5B-L02` resueltos; solo observación `LOW` `5B-L03`).
- **Dictamen Fase 6 (Mercado Pago en pruebas locales):** **NO APROBADA PARA CIERRE (1 HIGH, 3 MEDIUM, 3 LOW).** El aislamiento fail-closed, el arranque fail-fast, el cifrado AES-256-GCM con AAD, la verificación HMAC-SHA256 con `timingSafeEqual`, los privilegios mínimos SQL (`FORCE RLS` y `search_path=""`) y el control de holds/idempotencia son sólidos; sin embargo, `F6-H01` permite evadir el bloqueo de créditos tras contracargo si el dueño reconectó su cuenta, y `F6-M01`–`F6-M03` afectan privacidad de correo, conciliación y compatibilidad con la API oficial de Mercado Pago.

> **Nota operativa de migraciones:** `0018`, `0019` y `0020` ya están aplicadas en la BD local (`21` registros en `drizzle.__drizzle_migrations`). Toda corrección SQL de Fase 6 debe entregarse en una nueva migración idempotente (`0021_*.sql`), sin editar `0018`–`0020` ni reiniciar la BD local.

## Re-auditoría de correcciones de Fase 5B (`0019_credit_review_guards.sql`)

- **5B-M01 (MEDIUM) — RESUELTO.** `0019` (y `0020` líneas 643–675) exige `NOT review_required` en `private.check_credit_delivery` y `private.seal_credit`, purga `code_encrypted`/`code_hash`/`code_last4` en `private.review_credits`, incorpora el `CHECK credit_review_no_code`, devuelve `{ review: true }` desde `private.credit_after_cancel` sin encolar `deposit_credit_issued`, y renderiza `creditReview: true` en `booking_cancelled` (`src/modules/credits/delivery.ts`, `src/modules/notifications/templates.ts`). Verificado en `tests/integration/portal.test.ts` (emisión, restitución y purga tras suspensión con `0` códigos recuperables ni avisos `deposit_credit_issued` pendientes).
- **5B-M02 (MEDIUM) — RESUELTO.** `0019` (ampliado en `0020` líneas 166–174) añade el índice parcial `booking_deposit_obligation` y extiende `private.credit_pending(shop)` a reservas `confirmed`/`pending_payment` con `paid`/`covered_by_credit` (además de holds vigentes e incidentes abiertos en `0020`). Verificado en `portal.test.ts` (`applyReduction === 0` con seña pagada o canje comprometido, y `1` tras liquidación/en local ajeno).
- **5B-L01 y 5B-L02 (LOW) — RESUELTOS.** `src/components/bookings/confirm.tsx` amplía `maxLength={16}`, `src/components/portal/forms.tsx` aplica `translate="no"` al código revelado, `src/app/api/portal/route.ts` devuelve `404 + no-store` antes de Zod si el sandbox está inactivo, y `0019` crea `credits_establishment_fk`.
- **5B-L03 (LOW) — PARCIALMENTE RESUELTO (no bloqueante).** Se incorporó `tests/e2e/credits-flow.ts`, pero al ejecutar el comando documentado en [STATUS.md](STATUS.md#correcciones-autorizadas-del-23122026) contra `next dev` (`F5B_UI=1`), ambos navegadores (desktop y mobile Chromium) fallaron en `tests/e2e/admin-mfa.spec.ts:152` por violación de modo estricto de `getByRole('status')` contra el indicador `<span role="status" data-indicator-status="true">Rendering...</span>` de Next.js DevTools, antes de alcanzar `exerciseCredits()`.

## Hallazgos bloqueantes / a corregir de Fase 6 (`0020_payment_sandbox.sql` y `src/modules/payments/*`)

### F6-H01 · HIGH · Reconectar la cuenta de Mercado Pago (`account_generation` nueva) silencia contracargos/reembolsos previos y permite canjear créditos ya revertidos

**Evidencia.**
1. En `src/db/migrations/0020_payment_sandbox.sql` (522–526, `private.mp_apply`), el intento se busca con `WHERE external_reference = ... AND expected_collector_id = ev.account_context AND account_generation = gen`, y ante `NOT FOUND` salta directamente a `event_state := 'review'` sin tocar `public.payments`, `public.payment_attempts`, `public.payment_incidents` ni `public.deposit_credits`.
2. En `src/modules/payments/processing.ts` (46, `processOne`), `access(db, gateway, job.collector, null)` devuelve siempre la `generation` vigente actual de `mp_accounts`.
3. **Reproducción en PostgreSQL 17.12 local (Probe F6-1):** sobre una reserva pagada bajo `G1` y cancelada en plazo (crédito activo `CR1`), tras desvincular y reconectar la misma cuenta `collector` (nueva generación `G2`), el webhook `charged_back` dejó `webhook_events.status = 'review'`, pero `payment_incidents = []`, `accountSummary.review = 0`, `CR1` en `status = 'active', review_required = false, code_encrypted IS NOT NULL`, y permitió al cliente **canjear `CR1` exitosamente** (`redeemedAfterChargeback = true`) pese al contracargo confirmado por la API.

**Impacto.** Anula la protección contra contracargos y reembolsos (`H-10`) cada vez que un establecimiento reconecta OAuth (p. ej. tras revocación o rotación de tokens), oculta el incidente en el panel del dueño (`review: 0`) y permite canjear al 100 % créditos respaldados por fondos revertidos.

**Corrección.** En `0021_*.sql`, dentro de `private.mp_apply`: buscar `payment_attempts` por `(external_reference, expected_collector_id)` sin filtrar por `account_generation = gen` en el `SELECT` inicial. Mantener la exigencia `a.account_generation = gen AND m.generation = gen` exclusivamente para confirmar cobros nuevos (`approved → confirmed/late_conflict`), mientras que los eventos de reversión (`charged_back`/`refunded`/`in_mediation`), `mismatch`, `duplicate_payment` o `generation_mismatch` sobre cobros previos persisten el pago en `public.payments`, insertan el `payment_incident`, pasan `payment_attempts.reconciliation_status = 'review'` e inmovilizan cualquier crédito de `origin_booking_id = b.id` (`review_required = true`, código purgado).

**Criterio de aceptación.** Prueba de integración en PostgreSQL 17 que reconecte la misma cuenta MP (`G1 → G2`), procese un `charged_back` sobre el pago de `G1` y verifique: `payment_incidents` con `reason = 'reversal'`, `payment_attempts.reconciliation_status = 'review'`, `accountSummary.review >= 1`, `deposit_credits.review_required = true` con `code_encrypted IS NULL`, y rechazo del canje posterior del crédito (conservando a la vez el rechazo de confirmación automática de holds de `G1` bajo `G2`).

### F6-M01 · MEDIUM · `private.mp_apply` envía confirmación y código de crédito por conflicto tardío al correo histórico `bookings.client_email` en lugar del correo verificado vigente

**Evidencia.**
1. En `src/db/migrations/0020_payment_sandbox.sql` (587–588 y 594, `private.mp_apply`), tanto `delivery.email` (aviso `deposit_credit_issued` con código en claro) como `result.email` (`booking_confirmed`/`booking_reminder`) se toman de `b.client_email`, a diferencia de `private.credit_after_cancel` (650) que consulta `private.client_identities.email_normalized`.
2. **Reproducción en PostgreSQL 17.12 local (Probe F6-2):** tras crear un hold con `old-7e1bc734@example.com`, cambiar el correo verificado en `/mi-turno` a `new-165b2a10@example.com` y procesarse el pago aprobado, el sobre cifrado de `booking_confirmed` en `notification_outbox` quedó dirigido al correo obsoleto `old-7e1bc734@example.com`.

**Impacto.** Exposición de información de reserva y potencial entrega de un código de crédito canjeable a un buzón anterior abandonado o comprometido tras el cambio de correo del cliente (`H-01`, `H-08`).

**Corrección.** En `0021_*.sql`, dentro de `private.mp_apply`, leer `email_normalized` desde `private.client_identities WHERE id = b.client_identity_id AND revoked_at IS NULL FOR SHARE` y utilizarlo en `delivery` y `result`.

**Criterio de aceptación.** Prueba de integración en PostgreSQL 17 que cambie el correo del portal entre la creación del hold y `mp_apply` (en confirmación y en conflicto tardío) y verifique en el sobre descifrado de `notification_outbox` que el destinatario es el correo vigente.

### F6-M02 · MEDIUM · Preferencias rechazadas (`status = 'rejected'`) y checkouts abandonados permanecen en `reconciliation_status = 'pending'`, se reconsultan 7 días y generan falsas alertas de revisión

**Evidencia.**
1. En `src/db/migrations/0020_payment_sandbox.sql` (448–453, `private.mp_preference`), un rechazo definitivo de preferencia (`outcome = 'rejected'`) expira la reserva pero mantiene `reconciliation_status = 'pending'`.
2. En `0020_payment_sandbox.sql` (499–505, `private.mp_due`) y `src/modules/payments/processing.ts` (69–82, `reconcile`), todo intento en `pending` se reconsulta cada 10 min hasta 7 días (escribiendo `audit_logs` y consumiendo cupo de 10 intentos/ciclo) y pasa luego a `reconciliation_status = 'review'`, contado por `mp_summary` como «Pagos que requieren revisión».
3. **Reproducción en PostgreSQL 17.12 local (Probe F6-3):** tras `PreferenceRejected`, el intento quedó en `{ status: "rejected", reconciliation_status: "pending" }`; al vencer 7 días, `reconcile()` invocó `gateway.search` (`searchCallsForRejected = 1`), marcó `reconciliation_status = 'review'` y elevó `accountSummary.review` a `1` sin que jamás hubiera existido preferencia ni pago.

**Impacto.** Inanición de conciliaciones reales (el lote de 10 del cron queda ocupado por abandonos/rechazos), crecimiento artificial de `audit_logs` y cuota de API, y falsos positivos permanentes en la alerta de revisión del dueño.

**Corrección.** En `0021_*.sql`: (a) fijar `reconciliation_status = 'resolved'` en `private.mp_preference` cuando `outcome = 'rejected'`; (b) para intentos `expired` sin pagos hallados tras una ventana acotada posterior al vencimiento del hold (con backoff progresivo), cerrar `reconciliation_status = 'resolved'` en lugar de escalar abandonos vacíos a `review` (reservando `review` para `uncertain` no resueltos, pagos pendientes en proveedor o incidentes reales).

**Criterio de aceptación.** Prueba de integración en PostgreSQL 17 verificando que `PreferenceRejected` nace `reconciliation_status = 'resolved'` con `0` llamadas a `gateway.search` y `accountSummary.review === 0`, y que un checkout abandonado sin pagos no escala a `review` ni bloquea la conciliación de intentos `uncertain`.

### F6-M03 · MEDIUM · `parsePayment()` rechaza valores `null` válidos de la API oficial de Mercado Pago (`transaction_amount_refunded`, `external_reference`)

**Evidencia.**
1. En `src/modules/payments/provider.ts` (54–59), `transaction_amount_refunded: z.number().default(0)` solo admite `undefined` (no `null`) y `external_reference: value.max(256)` rechaza `null`.
2. **Reproducción (Probe F6-4):** `parsePayment` lanzó `ZodError` con ambos campos en `null`, forzando a `processOne()` a agotar 8 reintentos exponenciales hasta `review`.

**Impacto.** Fallos sistemáticos de procesamiento al conectar contra la API real de Mercado Pago cuando llegan cobros sin reembolso (`transaction_amount_refunded: null`) o pagos del comercio ajenos a Turnos Bahía (`external_reference: null`).

**Corrección.** En `src/modules/payments/provider.ts`, normalizar `transaction_amount_refunded: z.number().nullish().transform(v => v ?? 0)` y `external_reference: value.max(256).nullish().transform(v => v ?? "")`, con pruebas unitarias en `tests/unit/payments.test.ts`.

**Criterio de aceptación.** Pruebas unitarias en `payments.test.ts` verificando `transaction_amount_refunded: null` → `refunded: 0` y `external_reference: null` sin error de esquema.

## Observaciones opcionales de Fase 6 (`LOW`, no bloqueantes)

- **F6-L01 · LOW · Metadato `review` de auditoría en restitución.** En `0020_payment_sandbox.sql` (663–670, `credit_after_cancel`), al restituir un crédito cuyo pago de origen está en `reconciliation_status = 'review'`, `audit_logs.metadata_json->>'review'` registra la variable local `review` en vez de `c.review_required`.
- **F6-L02 · LOW · Índice parcial en `payment_incidents` y redacción de `verifier`.** `private.credit_pending` filtra `payment_incidents(establishment_id, status)` sin índice encabezado por `establishment_id` (conviene índice parcial `WHERE status <> 'resolved'`). Además, `src/lib/logger.ts` no lista `"verifier"` en `SENSITIVE_KEY_SUBSTRINGS` (hoy sin fuga porque `accounts.ts` no lo registra).
- **F6-L03 · LOW · Estado `error` ante revocación remota y código HTTP de webhook en cuenta desconectada.** `access()` no transiciona `mp_accounts.status = 'error'` ante revocación definitiva del refresh token por MP, y `POST /api/webhooks/mercadopago` devuelve `503` al capturar `42501` de `mp_receive` tras desconexión (induciendo reintentos del proveedor).

## Validación independiente ejecutada (Gemini)

- **Estática, dependencias y unitarias nativas:** `package.json` y `package-lock.json` sin cambios (`0` dependencias nuevas); `npm run typecheck`, `npm run lint`, `git diff --check` y `npm run test:unit` **209/209** (29 archivos, incluidos los 4 casos nativos de `migrator.test.ts`, `credits.test.ts` y `payments.test.ts`): **OK**.
- **Migraciones `0019`–`0020` y PostgreSQL 17.12:** `npm run db:migrate` ×2 (**21** migraciones `0000`–`0020`, idempotente); auditoría de las 6 tablas nuevas (`owner = turnosbahia_migrator`, `ENABLE` + `FORCE RLS`, `0` permisos a roles runtime) y 19 funciones (`SECURITY DEFINER`, `search_path=""`, ACLs exactas sin acceso a `turnosbahia_portal`/`anon`/`authenticated`).
- **Integración completa:** `npm run test:integration:app` (**71/71**, 12 archivos), `npm run test:provider:guarantees` (**3/3**), `npm run test:recovery` (**4/4**) — **78/78 OK** — más `tests/integration/portal.test.ts` con `F5_HTTP=1` sobre servidor standalone `:3155` (**9/9 OK**).
- **Standalone producción, fail-fast y Playwright E2E:** `rm -rf .next` + `npm run build` + `.next/static`: **OK**. Arranque standalone con `NODE_ENV=production` + `LOCAL_MP_SANDBOX=1` abortó fail-fast con código **1**. Las 4 rutas (`/api/mp`, `/api/mp/callback`, `/api/webhooks/mercadopago`, `/api/internal/cron/payments`) devolvieron `HTTP 404` + `Cache-Control: private, no-cache, no-store...` + `CDN-Cache-Control: no-store`. `npm run test:e2e -- --retries=0`: **24/24 OK** (desktop y mobile Chromium, `55.2 s`).
- **Recorrido optativo 5B (`F5B_UI=1` en `next dev`):** ejecutado en ambos Chromium; falló `0/2` en `admin-mfa.spec.ts:152` por colisión de `getByRole('status')` con Next.js DevTools (`5B-L03`).
- **Sondas adversarias PostgreSQL 17:** reprodujeron `F6-H01`, `F6-M01`, `F6-M02` y `F6-M03`.
- **Limitaciones:** sin credenciales ni llamadas reales a la API externa de Mercado Pago, sin programador externo en producción y con la revisión jurídica (`H-11`, `ADR-023`/`ADR-024`) aún pendiente antes de habilitar datos o fondos reales.

---

# Auditoría de Fase 5B (Créditos de seña — simulación local MVP 1B) · 23 de diciembre de 2026

Base de comparación `bbc50de` (entrega de Codex en `READY_FOR_GEMINI_REVIEW` según [STATUS.md](STATUS.md#fase-5b--créditos-de-seña), 24 archivos modificados y 7 archivos nuevos, migración `0018_deposit_credits.sql`, `ADR-023`). **Dictamen: APROBACIÓN CONDICIONADA PARA EL CIERRE LOCAL DE LA FASE 5B (0 CRITICAL, 0 HIGH, 2 MEDIUM, 3 LOW).** La simulación local cumple el aislamiento fail-closed, las garantías criptográficas (`H-08`), los privilegios mínimos SQL, la concurrencia de canje (`H-07`) y las reglas P3 principales; sin embargo, `5B-M01` afecta la invariante de privacidad/avisos ante saldos congelados en revisión y `5B-M02` requiere corrección o ratificación humana de P2 antes de cerrar 5B o avanzar hacia envíos reales/Fase 6. Revisión independiente con `differential-review`, `insecure-defaults`, `supabase-postgres-best-practices`, `vercel-react-best-practices` y `web-design-guidelines`, más validación real en PostgreSQL 17.12, servidor standalone (`F5_HTTP=1`) y Playwright Chromium (desktop y mobile). No se modificó la implementación ni `.git/`.

> **Nota operativa de migraciones:** `0018_deposit_credits.sql` ya está aplicada en la BD local (`19` registros en `drizzle.__drizzle_migrations`). Toda corrección SQL de `5B-M01` o `5B-M02` debe entregarse en una nueva migración idempotente (`0019_*.sql`), sin editar `0018` ni reiniciar la BD local.

## Alcance verificado (`RF-03`, `RF-16`–`RF-19`, `RF-23`, `P2`, `P3`, `H-07`, `H-08`, `ADR-023`)

- **Desactivación fail-closed y entorno local:** `src/modules/credits/security.ts` (`enabled`) exige simultáneamente `LOCAL_CREDIT_SANDBOX=1`, `NODE_ENV ∈ {development, test}`, ausencia de `RESEND_API_KEY`, `EMAIL_TRANSPORT_MODE ≠ resend` y URLs en loopback (`APP_URL`, `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`). Verificado en servidor standalone real (`NODE_ENV=production`, sin flag): `POST /api/portal` con `action: "reveal"` válido devuelve `HTTP 404` + `Cache-Control: private, no-cache, no-store, must-revalidate, max-age=0` + `CDN-Cache-Control: no-store`, y `/mi-turno` omite la sección de créditos. En PostgreSQL, `private.credit_sandbox` nace vacía sin altas de runtime, `private.sandbox_deposit` exige plan con `deposits_enabled`, moderación `approved`, suscripción `active` y evidencia auditada del dueño (`depositPolicyVersion = 'p3-local-v1'`), y `private.notice_is_current` descarta filas sintéticas (`b.deposit_policy_version IS NULL`), impidiendo que salgan por transporte externo (`0` envíos al transporte sobre 5 avisos sintéticos en Probe 1c).
- **Seguridad SQL, privilegios mínimos e invariantes (`0018`):** `public.deposit_credits` y `private.credit_sandbox` pertenecen a `turnosbahia_migrator`, tienen `ENABLE` + `FORCE ROW LEVEL SECURITY` y **0** privilegios directos (`SELECT/INSERT/UPDATE/DELETE`) para `anon`, `authenticated`, `turnosbahia_app`, `turnosbahia_portal` y `turnosbahia_worker`. Las 19 funciones revisadas usan `owner = turnosbahia_migrator`, `SECURITY DEFINER` y `search_path = ""`, separando estrictamente `turnosbahia_portal` (`portal_credits`, `portal_reserve`, `portal_manage`, `portal_history`) de `turnosbahia_app` (`sandbox_deposit`, `seal_credit`, `reserve_slot`, `finish_booking`, `notice_is_current`, `apply_due_plan_reductions`) y revocando helpers internos. Las FKs compuestas ligan `(establishment_id, booking_id, client_identity_id, client_dni_hash)` en origen, aviso y canje.
- **Criptografía, privacidad y control de abuso (`H-08`):** códigos `TB-XXXX-XXXX` por CSPRNG (40 bits, sin `0/O/1/I`), HMAC-SHA256 con `CREDIT_PEPPER`, sobre AES-256-GCM versionado con AAD ligado a `(identity, establishment, credit, keyVersion)`. Rechazo verificado ante rotación sin clave previa (`"Versión de clave no disponible"`, manejado en `POST /api/portal` como `503` con `no-store` sin fuga), purga verificada de `code_encrypted` en estados terminales (`0` filas `redeemed/expired/voided` con sobre), purga de `notification_outbox.encrypted_envelope` para `deposit_credit_issued` en estados terminales, `0` códigos en claro en `audit_logs` o `notification_outbox`, auto-ocultado en `ShowCredit` a los 30 s + `visibilitychange` + `pagehide`, y límites de tasa compartidos `40/IP` y `10/identidad` en 10 min.
- **Concurrencia, atomicidad y P3 (`H-07`):** verificado 1 único ganador entre 5 canjes concurrentes del mismo código tanto sobre la misma agenda como sobre dos agendas distintas (`FOR UPDATE` sobre `deposit_credits`), reversión completa de reserva/crédito/avisos ante fallo inyectado tras el canje, cobertura del 100 % ante cambio de servicio/profesional y aumento de precio (`$300 → $4.000,05`), rechazo por identidad distinta (mismo DNI, otro correo) y establecimiento distinto, preservación en reprogramación, restitución con rotación de código y vencimiento original de 30 días (720 h exactas) sin generar segundo derecho, pérdida fuera de ventana exigiendo `acceptLoss = true`, preservación de saldos en revisión incluso pasados los 30 días (`expire_credits` excluye `review_required`) y reemplazo del bloqueo global P2 por verificación por establecimiento bajo lock `tb:est` (un local ajeno sin créditos sí reduce plan).

## Hallazgos (`MEDIUM` — a resolver / definir antes del cierre de Fase 5B)

### 5B-M01 · MEDIUM · Cancelaciones con el local suspendido, cerrado o rebajado encolan un aviso `deposit_credit_issued` pendiente con código cifrado pese a quedar en `review_required = true`

**Evidencia.**
1. En `src/db/migrations/0018_deposit_credits.sql` (121–141, `private.credit_after_cancel`), cuando el establecimiento ya no cumple `moderation_status = 'approved' AND sub.status = 'active' AND p.deposits_enabled`, la función marca `review_required = true`, pero retorna igualmente el objeto `credit` para entrega.
2. En `src/modules/credits/delivery.ts` (12–21), `deliver()` genera y cifra un código nuevo, ejecuta `private.seal_credit` (disparando el trigger `scrub_credit_notice` *antes* de que exista el registro en `notification_outbox`) y luego invoca `enqueueNotificationInTransaction(..., { type: "deposit_credit_issued", creditCode: code, ... })`; además `booking_cancelled` se encola con `creditIssued: true`.
3. **Reproducción en PostgreSQL 17.12 local (Probe 1 y Probe 2):** al suspender un establecimiento con una reserva `paid` y otra `covered_by_credit` confirmadas (o tras aplicar P2 a `free`) y cancelarlas luego dentro de plazo o por el profesional, ambos créditos quedaron en `status = 'active', review_required = true, code_encrypted IS NOT NULL` junto a filas `pending` en `public.notification_outbox` de tipo `deposit_credit_issued` con `encrypted_envelope IS NOT NULL` (`outbox_id = 2512, 2514`).

**Impacto.** Contradice la invariante implementada por `review_credits()`, `scrub_credit_notice()` y `portal_credits()` (que ocultan el código y cancelan los avisos `deposit_credit_issued` pendientes de cualquier saldo congelado en revisión). Aunque en la simulación 5B el transporte externo descarta avisos sintéticos (`notice_is_current`), al habilitar envíos reales en Fase 6 el trabajador enviaría un correo con un código de crédito «disponible» para un saldo inmovilizado que el cliente no puede canjear, además de retener innecesariamente `code_encrypted` en la fila congelada.

**Corrección.** En una migración `0019_*.sql` y en `src/modules/credits/delivery.ts` / `bookings/repo.ts` / `portal/repo.ts`: cuando `review_required = true` al emitir o restituir en `credit_after_cancel`, no generar ni persistir `code_encrypted` recuperable ni encolar `deposit_credit_issued` con código canjeable (ajustando `validate_credit_delivery` para exigir sobre+aviso solo cuando `status = 'active' AND NOT review_required`, y reflejando en el aviso de cancelación que el saldo quedó en revisión). En paralelo, evaluar si `review_credits()` también debe evitar dejar código utilizable expuesto en cola o si basta con `scrub_credit_notice` existente (ya funcional para suspensiones posteriores a la emisión).

**Criterio de aceptación.** Prueba de integración en PostgreSQL 17 que suspenda/cierre un establecimiento con reservas `paid` y `covered_by_credit` confirmadas, las cancele (cliente en plazo y profesional antes del inicio) y verifique: crédito en `status = 'active', review_required = true`, `code_encrypted IS NULL` (o sin sobre canjeable), `0` filas `pending` `deposit_credit_issued` en `notification_outbox` y visualización correcta como «Saldo en revisión» en `listCredits` con `reveal() === null`.

### 5B-M02 · MEDIUM · Reducción de plan P2 permite rebajar un local con reservas futuras confirmadas con seña (`paid`) o crédito (`covered_by_credit`), congelando obligaciones vigentes en `review_required = true`

**Evidencia.**
1. En `src/db/migrations/0018_deposit_credits.sql` (208–212), `private.credit_pending(shop)` únicamente verifica `EXISTS (SELECT FROM public.deposit_credits WHERE establishment_id = shop AND status = 'active' AND (review_required OR expires_at > clock_timestamp()))`.
2. **Reproducción en PostgreSQL 17.12 local (Probe 2):** sobre un local en plan `unlimited` con una reserva futura confirmada `payment_status = 'paid'` (`$300`) y `0` filas `active` en `deposit_credits`, `applyReduction` ejecutó la reducción `unlimited -> free` (`applied = 1`) y limpió `deposit_enabled = false` en los servicios. Al cancelarse luego la reserva en plazo, el crédito resultante nació inmediatamente bloqueado (`review_required = true`) sin poder canjearse en el local. El mismo resultado aplica a un crédito ya canjeado (`deposit_credits.status = 'redeemed'`) en una reserva futura confirmada (`payment_status = 'covered_by_credit'`) si se cancela tras la reducción.

**Impacto.** Tensión directa con `docs/PRODUCT.md` §3.2 (*«Antes de concretar la reducción deben estar resueltos los créditos pendientes… Se conservan todos los turnos existentes, incluidos los futuros de las agendas deshabilitadas, y las obligaciones ya asumidas»*) y con el consentimiento P3 aceptado por el cliente al reservar. Permite rebajar a un plan sin señas mientras persisten obligaciones activas de seña/restitución en turnos futuros, forzando esos casos a revisión manual.

**Corrección (sujeta a confirmación del Product Owner).** Opción recomendada: ampliar `private.credit_pending(shop)` en `0019_*.sql` para bloquear también la reducción cuando exista una reserva en `public.bookings` del mismo establecimiento con `status IN ('confirmed', 'pending_payment') AND payment_status IN ('paid', 'covered_by_credit')` (asegurando un índice parcial adecuado sobre `bookings(establishment_id)`). Alternativa comercial si el Product Owner prefiere no demorar reducciones por reservas futuras ya pagadas: ratificarlo explícitamente en `docs/PRODUCT.md` §3.2, `docs/DATABASE.md` y el texto del consentimiento, manteniendo obligatoria la corrección `5B-M01`.

**Criterio de aceptación.** Si se aprueba la opción recomendada: prueba de integración en PostgreSQL 17 que verifique `applyReduction === 0` mientras exista una reserva futura `confirmed` con `paid` o `covered_by_credit` en el local (y `applyReduction === 1` tanto para un local ajeno como para el mismo local una vez atendidas/resueltas esas reservas). Si el Product Owner ratifica la alternativa: documentación actualizada en `PRODUCT.md`/`DATABASE.md` y verificación conjunta con `5B-M01`.

## Observaciones opcionales (`LOW`, no bloqueantes)

- **5B-L01 · LOW · Pegado con espacios y atributo `translate="no"` en UI de créditos.** En `src/components/bookings/confirm.tsx` (208), `<input name="code" maxLength={12}>` trunca los dos últimos caracteres si el usuario pega un código copiado con espacios extremos (ej. `" TB-ABCD-EFGH "`), pese a que el servidor hace `.trim()`. Conviene ampliar `maxLength={16}` y añadir `translate="no"` al elemento `<strong>{code}</strong>` en `src/components/portal/forms.tsx` (104).
- **5B-L02 · LOW · Validación Zod previa a `enabled()` en `POST /api/portal` e índice completo de FK.** En `src/app/api/portal/route.ts` (59–60 vs 102–103), una solicitud malformada `{"action":"reveal","credit":"bad"}` con sandbox desactivado devuelve `422` en lugar de `404` (ambas con `no-store` y sin fuga de datos). Además, `deposit_credits_establishment_id_fkey` carece de índice no parcial sobre `establishment_id` (sin impacto en runtime porque no se eliminan establecimientos).
- **5B-L03 · LOW · Cobertura Playwright E2E de interfaz 5B.** La suite E2E valida el comportamiento fail-closed en standalone (`LOCAL_CREDIT_SANDBOX` inactivo); los controles nuevos (`ShowCredit`, selector de pago/crédito, checkbox `acceptLoss`) no cuentan aún con un spec E2E interactivo en navegador (aceptable mientras 5B permanezca desactivado en standalone).

## Validación independiente ejecutada (Gemini)

- **Estática, dependencias y unitarias:** `package.json` y `package-lock.json` sin cambios (`0` dependencias nuevas); `npm run typecheck`, `npm run lint`, `git diff --check` y `npm run test:unit` **203/203** (28 archivos, incluidas `migrator.test.ts` y `credits.test.ts`): **OK**.
- **Migración `0018` y PostgreSQL 17.12:** `npm run db:migrate` ×2 (**19** migraciones `0000`–`0018`, idempotente); auditoría de catálogo de `public.deposit_credits`, `private.credit_sandbox` (`owner = turnosbahia_migrator`, `ENABLE` + `FORCE RLS`, `0` permisos a roles runtime) y 19 funciones (`SECURITY DEFINER`, `search_path=""`, ACLs exactas); `0` filas terminales con `code_encrypted` y `0` códigos `TB-*` en `audit_logs` o `notification_outbox`.
- **Integración (5 suites + standalone `F5_HTTP=1`):** `portal.test.ts` (**6/6** sin HTTP; **7/7** con `F5_HTTP=1` contra standalone `127.0.0.1:3155`), `bookings.test.ts` (**9/9**), `management.test.ts` (**10/10**), `notification-outbox.test.ts` (**7/7**) y `multitenant-rls-and-isolation.test.ts` (**8/8**) — **40/40** + **7/7** `F5_HTTP=1`: **OK**.
- **Sondas adversarias PostgreSQL 17 + standalone:** verificados `HTTP 404` + `no-store` en standalone producción para `action: "reveal"`, rechazo de rotación de clave sin versión previa (`"Versión de clave no disponible"`), preservación de saldos `review_required = true` pasados 30 días, descarte de 5/5 avisos sintéticos por `validateNotice` (`0` envíos al transporte) y reproducción exacta de `5B-M01` y `5B-M02`.
- **Build standalone y Playwright E2E:** `rm -rf .next` + `npm run build` standalone + copia de `.next/static`: **OK**; `npm run test:e2e -- --retries=0`: **24/24 OK** (desktop y mobile Chromium, `38.1 s`).
- **Limitaciones:** la revisión jurídica (`H-11`, Ley 24.240 / Ley 25.326) y la integración de pagos reales (Fase 6) siguen diferidas según `ADR-023` y fuera del alcance de esta auditoría local.

---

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
