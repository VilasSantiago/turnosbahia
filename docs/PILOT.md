# Preparación del piloto de Turnos Bahía

**26/12/2026 · Piloto privado autorizado. Lanzamiento público pendiente.** Este documento separa la evidencia técnica de las autorizaciones de uso real. Ver [entrega y resultados](STATUS.md#fase-7--preparación-local-del-piloto) y [decisiones](DECISIONS.md).

## Piloto en producción

El alcance autorizado es de pruebas privadas en https://turnosbahia-rho.vercel.app con datos de negocio y de clientes ficticios. Usar cuentas propias de prueba. Mantener apagados cobros, crédito simulado, envíos de avisos y tareas de despacho. El correo de confirmación de Supabase Auth es independiente del transporte de la aplicación.

- El proxy exige autenticación HTTP Basic con usuario `piloto` y `PILOT_PASSWORD` aleatoria de 32 bytes en hexadecimal. Sin clave válida en Vercel responde 503. Solo se exceptúan la salud y dos rutas internas con su propio control Bearer. El acceso al piloto no otorga permisos sobre cuentas ni establecimientos. Rotar la clave y redesplegar para cambiar el grupo. No quitar la protección sin revisión específica.
- Usar un rol web sin propiedad de tablas mediante el pooler transaccional con verificación TLS. Cargar en `DATABASE_CA_BASE64` el certificado raíz PEM de Database Settings → SSL configuration, codificado en base64 sin saltos. Renovar antes de su vencimiento. Para la CLI aislada usar `NODE_EXTRA_CA_CERTS` con la ruta al PEM y conexión de sesión con `sslmode=verify-full`. Nunca importar a Vercel las variables del migrador, la clave de servicio ni las conexiones administrativas generadas por la integración. Mantener una copia segura de los secretos fuera del repositorio. Revisar las variables tras resincronizar la integración.
- Comprobar que `/api/health` devuelva 200 con base disponible, que la portada sin contraseña pida acceso (401) y que con contraseña se pueda consultar el directorio. Probar la confirmación desde el mismo navegador que inició el registro en el dominio canónico.
- Registrar una cuenta separada para administración, confirmar el correo, completar el primer ingreso y verificar su UUID sin membresías. **Completado y verificado el 26–27/12/2026** (`cli.admin.promoted`, `mfa.enroll_initial.verified` y `mfa.enroll_backup.verified` registrados en `turnosbahia-prod`, `1` único `platform_admin` con doble autenticador TOTP). Usar una cuenta distinta para solicitar establecimientos de prueba.
- Con transporte desactivado y credencial del piloto verificada en el servidor, el alta queda pendiente sin aviso. Revisar manualmente `/admin/establecimientos`. Al pasar a `EMAIL_TRANSPORT_MODE=resend` la excepción manual se desactiva automáticamente (`manualPilotReview("resend") === false`) y se exige un `ADMIN_NOTIFICATION_EMAIL` real. **Verificado el 26/12/2026:** `public.notification_outbox` tiene `0` filas en `turnosbahia-prod` (sin mensajes sintéticos ni atrasados). El portal por OTP requiere entrega de correo real.
- **Resend y dominio (Etapa 1):** el dominio gratuito `turnosbahia-rho.vercel.app` no permite administrar registros DNS propios para verificación en Resend. El remitente de pruebas `onboarding@resend.dev` solo envía al correo titular de la cuenta de Resend (HTTP `403` para cualquier otro destinatario). El dominio ya fue reclamado por Santiago. Cuando NIC Argentina finalice la autorización y permita la delegación DNS:
  1. **Delegar DNS desde `nic.ar` a Cloudflare Free (\$0)** *(NIC Argentina solo permite delegar nameservers `ns1`/`ns2`, no ofrece editor de registros `A`/`CNAME`/`TXT`)*: crear cuenta gratuita en Cloudflare, agregar el dominio en plan **Free**, copiar los dos nameservers asignados y cargarlos en `nic.ar → Mis Dominios → Delegar`.
  2. **Conectar el dominio en Vercel:** agregar `<dominio>.com.ar` y `www.<dominio>.com.ar` en Vercel → *Settings → Domains* y cargar en Cloudflare los registros `A` / `CNAME` que indique Vercel en modo **DNS only (nube gris)** para que Vercel emita TLS y HSTS directamente sin conflictos de proxy. Actualizar `APP_URL`, `Site URL` y `Redirect URLs` en Supabase Auth al nuevo dominio canónico.
  3. **Verificar el dominio en Resend:** cargar en Cloudflare los registros **DKIM**, **SPF** y **DMARC** (`_dmarc.<dominio>` con `v=DMARC1; p=none;` inicial → `p=quarantine`/`p=reject` tras validar entregas) y generar una API Key con permiso mínimo (`Sending access` acotado al dominio verificado).
- **SMTP personalizado de Supabase Auth (Etapa 2):** el SMTP incorporado de Supabase está limitado a `2` correos/hora y restringido a miembros de la organización. Configurar Custom SMTP con los parámetros oficiales de Resend: Host `smtp.resend.com`, Port `465` (SSL/TLS), Username `resend`, Password `<RESEND_API_KEY>`, Sender email `<no-reply@tu-dominio>` y Sender name `Turnos Bahía`. Conservar las URLs de callback PKCE exactas (`<APP_URL>/api/auth/callback`, `?flow=signup&next=/cuenta`, `?flow=recovery&next=/recuperar/nueva-clave`), replicar `supabase/config.toml` en Cloud (`minimum_password_length = 10`, `letters_digits`, `enable_confirmations = true`, `max_enrolled_factors = 2`, TOTP habilitado) y cargar las plantillas HTML en español listas en [confirm-signup.html](../supabase/templates/confirm-signup.html), [reset-password.html](../supabase/templates/reset-password.html) y [change-email.html](../supabase/templates/change-email.html).
- **Programador automático compatible con Vercel Hobby (Etapa 4 — autorizado el 26/12/2026, \$0):**
  - *Vercel Hobby Cron:* descartado (límite de `1` ejecución diaria con margen de hasta 1 h; las expresiones por minuto fallan el despliegue).
  - *GitHub Actions `schedule`:* descartado para OTP (mínimo 5 min con demoras habituales de 5–30 min bajo carga).
  - **Supabase Cron aprobado, instalación pendiente de Santiago.** Mantener en pausa hasta validar [02-cron-jobs.sql](../supabase/bootstrap/02-cron-jobs.sql) en una base aislada y obtener revisión favorable. Solo el rol postgres del SQL Editor instala las tareas. Ver el procedimiento más abajo.
  - *Programador externo (`cron-job.org`, gratis):* útil como respaldo o monitor externo de `/api/health` con alertas por correo si falla `200`.

## Rendimiento del piloto

El archivo local `vercel.json` propone `cle1` para las funciones del próximo despliegue. Corresponde a `us-east-2`, región comprobada de `turnosbahia-prod` el 27/12/2026. Se usa una única región, compatible con Hobby. Referencias de Vercel sobre [regiones](https://vercel.com/docs/regions) y [configuración](https://vercel.com/docs/functions/configuring-functions/region). Revisar esta elección si se mueve la base. La región efectiva del despliegue actual no se comprobó.

Tras la auditoría y con autorización separada para publicar y migrar, comprobar el estado real de las migraciones antes de aplicar pendientes. La optimización de lectura de 0025 solo entra en vigor en las bases que la tengan aplicada. Mantener el piloto privado y los cobros desactivados. Verificar en Vercel la región efectiva y comparar los mismos recorridos autenticados antes y después, separando primera visita de navegación repetida. Medir desde el clic hasta la primera señal de carga y hasta el contenido utilizable en móvil y escritorio. No registrar cookies, identificadores de clientes ni parámetros privados. Las [mediciones locales](STATUS.md#mediciones-de-navegación) son una referencia del trabajo del servidor.

## Instalación pendiente de Cron

**Mantener en pausa.** En Supabase local el 27/12/2026, `supabase_etl_admin` y `supabase_read_only_user` heredaban lectura global mediante `pg_read_all_data`. El control de seguridad rechazó la cola simulada incluso sin concesiones directas. Esto no determina los permisos de Cloud. No excluir roles del control ni cambiar membresías administradas para forzar la instalación. Antes de introducir un secreto, comprobar los permisos de la cola real en un entorno aislado con las extensiones. Si persiste el acceso, conservar la pausa y revisar el mecanismo de autenticación.

1. Verificar en aislamiento que pg_cron, pg_net y Vault estén disponibles. El único origen admitido por el SQL es `https://turnosbahia-rho.vercel.app` sin barra final. Guardarlo como `turnosbahia_app_url` y guardar el mismo Bearer del worker como `turnosbahia_cron_secret` mediante Vault. Al cambiar de dominio revisar el origen fijado en código y la configuración de Auth antes de rotar Vault. No pegar secretos en consultas o tickets.
2. La función valida el destino, la clave y los permisos en cada invocación. El Bearer descifrado reside temporalmente en memoria y en `net.http_request_queue.headers`. No consultar encabezados ni volcar la cola. Si se detecta lectura de encabezados o escritura de destinos por otros roles, se aborta. Revisar concesiones directas, por columna y por herencia con el responsable. Si la extensión se instalaba dentro de una transacción fallida, comprobarla de forma aislada antes de modificar privilegios. No revocar globalmente permisos de integraciones ajenas.
3. Tras aprobación, ejecutar el script con postgres y verificar dos trabajos por nombre. La reducción diaria queda activa a las 03:00 UTC. Notificaciones se crea pausado, cada minuto. Una reinstalación conserva el estado de ambos. Comprobar `cron.job_run_details` y códigos en `net._http_response`. Un identificador encolado no demuestra un HTTP 200.
4. Tras configurar Resend, validar remitente y revisar la outbox antes de activar `turnosbahia_notifications_dispatch` desde el panel de Cron. Verificar entrega con destinatario autorizado. Si falla, pausar el trabajo. Ante sospecha de exposición, pausar ambos y rotar el secreto en los dos extremos.

## Laboratorio local de suscripciones

Solo usar datos sintéticos. Aplicar hasta `0026` antes de probar la recuperación de altas y las cuotas tardías. Las migraciones no habilitan cobros. Este laboratorio no se configura en Vercel ni en la base Cloud.

1. En una base de desarrollo aislada con las migraciones aplicadas, el migrador local habilita la prueba con `INSERT INTO private.billing_sandbox(enabled) VALUES(true) ON CONFLICT DO NOTHING;`. Usar una base de integración separada para las suites automatizadas.
2. Usar APP_URL HTTP en localhost o 127.0.0.1, PostgreSQL y Supabase locales, correo desactivado, sin credenciales de proveedor ni clave de piloto. En la terminal de desarrollo exportar `LOCAL_BILLING_SANDBOX=1` y generar un secreto efímero independiente con `export BILLING_TEST_SECRET="$(openssl rand -hex 32)"`. Iniciar `npm run dev &` y en esa misma terminal `node --env-file=.env.local scripts/billing-simulator.mjs`.
3. En Administración → Establecimientos publicar los importes en pesos enteros. Con otra cuenta titular confirmada y un local Free aprobado, ir a Mis establecimientos. Aceptar el monto y la renovación. Al volver del checkout sin pagar debe seguir Free.
4. En la terminal del emulador usar el comando `pagar` indicado y recargar el panel. Usar `repetir` con el identificador indicado y comprobar que el cierre permanezca igual. Cambiar la tarifa publicada y verificar que se respete la aceptada. Cancelar la renovación desde el panel antes de cerrar el emulador. El vencimiento y la segunda cuota se ensayan con fixtures de integración.
5. Si se interrumpe el alta, recuperar el emulador con el mismo secreto de la sesión y usar **Retomar alta** en Mis establecimientos. El servidor vuelve a comprobar titular, local aprobado y plan Free. Recupera la referencia y el importe originales aunque cambie la tarifa. Una respuesta de checkout por sí sola nunca activa el plan.
6. Para ensayar un aviso tardío, interrumpir el receptor local al simular el pago, reiniciar la web, cancelar la renovación y usar `repetir` con el identificador de esa factura. Comprobar que quede un solo período abonado con renovación cancelada. Si las fechas son ambiguas o hay otro contrato, buscar `billing.review` en el registro de auditoría. Conciliar la referencia, la factura y el pago de prueba antes de intervenir.
7. El emulador mantiene los datos en memoria. El reinicio con la misma clave permite reproducir la identidad del checkout durante el alta, pero pierde las facturas y los pagos simulados. No reiniciar el emulador entre el pago y el reenvío. Al terminar, deshabilitar el laboratorio, retirar las variables y la fila de habilitación en la base aislada. No reutilizar el secreto.

## Backups, RPO/RTO, monitoreo y rollback (Etapa 8)

| Dimensión | Piloto privado (Free/Hobby) | Operación comercial (Pro) |
| --- | --- | --- |
| **Backups de BD** | Respaldo lógico semanal manual (`pg_dump --format=custom`) cifrado fuera del repo | Backups diarios automáticos de Supabase Pro (retención 7 días) + respaldo lógico semanal cifrado externo |
| **Objetivo RPO / RTO** | RPO 24 h–7 d / RTO ≤ 4 h (solo datos ficticios) | RPO ≤ 24 h (evaluar PITR si crece el volumen) / RTO ≤ 2 h |
| **Claves de cifrado** | Copia fuera del repositorio (`ENCRYPTION_KEY`, peppers, `DATABASE_CA_BASE64`) en gestor de secretos | Custodia separada de los backups; rotación versionada (`ENCRYPTION_KEY_VERSION`) antes de retirar claves antiguas |
| **Monitoreo** | Sondeo manual o externo cada 5 min a `GET /api/health`, logs de Vercel y `GET /api/admin/notifications/dead-letter` | Monitor uptime externo con alerta inmediata ante `503`/timeout, alertas por `cron.job_run_details`, antigüedad de cola `>= 300 s` y cuotas Resend (`80/95` diario en Free o umbrales Pro) |
| **Rollback** | Rollback instantáneo de despliegue en Vercel; migraciones siempre incrementales (`0023+`, nunca destructivas) | Mismo esquema: rollback de aplicación en Vercel + mitigación aditiva en BD; nunca restaurar producción sin ventana controlada ni prueba previa en destino aislado |

*Nota:* Ninguna estrategia de backups se considera validada hasta completar una restauración íntegra (esquema, roles, RLS, Auth y claves) en una base aislada distinta de producción.

## Plan de validación funcional privada (Etapa 5)

Ejecutar exclusivamente con cuentas y datos ficticios controlados por Santiago (nunca suites destructivas ni seeds contra producción):

1. **Administrador:** login → comprobar los dos factores TOTP ya enrolados en sesiones separadas → verificar acceso `AAL2` a `/admin`, categorías, moderación, asignación de planes, suspensión/reactivación y `audit_logs`.
2. **Empresario (cuenta distinta de admin):** registro + confirmación real → login + recuperación de contraseña → alta de local → aprobación por admin → servicios, adicionales, horarios cortados, bloqueos/excepciones → agenda, carga manual, cancelación/reprogramación, ficha de cliente, enlace público y QR.
3. **Cliente:** búsqueda en directorio, filtros, geolocalización con consentimiento, perfil público, calendario mensual (con y sin disponibilidad), reserva sin cuenta, descarga `.ics`, acceso en `/mi-turno` por DNI+correo+OTP real, historial, reprogramación y cancelación.
4. **Concurrencia, cupos e aislamiento:** mantener las pruebas de estrés/concurrencia exclusivamente en el entorno de integración aislado (local/CI), nunca sobre `turnosbahia-prod`.

## Qué se puede demostrar

| Flujo | Alcance comprobable | Antes de ofrecerlo al público |
| --- | --- | --- |
| Directorio y reservas | Búsqueda, establecimiento aprobado, horarios, reserva web sin cuenta, carga manual, cupo y agenda | Verificar datos y disponibilidad de los locales participantes |
| Contacto | Enlace a WhatsApp si el establecimiento lo configuró | No anunciar mensajería automática por WhatsApp |
| Portal y avisos | Vinculación por código de reserva, DNI, correo y OTP. Correo de Auth en Mailpit y transporte de avisos desactivado por defecto | Probar SMTP de Auth y el transporte de avisos por separado, incluida entrega de OTP. Verificar el programador y el tratamiento de rebotes |
| Señas y créditos | Simulaciones locales optativas. El servidor standalone de producción rechaza el circuito de pagos. Sin alta inicial pública con seña | Pendientes revisión jurídica, aprobación separada y validación externa de integración, recepción HTTPS, renovación, revocación, conciliación y soporte de incidencias |
| Planes | Aplicación de límites y asignación administrativa | No prometer débito de suscripciones, widget embebible ni gestión completa de varias agendas desde el panel |

## Pruebas reproducibles

Usar una base **exclusiva de integración**, con roles de bootstrap, migraciones hasta `0022`, GoTrue y Mailpit locales. Las pruebas crean datos persistentes. Mantener el entorno web separado de las variables de migración y administración. Ver [README](../README.md) y [CI](../.github/workflows/ci.yml).

1. Ejecutar `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run test:integration:app`, `npm run test:provider:guarantees` y `npm run test:recovery`. La caracterización de GoTrue se registra aparte por `R-01`.
2. Compilar con `npm run build` y copiar `.next/static` dentro de `.next/standalone/.next/`. Ejecutar `npm run test:e2e -- --workers=1 --retries=0` con las variables del proceso de pruebas. El lanzador aísla el entorno web. Exigir verde en escritorio y móvil, sin omitir las pruebas con navegador.
3. Para `5B-L03` usar en otra corrida `LOCAL_CREDIT_SANDBOX=1 APP_URL=http://127.0.0.1:3156 npm run dev -- --hostname 127.0.0.1 --port 3156`. Desde la terminal de pruebas ejecutar `F5B_UI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3156 npm run test:e2e -- admin-mfa.spec.ts -g "flujo completo" --workers=1 --retries=0`. Verificar un solo clic tras hidratar, respuesta del portal, ocultación, canje y pérdida confirmada. Mantener desactivados Resend y Mercado Pago.
4. Probar teclado, zoom, lector de pantalla, mensajes de error y recuperación de foco en los recorridos públicos y autenticados. Verificar ambos temas y movimiento reducido. El control de contraste de la paleta cubre colores sólidos, no acredita accesibilidad integral.
5. Ejecutar `F4_BENCHMARK=1 TRUSTED_PROXY_MODE=reverse_proxy TRUSTED_PROXY_HOPS=1 npm run test:integration:app -- bookings.test.ts -t "mide disponibilidad"`. Esas variables de proxy corresponden únicamente al proceso sintético. El umbral local de p95 es 150 ms. Repetir con la topología elegida antes de extrapolar.

## Operación y alertas

Con Node 24 ejecutar `node --import tsx --env-file=.env.migration.local tests/ops/pilot-metrics.mjs`. La consulta usa el migrador local en transacción de solo lectura. Devuelve agregados globales, sin identificadores. Códigos de salida `0` sin alertas, `1` medición fallida y `2` requiere atención. Los avisos del ensayo son intencionales. El comando no envía mensajes ni instala un monitor. Para producción definir un lector con privilegios mínimos y un destino de alertas autorizado.

| Señal | Interpretación y respuesta |
| --- | --- |
| Salud y disponibilidad | Ante `/api/health` con 503, falta de medición o caída del programador, avisar al operador, comprobar DB y pausar nuevas altas. Verificar el último ciclo exitoso incluso si la cola está vacía |
| `createdLast24h` | Conteos de reservas creadas en 24 h por origen y algunos estados actuales. Una cancelación de una reserva antigua queda fuera. No interpretar como tasa de ausentismo ni sumar origen y estado |
| `queue` y `alerts` | Reutiliza los umbrales de la aplicación. A partir de 300 s revisar retrasos. Alertas internas de cuota a 80/95 por 24 h y 2400/2850 por mes. Contrastar con el contrato vigente. Inspeccionar restricciones de envío, trabajos abandonados y revisión manual antes de reintentar |
| `backlog` | Revisar esperas vencidas, eventos exigibles, intentos, créditos e incidencias. Un evento exigible puede ser transitorio. Si persiste al siguiente ciclo verificar conciliación y mantener bloqueados los casos dudosos. No sumar indicadores que pueden describir el mismo pago |

Antes del piloto designar responsable y suplente, canal y frecuencia de guardia. Simular caída de DB, falta de ejecución, cuota agotada y reintento. Confirmar recepción y recuperación sin duplicados. Si hay pérdida de aislamiento, inconsistencias de cobro o fallos de integridad, frenar el flujo afectado, conservar evidencia saneada y revisar con el responsable antes de reabrir.

## Privacidad y recuperación

El aplazamiento de ADR-023 alcanza al desarrollo local. Pendientes el dictamen, la política de privacidad y los plazos de conservación. No se fijan plazos nuevos ni se ejecutan purgas reales.

| Datos | Uso | Decisión pendiente antes de datos reales |
| --- | --- | --- |
| Cuentas, factores, sesiones y desafíos | Identidad y acceso | Responsable, revocación, soporte por pérdida de acceso y caducidad de copias |
| Identificadores derivados de DNI, contactos, agenda y notas | Vinculación, reserva, historial y atención por establecimiento | Aviso previo, acceso y rectificación, bajas por titular y por local, minimización de notas |
| Avisos, auditoría y límites de uso | Entrega y protección del servicio | Retención por finalidad, acceso restringido y eliminación también en proveedores y registros |
| Señas, créditos, tokens e incidencias | Cobro, restitución y conciliación | Consentimiento versionado, excepciones, suspensión, disputas, vencimientos y obligaciones de conservación |

**Ensayo parcial.** Tras la carga sintética, con `pg_dump` y `pg_restore` disponibles en PATH, ejecutar `node --env-file=.env.migration.local tests/ops/restore-local.mjs`. Se usa una instantánea consistente de fichas, reservas y adicionales, archivo en memoria y tablas temporales. Compara filas en ambos sentidos, verifica vínculos y reaplica una baja sintética dentro de la copia. Exigir `match=true` y bajas mayores a cero. No usar archivos externos ni conexiones remotas.

**Ensayo completo pendiente.** Aprobar frecuencia de copias, pérdida máxima de datos y tiempo de recuperación. Restaurar en un destino aislado sin salidas de red ni tareas de envío. Incluir esquema, permisos, RLS, Auth, archivos y claves versionadas por vías separadas. Reaplicar bajas posteriores a la instantánea, revocar sesiones obsoletas y conciliar pagos y avisos antes de reactivar tareas. Probar dos locales, un acceso denegado entre ellos y una reserva concurrente. Registrar tiempos, diferencias y decisión de reapertura. Descartar el destino según la política aprobada.

## Decisión de lanzamiento público (Etapa 10)

El piloto privado en `https://turnosbahia-rho.vercel.app` **no equivale a lanzamiento público ni comercial** (`NOT_READY_FOR_PUBLIC_LAUNCH`). Quitar solo `PILOT_PASSWORD` en Vercel producción devuelve 503, mantiene robots bloqueado y deja vacío el sitemap. La apertura necesita un cambio explícito revisado del proxy y de la política de indexación. Antes de retirar HTTP Basic Auth y aceptar usuarios o datos reales de terceros se exige:

1. Dictamen técnico independiente favorable de Gemini sobre las correcciones y el laboratorio de suscripciones y validación funcional completa de Etapa 5 con correos reales.
2. Dictamen jurídico (`H-11`), textos definitivos de `/privacidad` y `/terminos`, plazos de retención, consentimiento y procedimiento formal de rectificación/supresión (Ley 25.326).
3. Revisión contractual de proveedores, estrategia de soporte, dominio definitivo y migración desde Vercel Hobby + Supabase Free a infraestructura comercial compatible con uso comercial, backups automáticos, restauración completa validada en entorno aislado y monitoreo/alertas activas.
4. Resolución o aceptación formal explícita del riesgo `R-01` (GoTrue) y auditoría de accesibilidad con tecnologías de asistencia.
5. **Mercado Pago y créditos (MVP 1B — etapa futura independiente):** permanecerán desactivados hasta completar validación externa con credenciales oficiales, OAuth, webhooks HTTPS, conciliación, cuentas de prueba, revisión jurídica de créditos 30 días y validación de facturación, renovaciones, bajas, conciliación y devoluciones de suscripciones.

## Métricas de administración

Acceso en Administración → Ver métricas, ruta `/admin/metricas`. Se requiere administrador con AAL2. Los plazos de 1, 7, 30 y 90 días terminan en la fecha elegida inclusive, con hora argentina. Se comparan con los días inmediatamente anteriores. Si el período incluye hoy, puede estar incompleto. El panel consulta al abrir la página, cambiar filtros o pulsar Consultar.

### Preparación y validación local

1. Usar el entorno aislado y aplicar las migraciones pendientes con `npm run db:migrate` dos veces. Se espera que Drizzle reconozca 27 migraciones al incluir 0026. Si falta 0024, el panel ofrece el resumen existente con aviso de cobertura parcial.
2. Tras validar la migración, configurar `SITE_METRICS_ENABLED=1` en el entorno local de la web y reiniciarla. Con la variable ausente o distinta de 1 se puede consultar el histórico y el endpoint de captura responde 404. No se requieren cuentas de terceros. En producción privada se conserva el bloqueo y queda pendiente una autorización separada.
3. Crear un enlace para Instagram desde el panel y abrirlo desde fuera del sitio en una pestaña nueva. Verificar una sola entrada. Repetir con QR, con un acceso directo y con DNT o GPC. Las recargas, el historial y la navegación interna no deben sumar entradas. Un ingreso desde un buscador indica un origen probable, sin revelar la búsqueda. No atribuir una reserva a una visita individual.
4. Con un local aprobado, crear una reserva de prueba con adicionales. Confirmar el incremento único del volumen y del importe al repetir el mismo pedido. Al marcarla atendida cambia el desglose sin duplicarse el total. Al cancelar una reserva se retira su valor de la cohorte en que se creó.
5. Cargar gastos reales o de prueba según el ambiente, dentro de las fechas seleccionadas. Las facturas en dólares aceptan cotización opcional en pesos por dólar. Si falta una cotización, solo se muestran los totales por divisa. Para corregir un error, abrir el gasto, anularlo y registrar el correcto. Los totales abarcan todas las páginas de gastos.
6. Verificar con otro usuario y con un administrador sin segundo factor que las métricas y las mutaciones estén protegidas. Revisar `test:integration:app` y el flujo de administrador en Playwright. No activar producción hasta revisar los resultados con el auditor.

### Interpretación

- En la serie diaria, «Sin datos» identifica días anteriores al primer registro y días sin registros si la captura está apagada. Con captura activa se muestra cero a partir del primer registro cuando no hay entradas. No se reconstruyen pausas intermedias al volver a activar la medición.
- Se miden entradas visibles al directorio, perfiles públicos y registro. Incluyen visitas repetidas e internas del piloto si el usuario abre un enlace desde fuera de la aplicación. No se cuentan personas únicas. Las restricciones del navegador, los bloqueadores, el rate limit y las etiquetas copiadas entre plataformas afectan la precisión. No es posible reconstruir el tráfico anterior. Una etiqueta explícita de campaña tiene prioridad, mientras que un enlace genérico compartido conserva el canal conocido. Si la URL del QR con etiqueta supera la capacidad del generador, conserva el enlace original.
- Los planes y las aprobaciones son una foto actual. El porcentaje usa como denominador los aprobados con suscripción activa. Las altas cuentan solicitudes de registro de negocio. La actividad de agenda cuenta acciones por fecha de registro, incluidas cancelaciones y reprogramaciones de turnos anteriores. El valor reservado agrupa por fecha de creación y estado actual, con precios y adicionales de la reserva original. Los precios «desde» son mínimos. Se excluyen ausencias, cancelaciones, expiraciones y pagos pendientes del importe reservado.
- Las señas pertenecen a cada negocio. El piloto muestra el importe de las cuotas simuladas por separado y mantiene desactivada la recaudación real. Antes del cobro público se requiere integrar el libro de cobros conciliados, comisiones, devoluciones y contracargos. Los gastos se cargan manualmente a partir de facturas. La ausencia de cargas no demuestra costo cero.
