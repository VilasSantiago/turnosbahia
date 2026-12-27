# Requisitos Funcionales y No Funcionales — Turnos Bahía

Este documento formaliza los requisitos verificables y criterios de aceptación derivados de [docs/PRODUCT.md](PRODUCT.md).

---

## 1. Requisitos Funcionales (RF)

### 1.1 Identidad, autenticación y acceso por DNI
- **RF-01 (Cuentas y autenticación):** Profesionales, Staff, Admin y Clientes opcionales pueden registrarse, iniciar sesión, cerrar sesión y recuperar contraseña mediante autenticación server-side.
- **RF-02 (Acceso Admin con MFA):** El rol `platform_admin` requiere autenticación multifactor (TOTP) antes de operar el panel de administración.
- **RF-03 (Portal protegido):** Solicitar DNI y correo, verificar OTP y mostrar únicamente reservas vinculadas a esa identidad y sus créditos en MVP 1B. No revelar existencia del DNI, correo ni asociación. Una nueva reserva no concede acceso retroactivo.

### 1.2 Directorio, perfiles y catálogo
- **RF-04 (Directorio público y filtros):** Cualquier visitante puede buscar establecimientos aprobados por texto, categoría, servicio y barrio/zona (inicialmente Bahía Blanca), con ordenamiento que refleje la prioridad del plan.
- **RF-05 (Perfil comercial público):** Cada establecimiento aprobado dispone de una URL amigable (`/<slug>`) con información comercial, ubicación, horarios, servicios, precios, política de seña/cancelación y enlace opcional `wa.me`.
- **RF-06 (Gestión de servicios y adicionales):** El dueño del establecimiento puede crear, editar y desactivar servicios con duración (en minutos), margen/buffer opcional, precio en ARS (modo fijo o `"desde"`), configuración de seña (fija o porcentual, si el plan lo habilita) y servicios adicionales (*add-ons*) que suman precio y duración.
- **RF-07 (Overrides por profesional):** El modelo permite asignar servicios a profesionales específicos y sobreescribir duración o precio por profesional dentro del mismo establecimiento.

### 1.3 Agenda y disponibilidad
- **RF-08 (Horarios laborales cortados):** Cada profesional puede definir múltiples franjas horarias por día de la semana (ej. `09:00–13:00` y `16:00–20:00`) sin superposiciones.
- **RF-09 (Excepciones y bloqueos):** Cada profesional puede marcar fechas puntuales como cerradas (feriados), definir horarios especiales (incluso cortados) para una fecha y crear bloqueos ad-hoc por rango horario (`starts_at`–`ends_at`).
- **RF-10 (Cálculo de disponibilidad en tiempo real):** El sistema calcula slots disponibles combinando franjas laborales, excepciones, bloqueos, duración total (servicio + adicionales + buffer), reservas confirmadas, holds de pago vigentes, antelación mínima online y ventana máxima de reserva, siempre en la zona horaria IANA del establecimiento.

### 1.4 Reservas, cupos y operación diaria
- **RF-11 (Reserva online sin colisiones):** Un cliente puede reservar un slot disponible indicando nombre, email, teléfono y DNI. El sistema impide atómicamente cualquier superposición para el mismo profesional.
- **RF-12 (Snapshots inmutables):** Cada reserva congela nombre del servicio, adicionales, duración, precio, monto de seña y ventana de cancelación vigentes al crearla.
- **RF-13 (Aplicación de cupos por plan):** Antes de confirmar/retener una reserva, el servidor verifica que el establecimiento no haya superado el cupo mensual de su plan (`Free`/`Pro`); si lo alcanzó, impide nuevas reservas online y manuales e informa claramente el motivo al profesional.
- **RF-14 (Carga manual de turnos):** El profesional puede agendar turnos manuales (clientes presenciales o por WhatsApp) sin la antelación mínima online. Debe respetar permisos, horarios, bloqueos, cupo, ventana máxima y prevención de superposiciones. Se rechazan horarios pasados.
- **RF-15 (Gestión de estados y clientes):** El profesional puede visualizar su calendario diario/semanal, cancelar antes del inicio, marcar `completed` o `no_show` a partir del fin, consultar el historial de clientes de su establecimiento y agregar notas privadas o bloquear clientes problemáticos.

### 1.5 Cancelaciones, reprogramaciones y códigos de crédito de seña
- **RF-16 (Reprogramación):** Un cliente verificado puede reprogramar una reserva dentro de la ventana horaria definida por el establecimiento (hasta el máximo permitido por reserva), manteniendo la seña ya abonada.
- **RF-17 (Cancelación con emisión de código de crédito):** Si un cliente cancela dentro de la ventana permitida un turno con seña pagada (o si cancela el profesional antes del inicio), el sistema NO realiza reembolso monetario y genera un único código de crédito válido por **30 días corridos** para cubrir el **100% de la próxima seña** en ese mismo establecimiento.
- **RF-18 (Acuerdo explícito de señas y créditos):** La UI exige aceptación explícita de la política de no reembolso, vigencia de 30 días y cobertura total de nueva seña tanto al establecimiento (al activar señas) como al cliente (al reservar con seña).
- **RF-19 (Canje atómico de código de crédito):** Al reservar nuevamente en el mismo establecimiento, el cliente verificado por DNI puede aplicar un código de crédito vigente; al confirmarse la reserva, el código queda marcado como `redeemed` en una operación atómica e irrepetible.

