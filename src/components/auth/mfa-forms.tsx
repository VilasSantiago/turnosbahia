"use client";

import { AlertTriangle, Check, Copy, KeyRound, ShieldCheck } from "lucide-react";
import Image from "next/image";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  reconcileMfaOperationAction,
  startBackupTotpEnrollmentAction,
  startInitialTotpEnrollmentAction,
  verifyBackupTotpEnrollmentAction,
  verifyInitialTotpEnrollmentAction,
  verifyRecoveryTotpChallengeAction,
  verifyTotpChallengeAction,
  type AuthActionState,
  type MfaEnrollmentActionState,
} from "@/modules/identity/actions";
import type { TrackedPendingOperationSummary } from "@/modules/identity/mfa-coordinator";

const INITIAL_AUTH_STATE: AuthActionState = { status: "idle" };
const INITIAL_ENROLL_STATE: MfaEnrollmentActionState = { status: "idle" };

export interface ClientSafeFactorOption {
  readonly id: string;
  readonly friendlyName: string;
  readonly createdAt?: string;
}

function StatusMessage({
  status,
  message,
}: {
  status: "idle" | "error" | "warning" | "enrolled" | "success";
  message?: string;
}) {
  if (!message) {
    return null;
  }

  const isError = status === "error";
  const isWarning = status === "warning";
  return (
    <div
      role={isError || isWarning ? "alert" : "status"}
      aria-live="polite"
      className={
        isError
          ? "rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          : isWarning
            ? "rounded-md border border-amber-500/50 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
            : "rounded-md border border-primary/30 bg-secondary px-4 py-3 text-sm text-foreground"
      }
    >
      {message}
    </div>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) {
    return null;
  }
  return (
    <p id={id} className="mt-1.5 text-xs text-destructive" role="alert">
      {message}
    </p>
  );
}

