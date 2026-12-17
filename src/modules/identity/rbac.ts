import type { PlatformRole } from "@/db/schema/profiles";

export type AuthenticatorAssuranceLevel = "aal1" | "aal2";

/**
 * Estado verificado del segundo factor en servidor (MEDIUM-01 / ADR-017):
 * - `not_applicable`: cuenta no administrativa (`user`).
 * - `confirmed_none`: ausencia confirmada de factores TOTP verificados por Supabase Auth.
 * - `confirmed_enrolled`: presencia confirmada de 1..2 factores TOTP verificados consistentes.
 * - `unknown`: error o indeterminación del proveedor (bloquea toda operación admin y mutación MFA).
 * - `inconsistent`: bloqueo persistente en `private.mfa_operations` (`blocked_inconsistent`) o
 *   más de 2 factores verificados en GoTrue (fail-closed hasta resolución administrativa fuera de banda).
 */
export type AccountMfaState =
  | "not_applicable"
  | "confirmed_none"
  | "confirmed_enrolled"
  | "unknown"
  | "inconsistent";

export interface AccountIdentity {
  readonly userId: string;
  readonly platformRole: PlatformRole;
  readonly aal: AuthenticatorAssuranceLevel;
  readonly mfaState: AccountMfaState;
  readonly hasVerifiedTotpFactor: boolean;
  readonly mfaVerifiedAtUnixSec: number | null;
}

export interface EstablishmentMembershipContext {
  readonly establishmentId: bigint;
  readonly role: "owner" | "staff";
  readonly professionalId: bigint | null;
  readonly isActive: boolean;
}

export interface ClientPortalIdentityContext {
  readonly clientIdentityId: bigint;
  readonly verifiedVia: "dni_otp_session" | "verified_account_link";
}

/**
 * Contexto de elegibilidad comercial derivado EXCLUSIVAMENTE en servidor desde
 * PostgreSQL (`establishments` + `plans` a partir de Fase 2.3/5B).
 * Nunca aceptar ni construir estos campos a partir de parámetros del frontend (HIGH-02).
 */
export interface EstablishmentCommercialContext {
  readonly establishmentId: bigint;
  readonly planAllowsDeposits: boolean;
  readonly moderationStatus:
    | "approved"
    | "pending_review"
    | "rejected"
    | "suspended";
}

/**
 * Actor de autorización con las dimensiones estrictamente separadas (HIGH-02 / MEDIUM-02):
 * - `account`: identidad de cuenta Supabase + rol global (`platform_role`) + `aal` + `mfaState`
 * - `membership`: membresía verificada de establecimiento/agenda para el recurso
 * - `clientIdentity`: identidad verificada DNI+correo del portal de clientes
 * Si todas son `null`, el actor es un visitante anónimo (`public_guest`).
 * Un profesional puede operar legítimamente como cliente mediante un contexto independiente
 * (`membership: null`, `clientIdentity` verificado), nunca combinando ambos contextos a la vez.
 */
export interface AuthorizationActor {
  readonly account: AccountIdentity | null;
  readonly membership: EstablishmentMembershipContext | null;
  readonly clientIdentity: ClientPortalIdentityContext | null;
}

export interface AuthorizationResource {
  readonly ownerUserId?: string;
  readonly establishmentId?: bigint;
  readonly professionalId?: bigint;
  readonly clientIdentityId?: bigint;
  readonly commercialContext?: EstablishmentCommercialContext;
}

export type AuthorizationAction =
  | "directory.read"
  | "booking.create_online"
  | "portal.otp.request"
  | "portal.bookings.read"
  | "portal.bookings.manage"
  | "portal.credits.read"
  | "portal.credits.redeem"
  | "account.profile.read"
  | "account.profile.update"
  | "account.password.change"
  | "agenda.manage_own"
  | "booking.manage_as_professional"
  | "establishment.catalog.manage"
  | "establishment.professionals.manage"
  | "establishment.clients.manage"
  | "establishment.mp.connect"
  | "admin.mfa.enroll_initial"
  | "admin.mfa.verify_challenge"
  | "admin.mfa.reconcile"
  | "admin.mfa.list"
  | "admin.mfa.enroll_backup"
  | "admin.panel.access"
  | "admin.establishments.moderate"
  | "admin.categories.manage"
  | "admin.plans.assign"
  | "admin.incidents.manage"
  | "admin.audit.read"
  | "admin.support.client_records.read";

