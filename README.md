# Turnos Bahía

Plataforma web comercial **SaaS B2B2C + Marketplace local** para la gestión y reserva online de turnos de servicios, con lanzamiento inicial en **Bahía Blanca, Argentina** y arquitectura geográficamente agnóstica preparada para expansión.

> **Estado actual:** Fase 0 — Documentación y arquitectura aprobadas. Aún no se inició el scaffolding ni la instalación de dependencias de la aplicación. Ver [docs/STATUS.md](docs/STATUS.md).

---

## Stack tecnológico aprobado

- **Aplicación full-stack:** Next.js (App Router) + TypeScript (`strict`)
- **UI y accesibilidad:** Tailwind CSS + shadcn/ui (Radix UI, WCAG 2.1 AA, *mobile-first*)
- **Base de datos y plataforma:** PostgreSQL vía Supabase (DB + Auth + Storage) + Drizzle ORM
- **Pagos de señas:** Mercado Pago (OAuth 2.0 + Checkout Pro, directo profesional ↔ cliente)
- **Notificaciones:** Resend (email transaccional; WhatsApp API diferido por costos)
- **Testing:** Vitest (unit + integración contra PostgreSQL real) + Playwright (E2E móvil/desktop)
- **Hosting inicial:** Vercel (Hobby durante validación inicial, con build portable `standalone` para migrar a Vercel Pro o hosting alternativo al monetizar)

---

## Mapa documental

Cada documento tiene responsabilidad única (sin duplicar definiciones):

| Documento | Responsabilidad |
| :--- | :--- |
| [AGENTS.md](AGENTS.md) | Reglas persistentes, gobernanza y protocolo compartido entre Antigravity (Gemini) y Codex (GPT). |
| [.agents/SKILLS.md](.agents/SKILLS.md) | Inventario auditado de skills locales (commits SHA, licencias y mitigaciones). |
| [docs/PRODUCT.md](docs/PRODUCT.md) | Visión de producto, actores, planes comerciales, reglas de señas/créditos y alcance del MVP. |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Requisitos funcionales (`RF-*`), no funcionales (`RNF-*`) y criterios de aceptación. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Arquitectura modular, estructura de carpetas, algoritmo de disponibilidad, pagos, testing y despliegue. |
| [docs/DATABASE.md](docs/DATABASE.md) | Modelo ER en PostgreSQL, constraints anti-*double-booking*, locks, índices y RLS multi-tenant. |
| [docs/SECURITY.md](docs/SECURITY.md) | Modelo de amenazas, RBAC, protección del acceso por DNI + OTP, cifrado, privacidad (Ley 25.326) y auditoría. |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Fases verticales iterativas, compuertas TDD/Codex y criterio de salida a producción. |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Registro cronológico de decisiones técnicas y de negocio (ADRs). |
| [docs/STATUS.md](docs/STATUS.md) | Estado vivo de etapa actual, tareas completadas, riesgos y handoff Antigravity ↔ Codex. |

---

## Requisitos del entorno local (para Fase 1 en adelante)

- **Node.js:** v20+ (verificado localmente: `v24.13.0` en `/usr/local/bin/node`)
- **Git:** v2.30+ (verificado localmente: `v2.50.1`)
- **PostgreSQL / Docker:** requerido cuando se apruebe Fase 1 para migraciones y tests de integración/concurrencia.

Los comandos de arranque, migraciones y testing se completarán en esta sección una vez aprobado el scaffolding de la Fase 1.

---

## Metodología de desarrollo

El proyecto utiliza colaboración multi-agente bajo autoridad final del desarrollador humano:
- **Antigravity (Gemini):** planificación, arquitectura, documentación e implementación iterativa.
- **Codex (GPT):** auditoría independiente, seguridad (`differential-review`, `insecure-defaults`), testing y control de regresiones.

Consultar [AGENTS.md](AGENTS.md) antes de iniciar cualquier tarea.
