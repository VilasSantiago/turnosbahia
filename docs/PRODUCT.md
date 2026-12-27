# Producto y Reglas de Negocio — Turnos Bahía

Este documento es la fuente de verdad de producto: propuesta de valor, actores, planes comerciales, reglas de negocio y delimitación entre MVP y post-MVP.

---

## 1. Propuesta de valor

**Turnos Bahía** resuelve dos problemas complementarios del mercado de servicios presenciales en **Bahía Blanca, Argentina** (con arquitectura lista para otras ciudades):

1. **Para profesionales y establecimientos (SaaS B2B):** Elimina la coordinación manual de turnos por WhatsApp/Instagram, evita superposiciones de agenda y reduce el ausentismo (*no-shows*) mediante recordatorios automáticos y cobro opcional de señas.
2. **Para clientes (Marketplace B2C):** Permite encontrar profesionales por rubro/servicio, ver disponibilidad real en tiempo real y reservar en segundos desde el celular.

### Rubros objetivo iniciales
- Peluquerías y barberías.
- Tatuadores.
- Nutricionistas.
- Centros de estética.
- Profesionales independientes y establecimientos con atención por turno.

### Estrategia de adopción (*SaaS-first*)
Para superar el problema inicial de marketplace bifronte, el producto aporta valor inmediato como **enlace público de reservas** (`turnosbahia.com/<slug>`) compartible en Instagram y WhatsApp desde el día 1, complementado por el directorio local.

---

## 2. Actores del sistema

1. **Cliente:** Busca profesionales, consulta disponibilidad, reserva turnos, abona señas (si corresponde), recibe recordatorios por email y accede con su **DNI** (protegido por verificación OTP) a su historial, cancelación/reprogramación y códigos de crédito de seña.
2. **Profesional / Dueño de Establecimiento:** Registra su negocio, configura perfil comercial, servicios, adicionales, horarios cortados, excepciones, bloqueos, turnos manuales, políticas de seña/cancelación y (en Plan Ilimitado) gestiona múltiples profesionales/agendas bajo el mismo establecimiento.
3. **Staff / Profesional Adicional *(Plan Ilimitado)*:** Opera su propia agenda y turnos dentro de un establecimiento sin permisos administrativos globales del local.
4. **Administrador de Plataforma:** Modera y aprueba nuevos establecimientos (recibe aviso por email al registrarse un alta), administra categorías, gestiona planes/suscripciones, atiende incidencias y monitorea métricas globales.

---

## 3. Planes comerciales y monetización

Turnos Bahía monetiza **exclusivamente mediante suscripciones de planes pagos** de los establecimientos. No cobra comisión sobre las señas ni intermedia dinero de turnos.

| Capacidad | Plan Free | Plan Pro | Plan Ilimitado |
| :--- | :---: | :---: | :---: |
| **Precio mensual** | Gratis | USD 10 | USD 35 |
| **Cupo mensual de turnos** | 15 | 300 | Sin límite |
| **Enlace propio y adicionales** | Sí | Sí | Sí |
| **Soporte** | Técnico por Gmail | Prioritario por correo | Prioritario |
| **Profesionales / agendas por establecimiento** | 1 | 1 | Múltiples (hasta **5 incluidos**; adicional comercial configurable por profesional extra >5) |
| **Señas automáticas con Mercado Pago y saldo a favor** | No | Sí | Sí |
| **Visibilidad en directorio** | Estándar | Preferencial | Destacada al inicio |
| **WhatsApp automático y API para integrar el turnero** | No | No | Previstos, aún sin habilitar |
| **Notificaciones por email (Resend)** | Sí (confirmación, cancelación y recordatorios) | Sí | Sí |
| **Activación en MVP** | Automática tras aprobación Admin | Suscripción mensual tras pago confirmado (solo simulación local) | Suscripción mensual tras pago confirmado (solo simulación local) |

**Aranceles aprobados el 24/12/2026.** El 27/12 el responsable definió USD 10 y USD 35 como referencias de Pro e Ilimitado. El administrador publica el valor mensual en ARS por local. El titular acepta el precio y la renovación antes de pagar. Los cambios de precio se aplican a nuevas contrataciones. Las señas siguen expresadas en ARS. Los servicios de pago y avisos externos permanecen deshabilitados en el entorno local. Las agendas de Ilimitado pueden representar profesionales, consultorios o canchas.

**P1 ratificada el 22/12/2026.** Medir por creación en mes local. Online y manual consumen una unidad. Ausencia y cancelación del cliente la mantienen. La cancelación profesional antes del inicio y la expiración la liberan en el período original. Reprogramar conserva el consumo.

