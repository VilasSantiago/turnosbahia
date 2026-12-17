import { describe, expect, it } from "vitest";
import {
  assertAuthorized,
  AuthorizationError,
  evaluateAuthorization,
  evaluateMercadoPagoCommercialEligibility,
  validateActorContext,
  type AuthorizationAction,
  type AuthorizationActor,
  type EstablishmentCommercialContext,
} from "@/modules/identity/rbac";

const USER_ID_A = "11111111-2222-4333-8444-555555555555";
const USER_ID_B = "22222222-2222-4333-8444-555555555555";
const ADMIN_ID = "99999999-2222-4333-8444-555555555555";

const GUEST_ACTOR: AuthorizationActor = {
  account: null,
  membership: null,
  clientIdentity: null,
};

const CLIENT_DNI_ACTOR: AuthorizationActor = {
  account: null,
  membership: null,
  clientIdentity: {
    clientIdentityId: 501n,
    verifiedVia: "dni_otp_session",
  },
};

const REGULAR_USER_ACTOR: AuthorizationActor = {
  account: {
    userId: USER_ID_A,
    platformRole: "user",
    aal: "aal1",
    mfaState: "not_applicable",
    hasVerifiedTotpFactor: false,
    mfaVerifiedAtUnixSec: null,
  },
  membership: null,
  clientIdentity: null,
};

/** Profesional que opera legítimamente como cliente mediante un contexto independiente (`membership: null`). */
const PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT: AuthorizationActor = {
  account: {
    userId: USER_ID_A,
    platformRole: "user",
    aal: "aal1",
    mfaState: "not_applicable",
    hasVerifiedTotpFactor: false,
    mfaVerifiedAtUnixSec: null,
  },
  membership: null,
  clientIdentity: {
    clientIdentityId: 501n,
    verifiedVia: "verified_account_link",
  },
};

const STAFF_ACTOR: AuthorizationActor = {
  account: {
    userId: USER_ID_A,
    platformRole: "user",
    aal: "aal1",
    mfaState: "not_applicable",
    hasVerifiedTotpFactor: false,
    mfaVerifiedAtUnixSec: null,
  },
  membership: {
    establishmentId: 10n,
    role: "staff",
    professionalId: 77n,
    isActive: true,
  },
  clientIdentity: null,
};

const OWNER_ACTOR: AuthorizationActor = {
  account: {
    userId: USER_ID_A,
    platformRole: "user",
    aal: "aal1",
    mfaState: "not_applicable",
    hasVerifiedTotpFactor: false,
    mfaVerifiedAtUnixSec: null,
  },
  membership: {
    establishmentId: 10n,
    role: "owner",
    professionalId: 77n,
    isActive: true,
  },
  clientIdentity: null,
};

const ADMIN_UNENROLLED_AAL1: AuthorizationActor = {
  account: {
    userId: ADMIN_ID,
    platformRole: "platform_admin",
    aal: "aal1",
    mfaState: "confirmed_none",
    hasVerifiedTotpFactor: false,
    mfaVerifiedAtUnixSec: null,
  },
  membership: null,
  clientIdentity: null,
};

const ADMIN_ENROLLED_AAL1: AuthorizationActor = {
  account: {
    userId: ADMIN_ID,
    platformRole: "platform_admin",
    aal: "aal1",
    mfaState: "confirmed_enrolled",
    hasVerifiedTotpFactor: true,
    mfaVerifiedAtUnixSec: null,
  },
  membership: null,
  clientIdentity: null,
};

const ADMIN_AAL2: AuthorizationActor = {
  account: {
    userId: ADMIN_ID,
    platformRole: "platform_admin",
    aal: "aal2",
    mfaState: "confirmed_enrolled",
    hasVerifiedTotpFactor: true,
    mfaVerifiedAtUnixSec: Math.floor(Date.now() / 1000) - 30,
  },
  membership: null,
  clientIdentity: null,
};

