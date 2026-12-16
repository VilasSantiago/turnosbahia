# Registro de Decisiones de Arquitectura y Producto (ADRs) — Turnos Bahía

Registro cronológico de las decisiones técnicas y comerciales aprobadas por el desarrollador humano.

---

## ADR-001 — Arquitectura Monolito Modular *Server-First* en Next.js + TypeScript
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Turnos Bahía requiere SEO/SSR para el directorio público local, paneles autenticados, webhooks y lógica transaccional compleja, con equipo lean y bajos costos operativos.
- **Decisión:** Adoptar **Next.js (App Router) + TypeScript (`strict`) + Tailwind CSS + shadcn/ui** como monolito modular con módulos de dominio desacoplados en `src/modules/`, evitando microservicios en el MVP.
- **Alternativas descartadas:** Arquitectura de microservicios (sobreingeniería y costo operativo) y SPA + backend separado en NestJS (duplica despliegues y complejidad de auth/CORS).
- **Consecuencias:** Un único despliegue, tipado compartido end-to-end y posibilidad futura de extraer workers si el volumen lo justificara.

---

## ADR-002 — PostgreSQL (vía Supabase) + Drizzle ORM en lugar de PostgREST directo
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El dominio exige transacciones ACID multi-sentencia (reservas, cupos mensuales, canje de créditos), rangos temporales (`tstzrange`) y locks explícitos.
- **Decisión:** Utilizar **PostgreSQL en Supabase** (junto con **Supabase Auth** y **Supabase Storage**) accedido exclusivamente desde el servidor mediante **Drizzle ORM** (`postgres.js` sobre Transaction Pooler con `prepare: false`), manteniendo RLS como segunda capa de defensa en profundidad.
- **Alternativas descartadas:** Mutaciones desde el navegador vía `@supabase/supabase-js` (sin transacciones multi-sentencia en TS y lógica dispersa); MySQL/NoSQL (carecen de `EXCLUDE USING gist` sobre `tstzrange`); Neon + Better Auth (mayor esfuerzo inicial de setup).
- **Consecuencias:** Cero *vendor lock-in* en consultas y migraciones; portabilidad directa hacia cualquier PostgreSQL gestionado o VPS.

---

## ADR-003 — Modelo Multi-Profesional (Establecimiento → Profesionales 1:N) desde Día 1
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El producto atiende tanto profesionales independientes como locales (peluquerías/barberías) que a futuro operarán múltiples agendas simultáneas bajo un mismo establecimiento (Plan Ilimitado).
- **Decisión:** Modelar desde el esquema inicial `establishments` 1:N `professionals`, operando con 1 profesional automático en planes Free/Pro y habilitando N profesionales (5 incluidos, adicional >5) en Plan Ilimitado.
- **Consecuencias:** Evita una migración traumática del motor de reservas, horarios y RLS cuando se active la UI multi-staff.

---

## ADR-004 — Prevención de *Double-Booking* y Cupos mediante `EXCLUDE USING gist` + `pg_advisory_xact_lock`
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El riesgo operativo más crítico es el solapamiento de turnos o el exceso de cupo mensual por condiciones de carrera en un entorno serverless concurrente.
- **Decisión:** Combinar constraint `EXCLUDE USING gist (professional_id WITH =, time_range WITH &&) WHERE (status IN ('pending_payment', 'confirmed'))`, locks transaccionales `pg_advisory_xact_lock` en orden determinista y transacciones ultracortas sin llamadas HTTP externas.
- **Consecuencias:** Garantía matemática anti-*double-booking* a nivel de motor de base de datos, totalmente compatible con PgBouncer/Supavisor en Transaction Mode.

---

## ADR-005 — Señas 100% Directas (Mercado Pago OAuth 2.0 + Checkout Pro) sin Intermediación
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Intermediar fondos de señas en Argentina conlleva retenciones impositivas (SIRCREB/IIBB), complejidad de facturación y riesgo de contracargos.
- **Decisión:** Acreditar las señas **100% directamente en la cuenta de Mercado Pago del establecimiento** (vinculada por OAuth 2.0, tokens cifrados AES-256-GCM), excluyendo medios de pago offline (`ticket`) y sin cobrar comisión sobre señas. Monetización exclusiva vía suscripciones de planes.
- **Consecuencias:** Cero carga fiscal por intermediación de fondos; requiere validación criptográfica HMAC-SHA256 e idempotencia en webhooks, más manejo de pagos tardíos.

---

## ADR-006 — Política de Cancelación con Seña: Código de Crédito (30 Días, Cobertura 100%)
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Evitar reembolsos bancarios/movimientos impositivos en cancelaciones en término, ofreciendo a la vez una regla justa y predecible para clientes en un contexto inflacionario.
- **Decisión:** Al cancelar dentro de la ventana del profesional (o si cancela el profesional), **no hay reembolso monetario**; se emite un código de crédito utilizable solo en el **mismo establecimiento**, válido durante **30 días corridos**, que **cubre el 100% del valor total de la próxima seña aunque el profesional haya aumentado el monto**.
- **Requisitos obligatorios:** Aceptación explícita de este acuerdo tanto del profesional (al habilitar señas) como del cliente (al reservar con seña y en la emisión del código).

