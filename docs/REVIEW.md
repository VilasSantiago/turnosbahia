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