> **Regla de cupo mensual:** Los límites se almacenan parametrizados en base de datos (`plans`) para ajustar los cupos sin desplegar cambios de código. El cómputo se evalúa por mes calendario en la zona horaria del establecimiento.

### 3.1 P3 · Créditos por seña

**Política comercial ratificada el 22/12/2026.** Un crédito cubre el 100 % de la próxima seña de cualquier servicio o profesional del mismo establecimiento, incluso si cambió el precio. Si el cliente cancela un canje dentro de la ventana permitida o cancela el profesional antes del inicio, se restituye el mismo derecho con su vencimiento original. No se reinician los 30 días. Si el cliente cancela fuera de ventana, el derecho se pierde. La suspensión o el cierre del establecimiento bloquean el canje y derivan el caso a revisión sin borrar el saldo.

El 23/12/2026 el responsable difirió la revisión jurídica del apartado 4.3 y habilitó el desarrollo local de 5B con datos sintéticos, sin cobros ni activación pública. Ver [ADR-022](DECISIONS.md).

### 3.2 P2 Reducción de plan

**Aprobada el 17 de diciembre de 2026.** La reducción se aplica al cierre del período contratado. Hasta ese momento siguen vigentes las condiciones del plan actual.

- Si hay más agendas activas de las que permite el plan de destino, el dueño elige cuál conservar activa. Tanto Free como Pro admiten una agenda.
- La reducción espera mientras haya créditos vigentes o en revisión, o turnos confirmados o pendientes de pago con una seña o un crédito comprometidos. Al resolver esas obligaciones y elegir la agenda cuando corresponda, se puede aplicar la baja al cierre del período. Esta aclaración de P2 se adoptó el 23/12/2026 al autorizar la corrección 5B-M02.
- Al aplicar la reducción, las demás agendas dejan de admitir reservas nuevas, tanto en línea como manuales. Si el nuevo plan excluye señas, se desactivan y se eliminan sus valores configurados en todos los servicios. Al volver desde Free hay que configurarlas nuevamente. El paso de Ilimitado a Pro conserva las señas. Se conservan las condiciones de los turnos anteriores.
- Se conservan todos los turnos existentes, incluidos los futuros de las agendas deshabilitadas, y las obligaciones ya asumidas. Se guarda el historial de cada agenda para permitir una futura reactivación.

---

## 4. Reglas de negocio clave

### 4.1 Modelo multi-profesional (Establecimiento → Profesionales 1:N)
- Todo negocio se modela como un **Establecimiento** que posee **1 o más Profesionales/agendas**.
- En planes Free y Pro, al dar de alta el establecimiento se crea automáticamente 1 perfil de profesional/agenda vinculado.
- En Plan Ilimitado, el establecimiento puede operar múltiples profesionales en paralelo (ej. varios peluqueros/barberos), cada uno con sus propios horarios, bloqueos y calendario dentro del mismo local.

### 4.2 Modelo financiero de señas (100% directo)
- Las señas se cobran mediante **Mercado Pago** acreditándose **100% directamente en la cuenta de Mercado Pago del establecimiento/profesional** (vinculada por OAuth 2.0).
- Turnos Bahía **no recibe, retiene ni liquida fondos de clientes** y no aplica comisión sobre señas.
- El precio del servicio, adicionales, duración y monto de la seña quedan congelados como **snapshot inmutable** al momento de crear la reserva (protección frente a actualizaciones de precios por inflación).