const ADMIN_MFA_UNKNOWN: AuthorizationActor = {
  account: {
    userId: ADMIN_ID,
    platformRole: "platform_admin",
    aal: "aal1",
    mfaState: "unknown",
    hasVerifiedTotpFactor: false,
    mfaVerifiedAtUnixSec: null,
  },
  membership: null,
  clientIdentity: null,
};

const ADMIN_MFA_INCONSISTENT: AuthorizationActor = {
  account: {
    userId: ADMIN_ID,
    platformRole: "platform_admin",
    aal: "aal2",
    mfaState: "inconsistent",
    hasVerifiedTotpFactor: true,
    mfaVerifiedAtUnixSec: Math.floor(Date.now() / 1000) - 10,
  },
  membership: null,
  clientIdentity: null,
};

const ELIGIBLE_MP_COMMERCIAL: EstablishmentCommercialContext = {
  establishmentId: 10n,
  planAllowsDeposits: true,
  moderationStatus: "approved",
};

describe("Fase 2.2 — RBAC centralizado deny-by-default (HIGH-02, MEDIUM-01, MEDIUM-02)", () => {
  it("aplica la matriz pública de directorio, reservas online y OTP sin heredar permisos incompatibles a platform_admin", () => {
    for (const actor of [
      GUEST_ACTOR,
      CLIENT_DNI_ACTOR,
      REGULAR_USER_ACTOR,
      PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT,
      STAFF_ACTOR,
      OWNER_ACTOR,
      ADMIN_AAL2,
    ]) {
      expect(evaluateAuthorization(actor, "directory.read", {}).allowed).toBe(
        true,
      );
    }

    for (const actor of [
      GUEST_ACTOR,
      CLIENT_DNI_ACTOR,
      REGULAR_USER_ACTOR,
      PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT,
      STAFF_ACTOR,
      OWNER_ACTOR,
    ]) {
      expect(
        evaluateAuthorization(actor, "booking.create_online", {}).allowed,
      ).toBe(true);
    }
    expect(
      evaluateAuthorization(ADMIN_AAL2, "booking.create_online", {}).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(ADMIN_ENROLLED_AAL1, "booking.create_online", {})
        .allowed,
    ).toBe(false);

    expect(
      evaluateAuthorization(GUEST_ACTOR, "portal.otp.request", {}).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(CLIENT_DNI_ACTOR, "portal.otp.request", {}).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(
        PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT,
        "portal.otp.request",
        {},
      ).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(STAFF_ACTOR, "portal.otp.request", {}).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(OWNER_ACTOR, "portal.otp.request", {}).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(ADMIN_AAL2, "portal.otp.request", {}).allowed,
    ).toBe(false);
  });

  it("HIGH-02: validateActorContext rechaza identidades combinadas incompatibles y permite que un profesional opere como cliente vía contexto independiente", () => {
    // 1. platform_admin combinado con clientIdentity -> rechazado en portal y en admin
    const adminWithPortal: AuthorizationActor = {
      ...ADMIN_AAL2,
      clientIdentity: {
        clientIdentityId: 501n,
        verifiedVia: "dni_otp_session",
      },
    };
    expect(validateActorContext(adminWithPortal)).toEqual({
      allowed: false,
      reason: "INCOMPATIBLE_CONTEXT",
    });
    for (const action of [
      "portal.bookings.read",
      "portal.bookings.manage",
      "portal.credits.read",
      "portal.credits.redeem",
      "portal.otp.request",
      "admin.panel.access",
      "admin.support.client_records.read",
    ] as AuthorizationAction[]) {
      const decision = evaluateAuthorization(adminWithPortal, action, {
        clientIdentityId: 501n,
      });
      expect(decision, `admin+portal debe rechazarse en ${action}`).toEqual({
        allowed: false,
        reason: "INCOMPATIBLE_CONTEXT",
      });
    }

    // 2. platform_admin combinado con membership -> rechazado en todas las operaciones
    const adminWithMembership: AuthorizationActor = {
      ...ADMIN_AAL2,
      membership: {
        establishmentId: 10n,
        role: "owner",
        professionalId: 77n,
        isActive: true,
      },
    };
    expect(validateActorContext(adminWithMembership)).toEqual({
      allowed: false,
      reason: "INCOMPATIBLE_CONTEXT",
    });
    expect(
      evaluateAuthorization(adminWithMembership, "admin.panel.access", {}),
    ).toEqual({ allowed: false, reason: "INCOMPATIBLE_CONTEXT" });
    expect(
      evaluateAuthorization(adminWithMembership, "establishment.catalog.manage", {
        establishmentId: 10n,
      }),
    ).toEqual({ allowed: false, reason: "INCOMPATIBLE_CONTEXT" });

    // 3. owner/staff combinado simultáneamente con clientIdentity -> rechazado
    const ownerWithPortal: AuthorizationActor = {
      ...OWNER_ACTOR,
      clientIdentity: {
        clientIdentityId: 501n,
        verifiedVia: "dni_otp_session",
      },
    };
    expect(validateActorContext(ownerWithPortal)).toEqual({
      allowed: false,
      reason: "INCOMPATIBLE_CONTEXT",
    });
    expect(
      evaluateAuthorization(ownerWithPortal, "portal.bookings.read", {
        clientIdentityId: 501n,
      }),
    ).toEqual({ allowed: false, reason: "INCOMPATIBLE_CONTEXT" });
    expect(
      evaluateAuthorization(ownerWithPortal, "establishment.catalog.manage", {
        establishmentId: 10n,
      }),
    ).toEqual({ allowed: false, reason: "INCOMPATIBLE_CONTEXT" });

    // 4. membership sin account -> rechazado
    const membershipWithoutAccount: AuthorizationActor = {
      account: null,
      membership: {
        establishmentId: 10n,
        role: "owner",
        professionalId: 77n,
        isActive: true,
      },
      clientIdentity: null,
    };
    expect(validateActorContext(membershipWithoutAccount)).toEqual({
      allowed: false,
      reason: "INCOMPATIBLE_CONTEXT",
    });

    // 5. verified_account_link sin cuenta 'user' válida -> rechazado
    const linkWithoutAccount: AuthorizationActor = {
      account: null,
      membership: null,
      clientIdentity: {
        clientIdentityId: 501n,
        verifiedVia: "verified_account_link",
      },
    };
    expect(validateActorContext(linkWithoutAccount)).toEqual({
      allowed: false,
      reason: "INCOMPATIBLE_CONTEXT",
    });

    // 6. Profesional operando legítimamente como cliente mediante contexto independiente (membership: null)
    expect(validateActorContext(PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT)).toEqual(
      { allowed: true },
    );
    expect(
      evaluateAuthorization(
        PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT,
        "portal.bookings.read",
        { clientIdentityId: 501n },
      ).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(
        PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT,
        "portal.credits.redeem",
        { clientIdentityId: 501n },
      ).allowed,
    ).toBe(true);
    // Pero en ese contexto independiente cliente NO puede gestionar el establecimiento
    expect(
      evaluateAuthorization(
        PROFESSIONAL_INDEPENDENT_CLIENT_CONTEXT,
        "establishment.catalog.manage",
        { establishmentId: 10n },
      ).allowed,
    ).toBe(false);
  });

  it("separa identidad de cuenta de identidad verificada de portal cliente (MEDIUM-02)", () => {
    expect(
      evaluateAuthorization(REGULAR_USER_ACTOR, "portal.bookings.read", {
        clientIdentityId: 501n,
      }).allowed,
    ).toBe(false);

    expect(
      evaluateAuthorization(CLIENT_DNI_ACTOR, "portal.bookings.read", {
        clientIdentityId: 501n,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(CLIENT_DNI_ACTOR, "portal.credits.redeem", {
        clientIdentityId: 501n,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(CLIENT_DNI_ACTOR, "portal.bookings.read", {
        clientIdentityId: 999n,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(CLIENT_DNI_ACTOR, "portal.bookings.read", {})
        .allowed,
    ).toBe(false);
  });

  it("HIGH-02: separa permiso RBAC de elegibilidad comercial en establishment.mp.connect y exige correspondencia de establishmentId", () => {
    // 1. Ausencia de información comercial/plan -> fail-closed (MISSING_CONTEXT)
    expect(
      evaluateAuthorization(OWNER_ACTOR, "establishment.mp.connect", {
        establishmentId: 10n,
      }),
    ).toEqual({ allowed: false, reason: "MISSING_CONTEXT" });

    // 2. Contexto comercial correspondiente a OTRO establecimiento -> SCOPE_MISMATCH
    expect(
      evaluateAuthorization(OWNER_ACTOR, "establishment.mp.connect", {
        establishmentId: 10n,
        commercialContext: {
          establishmentId: 99n,
          planAllowsDeposits: true,
          moderationStatus: "approved",
        },
      }),
    ).toEqual({ allowed: false, reason: "SCOPE_MISMATCH" });

    // 3. Plan Free o Pro (planAllowsDeposits: false) -> PLAN_NOT_ELIGIBLE
    expect(
      evaluateAuthorization(OWNER_ACTOR, "establishment.mp.connect", {
        establishmentId: 10n,
        commercialContext: {
          establishmentId: 10n,
          planAllowsDeposits: false,
          moderationStatus: "approved",
        },
      }),
    ).toEqual({ allowed: false, reason: "PLAN_NOT_ELIGIBLE" });

    // 4. Local no aprobado (pending_review / suspended / rejected) -> ESTABLISHMENT_NOT_APPROVED
    for (const status of ["pending_review", "suspended", "rejected"] as const) {
      expect(
        evaluateAuthorization(OWNER_ACTOR, "establishment.mp.connect", {
          establishmentId: 10n,
          commercialContext: {
            establishmentId: 10n,
            planAllowsDeposits: true,
            moderationStatus: status,
          },
        }),
      ).toEqual({ allowed: false, reason: "ESTABLISHMENT_NOT_APPROVED" });
    }

    // 5. Owner activo + mismo establishmentId + Plan Ilimitado + aprobado -> permitido
    expect(
      evaluateAuthorization(OWNER_ACTOR, "establishment.mp.connect", {
        establishmentId: 10n,
        commercialContext: ELIGIBLE_MP_COMMERCIAL,
      }),
    ).toEqual({ allowed: true });

    // 6. Staff o platform_admin incluso con commercialContext elegible -> FORBIDDEN_ROLE
    expect(
      evaluateAuthorization(STAFF_ACTOR, "establishment.mp.connect", {
        establishmentId: 10n,
        commercialContext: ELIGIBLE_MP_COMMERCIAL,
      }),
    ).toEqual({ allowed: false, reason: "FORBIDDEN_ROLE" });
    expect(
      evaluateAuthorization(ADMIN_AAL2, "establishment.mp.connect", {
        establishmentId: 10n,
        commercialContext: ELIGIBLE_MP_COMMERCIAL,
      }),
    ).toEqual({ allowed: false, reason: "FORBIDDEN_ROLE" });

    // 7. Helper de elegibilidad comercial verificable de forma independiente
    expect(
      evaluateMercadoPagoCommercialEligibility(10n, ELIGIBLE_MP_COMMERCIAL),
    ).toEqual({ allowed: true });
    expect(evaluateMercadoPagoCommercialEligibility(10n, undefined)).toEqual({
      allowed: false,
      reason: "MISSING_CONTEXT",
    });
  });

  it("aisla perfil propio, agenda de staff y gestión de dueño por establishmentId y professionalId", () => {
    expect(
      evaluateAuthorization(REGULAR_USER_ACTOR, "account.profile.update", {
        ownerUserId: USER_ID_A,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(REGULAR_USER_ACTOR, "account.profile.update", {
        ownerUserId: USER_ID_B,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(GUEST_ACTOR, "account.profile.update", {
        ownerUserId: USER_ID_A,
      }).allowed,
    ).toBe(false);

    expect(
      evaluateAuthorization(STAFF_ACTOR, "agenda.manage_own", {
        establishmentId: 10n,
        professionalId: 77n,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(STAFF_ACTOR, "agenda.manage_own", {
        establishmentId: 10n,
        professionalId: 88n,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(STAFF_ACTOR, "agenda.manage_own", {
        establishmentId: 99n,
        professionalId: 77n,
      }).allowed,
    ).toBe(false);

    const inactiveStaff: AuthorizationActor = {
      ...STAFF_ACTOR,
      membership: { ...STAFF_ACTOR.membership!, isActive: false },
    };
    expect(
      evaluateAuthorization(inactiveStaff, "agenda.manage_own", {
        establishmentId: 10n,
        professionalId: 77n,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(STAFF_ACTOR, "establishment.catalog.manage", {
        establishmentId: 10n,
      }).allowed,
    ).toBe(false);

    expect(
      evaluateAuthorization(OWNER_ACTOR, "agenda.manage_own", {
        establishmentId: 10n,
        professionalId: 88n,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(OWNER_ACTOR, "establishment.catalog.manage", {
        establishmentId: 10n,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(OWNER_ACTOR, "establishment.catalog.manage", {
        establishmentId: 20n,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAuthorization(OWNER_ACTOR, "admin.panel.access", {}).allowed,
    ).toBe(false);
  });

  it("MEDIUM-01: bloquea TODA operación administrativa y mutación MFA cuando mfaState es unknown", () => {
    const allAdminAndMfaActions: AuthorizationAction[] = [
      "admin.mfa.enroll_initial",
      "admin.mfa.verify_challenge",
      "admin.mfa.list",
      "admin.mfa.enroll_backup",
      "admin.panel.access",
      "admin.establishments.moderate",
      "admin.categories.manage",
      "admin.plans.assign",
      "admin.incidents.manage",
      "admin.audit.read",
      "admin.support.client_records.read",
    ];

    for (const action of allAdminAndMfaActions) {
      expect(
        evaluateAuthorization(ADMIN_MFA_UNKNOWN, action, {}),
        `mfaState=unknown debe bloquear ${action}`,
      ).toEqual({
        allowed: false,
        reason: "MFA_STATE_UNKNOWN",
      });
    }

    // Incluso un admin con mfaState incoherente ('not_applicable') falla cerrado
    const inconsistentAdmin: AuthorizationActor = {
      ...ADMIN_AAL2,
      account: {
        ...ADMIN_AAL2.account!,
        mfaState: "not_applicable",
      },
    };
    expect(
      evaluateAuthorization(inconsistentAdmin, "admin.panel.access", {}),
    ).toEqual({ allowed: false, reason: "MFA_STATE_UNKNOWN" });
    expect(
      evaluateAuthorization(inconsistentAdmin, "admin.mfa.enroll_initial", {}),
    ).toEqual({ allowed: false, reason: "MFA_STATE_UNKNOWN" });

    // ADR-017 / MEDIUM-01: mfaState='inconsistent' bloquea fail-closed TODA operación administrativa y MFA
    for (const action of allAdminAndMfaActions) {
      expect(
        evaluateAuthorization(ADMIN_MFA_INCONSISTENT, action, {}),
        `mfaState=inconsistent debe bloquear ${action}`,
      ).toEqual({
        allowed: false,
        reason: "MFA_STATE_INCONSISTENT",
      });
    }
  });

  it("exige platform_admin + AAL2 + factor TOTP confirmado para toda acción administrativa y bloquea reinicio MFA desde AAL1", () => {
    const adminActions: AuthorizationAction[] = [
      "admin.panel.access",
      "admin.establishments.moderate",
      "admin.categories.manage",
      "admin.plans.assign",
      "admin.incidents.manage",
      "admin.audit.read",
      "admin.support.client_records.read",
      "admin.mfa.enroll_backup",
    ];

    for (const action of adminActions) {
      expect(
        evaluateAuthorization(REGULAR_USER_ACTOR, action, {}).allowed,
      ).toBe(false);
      expect(
        evaluateAuthorization(ADMIN_UNENROLLED_AAL1, action, {}),
      ).toEqual({ allowed: false, reason: "MFA_ENROLLMENT_REQUIRED" });
      expect(
        evaluateAuthorization(ADMIN_ENROLLED_AAL1, action, {}),
      ).toEqual({ allowed: false, reason: "MFA_AAL2_REQUIRED" });

      const residualJwtAdmin: AuthorizationActor = {
        ...ADMIN_AAL2,
        account: {
          ...ADMIN_AAL2.account!,
          mfaState: "confirmed_none",
          hasVerifiedTotpFactor: false,
        },
      };
      expect(
        evaluateAuthorization(residualJwtAdmin, action, {}).allowed,
      ).toBe(false);

      expect(
        evaluateAuthorization(ADMIN_AAL2, action, {}).allowed,
      ).toBe(true);
    }

    expect(
      evaluateAuthorization(ADMIN_UNENROLLED_AAL1, "admin.mfa.enroll_initial", {})
        .allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(ADMIN_ENROLLED_AAL1, "admin.mfa.enroll_initial", {}),
    ).toEqual({ allowed: false, reason: "MFA_ALREADY_ENROLLED" });
    expect(
      evaluateAuthorization(ADMIN_ENROLLED_AAL1, "admin.mfa.verify_challenge", {})
        .allowed,
    ).toBe(true);
    expect(
      evaluateAuthorization(ADMIN_UNENROLLED_AAL1, "admin.mfa.verify_challenge", {}),
    ).toEqual({ allowed: false, reason: "MFA_ENROLLMENT_REQUIRED" });
  });

  it("deniega por defecto ante acciones desconocidas y assertAuthorized lanza AuthorizationError", () => {
    expect(
      evaluateAuthorization(
        ADMIN_AAL2,
        "unknown.privileged.action" as AuthorizationAction,
        {},
      ),
    ).toEqual({
      allowed: false,
      reason: "DENIED_BY_DEFAULT",
    });

    expect(() =>
      assertAuthorized(REGULAR_USER_ACTOR, "admin.panel.access", {}),
    ).toThrow(AuthorizationError);
  });

  it("MEDIUM-02 / MEDIUM-03: admin.mfa.reconcile permite platform_admin en confirmed_none o confirmed_enrolled+AAL2 y bloquea AAL1 enrolado, unknown e inconsistent", () => {
    const reconcileAction = "admin.mfa.reconcile" as AuthorizationAction;

    expect(evaluateAuthorization(GUEST_ACTOR, reconcileAction, {})).toEqual({
      allowed: false,
      reason: "UNAUTHENTICATED",
    });
    expect(
      evaluateAuthorization(REGULAR_USER_ACTOR, reconcileAction, {}),
    ).toEqual({
      allowed: false,
      reason: "FORBIDDEN_ROLE",
    });
    expect(
      evaluateAuthorization(ADMIN_UNENROLLED_AAL1, reconcileAction, {}),
    ).toEqual({ allowed: true });
    expect(
      evaluateAuthorization(ADMIN_ENROLLED_AAL1, reconcileAction, {}),
    ).toEqual({
      allowed: false,
      reason: "MFA_AAL2_REQUIRED",
    });
    expect(evaluateAuthorization(ADMIN_AAL2, reconcileAction, {})).toEqual({
      allowed: true,
    });
    expect(
      evaluateAuthorization(ADMIN_MFA_UNKNOWN, reconcileAction, {}),
    ).toEqual({
      allowed: false,
      reason: "MFA_STATE_UNKNOWN",
    });
    expect(
      evaluateAuthorization(ADMIN_MFA_INCONSISTENT, reconcileAction, {}),
    ).toEqual({
      allowed: false,
      reason: "MFA_STATE_INCONSISTENT",
    });
  });
});
