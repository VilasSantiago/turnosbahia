import {
  Activity,
  ArrowLeft,
  ChartNoAxesCombined,
  KeyRound,
  LogOut,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { Metadata } from "next";
import { PanelLink } from "@/components/management/panel-link";
import { BrandMark } from "@/components/brand/logo";
import {
  BackupTotpEnrollmentForm,
  ExternalOrphanNoticeBox,
  MfaOperationRecoveryCard,
} from "@/components/auth/mfa-forms";
import { Button } from "@/components/ui/button";
import { getRuntimeDb } from "@/db";
import { utcToLocalParts } from "@/lib/time";
import { logoutAction } from "@/modules/identity/actions";
import { listRecentAuditLogs } from "@/modules/identity/audit.repo";
import { MAX_VERIFIED_ADMIN_TOTP_FACTORS } from "@/modules/identity/mfa";
import { buildTrackedPendingOperationSummary } from "@/modules/identity/mfa-coordinator";
import { requireAdminPageActor } from "@/modules/identity/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Panel de administración — Turnos Bahía",
};

function formatArgentinaTimestamp(date: Date | string): string {
  const parsed = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(parsed.getTime())) {
    return "—";
  }
  const parts = utcToLocalParts(parsed);
  return `${parts.date} ${parts.time} ART`;
}