function PendingOperationNoticeBox({
  pendingOperation,
  checkboxId,
  checked,
  onChange,
}: {
  pendingOperation: TrackedPendingOperationSummary;
  checkboxId: string;
  checked: boolean;
  onChange: (nextChecked: boolean) => void;
}) {
  const [reconcileState, reconcileAction, isReconciling] = useActionState(
    reconcileMfaOperationAction,
    INITIAL_AUTH_STATE,
  );

  return (
    <div
      data-testid="mfa-pending-factor-notice"
      className="space-y-3 rounded-md border border-amber-500/50 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
          aria-hidden="true"
        />
        <div className="space-y-1">
          {!pendingOperation.isSameSession ? (
            <p>
              Ya existe un enrolamiento MFA abierto en otra sesión (estado:{" "}
              <strong className="font-semibold">{pendingOperation.status}</strong>
              ). Completalo en esa sesión o aplicá el procedimiento administrativo
              fuera de banda documentado en{" "}
              <span className="font-mono">docs/SECURITY.md</span>.
            </p>
          ) : pendingOperation.canExplicitDiscard && pendingOperation.factorId ? (
            <p>
              Ya existe un enrolamiento pendiente sin confirmar:{" "}
              <strong className="font-semibold">
                {pendingOperation.friendlyName ?? "Autenticador TOTP"}
              </strong>
              . Si todavía tenés ese código QR abierto en otra pestaña de esta
              sesión, completalo allí. Si lo abandonaste, podés descartarlo
              explícitamente abajo.
            </p>
          ) : (
            <p>
              Existe una operación MFA pendiente en estado{" "}
              <strong className="font-semibold">{pendingOperation.status}</strong>{" "}
              (reconciliaciones: {pendingOperation.reconcileAttempts}/3). Por
              seguridad no se reintenta ni descarta automáticamente.
            </p>
          )}
        </div>
      </div>

      {pendingOperation.canExplicitDiscard && pendingOperation.factorId ? (
        <>
          {checked ? (
            <input
              type="hidden"
              name="discardPendingOperationId"
              value={pendingOperation.operationId}
            />
          ) : null}
          <label
            htmlFor={checkboxId}
            className="flex cursor-pointer items-start gap-2.5 text-xs font-medium"
          >
            <input
              id={checkboxId}
              type="checkbox"
              name="discardPendingFactorId"
              value={pendingOperation.factorId}
              checked={checked}
              onChange={(e) => onChange(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
            />
            <span>
              Confirmar descarte del enrolamiento pendiente abandonado y generar un
              nuevo código QR
            </span>
          </label>
        </>
      ) : null}

      {pendingOperation.canReconcile ? (
        <div className="space-y-2 pt-1">
          <StatusMessage
            status={reconcileState.status}
            message={reconcileState.message}
          />
          <Button
            type="submit"
            formAction={reconcileAction}
            formNoValidate
            name="operationId"
            value={pendingOperation.operationId}
            variant="outline"
            size="sm"
            disabled={isReconciling}
            className="touch-manipulation"
          >
            {isReconciling
              ? "Reconciliando estado…"
              : "Reconciliar estado con el proveedor"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Panel independiente de recuperación/reconciliación MFA (MEDIUM-02).
 * Se muestra incluso cuando el proveedor ya reporta 2 factores TOTP verificados,
 * separando la reconciliación de una operación pendiente de la capacidad de agregar
 * un nuevo autenticador.
 */
export function MfaOperationRecoveryCard({
  pendingOperation,
}: {
  pendingOperation: TrackedPendingOperationSummary;
}) {
  const [reconcileState, reconcileAction, isReconciling] = useActionState(
    reconcileMfaOperationAction,
    INITIAL_AUTH_STATE,
  );

  return (
    <div
      data-testid="mfa-operation-recovery-card"
      className="space-y-3 rounded-lg border border-amber-500/50 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle
          className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
          aria-hidden="true"
        />
        <div className="space-y-1">
          <p className="font-semibold">
            Operación MFA pendiente de cierre o reconciliación
          </p>
          {!pendingOperation.isSameSession ? (
            <p>
              Existe una operación MFA abierta en otra sesión (estado:{" "}
              <strong className="font-semibold">{pendingOperation.status}</strong>
              ). Completala desde esa sesión o aplicá la cuarentena y resolución
              administrativa en dos pasos documentada en{" "}
              <span className="font-mono">docs/SECURITY.md</span>.
            </p>
          ) : (
            <p>
              Detectamos una operación MFA abierta en estado{" "}
              <strong className="font-semibold">{pendingOperation.status}</strong>{" "}
              (reconciliaciones: {pendingOperation.reconcileAttempts}/3). Podés
              reconciliar su estado con el proveedor sin agregar nuevos
              autenticadores.
            </p>
          )}
        </div>
      </div>

      {pendingOperation.canReconcile ? (
        <form action={reconcileAction} className="space-y-2 pt-1" noValidate>
          <input
            type="hidden"
            name="operationId"
            value={pendingOperation.operationId}
          />
          <StatusMessage
            status={reconcileState.status}
            message={reconcileState.message}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={isReconciling}
            className="touch-manipulation"
          >
            {isReconciling
              ? "Reconciliando estado…"
              : "Reconciliar estado con el proveedor"}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

export function ExternalOrphanNoticeBox({ count }: { count: number }) {
  return (
    <div
      role="alert"
      data-testid="mfa-external-orphan-notice"
      className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs leading-relaxed text-destructive"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p>
        Detectamos {count} factor{count === 1 ? "" : "es"} MFA pendiente
        {count === 1 ? "" : "s"} creado{count === 1 ? "" : "s"} fuera de Turnos
        Bahía. Por seguridad, la plataforma no adopta ni descarta factores
        huérfanos externos automáticamente; regularizalo mediante el procedimiento
        administrativo de <span className="font-mono">docs/SECURITY.md</span>.
      </p>
    </div>
  );
}

function EnrollmentSecretPanel({
  qrCode,
  secret,
  friendlyName,
}: {
  qrCode: string;
  secret: string;
  friendlyName: string;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopySecret() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-4 rounded-lg border border-border bg-card p-5">
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">
          Dispositivo: {friendlyName}
        </p>
        <p className="text-xs text-muted-foreground">
          Escaneá el código QR con Google Authenticator, Authy, 1Password o
          cualquier app compatible con TOTP. No compartas ni guardes capturas de
          este secreto.
        </p>
      </div>

      <div className="flex justify-center rounded-md border border-border bg-white p-4">
        <Image
          src={qrCode}
          alt="Código QR para vincular tu aplicación autenticadora de dos pasos"
          width={200}
          height={200}
          unoptimized
          className="h-48 w-48"
        />
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">
          Clave manual (si no podés escanear el QR):
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <code
            data-testid="mfa-manual-secret"
            className="flex-1 rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs break-all text-foreground select-all"
          >
            {secret}
          </code>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopySecret}
            className="touch-manipulation"
          >
            {copied ? (
              <>
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>Copiada</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Copiar</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Formulario en 2 pasos para enrolamiento inicial obligatorio de MFA TOTP (`/mfa/enrolar`).
 * Si existe un factor `unverified` abandonado, exige confirmación explícita para descartarlo (HIGH-01).
 */
export function InitialTotpEnrollmentForm({
  nextPath,
  initialPendingOperation = null,
  externalOrphanCount = 0,
}: {
  nextPath: string;
  initialPendingOperation?: TrackedPendingOperationSummary | null;
  externalOrphanCount?: number;
}) {
  const [startState, startAction, isStarting] = useActionState(
    startInitialTotpEnrollmentAction,
    INITIAL_ENROLL_STATE,
  );
  const [verifyState, verifyAction, isVerifying] = useActionState(
    verifyInitialTotpEnrollmentAction,
    INITIAL_AUTH_STATE,
  );
  const [friendlyName, setFriendlyName] = useState("Autenticador principal");
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const activeEnrollment =
    startState.status === "enrolled" ? startState.enrollment : undefined;
  const pendingOperation =
    startState.pendingOperation ?? initialPendingOperation;

  if (!activeEnrollment) {
    return (
      <form action={startAction} className="space-y-4" noValidate>
        <StatusMessage
          status={startState.status}
          message={startState.message}
        />

        {pendingOperation ? (
          <PendingOperationNoticeBox
            pendingOperation={pendingOperation}
            checkboxId="mfa-initial-discard-pending"
            checked={confirmDiscard}
            onChange={setConfirmDiscard}
          />
        ) : externalOrphanCount > 0 ? (
          <ExternalOrphanNoticeBox count={externalOrphanCount} />
        ) : null}

        <div>
          <Label htmlFor="mfa-initial-friendly-name">
            Nombre del dispositivo (opcional)
          </Label>
          <Input
            id="mfa-initial-friendly-name"
            name="friendlyName"
            type="text"
            autoComplete="off"
            maxLength={40}
            value={friendlyName}
            onChange={(e) => setFriendlyName(e.target.value)}
            placeholder="Ej. Teléfono personal"
            aria-invalid={Boolean(startState.fieldErrors?.friendlyName)}
            aria-describedby={
              startState.fieldErrors?.friendlyName
                ? "mfa-initial-name-error"
                : undefined
            }
            className="mt-1.5"
          />
          <FieldError
            id="mfa-initial-name-error"
            message={startState.fieldErrors?.friendlyName}
          />
        </div>

        <div>
          <Label htmlFor="mfa-initial-password">Contraseña actual</Label>
          <Input
            id="mfa-initial-password"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            placeholder="Confirmá tu contraseña para continuar…"
            aria-invalid={Boolean(startState.fieldErrors?.currentPassword)}
            aria-describedby={
              startState.fieldErrors?.currentPassword
                ? "mfa-initial-password-error"
                : undefined
            }
            className="mt-1.5"
          />
          <FieldError
            id="mfa-initial-password-error"
            message={startState.fieldErrors?.currentPassword}
          />
        </div>

        <Button
          type="submit"
          size="lg"
          disabled={isStarting}
          className="w-full touch-manipulation"
        >
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>
            {isStarting ? "Generando código QR…" : "Generar código QR"}
          </span>
        </Button>
      </form>
    );
  }

  return (
    <div className="space-y-5">
      <StatusMessage
        status={verifyState.message ? verifyState.status : startState.status}
        message={verifyState.message ?? startState.message}
      />

      <EnrollmentSecretPanel
        qrCode={activeEnrollment.qrCode}
        secret={activeEnrollment.secret}
        friendlyName={activeEnrollment.friendlyName}
      />

      <form action={verifyAction} className="space-y-4" noValidate>
        <input
          type="hidden"
          name="operationId"
          value={activeEnrollment.operationId}
        />
        <input
          type="hidden"
          name="factorId"
          value={activeEnrollment.factorId}
        />
        <input type="hidden" name="next" value={nextPath} />

        <div>
          <Label htmlFor="mfa-initial-code">Código de 6 dígitos</Label>
          <Input
            id="mfa-initial-code"
            name="code"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            autoComplete="one-time-code"
            spellCheck={false}
            required
            placeholder="000000"
            aria-invalid={Boolean(verifyState.fieldErrors?.code)}
            aria-describedby={
              verifyState.fieldErrors?.code
                ? "mfa-initial-code-error"
                : undefined
            }
            className="mt-1.5 font-mono text-base tracking-[0.25em]"
          />
          <FieldError
            id="mfa-initial-code-error"
            message={verifyState.fieldErrors?.code}
          />
        </div>

        <Button
          type="submit"
          size="lg"
          disabled={isVerifying}
          className="w-full touch-manipulation"
        >
          <KeyRound className="h-4 w-4" aria-hidden="true" />
          <span>
            {isVerifying
              ? "Verificando código…"
              : "Activar segundo factor e ingresar"}
          </span>
        </Button>
      </form>
    </div>
  );
}

/**
 * Formulario de desafío TOTP (`/mfa/verificar`) para elevar una sesión `platform_admin`
 * de `AAL1` a `AAL2`.
 */
export function TotpChallengeForm({
  factors,
  nextPath,
}: {
  factors: readonly ClientSafeFactorOption[];
  nextPath: string;
}) {
  const [state, formAction, isPending] = useActionState(
    verifyTotpChallengeAction,
    INITIAL_AUTH_STATE,
  );
  const [selectedFactorId, setSelectedFactorId] = useState(
    factors[0]?.id ?? "",
  );
  const [code, setCode] = useState("");

  return (
    <form
      action={formAction}
      data-testid="mfa-challenge-form"
      aria-busy={isPending}
      className="space-y-4"
      noValidate
    >
      <input type="hidden" name="next" value={nextPath} />
      <input type="hidden" name="factorId" value={selectedFactorId} />
      <StatusMessage status={state.status} message={state.message} />

      {factors.length > 1 ? (
        <fieldset disabled={isPending} className="space-y-2">
          <legend className="text-sm font-medium text-foreground">
            Elegí el autenticador a usar
          </legend>
          <div className="space-y-2">
            {factors.map((factor) => (
              <label
                key={factor.id}
                className={
                  isPending
                    ? "flex cursor-not-allowed items-center gap-3 rounded-md border border-border bg-card px-3.5 py-2.5 text-sm text-foreground opacity-60 touch-manipulation"
                    : "flex cursor-pointer items-center gap-3 rounded-md border border-border bg-card px-3.5 py-2.5 text-sm text-foreground hover:bg-secondary/60 touch-manipulation"
                }
              >
                <input
                  type="radio"
                  name="factorChoice"
                  value={factor.id}
                  checked={selectedFactorId === factor.id}
                  disabled={isPending}
                  onChange={() => {
                    if (!isPending) {
                      setSelectedFactorId(factor.id);
                    }
                  }}
                  className="h-4 w-4 accent-primary"
                />
                <span className="font-medium">{factor.friendlyName}</span>
              </label>
            ))}
          </div>
          <FieldError
            id="mfa-challenge-factor-error"
            message={state.fieldErrors?.factorId}
          />
        </fieldset>
      ) : factors[0] ? (
        <p className="text-xs text-muted-foreground">
          Autenticador activo:{" "}
          <span className="font-medium text-foreground">
            {factors[0].friendlyName}
          </span>
        </p>
      ) : null}

      <div>
        <Label htmlFor="mfa-challenge-code">
          Código de verificación (6 dígitos)
        </Label>
        <Input
          id="mfa-challenge-code"
          name="code"
          type="text"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
          autoComplete="one-time-code"
          spellCheck={false}
          required
          value={code}
          readOnly={isPending}
          aria-disabled={isPending || undefined}
          onChange={(event) => {
            if (!isPending) {
              setCode(event.target.value);
            }
          }}
          placeholder="000000"
          aria-invalid={Boolean(state.fieldErrors?.code)}
          aria-describedby={
            state.fieldErrors?.code ? "mfa-challenge-code-error" : undefined
          }
          className={
            isPending
              ? "mt-1.5 cursor-not-allowed font-mono text-base tracking-[0.25em] opacity-60"
              : "mt-1.5 font-mono text-base tracking-[0.25em]"
          }
        />
        <FieldError
          id="mfa-challenge-code-error"
          message={state.fieldErrors?.code}
        />
      </div>

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="w-full touch-manipulation"
      >
        <KeyRound className="h-4 w-4" aria-hidden="true" />
        <span>
          {isPending ? "Verificando…" : "Verificar y acceder al panel"}
        </span>
      </Button>
    </form>
  );
}

/**
 * Desafío TOTP previo en `/recuperar/nueva-clave` cuando la cuenta en recuperación
 * tiene MFA activo (MEDIUM-02, preservando ADR-015 sin consumir aún la autorización).
 */
export function RecoveryTotpChallengeForm({
  factors,
}: {
  factors: readonly ClientSafeFactorOption[];
}) {
  const [state, formAction, isPending] = useActionState(
    verifyRecoveryTotpChallengeAction,
    INITIAL_AUTH_STATE,
  );
  const [selectedFactorId, setSelectedFactorId] = useState(
    factors[0]?.id ?? "",
  );

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <div className="rounded-md border border-border bg-secondary/50 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        Tu cuenta tiene verificación en dos pasos activa. Confirmá tu código TOTP
        para continuar con el cambio de contraseña; tus autenticadores seguirán
        activos después de recuperarla.
      </div>

      <StatusMessage status={state.status} message={state.message} />

      {factors.length > 1 ? (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-foreground">
            Elegí el autenticador a usar
          </legend>
          <div className="space-y-2">
            {factors.map((factor) => (
              <label
                key={factor.id}
                className="flex cursor-pointer items-center gap-3 rounded-md border border-border bg-card px-3.5 py-2.5 text-sm text-foreground hover:bg-secondary/60"
              >
                <input
                  type="radio"
                  name="factorId"
                  value={factor.id}
                  checked={selectedFactorId === factor.id}
                  onChange={() => setSelectedFactorId(factor.id)}
                  className="h-4 w-4 accent-primary"
                />
                <span className="font-medium">{factor.friendlyName}</span>
              </label>
            ))}
          </div>
          <FieldError
            id="mfa-recovery-factor-error"
            message={state.fieldErrors?.factorId}
          />
        </fieldset>
      ) : (
        <>
          <input type="hidden" name="factorId" value={factors[0]?.id ?? ""} />
          {factors[0] ? (
            <p className="text-xs text-muted-foreground">
              Autenticador activo:{" "}
              <span className="font-medium text-foreground">
                {factors[0].friendlyName}
              </span>
            </p>
          ) : null}
        </>
      )}

      <div>
        <Label htmlFor="mfa-recovery-code">
          Código de verificación (6 dígitos)
        </Label>
        <Input
          id="mfa-recovery-code"
          name="code"
          type="text"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
          autoComplete="one-time-code"
          spellCheck={false}
          required
          placeholder="000000"
          aria-invalid={Boolean(state.fieldErrors?.code)}
          aria-describedby={
            state.fieldErrors?.code ? "mfa-recovery-code-error" : undefined
          }
          className="mt-1.5 font-mono text-base tracking-[0.25em]"
        />
        <FieldError
          id="mfa-recovery-code-error"
          message={state.fieldErrors?.code}
        />
      </div>

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="w-full touch-manipulation"
      >
        <KeyRound className="h-4 w-4" aria-hidden="true" />
        <span>
          {isPending ? "Verificando código…" : "Confirmar código y continuar"}
        </span>
      </Button>
    </form>
  );
}

/**
 * Formulario desde `/admin` (solo AAL2 + verificación MFA reciente + contraseña actual)
 * para registrar un segundo autenticador TOTP independiente de respaldo (HIGH-01, HIGH-02, HIGH-03).
 */
export function BackupTotpEnrollmentForm({
  initialPendingOperation = null,
  externalOrphanCount = 0,
}: {
  initialPendingOperation?: TrackedPendingOperationSummary | null;
  externalOrphanCount?: number;
}) {
  const [startState, startAction, isStarting] = useActionState(
    startBackupTotpEnrollmentAction,
    INITIAL_ENROLL_STATE,
  );
  const [verifyState, verifyAction, isVerifying] = useActionState(
    verifyBackupTotpEnrollmentAction,
    INITIAL_AUTH_STATE,
  );
  const [friendlyName, setFriendlyName] = useState("Autenticador de respaldo");
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  if (verifyState.status === "success") {
    return (
      <StatusMessage status={verifyState.status} message={verifyState.message} />
    );
  }

  const activeEnrollment =
    startState.status === "enrolled" ? startState.enrollment : undefined;
  const pendingOperation =
    startState.pendingOperation ?? initialPendingOperation;

  if (!activeEnrollment) {
    return (
      <form action={startAction} className="space-y-4" noValidate>
        <StatusMessage
          status={startState.status}
          message={startState.message}
        />

        {pendingOperation ? (
          <PendingOperationNoticeBox
            pendingOperation={pendingOperation}
            checkboxId="mfa-backup-discard-pending"
            checked={confirmDiscard}
            onChange={setConfirmDiscard}
          />
        ) : externalOrphanCount > 0 ? (
          <ExternalOrphanNoticeBox count={externalOrphanCount} />
        ) : null}

        <div>
          <Label htmlFor="mfa-backup-friendly-name">
            Nombre del dispositivo de respaldo
          </Label>
          <Input
            id="mfa-backup-friendly-name"
            name="friendlyName"
            type="text"
            autoComplete="off"
            maxLength={40}
            value={friendlyName}
            onChange={(e) => setFriendlyName(e.target.value)}
            placeholder="Ej. Dispositivo secundario"
            aria-invalid={Boolean(startState.fieldErrors?.friendlyName)}
            aria-describedby={
              startState.fieldErrors?.friendlyName
                ? "mfa-backup-name-error"
                : undefined
            }
            className="mt-1.5"
          />
          <FieldError
            id="mfa-backup-name-error"
            message={startState.fieldErrors?.friendlyName}
          />
        </div>

        <div>
          <Label htmlFor="mfa-backup-password">
            Confirmá tu contraseña actual
          </Label>
          <Input
            id="mfa-backup-password"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            placeholder="Ingresá tu contraseña actual…"
            aria-invalid={Boolean(startState.fieldErrors?.currentPassword)}
            aria-describedby={
              startState.fieldErrors?.currentPassword
                ? "mfa-backup-password-error"
                : undefined
            }
            className="mt-1.5"
          />
          <FieldError
            id="mfa-backup-password-error"
            message={startState.fieldErrors?.currentPassword}
          />
        </div>

        <Button
          type="submit"
          variant="outline"
          disabled={isStarting}
          className="w-full touch-manipulation sm:w-auto"
        >
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>
            {isStarting
              ? "Generando respaldo…"
              : "Registrar autenticador de respaldo"}
          </span>
        </Button>
      </form>
    );
  }

  return (
    <div className="space-y-5">
      <StatusMessage
        status={verifyState.message ? verifyState.status : startState.status}
        message={verifyState.message ?? startState.message}
      />

      <EnrollmentSecretPanel
        qrCode={activeEnrollment.qrCode}
        secret={activeEnrollment.secret}
        friendlyName={activeEnrollment.friendlyName}
      />

      <form action={verifyAction} className="space-y-4" noValidate>
        <input
          type="hidden"
          name="operationId"
          value={activeEnrollment.operationId}
        />
        <input
          type="hidden"
          name="factorId"
          value={activeEnrollment.factorId}
        />

        <div>
          <Label htmlFor="mfa-backup-code">
            Código de 6 dígitos del dispositivo de respaldo
          </Label>
          <Input
            id="mfa-backup-code"
            name="code"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            autoComplete="one-time-code"
            spellCheck={false}
            required
            placeholder="000000"
            aria-invalid={Boolean(verifyState.fieldErrors?.code)}
            aria-describedby={
              verifyState.fieldErrors?.code
                ? "mfa-backup-code-error"
                : undefined
            }
            className="mt-1.5 font-mono text-base tracking-[0.25em]"
          />
          <FieldError
            id="mfa-backup-code-error"
            message={verifyState.fieldErrors?.code}
          />
        </div>

        <Button
          type="submit"
          disabled={isVerifying}
          className="w-full touch-manipulation sm:w-auto"
        >
          <KeyRound className="h-4 w-4" aria-hidden="true" />
          <span>
            {isVerifying
              ? "Activando respaldo…"
              : "Confirmar autenticador de respaldo"}
          </span>
        </Button>
      </form>
    </div>
  );
}
