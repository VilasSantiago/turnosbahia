"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  changePasswordAction,
  updateOwnProfileAction,
  type AuthActionState,
} from "@/modules/identity/actions";

const INITIAL_STATE: AuthActionState = { status: "idle" };

function InlineStatus({ state }: { state: AuthActionState }) {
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

export function ProfileForm({
  initialFullName,
  initialPhone,
}: {
  initialFullName: string;
  initialPhone: string | null;
}) {
  const [state, formAction, isPending] = useActionState(
    updateOwnProfileAction,
    INITIAL_STATE,
  );
  const [fullName, setFullName] = useState(initialFullName);
  const [phone, setPhone] = useState(initialPhone ?? "");

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <InlineStatus state={state} />

      <div>
        <Label htmlFor="profile-full-name">Nombre y apellido</Label>
        <Input
          id="profile-full-name"
          name="fullName"
          type="text"
          autoComplete="name"
          required
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Tu nombre completo…"
          aria-invalid={Boolean(state.fieldErrors?.fullName)}
          aria-describedby={
            state.fieldErrors?.fullName ? "profile-name-error" : undefined
          }
          className="mt-1.5"
        />
        {state.fieldErrors?.fullName ? (
          <p
            id="profile-name-error"
            className="mt-1.5 text-xs text-destructive"
            role="alert"
          >
            {state.fieldErrors.fullName}
          </p>
        ) : null}
      </div>

      <div>
        <Label htmlFor="profile-phone">Teléfono (opcional)</Label>
        <Input
          id="profile-phone"
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Ej. +54 291 400-0000…"
          aria-invalid={Boolean(state.fieldErrors?.phone)}
          aria-describedby={
            state.fieldErrors?.phone ? "profile-phone-error" : undefined
          }
          className="mt-1.5"
        />
        {state.fieldErrors?.phone ? (
          <p
            id="profile-phone-error"
            className="mt-1.5 text-xs text-destructive"
            role="alert"
          >
            {state.fieldErrors.phone}
          </p>
        ) : null}
      </div>

      <Button
        type="submit"
        disabled={isPending}
        className="w-full touch-manipulation sm:w-auto"
      >
        {isPending ? "Guardando datos…" : "Guardar cambios"}
      </Button>
    </form>
  );
}

export function ChangePasswordForm() {
  const [state, formAction, isPending] = useActionState(
    changePasswordAction,
    INITIAL_STATE,
  );

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <InlineStatus state={state} />

      <div>
        <Label htmlFor="current-password">Contraseña actual</Label>
        <Input
          id="current-password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
          placeholder="Ingresá tu contraseña actual…"
          aria-invalid={Boolean(state.fieldErrors?.currentPassword)}
          aria-describedby={
            state.fieldErrors?.currentPassword
              ? "current-password-error"
              : undefined
          }
          className="mt-1.5"
        />
        {state.fieldErrors?.currentPassword ? (
          <p
            id="current-password-error"
            className="mt-1.5 text-xs text-destructive"
            role="alert"
          >
            {state.fieldErrors.currentPassword}
          </p>
        ) : null}
      </div>

      <div>
        <Label htmlFor="change-new-password">Nueva contraseña</Label>
        <Input
          id="change-new-password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          required
          placeholder="Mínimo 10 caracteres con letra y número…"
          aria-invalid={Boolean(state.fieldErrors?.newPassword)}
          aria-describedby={
            state.fieldErrors?.newPassword ? "change-new-error" : undefined
          }
          className="mt-1.5"
        />
        {state.fieldErrors?.newPassword ? (
          <p
            id="change-new-error"
            className="mt-1.5 text-xs text-destructive"
            role="alert"
          >
            {state.fieldErrors.newPassword}
          </p>
        ) : null}
      </div>

      <div>
        <Label htmlFor="change-confirm-password">
          Confirmar nueva contraseña
        </Label>
        <Input
          id="change-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          placeholder="Repetí la nueva contraseña…"
          aria-invalid={Boolean(state.fieldErrors?.confirmPassword)}
          aria-describedby={
            state.fieldErrors?.confirmPassword
              ? "change-confirm-error"
              : undefined
          }
          className="mt-1.5"
        />
        {state.fieldErrors?.confirmPassword ? (
          <p
            id="change-confirm-error"
            className="mt-1.5 text-xs text-destructive"
            role="alert"
          >
            {state.fieldErrors.confirmPassword}
          </p>
        ) : null}
      </div>

      <Button
        type="submit"
        variant="secondary"
        disabled={isPending}
        className="w-full touch-manipulation sm:w-auto"
      >
        {isPending ? "Actualizando contraseña…" : "Cambiar contraseña"}
      </Button>
    </form>
  );
}
