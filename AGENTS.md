# AGENTS.md — Instrucciones Compartidas de Turnos Bahía

Este archivo define las reglas persistentes y el **Protocolo de Desarrollo Autónomo V2** compartidos por **Antigravity (Gemini)** y **Codex (GPT)** en el repositorio de **Turnos Bahía**.

Ante cualquier conflicto entre una skill instalada y este documento, **prevalece `AGENTS.md`** y, por encima de todo, la decisión explícita del desarrollador humano.

---

## 1. Contexto del producto y stack aprobado

- **Producto:** **Turnos Bahía**, plataforma web comercial SaaS B2B2C + marketplace local de gestión y reserva de turnos.
- **Stack aprobado (monolito modular *server-first*):** Next.js (App Router), TypeScript (`strict`), Tailwind CSS, shadcn/ui, PostgreSQL (vía Supabase: DB + Auth + Storage), Drizzle ORM, Mercado Pago (OAuth 2.0 + Checkout Pro), Resend (email transaccional), Vitest y Playwright. Hosting inicial en Vercel Hobby con build portable (`output: 'standalone'`) para migrar a Vercel Pro o hosting alternativo antes de monetizar comercialmente.
- **Alcance geográfico:** Lanzamiento inicial en **Bahía Blanca, Argentina**, con modelado agnóstico de ubicación (país, provincia, localidad, zona/barrio, zona horaria IANA; por defecto `America/Argentina/Buenos_Aires`) para futura expansión.
- **Modelo multi-profesional:** El diseño de datos modela desde el inicio **Establecimiento → múltiples Profesionales/agendas (1:N)**, operando con 1 profesional en planes Free/Pro y múltiples profesionales en paralelo en Plan Ilimitado.
- **Planes comerciales:**
  - **Free:** cupo mensual reducido (ej. 10–15 turnos/mes) orientado a conversión.
  - **Pro:** cupo mensual intermedio (ej. 30–50 turnos/mes), limitado a 1 profesional por emprendimiento.
  - **Ilimitado:** turnos ilimitados, múltiples profesionales (5 incluidos, posible adicional >5), habilitación de cobro de señas y mayor visibilidad comercial.
- **Modelo financiero y pagos:**
  - Las transacciones de señas son **100% directas entre profesional y cliente** (Turnos Bahía no intermedia fondos ni cobra comisión sobre señas). La plataforma monetiza exclusivamente mediante suscripciones de planes pagos.
  - **Cancelaciones con seña:** si el cliente cancela dentro de la ventana horaria definida por el profesional (o si cancela el profesional), **no hay reembolso monetario**; se emite un **código de crédito** válido por **30 días corridos** únicamente para el **mismo establecimiento**, cubriendo el **100% del valor total de la próxima seña incluso si el profesional aumentó el monto** (requiere aceptación explícita de este acuerdo por profesional y cliente).
- **Acceso de clientes por DNI:** Los clientes acceden en `/mi-turno` a su historial y códigos de crédito asociados a su **DNI** mediante **verificación OTP por email anti-enumeración** + sesión efímera `HttpOnly` (nunca exponer historial ni códigos solo con el DNI).
- **Operación y notificaciones:**
  - Todo nuevo establecimiento requiere **moderación/aprobación del Admin**, con aviso automático por email vía **Resend**.
  - Todas las notificaciones (confirmación, cancelación, reprogramación, créditos, OTP y recordatorios `X` horas antes) se envían por email vía **Resend** (`notification_outbox`). **WhatsApp API paga queda diferida** (solo enlace gratuito `wa.me` en el perfil comercial).

---

## 2. Gobernanza y Protocolo de Desarrollo Autónomo V2

### 2.1 Distribución de responsabilidades
- **Desarrollador humano (Product Owner):** define objetivos y prioridades; autoriza el inicio de cada fase funcional; resuelve decisiones comerciales/arquitectónicas fuera del alcance aprobado; aprueba el resultado final y autoriza commits, push y despliegues.
- **Antigravity / Gemini (Implementation Engineer):** responsable autónomo dentro de cada fase autorizada de análisis técnico, planificación interna, implementación, aplicación de skills relevantes, testing, depuración, corrección de errores propios, documentación técnica afectada y preparación de entrega para Codex.
- **Codex / GPT (Principal Engineer / Independent Auditor):** realiza auditoría independiente al cierre de fase sobre arquitectura, seguridad, autorización, integridad de datos, concurrencia, calidad, requisitos, pruebas y deuda técnica, y emite dictamen de aprobación. No implementa funcionalidades ni corrige código directamente salvo autorización humana expresa.