### 4.3 Cancelaciones, reprogramaciones y códigos de crédito de seña
- **Condición previa a usar datos reales, habilitar créditos al público o realizar cobros.** Validar jurídicamente la política propuesta, en especial cancelación del prestador, revocación a distancia y restitución. Revisar alcance por rubro y responsabilidades del establecimiento. Registrar excepciones obligatorias y consentimiento versionado antes de habilitar señas. La aceptación no sustituye esa revisión. Referencias [Ley 24.240](https://www.argentina.gob.ar/normativa/nacional/638/actualizacion) y [Ley 25.326](https://www.argentina.gob.ar/normativa/nacional/ley-25326-64790/actualizacion).
- Cada establecimiento configura su ventana mínima de cancelación o reprogramación (ej. 12 o 24 horas).
- **Cancelación del cliente dentro de ventana en un turno señado:**
  - **No hay reembolso monetario** (evita fricción impositiva y movimientos bancarios inversos).
  - El sistema emite automáticamente un **código de crédito de seña** asociado al **DNI del cliente** y válido únicamente para el **mismo establecimiento**.
  - **Vigencia obligatoria:** **30 días corridos** desde la fecha/hora de emisión del código.
  - **Cobertura total ante aumentos:** El código cubre el **100% del valor total de la próxima seña** en ese establecimiento, incluso si el profesional aumentó el precio o el valor de la seña durante esos 30 días.
  - **Acuerdo explícito obligatorio:** Esta condición debe mostrarse de forma clara y ser aceptada expresamente tanto por el profesional (al habilitar señas en su perfil) como por el cliente (en el flujo de reserva con seña y al recibir el código).
- **Cancelación del cliente fuera de ventana:** El cliente pierde la seña y no se emite código de crédito (con advertencia explícita antes de confirmar).
- **Cancelación iniciada por el profesional:** Solo se admite antes del inicio del turno. Una vez iniciado, se conserva el consumo y al finalizar se puede registrar asistencia o ausencia. En la fase de pagos, una cancelación profesional válida con seña abonada genera un crédito por 30 días y un aviso al cliente, incluso fuera de la ventana del cliente.
- **Reprogramación:** Permitida dentro de la ventana horaria (límite inicial: 1 reprogramación por reserva), conservando la seña ya pagada.

### 4.4 Moderación y notificaciones
- **Moderación obligatoria:** Todo nuevo establecimiento nace en estado `pending_review` (invisible en el directorio y sin capacidad de aceptar reservas/señas) hasta ser aprobado por el Admin. Al registrarse, se envía notificación automática al email del Admin vía **Resend**.
- **Notificaciones iniciales:** Exclusivamente por **email transaccional vía Resend** (confirmación, cancelación, reprogramación, emisión de código de crédito, códigos OTP de acceso por DNI y recordatorios `X` horas antes del turno).
- **WhatsApp:** No se integrará WhatsApp Business API paga en esta etapa; el perfil comercial puede incluir un enlace gratuito `wa.me` para consultas directas con el profesional.

---

## 5. Alcance del MVP vs. Post-MVP

### MVP 1A — Gestión de turnos, directorio y portal DNI
- Registro/login seguro para Profesionales, Admin y Clientes opcionales.
- Alta de establecimiento + moderación Admin con notificación por email (Resend).
- Gestión de categorías y asignación manual de planes (`Free`, `Pro`, `Ilimitado`) con límites aplicados por servidor.
- Perfil comercial público (`/slug`), catálogo de servicios (precio fijo u orientativo, duración y adicionales) y motor de agenda con **horarios cortados**, excepciones por fecha y bloqueos.
- Directorio público con búsqueda y filtros (categoría, servicio, zona/barrio de Bahía Blanca).
- Motor de reservas online con prevención transaccional de *double-booking* + **carga manual de turnos** por el profesional (*walk-ins* / WhatsApp). La carga manual puede usar el próximo horario libre sin la antelación mínima online. Quedan excluidos los horarios pasados.
- Portal del cliente mediante DNI y correo verificado por OTP. Historial limitado a reservas vinculadas, reprogramación y cancelación sin seña. La gestión de staff desde el panel queda para post-MVP. No ofrecer públicamente prestaciones del plan aún no disponibles.
- Recordatorios y avisos transaccionales por email vía Resend.

### MVP 1B — Señas con Mercado Pago y códigos de crédito
- Vinculación OAuth 2.0 con la cuenta de Mercado Pago del establecimiento (habilitado para Pro e Ilimitado).
- Checkout Pro de señas con hold temporal de 15 min y webhooks HMAC-SHA256 idempotentes.
- Emisión, visualización protegida (DNI + OTP) y canje atómico de **códigos de crédito de seña** (vigencia 30 días, cobertura 100% de nueva seña, acuerdo explícito en UI).

### Post-MVP (Iteraciones posteriores)
- Interfaz completa multi-profesional en panel de Plan Ilimitado *(el esquema de BD y RLS soportan 1:N desde MVP 1A)*.
- Habilitación comercial del cobro recurrente con Mercado Pago tras la validación externa del circuito local de suscripciones.
- API de integración del turnero en sitios externos del plan Ilimitado.
- Panel de estadísticas avanzadas y reportes exportables.
- Notificaciones automáticas por WhatsApp Cloud API en el plan Ilimitado, sujetas a aprobación del proveedor y sus costos.
- Reseñas públicas, listas de espera y expansión multi-ciudad (el modelo geográfico ya soporta múltiples ciudades desde MVP 1A).
