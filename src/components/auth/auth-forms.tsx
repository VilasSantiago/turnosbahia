"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  completePasswordRecoveryAction,
  loginAction,
  registerAction,
  requestPasswordResetAction,
  type AuthActionState,
} from "@/modules/identity/actions";

const INITIAL_STATE: AuthActionState = { status: "idle" };

function StatusBanner({ state }: { state: AuthActionState }) {
  if (!state.message) {
    return null;
  }

  const isError = state.status === "error";
  const isWarning = state.status === "warning";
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
      {state.message}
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

export function LoginForm({ nextPath }: { nextPath: string }) {
  const [state, formAction, isPending] = useActionState(
    loginAction,
    INITIAL_STATE,
  );
  const [email, setEmail] = useState("");

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={nextPath} />
      <StatusBanner state={state} />

      <div>
        <Label htmlFor="login-email">Correo electrónico</Label>
        <Input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="nombre@ejemplo.com…"
          aria-invalid={Boolean(state.fieldErrors?.email)}
          aria-describedby={
            state.fieldErrors?.email ? "login-email-error" : undefined
          }
          className="mt-1.5"
        />
        <FieldError id="login-email-error" message={state.fieldErrors?.email} />
      </div>

      <div>
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="login-password">Contraseña</Label>
          <Link
            href="/recuperar"
            className="text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Olvidé mi contraseña
          </Link>
        </div>
        <Input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          placeholder="Ingresá tu contraseña…"
          aria-invalid={Boolean(state.fieldErrors?.password)}
          aria-describedby={
            state.fieldErrors?.password ? "login-password-error" : undefined
          }
          className="mt-1.5"
        />
        <FieldError
          id="login-password-error"
          message={state.fieldErrors?.password}
        />
      </div>

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="w-full touch-manipulation"
      >
        {isPending ? "Iniciando sesión…" : "Iniciar sesión"}
      </Button>
    </form>
  );
}

export function RegisterForm() {
  const [state, formAction, isPending] = useActionState(
    registerAction,
    INITIAL_STATE,
  );
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <StatusBanner state={state} />

      <div>
        <Label htmlFor="register-full-name">Nombre y apellido</Label>
        <Input
          id="register-full-name"
          name="fullName"
          type="text"
          autoComplete="name"
          required
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Ej. Sofía Gómez…"
          aria-invalid={Boolean(state.fieldErrors?.fullName)}
          aria-describedby={
            state.fieldErrors?.fullName ? "register-name-error" : undefined
          }
          className="mt-1.5"
        />
        <FieldError
          id="register-name-error"
          message={state.fieldErrors?.fullName}
        />
      </div>

      <div>
        <Label htmlFor="register-email">Correo electrónico</Label>
        <Input
          id="register-email"
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="nombre@ejemplo.com…"
          aria-invalid={Boolean(state.fieldErrors?.email)}
          aria-describedby={
            state.fieldErrors?.email ? "register-email-error" : undefined
          }
          className="mt-1.5"
        />
        <FieldError
          id="register-email-error"
          message={state.fieldErrors?.email}
        />
      </div>

      <div>
        <Label htmlFor="register-password">Contraseña</Label>
        <Input
          id="register-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          placeholder="Mínimo 10 caracteres con letra y número…"
          aria-invalid={Boolean(state.fieldErrors?.password)}
          aria-describedby={
            state.fieldErrors?.password
              ? "register-password-help register-password-error"
              : "register-password-help"
          }
          className="mt-1.5"
        />
        <p
          id="register-password-help"
          className="mt-1.5 text-xs text-muted-foreground"
        >
          Usá al menos 10 caracteres combinando letras y números.
        </p>
        <FieldError
          id="register-password-error"
          message={state.fieldErrors?.password}
        />
      </div>

      <div>
        <Label htmlFor="register-confirm-password">Confirmar contraseña</Label>
        <Input
          id="register-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          placeholder="Repetí tu contraseña…"
          aria-invalid={Boolean(state.fieldErrors?.confirmPassword)}
          aria-describedby={
            state.fieldErrors?.confirmPassword
              ? "register-confirm-error"
              : undefined
          }
          className="mt-1.5"
        />
        <FieldError
          id="register-confirm-error"
          message={state.fieldErrors?.confirmPassword}
        />
      </div>

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="w-full touch-manipulation"
      >
        {isPending ? "Creando cuenta…" : "Crear cuenta"}
      </Button>
    </form>
  );
}

export function RequestRecoveryForm() {
  const [state, formAction, isPending] = useActionState(
    requestPasswordResetAction,
    INITIAL_STATE,
  );
  const [email, setEmail] = useState("");

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <StatusBanner state={state} />

      <div>
        <Label htmlFor="recovery-email">Correo electrónico</Label>
        <Input
          id="recovery-email"
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="nombre@ejemplo.com…"
          aria-invalid={Boolean(state.fieldErrors?.email)}
          aria-describedby={
            state.fieldErrors?.email ? "recovery-email-error" : undefined
          }
          className="mt-1.5"
        />
        <FieldError
          id="recovery-email-error"
          message={state.fieldErrors?.email}
        />
      </div>

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="w-full touch-manipulation"
      >
        {isPending ? "Enviando enlace…" : "Enviar enlace de recuperación"}
      </Button>
    </form>
  );
}

export function CompleteRecoveryForm() {
  const [state, formAction, isPending] = useActionState(
    completePasswordRecoveryAction,
    INITIAL_STATE,
  );

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <StatusBanner state={state} />

      <div>
        <Label htmlFor="new-recovery-password">Nueva contraseña</Label>
        <Input
          id="new-recovery-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          placeholder="Mínimo 10 caracteres con letra y número…"
          aria-invalid={Boolean(state.fieldErrors?.password)}
          aria-describedby={
            state.fieldErrors?.password ? "new-recovery-error" : undefined
          }
          className="mt-1.5"
        />
        <FieldError
          id="new-recovery-error"
          message={state.fieldErrors?.password}
        />
      </div>

      <div>
        <Label htmlFor="confirm-recovery-password">
          Confirmar nueva contraseña
        </Label>
        <Input
          id="confirm-recovery-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          placeholder="Repetí tu nueva contraseña…"
          aria-invalid={Boolean(state.fieldErrors?.confirmPassword)}
          aria-describedby={
            state.fieldErrors?.confirmPassword
              ? "confirm-recovery-error"
              : undefined
          }
          className="mt-1.5"
        />
        <FieldError
          id="confirm-recovery-error"
          message={state.fieldErrors?.confirmPassword}
        />
      </div>

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="w-full touch-manipulation"
      >
        {isPending ? "Guardando nueva contraseña…" : "Guardar nueva contraseña"}
      </Button>
    </form>
  );
}