export default async function AdminPage() {
  const actor = await requireAdminPageActor("/admin");
  const auditEntries = await listRecentAuditLogs(getRuntimeDb(), {
    actorUserId: actor.userId,
    actorAal: actor.aal,
    limit: 20,
  });

  const canEnrollBackup =
    actor.verifiedTotpFactors.length < MAX_VERIFIED_ADMIN_TOTP_FACTORS;
  const initialPendingOperation = actor.activeMfaOperation
    ? buildTrackedPendingOperationSummary(
        actor.activeMfaOperation,
        actor.sessionId,
        actor.unverifiedTotpFactors,
      )
    : null;
  const externalOrphanCount = actor.unverifiedTotpFactors.filter(
    (f) => f.id !== actor.activeMfaOperation?.factorId,
  ).length;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-8">
          <div className="flex items-center gap-4">
            <PanelLink
              href="/"
              className="inline-flex items-center gap-2 text-base font-semibold tracking-tight text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              translate="no"
            >
              <BrandMark className="h-7 w-7 shrink-0 text-primary" />
              <span>Turnos&nbsp;Bahía</span>
            </PanelLink>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-secondary px-2.5 py-0.5 text-xs font-medium text-primary">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Admin · AAL2 verificado</span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <PanelLink
              href="/cuenta"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Mi cuenta</span>
            </PanelLink>
            <form action={logoutAction}>
              <Button
                type="submit"
                variant="outline"
                size="sm"
                className="touch-manipulation"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Cerrar sesión</span>
              </Button>
            </form>
          </div>
        </div>
      </header>

      <main
        id="main-content" tabIndex={-1}
        className="mx-auto w-full max-w-5xl space-y-10 px-5 py-8 sm:px-8 sm:py-12"
      >
        <section className="space-y-2 border-b border-border pb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground text-balance sm:text-3xl">
            Panel de administración
          </h1>
          <p className="text-sm text-muted-foreground break-words">
            Sesión administrativa activa:{" "}
            <span className="font-medium text-foreground">{actor.email}</span> ·
            Nivel de verificación:{" "}
            <span
              data-testid="admin-aal-badge"
              className="font-mono font-medium text-foreground"
            >
              {actor.aal.toUpperCase()}
            </span>
          </p>
          <div className="flex flex-wrap gap-3">
            <PanelLink href="/admin/metricas" prefetch="auto" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#2454EE] px-5 font-semibold text-white hover:underline">
              <ChartNoAxesCombined aria-hidden="true" size={19}/> Ver métricas
            </PanelLink>
            <PanelLink href="/admin/establecimientos" prefetch="auto" className="inline-flex min-h-11 items-center rounded-xl bg-[#2454EE] px-5 font-semibold text-white hover:underline">
              Gestionar establecimientos
            </PanelLink>
          </div>
        </section>

        <section
          aria-labelledby="mfa-factors-heading"
          className="grid gap-8 lg:grid-cols-2"
        >
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <KeyRound
                className="mt-0.5 h-5 w-5 shrink-0 text-primary"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h2
                  id="mfa-factors-heading"
                  className="text-lg font-semibold text-foreground"
                >
                  Autenticadores TOTP activos
                </h2>
                <p className="text-sm text-muted-foreground">
                  Podés contar con un autenticador principal y un segundo
                  dispositivo independiente de respaldo.
                </p>
              </div>
            </div>

            <ul className="space-y-2.5" data-testid="admin-verified-factors">
              {actor.verifiedTotpFactors.map((factor) => (
                <li
                  key={factor.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-4 py-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-medium text-foreground truncate">
                      {factor.friendlyName}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Registrado: {formatArgentinaTimestamp(factor.createdAt)}
                    </p>
                  </div>
                  <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-primary">
                    Activo
                  </span>
                </li>
              ))}
            </ul>

            <div className="rounded-lg border border-border bg-secondary/40 p-4 text-xs leading-relaxed text-muted-foreground">
              <div className="flex items-start gap-2.5">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                  aria-hidden="true"
                />
                <p>
                  <strong className="font-medium text-foreground">
                    Protección contra pérdida de acceso (HIGH-03):
                  </strong>{" "}
                  la eliminación autónoma de factores desde la interfaz está
                  deshabilitada para evitar condiciones de carrera o desprotección
                  accidental. Ante pérdida o rotación de un autenticador, seguí
                  el procedimiento administrativo fuera de banda documentado en{" "}
                  <span className="font-mono text-foreground">
                    docs/SECURITY.md
                  </span>
                  .
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-4 border-t border-border pt-8 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
            <div className="flex items-start gap-3">
              <ShieldCheck
                className="mt-0.5 h-5 w-5 shrink-0 text-primary"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-foreground">
                  Segundo factor de respaldo
                </h2>
                <p className="text-sm text-muted-foreground">
                  Vinculá un segundo dispositivo TOTP independiente para mantener
                  continuidad operativa si perdés el principal.
                </p>
              </div>
            </div>

            {canEnrollBackup ? (
              <BackupTotpEnrollmentForm
                initialPendingOperation={initialPendingOperation}
                externalOrphanCount={externalOrphanCount}
              />
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg border border-primary/30 bg-secondary px-4 py-3 text-sm text-foreground">
                  Ya tenés activos los {MAX_VERIFIED_ADMIN_TOTP_FACTORS}{" "}
                  autenticadores TOTP permitidos (principal y respaldo).
                </div>
                {/* MEDIUM-02: recuperación/reconciliación independiente del tope de 2 autenticadores */}
                {initialPendingOperation ? (
                  <MfaOperationRecoveryCard
                    pendingOperation={initialPendingOperation}
                  />
                ) : null}
                {externalOrphanCount > 0 ? (
                  <ExternalOrphanNoticeBox count={externalOrphanCount} />
                ) : null}
              </div>
            )}
          </div>
        </section>

        <section
          aria-labelledby="audit-log-heading"
          className="space-y-4 border-t border-border pt-8"
        >
          <div className="flex items-start gap-3">
            <Activity
              className="mt-0.5 h-5 w-5 shrink-0 text-primary"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <h2
                id="audit-log-heading"
                className="text-lg font-semibold text-foreground"
              >
                Registro de auditoría reciente
              </h2>
              <p className="text-sm text-muted-foreground">
                Eventos append-only protegidos por PostgreSQL FORCE RLS (solo
                visibles para administradores con sesión AAL2 verificada).
              </p>
            </div>
          </div>

          {auditEntries.length === 0 ? (
            <p className="rounded-lg border border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
              Todavía no hay eventos registrados en la auditoría.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border bg-card">
              <table
                className="w-full min-w-[540px] border-collapse text-left text-sm"
                data-testid="admin-audit-table"
              >
                <thead>
                  <tr className="border-b border-border bg-secondary/50 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <th scope="col" className="px-4 py-3">
                      Fecha (ART)
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Acción
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Rol actor
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Objetivo
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {auditEntries.map((entry) => (
                    <tr key={entry.id.toString()} className="hover:bg-muted/30">
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-muted-foreground">
                        {formatArgentinaTimestamp(entry.createdAt)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs font-medium text-foreground">
                        {entry.action}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted-foreground">
                        {entry.actorRole}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground break-all">
                        {entry.targetType}:{entry.targetId}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