export type AuthorizationDenyReason =
  | "UNAUTHENTICATED"
  | "FORBIDDEN_ROLE"
  | "INCOMPATIBLE_CONTEXT"
  | "MFA_STATE_UNKNOWN"
  | "MFA_STATE_INCONSISTENT"
  | "MFA_ENROLLMENT_REQUIRED"
  | "MFA_AAL2_REQUIRED"
  | "MFA_ALREADY_ENROLLED"
  | "PLAN_NOT_ELIGIBLE"
  | "ESTABLISHMENT_NOT_APPROVED"
  | "SCOPE_MISMATCH"
  | "MISSING_CONTEXT"
  | "DENIED_BY_DEFAULT";

export type AuthorizationDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: AuthorizationDenyReason };

export class AuthorizationError extends Error {
  readonly action: AuthorizationAction;
  readonly reason: AuthorizationDenyReason;

  constructor(action: AuthorizationAction, reason: AuthorizationDenyReason) {
    super(`Acceso denegado para ${action} (${reason})`);
    this.name = "AuthorizationError";
    this.action = action;
    this.reason = reason;
  }
}

function allow(): AuthorizationDecision {
  return { allowed: true };
}

function deny(reason: AuthorizationDenyReason): AuthorizationDecision {
  return { allowed: false, reason };
}

/**
 * Valida la consistencia estructural del actor antes de evaluar cualquier permiso (HIGH-02).
 * Rechaza toda combinación de identidades incompatibles (administrativa, comercial y cliente)
 * sin impedir que un profesional opere como cliente usando un contexto independiente
 * (`membership: null` + `clientIdentity` verificado).
 */
export function validateActorContext(
  actor: AuthorizationActor,
): AuthorizationDecision {
  // Una membresía de establecimiento exige siempre cuenta autenticada verificada
  if (actor.membership !== null && actor.account === null) {
    return deny("INCOMPATIBLE_CONTEXT");
  }

  // Una cuenta platform_admin jamás se combina con membresías comerciales ni identidad de portal cliente
  if (
    actor.account?.platformRole === "platform_admin" &&
    (actor.membership !== null || actor.clientIdentity !== null)
  ) {
    return deny("INCOMPATIBLE_CONTEXT");
  }

  // Un vínculo de cuenta del portal exige cuenta regular ('user') autenticada
  if (
    actor.clientIdentity?.verifiedVia === "verified_account_link" &&
    (actor.account === null || actor.account.platformRole !== "user")
  ) {
    return deny("INCOMPATIBLE_CONTEXT");
  }

  // Contexto comercial de establecimiento e identidad de portal cliente no pueden mezclarse
  // en la misma evaluación de autorización; cada flujo construye su contexto independiente.
  if (actor.membership !== null && actor.clientIdentity !== null) {
    return deny("INCOMPATIBLE_CONTEXT");
  }

  return allow();
}

/**
 * Evalúa por separado la elegibilidad comercial/moderación requerida para vincular
 * Mercado Pago y aceptar política de señas (HIGH-02, SECURITY.md §1 y §2).
 * Falla cerrado ante ausencia de contexto comercial o discrepancia de `establishmentId`.
 */
export function evaluateMercadoPagoCommercialEligibility(
  authorizedEstablishmentId: bigint,
  commercial: EstablishmentCommercialContext | undefined,
): AuthorizationDecision {
  if (!commercial) {
    return deny("MISSING_CONTEXT");
  }
  if (commercial.establishmentId !== authorizedEstablishmentId) {
    return deny("SCOPE_MISMATCH");
  }
  if (commercial.moderationStatus !== "approved") {
    return deny("ESTABLISHMENT_NOT_APPROVED");
  }
  if (!commercial.planAllowsDeposits) {
    return deny("PLAN_NOT_ELIGIBLE");
  }
  return allow();
}

function isVerifiedPlatformAdminAal2(
  account: AccountIdentity | null,
): AuthorizationDecision {
  if (!account) {
    return deny("UNAUTHENTICATED");
  }
  if (account.platformRole !== "platform_admin") {
    return deny("FORBIDDEN_ROLE");
  }
  if (account.mfaState === "inconsistent") {
    return deny("MFA_STATE_INCONSISTENT");
  }
  if (
    account.mfaState === "unknown" ||
    account.mfaState === "not_applicable"
  ) {
    return deny("MFA_STATE_UNKNOWN");
  }
  if (
    account.mfaState !== "confirmed_enrolled" ||
    !account.hasVerifiedTotpFactor
  ) {
    return deny("MFA_ENROLLMENT_REQUIRED");
  }
  if (account.aal !== "aal2") {
    return deny("MFA_AAL2_REQUIRED");
  }
  return allow();
}

