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
