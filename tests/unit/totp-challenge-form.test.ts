import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthActionState } from "@/modules/identity/actions";

const { mockActionState, mockVerifyAction } = vi.hoisted(() => ({
  mockActionState: {
    state: { status: "idle" } as AuthActionState,
    isPending: false,
  },
  mockVerifyAction: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const patchedUseActionState = () => [
    mockActionState.state,
    mockVerifyAction,
    mockActionState.isPending,
  ];
  return {
    ...actual,
    default: {
      ...actual,
      useActionState: patchedUseActionState,
    },
    useActionState: patchedUseActionState,
  };
});

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement("img", { src: String(props.src ?? ""), alt: String(props.alt ?? "") }),
}));

vi.mock("@/modules/identity/actions", () => ({
  reconcileMfaOperationAction: vi.fn(),
  startBackupTotpEnrollmentAction: vi.fn(),
  startInitialTotpEnrollmentAction: vi.fn(),
  verifyBackupTotpEnrollmentAction: vi.fn(),
  verifyInitialTotpEnrollmentAction: vi.fn(),
  verifyRecoveryTotpChallengeAction: vi.fn(),
  verifyTotpChallengeAction: mockVerifyAction,
}));

const TWO_FACTORS = [
  { id: "11111111-1111-4111-8111-111111111111", friendlyName: "Celular Principal" },
  { id: "22222222-2222-4222-8222-222222222222", friendlyName: "Llave Respaldo" },
] as const;

describe("TotpChallengeForm — protección durante isPending, FormData y reintento (MEDIUM-05)", () => {
  beforeEach(() => {
    mockActionState.state = { status: "idle" };
    mockActionState.isPending = false;
  });

  it("en estado idle (2 factores) expone controles editables y campos hidden autoritativos para FormData", async () => {
    const { TotpChallengeForm } = await import("@/components/auth/mfa-forms");
    const html = renderToStaticMarkup(
      React.createElement(TotpChallengeForm, {
        factors: TWO_FACTORS,
        nextPath: "/admin",
      }),
    );

    expect(html).toContain('data-testid="mfa-challenge-form"');
    expect(html).toContain('aria-busy="false"');
    // Valores obligatorios para FormData siempre presentes en inputs hidden no deshabilitados
    expect(html).toContain('<input type="hidden" name="next" value="/admin"/>');
    expect(html).toContain(
      `<input type="hidden" name="factorId" value="${TWO_FACTORS[0].id}"/>`,
    );
    // Los radios usan name separado para no duplicar factorId en FormData ni perderlo al deshabilitar fieldset
    expect(html).toContain('name="factorChoice"');
    expect(html).not.toContain("<fieldset disabled");
    expect(html).not.toMatch(/id="mfa-challenge-code"[^>]*readonly/i);
    expect(html).toContain("Verificar y acceder al panel");
  });

  it("durante isPending bloquea edición del código y cambio de autenticador preservando envío en FormData", async () => {
    mockActionState.isPending = true;
    const { TotpChallengeForm } = await import("@/components/auth/mfa-forms");
    const html = renderToStaticMarkup(
      React.createElement(TotpChallengeForm, {
        factors: TWO_FACTORS,
        nextPath: "/admin",
      }),
    );

    expect(html).toContain('data-testid="mfa-challenge-form"');
    expect(html).toContain('aria-busy="true"');
    // Hidden inputs siguen activos (no disabled) fuera del fieldset para FormData
    expect(html).toContain('<input type="hidden" name="next" value="/admin"/>');
    expect(html).toContain(
      `<input type="hidden" name="factorId" value="${TWO_FACTORS[0].id}"/>`,
    );
    // Fieldset y radios deshabilitados para impedir cambio de autenticador durante isPending
    expect(html).toMatch(/<fieldset[^>]*disabled=""/);
    const radioTags = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radioTags).toHaveLength(2);
    for (const tag of radioTags) {
      expect(tag).toContain('disabled=""');
    }
    // Input de código protegido con readOnly (no disabled) para bloquear edición y preservar FormData
    const codeInputTag = html.match(/<input[^>]*id="mfa-challenge-code"[^>]*>/)?.[0] ?? "";
    expect(codeInputTag).toContain('name="code"');
    expect(codeInputTag).toMatch(/\breadonly=""/i);
    expect(codeInputTag).toContain('aria-disabled="true"');
    expect(codeInputTag).not.toContain('disabled=""');
    // Botón de envío deshabilitado con estado accesible
    expect(html).toContain("Verificando…");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });

  it("con un único factor protege el código durante isPending y conserva factorId en FormData", async () => {
    mockActionState.isPending = true;
    const { TotpChallengeForm } = await import("@/components/auth/mfa-forms");
    const html = renderToStaticMarkup(
      React.createElement(TotpChallengeForm, {
        factors: [TWO_FACTORS[0]],
        nextPath: "/admin",
      }),
    );

    expect(html).toContain('aria-busy="true"');
    expect(html).toContain(
      `<input type="hidden" name="factorId" value="${TWO_FACTORS[0].id}"/>`,
    );
    expect(html).not.toContain('type="radio"');
    expect(html).toContain("Celular Principal");
    const codeInputTag = html.match(/<input[^>]*id="mfa-challenge-code"[^>]*>/)?.[0] ?? "";
    expect(codeInputTag).toMatch(/\breadonly=""/i);
  });

  it("tras un error muestra alerta accesible y rehabilita código, selector y envío para reintentar", async () => {
    mockActionState.isPending = false;
    mockActionState.state = {
      status: "error",
      message: "Código incorrecto o vencido. Intentá nuevamente.",
      fieldErrors: {
        code: "Código incorrecto o vencido.",
      },
    };
    const { TotpChallengeForm } = await import("@/components/auth/mfa-forms");
    const html = renderToStaticMarkup(
      React.createElement(TotpChallengeForm, {
        factors: TWO_FACTORS,
        nextPath: "/admin",
      }),
    );

    expect(html).toContain('aria-busy="false"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("Código incorrecto o vencido. Intentá nuevamente.");
    expect(html).toContain('id="mfa-challenge-code-error"');
    expect(html).not.toMatch(/<fieldset[^>]*disabled=""/);
    const codeInputTag = html.match(/<input[^>]*id="mfa-challenge-code"[^>]*>/)?.[0] ?? "";
    expect(codeInputTag).toContain('aria-invalid="true"');
    expect(codeInputTag).toContain('aria-describedby="mfa-challenge-code-error"');
    expect(codeInputTag).not.toMatch(/\breadonly=""/i);
    expect(codeInputTag).not.toContain('disabled=""');
    const submitBtnTag = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";
    expect(submitBtnTag).not.toContain('disabled=""');
  });
});
