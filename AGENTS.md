# AGENTS.md — Instrucciones Compartidas de Turnos Bahía

Este archivo define las reglas persistentes y el protocolo de trabajo compartidos por **Antigravity (Gemini)** y **Codex (GPT)** en el repositorio de **Turnos Bahía**.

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

## 2. Gobernanza y colaboración multi-agente

- **Desarrollador humano:** Autoridad final sobre alcance, prioridades, stack, dependencias, arquitectura, credenciales y despliegues.
- **Antigravity (Gemini):** Planificación, diseño técnico, documentación e implementación iterativa.
- **Codex (GPT):** Auditoría técnica independiente, revisión de seguridad, control de calidad/regresiones y verificación de testing.

### Protocolo de trabajo conjunto
1. Trabajar por etapas discretas y verificables; cerrar cada etapa con resumen de cambios, riesgos y evidencia de pruebas antes de pedir autorización para la siguiente.
2. Todo cambio que toque autenticación, autorización, aislamiento multi-tenant, concurrencia de reservas, límites de planes, códigos de crédito o pagos se clasifica como **ALTO RIESGO** y debe revisarse con las skills de seguridad (`differential-review` e `insecure-defaults`).
3. Ningún agente declara una implementación terminada sin haber ejecutado la suite de pruebas correspondiente e informado honestamente cualquier fallo o limitación.

---

## 3. Reglas obligatorias (no negociables)

- **No avanzar de etapa** sin autorización explícita del desarrollador humano.
- **No instalar dependencias, paquetes ni skills** sin aprobación previa.
- **No implementar funcionalidades no solicitadas** ni expandir el alcance unilateralmente.
- **No modificar la arquitectura ni el esquema de datos acordado** sin autorización.
- **No ejecutar acciones destructivas** (borrado de archivos no autorizado, resets destructivos de Git, eliminación de datos o drops de tablas).
- **No realizar despliegues** ni cambios en infraestructura productiva sin autorización explícita.
- **No habilitar servicios externos de pago ni solicitar/hardcodear API keys o credenciales** sin autorización.
- **No integrar APIs de inteligencia artificial** en el producto salvo solicitud explícita.
- **Documentar decisiones técnicas relevantes** e informar proactivamente riesgos, errores, supuestos y limitaciones.
- **No ejecutar scripts de terceros** sin inspección previa línea por línea.

---

## 4. Principios técnicos y estándares de calidad

- **Arquitectura:** Separación clara de responsabilidades, modularidad, tipado estricto y ausencia de sobreingeniería. Cada tecnología debe justificarse por necesidades reales y eficiencia de costos operativos.
- **Seguridad *fail-secure*:**
  - Validación de entradas y control de acceso basado en roles (RBAC) **siempre en el servidor**.
  - Aislamiento estricto de datos entre establecimientos (multi-tenant); toda consulta privada debe filtrar explícitamente por tenant/propietario.
  - Prohibidos los fallbacks inseguros de secretos o variables de entorno críticas: si falta configuración sensible, la aplicación debe fallar al iniciar.
  - Nunca devolver stack traces, errores SQL ni detalles internos al cliente.
  - Proteger credenciales/tokens de terceros (cifrado en reposo, sin logs sensibles) y validar firmas criptográficas + idempotencia en webhooks.
- **Integridad de reservas y datos:**
  - Prevención estricta de *double-booking* mediante transacciones ACID y restricciones/bloqueos a nivel de base de datos.
  - Guardar *snapshots* inmutables de precio, duración y monto de seña en cada reserva.
  - Almacenar instantes en UTC y reglas horarias junto a la zona horaria IANA del establecimiento.
- **UI/UX y accesibilidad:** Diseño *mobile-first*, responsive, cumplimiento base WCAG 2.1 AA, estados vacíos y errores accionables en español claro.
- **Testing:** Disciplina TDD para lógica de dominio crítica (disponibilidad con horarios cortados, concurrencia, cuotas por plan, códigos de crédito, autorización y webhooks).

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
| `test-driven-development` | Implementación de lógica de dominio, endpoints y corrección de bugs | Respetar ciclo Rojo → Verde → Refactor y ejecutar la suite completa antes de reportar éxito. No hacer commits sin autorización. |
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
- `docs/STATUS.md`: estado vivo de etapa actual, tareas completadas, riesgos y handoff Antigravity ↔ Codex.

---

## 7. Notas del entorno local

- Herramientas verificadas: `git`, `python3`, `node` instalado en `/usr/local/bin/node`.
- En sesiones sandbox donde `/usr/local/bin` no esté en `PATH`, contemplar esa ruta explícitamente al invocar herramientas Node cuando se apruebe el stack.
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