---

## ADR-007 — Acceso del Cliente por DNI Protegido con Verificación OTP Anti-Enumeración
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El cliente consulta su historial y códigos de crédito con su DNI, pero en Argentina el DNI es público/enumerable y exponer códigos sin validación permitiría robo de señas y fuga de PII (Ley 25.326).
- **Decisión:** Implementar portal `/mi-turno` en 2 pasos: DNI normalizado → respuesta neutra anti-enumeración + envío de OTP de 6 dígitos al email registrado (TTL 10 min, máx. 5 intentos, rate limit) → sesión efímera `HttpOnly` de 30 min. DNI almacenado con `HMAC-SHA256` + pepper para búsquedas.
- **Consecuencias:** Mantiene la baja fricción para el cliente (sin contraseña obligatoria) con protección real contra enumeración y robo de créditos.

---

## ADR-008 — Notificaciones Exclusivamente por Email (Resend + Outbox en PostgreSQL), Sin WhatsApp API Paga
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** La WhatsApp Cloud API de Meta cobra por mensaje Utility en Argentina (`USD 0.026`/msg), lo que erosionaría el margen en etapas tempranas y en el plan Free.
- **Decisión:** Usar **Resend** (tier gratuito de 3.000 emails/mes, alta entregabilidad hacia Gmail) respaldado por una tabla `notification_outbox` en PostgreSQL para avisos al Admin, confirmaciones, OTP, códigos de crédito y recordatorios. Diferir WhatsApp Business API; ofrecer solo enlace gratuito `wa.me` en el perfil comercial.
- **Gatillo de revisión:** Evaluar WhatsApp Cloud API solo en post-MVP, acotado a planes pagos, cuando el volumen de suscripciones lo autofinancie.

---

## ADR-009 — Hosting Inicial en Vercel (Plan Hobby) con Portabilidad Obligatoria
- **Fecha:** 2026-12-15 | **Estado:** Aprobada *(con gatillo obligatorio de migración)*
- **Contexto:** Minimizar costos fijos iniciales durante desarrollo y validación temprana en Bahía Blanca.
- **Decisión:** Desplegar inicialmente en **Vercel Hobby (USD 0)** manteniendo Next.js con `output: 'standalone'` y sin dependencias propietarias para permitir migración inmediata a **Vercel Pro (USD 20/mes)** o **VPS/Railway (USD 7–12/mes)** si el proyecto cobra tracción.
- **Riesgo registrado y gatillo obligatorio:** Vercel Hobby prohíbe uso comercial/monetización en sus ToS y Supabase Free pausa la BD tras 7 días de inactividad sin backups. **Antes de activar cobro real de planes o tráfico comercial sostenido**, se debe migrar a tiers comerciales (o VPS gestionado con backups).

---

## ADR-010 — Estrategia de Testing (Vitest + Playwright) y Gobernanza Multi-Agente
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Las áreas de concurrencia, horarios cortados, aislamiento multi-tenant, DNI/créditos y webhooks no toleran regresiones silenciosas.
- **Decisión:** Adoptar **Vitest** (unit + integración contra PostgreSQL real) + **Playwright** (E2E móvil/desktop), disciplina TDD (`test-driven-development`) y auditoría independiente de **Codex (GPT)** (`differential-review`, `insecure-defaults`) al cierre de cada vertical de alto riesgo.

---

## ADR-011 — División del MVP en MVP 1A (Reservas/Directorio/DNI) y MVP 1B (Mercado Pago)
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** El desarrollador delegó el timing técnico de la pasarela de pagos al criterio de arquitectura.
- **Decisión:** Estabilizar primero reservas transaccionales, horarios cortados, cupos por plan y portal DNI/créditos (MVP 1A) e integrar Mercado Pago OAuth + Checkout Pro + webhooks inmediatamente después (MVP 1B), reduciendo el riesgo de depurar concurrencia y pagos externos simultáneamente.

---

## ADR-012 — Skills Locales Auditadas Compartidas en `.agents/skills/`
- **Fecha:** 2026-12-15 | **Estado:** Aprobada
- **Contexto:** Tanto Antigravity (Gemini) como Codex (GPT) operan sobre el mismo repositorio y descubren nativamente `.agents/skills/*/SKILL.md` y `AGENTS.md`.
- **Decisión:** Instalar 6 skills auditadas exclusivamente en el repositorio desde commits SHA fijados (excluyendo ejecutables no auditados de `insecure-defaults`), eliminar el `.skills.json` obsoleto y diferir skills de framework (Next.js/Playwright) y Mercado Pago hasta sus respectivas fases.