### 2.2 Autonomía por fase y autorizaciones permanentes
- La unidad de aprobación humana es cada **fase funcional** identificada en `docs/STATUS.md` (ej. `Fase 2.3`), no cada archivo, componente o subetapa interna.
- Una autorización humana para iniciar una fase habilita a Gemini a ejecutar de extremo a extremo y sin pausas intermedias: análisis → planificación interna → implementación incremental → testing focalizado → corrección de errores → validación completa de fase → documentación afectada → preparación para auditoría independiente (`READY_FOR_CODEX_REVIEW`). No detenerse para presentar planes internos, pseudocódigo, listas de archivos ni propuestas rutinarias; resolver autónomamente decisiones técnicas ordinarias compatibles con la arquitectura aprobada.
- **Autorizaciones permanentes dentro de una fase aprobada (sin ampliar alcance funcional):**
  - Crear y modificar archivos necesarios para las funcionalidades aprobadas.
  - Crear y ejecutar migraciones no destructivas conforme al modelo de datos aprobado, exclusivamente sobre bases locales de desarrollo y testing.
  - Ejecutar lint, typecheck, build, auditorías de dependencias y pruebas unitarias, integración y E2E.
  - Iniciar servicios locales previamente autorizados, usar skills/dependencias existentes e instalar dependencias previamente aprobadas cuando la fase las requiera.
  - Corregir errores propios y regresiones dentro del alcance autorizado y actualizar la documentación técnica afectada.
- **Nunca iniciar la siguiente fase sin autorización explícita del desarrollador humano.**

### 2.3 Únicos motivos de interrupción
Detenerse y consultar al desarrollador humano únicamente ante:
1. Decisión de negocio no definida o conflicto real entre requisitos.
2. Cambio sustancial de arquitectura, nueva dependencia/tecnología no aprobada o nuevo servicio externo / gasto económico.
3. Operación destructiva o irreversible.
4. Credenciales no disponibles o acceso/modificación de infraestructura productiva.
5. Riesgo crítico no resoluble dentro del alcance aprobado.
6. Tres intentos fallidos sobre el mismo problema sin progreso técnico verificable.

Ante un bloqueo, completar primero las tareas independientes seguras antes de detenerse.

### 2.4 Comunicación mediante repositorio, política de auditoría y cierre de fase
- **Fuente compartida de verdad:** usar `docs/STATUS.md` como punto de handoff técnico sin intercambiar reportes extensos manuales. Al completar una fase, registrar un bloque breve en `docs/STATUS.md` con: identificador de fase, estado `READY_FOR_CODEX_REVIEW`, commit base, alcance implementado, decisiones técnicas nuevas, pruebas ejecutadas y cantidades, limitaciones, riesgos pendientes y áreas de revisión especial (sin enumerar todos los archivos si pueden consultarse vía Git; preservar historial previo).
- **Hallazgos de Codex (`docs/REVIEW.md`):** Codex está autorizado a crear o actualizar exclusivamente `docs/REVIEW.md` solo cuando existan hallazgos relevantes (con ID, severidad, evidencia concreta, impacto, corrección requerida y criterio de aceptación). Gemini consulta `docs/REVIEW.md` cuando el humano indica resolver una auditoría y no aplica cambios de auditoría sin autorización. No crear `docs/REVIEW.md` si no hay hallazgos.
- **Política de severidad:**
  - `CRITICAL`: bloquea el desarrollo afectado y exige resolución.
  - `HIGH`: resolver antes del cierre del módulo afectado.
  - `MEDIUM`: corregir si impacta criterios de aceptación, seguridad o integridad; en caso contrario, registrar como deuda técnica.
  - `LOW`: mejora opcional; no bloquea avance ni dispara ciclos por preferencias estilísticas u optimizaciones prematuras.
  - Tras una auditoría, revisar únicamente los cambios correctivos y su impacto, salvo evidencia de regresión más amplia.
- **Cambios de ALTO RIESGO:** todo cambio en autenticación, autorización, aislamiento multi-tenant, concurrencia de reservas, límites de planes, códigos de crédito o pagos debe revisarse con `insecure-defaults` y `differential-review`.
- **Cierre de fase:** tras dictamen favorable de Codex y aprobación humana, actualizar `docs/STATUS.md` como fase cerrada, consolidar documentación afectada, verificar inventario Git, proponer mensaje de commit, ejecutar commit local únicamente si fue autorizado e identificar la siguiente fase. Nunca hacer `push` ni despliegues sin autorización.

