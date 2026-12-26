# Turnos Bahía · Identidad visual

**Propuesta D, «Bahía», aprobada el 17 de diciembre de 2026.** El nombre del producto sigue siendo **Turnos Bahía**. La identidad combina la ilustración local de Marea con la lectura rápida de fechas y horarios de Pulso.

![Buscador de Turnos Bahía con el Palacio Municipal de día en escritorio y de noche en móvil, filtros por servicio y barrio, fechas y horarios disponibles](assets/bahia.png)

La maqueta muestra una búsqueda de «Corte de pelo» con datos ficticios. Los dos temas están previstos tanto en móvil como en escritorio. La imagen sirve de referencia para diseñar los componentes y los originales gráficos.

## Elementos aprobados

| Elemento | Aplicación |
| --- | --- |
| Marca | Una ola que forma una tilde de confirmación junto a «Turnos Bahía». Conservar el acento y la legibilidad del nombre en ambos temas. |
| Tipografía | Geist Sans. Títulos de peso fuerte, rótulos breves y horarios fáciles de comparar. |
| Azul eléctrico `#2454EE` | Acción principal, selección de fecha e isotipo. |
| Blanco `#FFFFFF` | Fondo del tema claro y texto sobre botones azules. |
| Azul medianoche `#08152D` | Fondo del tema oscuro y texto principal sobre blanco. |
| Naranja `#FFAD45` | Acento de la ilustración diurna. |
| Ilustración | Palacio Municipal de Bahía Blanca, silueta urbana y ondas. Sol en la versión diurna, luna y ventanas iluminadas en la nocturna. |

## Aplicación por pantalla

- **Directorio público.** El buscador permite elegir servicio y barrio. Una vez elegido el servicio, el selector de fechas y los horarios por establecimiento facilitan la comparación. En móvil, apilar los controles y mantener los horarios junto al negocio correspondiente.
- **Alta de establecimiento.** Usar la marca, la tipografía y el color principal para guiar el formulario. Dar prioridad al paso actual, a los mensajes de validación y al resultado de la solicitud.
- **Paneles de gestión.** Conservar la identidad en la navegación, los controles y los estados. Reservar la ilustración panorámica para superficies donde haya espacio. En las vistas de trabajo, priorizar los datos y las acciones.

## Criterios para la implementación

Seguir [RNF-06](REQUIREMENTS.md) en los dos temas. Para texto normal, el blanco sobre azul eléctrico ofrece un contraste de 5,87 a 1. El azul eléctrico sobre azul medianoche da 3,10 a 1 y el naranja sobre blanco 1,86 a 1. En esos fondos, usar texto de mayor contraste. Acompañar los estados de selección, error y disponibilidad con texto, iconos o bordes distinguibles.

Verificar ambos temas a 360, 390 y 430 px y en escritorio, con teclado y foco visible. Mantener los textos y controles independientes de la ilustración. Los recursos gráficos finales, las variantes de componentes y sus estados se definirán al implementar cada pantalla.

La Fase 2.5 aplica esta guía al alta de establecimientos y al panel administrativo. El directorio y las reservas se implementarán en las fases previstas en el [roadmap](ROADMAP.md).
## Directorio y calendario · 24/12/2026

La portada conserva la ilustración del Palacio Municipal. El menú público enlaza Directorio, Cómo funciona, Aranceles y Preguntas frecuentes. Ingresar y Sumá tu negocio tienen destinos distintos. Se preserva la elección de tema durante la navegación interna sin persistir datos en el navegador. Las transiciones respetan la preferencia de movimiento reducido.

El calendario del servicio resalta con color y un punto los días con horarios libres. Se puede consultar un día completo para ver su jornada de atención. El calendario usa el horario del local y diferencia el horario de atención de la disponibilidad de la prestación elegida.

**Fuente de la sugerencia de barrio.** Municipalidad de Bahía Blanca, Secretaría de Obras y Servicios Públicos, [Barrios oficiales de la ciudad de Bahía Blanca](https://datos.bahia.gob.ar/dataset/barrios/archivo/59fded87-4830-47c1-a870-a596c963b463), KML del 13/07/2022. Se extrajeron los 99 polígonos, se redondearon los pares longitud y latitud a cinco decimales y se normalizaron nombres para el filtro. Las zonas de Centro se agrupan en Centro. El mapa se carga al solicitar la sugerencia y no requiere un servicio de geocodificación. Ante datos desactualizados, una ubicación imprecisa o falta de permiso, el barrio puede ingresarse manualmente.

Los aranceles en USD, cupos, agendas y habilitación de señas se leen de `plans`. Al presentar los importes se aclara la conversión a pesos al pagar y se identifican las prestaciones futuras.

Los enlaces internos de la portada conservan los filtros y desplazan suavemente la vista hasta la sección. La navegación respeta la preferencia de movimiento reducido.