function hasActiveOwnerMembership(
  actor: AuthorizationActor,
  establishmentId: bigint | undefined,
): AuthorizationDecision {
  if (!actor.account) {
    return deny("UNAUTHENTICATED");
  }
  if (actor.account.platformRole === "platform_admin") {
    return deny("FORBIDDEN_ROLE");
  }
  if (establishmentId === undefined || !actor.membership) {
    return deny("MISSING_CONTEXT");
  }
  if (!actor.membership.isActive || actor.membership.role !== "owner") {
    return deny("FORBIDDEN_ROLE");
  }
  if (actor.membership.establishmentId !== establishmentId) {
    return deny("SCOPE_MISMATCH");
  }
  return allow();
}

/**
 * Motor centralizado RBAC estrictamente deny-by-default (SECURITY.md §2, HIGH-02, MEDIUM-01).
 * Función pura y determinista sin I/O; toda decisión exige contexto verificable y coherente.
 */
export function evaluateAuthorization(
  actor: AuthorizationActor,
  action: AuthorizationAction,
  resource: AuthorizationResource = {},
): AuthorizationDecision {
  const contextValidation = validateActorContext(actor);
  if (!contextValidation.allowed) {
    return contextValidation;
  }

  switch (action) {
    case "directory.read":
      return allow();

    case "booking.create_online":
      // Según SECURITY.md §2, platform_admin no crea reservas online desde su cuenta administrativa
      if (actor.account?.platformRole === "platform_admin") {
        return deny("FORBIDDEN_ROLE");
      }
      return allow();

    case "portal.otp.request":
      if (actor.account?.platformRole === "platform_admin") {
        return deny("FORBIDDEN_ROLE");
      }
      if (actor.membership !== null) {
        return deny("FORBIDDEN_ROLE");
      }
      return allow();

    case "portal.bookings.read":
    case "portal.bookings.manage":
    case "portal.credits.read":
    case "portal.credits.redeem": {
      if (
        actor.account?.platformRole === "platform_admin" ||
        actor.membership !== null
      ) {
        return deny("FORBIDDEN_ROLE");
      }
      if (!actor.clientIdentity) {
        return deny("UNAUTHENTICATED");
      }
      if (resource.clientIdentityId === undefined) {
        return deny("MISSING_CONTEXT");
      }
      if (actor.clientIdentity.clientIdentityId !== resource.clientIdentityId) {
        return deny("SCOPE_MISMATCH");
      }
      return allow();
    }

    case "account.profile.read":
    case "account.profile.update":
    case "account.password.change": {
      if (!actor.account) {
        return deny("UNAUTHENTICATED");
      }
      if (!resource.ownerUserId) {
        return deny("MISSING_CONTEXT");
      }
      if (
        actor.account.userId.toLowerCase() !==
        resource.ownerUserId.toLowerCase()
      ) {
        return deny("SCOPE_MISMATCH");
      }
      return allow();
    }

    case "agenda.manage_own":
    case "booking.manage_as_professional": {
      if (!actor.account) {
        return deny("UNAUTHENTICATED");
      }
      if (actor.account.platformRole === "platform_admin") {
        return deny("FORBIDDEN_ROLE");
      }
      if (
        !actor.membership ||
        resource.establishmentId === undefined ||
        resource.professionalId === undefined
      ) {
        return deny("MISSING_CONTEXT");
      }
      if (!actor.membership.isActive) {
        return deny("FORBIDDEN_ROLE");
      }
      if (actor.membership.establishmentId !== resource.establishmentId) {
        return deny("SCOPE_MISMATCH");
      }
      if (actor.membership.role === "owner") {
        return allow();
      }
      if (actor.membership.role === "staff") {
        if (actor.membership.professionalId === null) {
          return deny("MISSING_CONTEXT");
        }
        return actor.membership.professionalId === resource.professionalId
          ? allow()
          : deny("SCOPE_MISMATCH");
      }
      return deny("DENIED_BY_DEFAULT");
    }

    case "establishment.catalog.manage":
    case "establishment.professionals.manage":
    case "establishment.clients.manage":
      return hasActiveOwnerMembership(actor, resource.establishmentId);

    case "establishment.mp.connect": {
      // Capa 1: permiso RBAC de dueño activo sobre su propio establecimiento
      const rbacDecision = hasActiveOwnerMembership(
        actor,
        resource.establishmentId,
      );
      if (!rbacDecision.allowed) {
        return rbacDecision;
      }
      // Capa 2: elegibilidad comercial (Plan Ilimitado + local aprobado) ligada al mismo establishmentId
      return evaluateMercadoPagoCommercialEligibility(
        resource.establishmentId!,
        resource.commercialContext,
      );
    }

    // MEDIUM-01 / HIGH-02: enrolamiento inicial permitido SOLO con ausencia CONFIRMADA de factores;
    // estado 'unknown' bloquea toda mutación MFA y 'confirmed_enrolled' bloquea reinicio desde AAL1.
    case "admin.mfa.enroll_initial": {
      if (!actor.account) {
        return deny("UNAUTHENTICATED");
      }
      if (actor.account.platformRole !== "platform_admin") {
        return deny("FORBIDDEN_ROLE");
      }
      if (actor.account.mfaState === "inconsistent") {
        return deny("MFA_STATE_INCONSISTENT");
      }
      if (
        actor.account.mfaState === "unknown" ||
        actor.account.mfaState === "not_applicable"
      ) {
        return deny("MFA_STATE_UNKNOWN");
      }
      if (
        actor.account.mfaState === "confirmed_enrolled" ||
        actor.account.hasVerifiedTotpFactor
      ) {
        return deny("MFA_ALREADY_ENROLLED");
      }
      return allow();
    }

    case "admin.mfa.verify_challenge": {
      if (!actor.account) {
        return deny("UNAUTHENTICATED");
      }
      if (actor.account.platformRole !== "platform_admin") {
        return deny("FORBIDDEN_ROLE");
      }
      if (actor.account.mfaState === "inconsistent") {
        return deny("MFA_STATE_INCONSISTENT");
      }
      if (
        actor.account.mfaState === "unknown" ||
        actor.account.mfaState === "not_applicable"
      ) {
        return deny("MFA_STATE_UNKNOWN");
      }
      if (
        actor.account.mfaState !== "confirmed_enrolled" ||
        !actor.account.hasVerifiedTotpFactor
      ) {
        return deny("MFA_ENROLLMENT_REQUIRED");
      }
      return allow();
    }

    case "admin.mfa.reconcile": {
      if (!actor.account) {
        return deny("UNAUTHENTICATED");
      }
      if (actor.account.platformRole !== "platform_admin") {
        return deny("FORBIDDEN_ROLE");
      }
      if (actor.account.mfaState === "inconsistent") {
        return deny("MFA_STATE_INCONSISTENT");
      }
      if (
        actor.account.mfaState === "unknown" ||
        actor.account.mfaState === "not_applicable"
      ) {
        return deny("MFA_STATE_UNKNOWN");
      }
      // Enrolamiento inicial todavía sin factor verificado: permitido desde AAL1 en /mfa/enrolar.
      if (actor.account.mfaState === "confirmed_none") {
        return allow();
      }
      // Con 1 o 2 factores verificados (MEDIUM-02): permitido únicamente con sesión AAL2 verificada.
      if (!actor.account.hasVerifiedTotpFactor) {
        return deny("MFA_ENROLLMENT_REQUIRED");
      }
      if (actor.account.aal !== "aal2") {
        return deny("MFA_AAL2_REQUIRED");
      }
      return allow();
    }

    case "admin.mfa.list": {
      if (!actor.account) {
        return deny("UNAUTHENTICATED");
      }
      if (actor.account.platformRole !== "platform_admin") {
        return deny("FORBIDDEN_ROLE");
      }
      if (actor.account.mfaState === "inconsistent") {
        return deny("MFA_STATE_INCONSISTENT");
      }
      if (
        actor.account.mfaState === "unknown" ||
        actor.account.mfaState === "not_applicable"
      ) {
        return deny("MFA_STATE_UNKNOWN");
      }
      return allow();
    }

    case "admin.mfa.enroll_backup":
    case "admin.panel.access":
    case "admin.establishments.moderate":
    case "admin.categories.manage":
    case "admin.plans.assign":
    case "admin.incidents.manage":
    case "admin.audit.read":
    case "admin.support.client_records.read":
      return isVerifiedPlatformAdminAal2(actor.account);

    default: {
      const _exhaustive: never = action;
      void _exhaustive;
      return deny("DENIED_BY_DEFAULT");
    }
  }
}

/**
 * Evalúa autorización y lanza `AuthorizationError` si fue denegada.
 */
export function assertAuthorized(
  actor: AuthorizationActor,
  action: AuthorizationAction,
  resource: AuthorizationResource = {},
): void {
  const decision = evaluateAuthorization(actor, action, resource);
  if (!decision.allowed) {
    throw new AuthorizationError(action, decision.reason);
  }
}