---

## 3. Reglas obligatorias (no negociables)

- **No iniciar la siguiente fase** sin autorización explícita del desarrollador humano.
- **No instalar dependencias, paquetes ni skills no aprobados** previamente.
- **No implementar funcionalidades no solicitadas** ni expandir el alcance unilateralmente.
- **No modificar la arquitectura ni el esquema de datos acordado** sin autorización.
- **No ejecutar acciones destructivas** (borrado no autorizado, resets destructivos de Git, eliminación de datos o drops de tablas).
- **No realizar commits, push, despliegues ni cambios en infraestructura productiva** sin autorización explícita.
- **No habilitar servicios externos de pago ni solicitar/hardcodear API keys o credenciales** sin autorización.
- **No integrar APIs de inteligencia artificial** en el producto salvo solicitud explícita.
- **Documentar decisiones técnicas relevantes** e informar proactivamente riesgos, errores, supuestos y limitaciones.
- **No ejecutar scripts de terceros** sin inspección previa línea por línea.

---

## 4. Principios técnicos, testing y administración de tokens

- **Arquitectura:** separación clara de responsabilidades, modularidad, tipado estricto y ausencia de sobreingeniería.
- **Seguridad *fail-secure*:**
  - Validación de entradas y RBAC **siempre en servidor**; aislamiento multi-tenant estricto filtrando toda consulta privada por tenant/propietario.
  - Prohibidos los fallbacks inseguros de secretos o variables críticas (fallo *fail-fast* al arranque); nunca devolver stack traces, SQL ni detalles internos al cliente.
  - Cifrar tokens/credenciales de terceros en reposo (sin logs sensibles) y validar firmas criptográficas + idempotencia en webhooks.
- **Integridad de reservas y datos:** prevención estricta de *double-booking* (transacciones ACID + locks/constraints BD), *snapshots* inmutables de precio/duración/seña y almacenamiento en UTC junto a zona horaria IANA.
- **UI/UX y accesibilidad:** diseño *mobile-first*, responsive, WCAG 2.1 AA, estados vacíos y errores accionables en español claro.
- **Testing eficiente:**
  - Durante implementación: aplicar TDD en lógica crítica y ejecutar solo pruebas directamente relacionadas con los cambios (evitar repetir suites completas tras cambios menores sin impacto transversal); corregir autónomamente fallos dentro del alcance.
  - Al finalizar una fase: ejecutar todas las suites obligatorias de los módulos afectados y sus regresiones, manteniendo las compuertas de seguridad e informando honestamente fallos, omisiones o pruebas no ejecutadas.
  - Cambios exclusivamente documentales o de workflows no requieren repetir suites funcionales completas.
  - Prohibido debilitar aserciones, aumentar timeouts arbitrariamente, relajar límites de seguridad para pasar pruebas o afirmar validación en entornos no probados.
- **Administración estricta de tokens (cuota semanal limitada):**
  - Leer `AGENTS.md` y `docs/STATUS.md` al iniciar sesión o tras cambios; consultar `docs/ROADMAP.md` para alcance y leer solo secciones relevantes de los demás documentos.
  - No releer documentación ni archivos completos sin cambios si el contexto basta; priorizar diffs, búsquedas dirigidas y lectura de fragmentos.
  - No imprimir archivos completos en chat, no repetir decisiones ya aprobadas ni dar explicaciones académicas salvo pedido humano; evitar informes intermedios extensos, documentación redundante, diagramas/artefactos innecesarios, agentes paralelos sin justificación técnica o comandos repetidos sin motivo verificable.
  - Aplicar únicamente skills pertinentes; comunicar solo avances significativos o bloqueos.
  - **Informe final al desarrollador humano:** preferentemente **< 250 palabras** (sin ocultar errores ni riesgos); los detalles técnicos quedan en código, pruebas y documentación del repositorio.

---

## 5. Uso de skills locales (`.agents/skills/`)

Inventario detallado (commits SHA, licencias y adaptaciones) en `.agents/SKILLS.md`.