### 1.6 Pagos (Mercado Pago — MVP 1B)
- **RF-20 (Vinculación OAuth del establecimiento):** Un establecimiento aprobado con plan Pro o Ilimitado activo puede vincular y desvincular su propia cuenta de Mercado Pago mediante OAuth 2.0 para cobrar señas directamente.
- **RF-21 (Checkout de seña con hold temporal):** Al reservar un servicio con seña no cubierto por crédito, se crea un hold temporal de 15 minutos (`pending_payment`) y una preferencia de Checkout Pro excluyendo medios offline (`ticket`). Si el pago no se acredita antes de expirar, el slot se libera automáticamente.
- **RF-22 (Confirmación idempotente):** Validar la firma de cada webhook y consultar el pago en la API oficial. Si falta el aviso, permitir conciliación interna autenticada y auditada mediante esa misma verificación de pago. Aplicar una sola acreditación por reserva. Si el pago llega tarde y el horario fue ocupado, emitir un único crédito y alertar a ambas partes.

### 1.7 Notificaciones y administración
- **RF-23 (Notificaciones por email vía Resend):** El sistema envía correos transaccionales (confirmación, cancelación, reprogramación, emisión de código de crédito, OTP por DNI, aviso de alta de establecimiento al Admin y recordatorios `X` horas antes del turno) mediante una cola *outbox* con reintentos.
- **RF-24 (Panel Admin):** El administrador puede listar y aprobar/rechazar/suspender establecimientos, gestionar categorías, asignar/cambiar el plan de cada establecimiento (`Free`, `Pro`, `Ilimitado`), consultar métricas generales y auditar acciones críticas. Las reducciones de plan siguen la [política P2](PRODUCT.md#32-p2-reducción-de-plan). El dueño elige la agenda que conserva cuando el nuevo límite lo exige.
- **RF-25 (Suscripción mensual por local, laboratorio).** Solo un administrador AAL2 publica el importe ARS versionado. El titular de un local aprobado acepta expresamente la renovación. Solo una cuota aprobada y verificada habilita cada período. Un retorno, una preautorización o un evento repetido jamás amplían el período. Al cancelar se conserva lo abonado. Si no se confirma una renovación, aplicar P2 al vencimiento. Ver ADR-025.
- **RF-26 (Métricas administrativas).** Un administrador con MFA puede consultar tráfico agregado por origen y destino, altas y estado de negocios, reparto de planes, actividad de agendas y valor económico reservado, separado de cuotas de la plataforma y gastos manuales en ARS o USD. Períodos comparables en hora argentina. El informe excluye datos personales de clientes y distingue las simulaciones del dinero real.

---

## 2. Requisitos No Funcionales (RNF)

- **RNF-01 (Concurrencia e integridad):** Cero reservas superpuestas por profesional bajo solicitudes concurrentes, garantizado a nivel de PostgreSQL (`EXCLUDE USING gist` + `pg_advisory_xact_lock`). Cero doble canje de códigos de crédito y cero superación de cupo mensual por condición de carrera.
- **RNF-02 (Aislamiento multi-tenant):** Ningún establecimiento puede consultar o mutar datos de otro establecimiento (aplicación + PostgreSQL RLS + tests anti-IDOR obligatorios).
- **RNF-03 (Seguridad *fail-secure*):** Variables de entorno sensibles obligatorias al arranque (sin fallbacks), tokens OAuth cifrados en reposo (AES-256-GCM), webhooks validados con HMAC-SHA256 en tiempo constante, protección contra enumeración de DNI y rate limiting anti-abuso.
- **RNF-04 (Privacidad y datos personales):** Cumplimiento base de la Ley 25.326 (Argentina): minimización de datos, DNI hasheado con pepper para búsquedas, enmascarado en UI, sin PII en URLs ni logs.
- **RNF-05 (Zonas horarias):** Todos los instantes almacenados en UTC (`timestamptz`) y reglas horarias evaluadas en la zona horaria IANA del establecimiento (`America/Argentina/Buenos_Aires` por defecto).
- **RNF-06 (Accesibilidad y *mobile-first*):** Interfaz responsive optimizada para móvil (360–430 px) y desktop, cumplimiento base **WCAG 2.1 AA** (navegación por teclado, foco visible, contraste, etiquetas semánticas, mensajes de error claros en español).
- **RNF-07 (Rendimiento):** Cálculo de disponibilidad diaria < 150 ms p95 en servidor; páginas públicas del directorio optimizadas con SSR para SEO local.
- **RNF-08 (Mantenibilidad y calidad):** TypeScript en modo `strict`, validaciones Zod server-side, arquitectura monolito modular sin microservicios, TDD en lógica crítica y auditoría de seguridad independiente en cada vertical de alto riesgo.
- **RNF-09 (Portabilidad y costos):** Sin dependencia propietaria de proveedores de hosting ni APIs pagas no autorizadas; build portable compatible con Docker.

---

## 3. Criterios de aceptación críticos del MVP

1. **Concurrencia de slots:** 10 solicitudes simultáneas sobre el mismo `(professional_id, starts_at)` resultan en **exactamente 1 reserva creada** y **9 respuestas `409 Conflict`**.
2. **Cupo de plan Free:** En el último turno disponible del mes (ej. turno #15), 5 solicitudes simultáneas resultan en **exactamente 1 reserva creada** y **4 rechazos por cupo alcanzado**.
3. **Horarios cortados y excepciones:** Un profesional con jornada `09:00–13:00` y `16:00–20:00` y servicio de 45 min nunca ofrece slots que crucen las `13:00` ni las `20:00`, ni slots dentro de un bloqueo o fecha marcada como cerrada.
4. **Aislamiento multi-tenant:** Toda solicitud autenticada del Establecimiento A dirigida a recursos del Establecimiento B recibe `403`/`404` y no filtra existencia del recurso.
5. **Protección DNI y créditos:** Ingresar un DNI inexistente y uno existente en `/mi-turno` devuelve idéntica respuesta HTTP/mensaje; el código de crédito solo se muestra tras validar OTP, expira exactamente a los 30 días, solo aplica al mismo establecimiento, cubre el 100% de la nueva seña aunque el precio haya subido y 5 intentos simultáneos de canje solo permiten **1 canje exitoso**.
6. **Idempotencia de webhooks (MVP 1B):** Reenviar el mismo webhook firmado 3 veces o procesar eventos distintos del mismo pago produce exactamente 1 transición a confirmed y 1 aviso. Recuperar el evento tras interrupción antes y después de la consulta externa.
7. **Identidad y roles:** Dos correos con el mismo DNI mantienen historiales disjuntos. Un cambio no verificado, un alta manual o una cuenta nueva nunca habilitan historial previo. Dos validaciones concurrentes del mismo OTP conceden una sola sesión. Denegar administración sin AAL2 y acceso de staff a otra agenda del mismo local. Probar acceso directo a tablas, relaciones entre locales y ausencia de contexto al reutilizar una conexión tras commit y rollback.
8. **Agenda y cupo:** Coordinar conexiones SQL independientes con barrera y comprobar estado persistido. Repetir con 100 solicitudes a un horario, inicios distintos solapados, turnos contiguos, dos profesionales en paralelo, bloqueo, excepción, reprogramación, suspensión y cambio de plan concurrentes. Comprobar que el buffer ocupa tiempo y que un hold vencido se libera aunque no corra el cron. Aplicar los escenarios de P1 tras su ratificación. Para P2, probar la reducción de Ilimitado a Pro o Free con varias agendas y turnos futuros. Verificar que el cambio espere al cierre del período, a la elección del dueño y a la resolución de créditos pendientes. Comprobar que se preserven turnos e historial, se impidan nuevas reservas en las agendas deshabilitadas y solo se desactiven las señas al pasar a Free.
9. **Créditos:** Con dos códigos vigentes del mismo titular consumir solo el seleccionado. Un fallo después del canje revierte reserva, crédito y avisos. Verificar reprogramación con crédito y escenarios P3 aprobados.
10. **Pagos:** Rechazar firma inválida, receptor, entorno, moneda o importe incorrectos. Simular timeout al crear preferencia, aviso perdido, pago posterior al bloqueo, doble cobro, devolución, contracargo y token vencido. Verificar resolución única sin revivir cancelaciones.
11. **Operación:** Simular caída del proveedor, cuota agotada y pérdida del worker antes y después del envío. Recuperar trabajo abandonado sin reenviar OTP vencido ni recordatorio obsoleto. Validar restauración de backup y bajas de datos antes del piloto.
12. **Rendimiento y UX:** Medir RNF-07 desde la entrada al servidor hasta producir slots incluyendo SQL. Registrar entorno, tamaño de datos, concurrencia y percentiles. Ensayo inicial con 100 locales, 50 reservas por local, 20 solicitudes concurrentes y 1.000 consultas diarias simuladas tras calentamiento, reportando arranques fríos aparte. Verificar teclado, foco, contraste y errores a 360, 390 y 430 px y desktop.
13. **Directorio y administración:** Reservar rutas internas antes de asignar slugs normalizados únicos, incluyendo api, admin, login y mi-turno. Verificar filtros combinados, prioridad de plan, ocultamiento de suspendidos, bloqueo de clientes, privacidad de notas y métricas administrativas agregadas contra datos conocidos.