| Skill | Cuándo activarla | Reglas específicas del proyecto |
| :--- | :--- | :--- |
| `frontend-design` | Diseño de pantallas, flujos y componentes UI | Ante tensión entre estética y usabilidad/accesibilidad móvil, siempre prevalece accesibilidad y claridad. |
| `web-design-guidelines` | Revisión de UI, accesibilidad, formularios y UX | Usar exclusivamente la referencia local `references/command.md`; prohibido descargar reglas desde red. |
| `supabase-postgres-best-practices` | Diseño de esquemas, migraciones, índices, locks y RLS en PostgreSQL | Aplicar principios generales de PostgreSQL; ignorar notas específicas de Supabase cloud si no se usa ese proveedor. |
| `insecure-defaults` | Auditorías de seguridad, configuración, auth, secretos y CORS | Aplicar el filtro de refutación en 5 pasos antes de reportar; cero ejecutables externos. |
| `differential-review` | Revisión de seguridad sobre PRs, commits y diffs (principalmente Codex) | Guardar reportes únicamente dentro del proyecto en ruta autorizada o entregar en respuesta; **nunca** escribir en Escritorio ni `~/.claude/`. |
| `test-driven-development` | Implementación de lógica de dominio, endpoints y corrección de bugs | Respetar ciclo Rojo → Verde → Refactor y ejecutar las suites correspondientes antes de reportar éxito. No hacer commits sin autorización. |
| `vercel-react-best-practices` | Creación, revisión o refactorización de componentes React, páginas/rutas Next.js App Router, carga de datos y optimización de bundle/render | Aplicar bajo las restricciones vinculantes detalladas abajo; ante cualquier conflicto prevalece `AGENTS.md`. |

### Restricciones vinculantes para `vercel-react-best-practices` (auditoría Codex)

1. **Prohibido compartir datos privados entre solicitudes mediante cachés globales** (ej. `LRUCache` a nivel de módulo con datos de usuarios o tenants).
2. **Toda operación privada requiere autenticación y autorización previa en servidor** (respetando RBAC y aislamiento multi-tenant). Las operaciones públicas expresamente permitidas por la matriz RBAC deben validar permisos, entradas y controles antiabuso en servidor, permitiendo visitantes sin cuenta cuando el requisito correspondiente así lo establezca.
3. **No reemplazar el Transactional Outbox por `after()`** para notificaciones, auditoría ni efectos críticos duraderos.
4. **No almacenar DNI, OTP, códigos de crédito ni tokens en `localStorage` o `sessionStorage`**.
5. **No instalar `swr`, `better-all`, `lru-cache` ni otras dependencias sugeridas por la skill sin aprobación explícita** del desarrollador humano.
6. **Respetar estrictamente las políticas CSP del proyecto** (evitar `<script dangerouslySetInnerHTML>` o scripts inline incompatibles con CSP).
7. **`AGENTS.md` prevalece** siempre sobre las recomendaciones de cualquier skill.

---

## 6. Documentación del repositorio (fuente de verdad)

Mantener actualizada esta estructura con responsabilidad única sin duplicaciones:

- `README.md`: visión rápida del repositorio, requisitos locales y mapa documental.
- `docs/PRODUCT.md`: propuesta de valor, actores, planes, reglas de señas/créditos (30 días / 100%) y alcance MVP vs. post-MVP.
- `docs/REQUIREMENTS.md`: requisitos funcionales (`RF-*`), no funcionales (`RNF-*`) y criterios de aceptación.
- `docs/ARCHITECTURE.md`: stack aprobado, módulos, algoritmo de disponibilidad, pagos, notificaciones Resend, testing y despliegue.
- `docs/DATABASE.md`: modelo ER en PostgreSQL, constraint `EXCLUDE USING gist`, locks, índices y RLS multi-tenant.
- `docs/SECURITY.md`: modelo de amenazas, RBAC, protección DNI + OTP, cifrado AES-256-GCM/HMAC, Ley 25.326 y auditoría Codex.
- `docs/ROADMAP.md`: fases verticales iterativas e hitos verificables.
- `docs/DECISIONS.md`: registro cronológico de decisiones técnicas y de negocio (ADRs).
- `docs/STATUS.md`: estado vivo de etapa actual, tareas completadas, riesgos y handoff Antigravity ↔ Codex (`READY_FOR_CODEX_REVIEW`).
- `docs/REVIEW.md` *(opcional, gestionado solo por Codex)*: hallazgos de auditoría accionables cuando existan.

---

## 7. Notas del entorno local

- Herramientas verificadas: `git`, `python3`, `node` instalado en `/usr/local/bin/node`.
- En sesiones sandbox donde `/usr/local/bin` no esté en `PATH`, contemplar esa ruta explícitamente al invocar herramientas Node.
- Mantener este archivo por debajo de 24 KB (límite por archivo de reglas de Antigravity).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
