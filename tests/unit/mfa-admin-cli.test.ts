import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as cliMod from "@/db/resolve-mfa-operation";

const MIGRATION_0004_PATH = path.resolve(
  process.cwd(),
  "src/db/migrations/0004_mfa_operations_coordination.sql",
);

describe("HIGH-02 y MEDIUM-01 — Contrato CLI administrativo fuera de banda y guardas SQL de 0004", () => {
  it("HIGH-02: el módulo CLI exporta cuarentena explícita separada (quarantineMfaOperation) además de resolución definitiva (resolveBlockedMfaOperation)", () => {
    expect(typeof cliMod.resolveBlockedMfaOperation).toBe("function");
    expect("quarantineMfaOperation" in cliMod).toBe(true);
    expect(typeof (cliMod as Record<string, unknown>).quarantineMfaOperation).toBe(
      "function",
    );
  });

  it("HIGH-01, HIGH-02 y MEDIUM-01: la migración 0004 restringe resolve_blocked_mfa_operation solo a blocked_inconsistent, agrega quarantine_mfa_operation, exige session_id en finalize e impide sustituir factor_id", () => {
    const sqlText = readFileSync(MIGRATION_0004_PATH, "utf8");

    // HIGH-02: función separada de cuarentena administrativa y revocada a turnosbahia_app
    expect(sqlText).toContain(
      "CREATE OR REPLACE FUNCTION private.quarantine_mfa_operation(",
    );
    expect(sqlText).toContain(
      "REVOKE ALL ON FUNCTION private.quarantine_mfa_operation(uuid, uuid, text) FROM turnosbahia_app;",
    );
    expect(sqlText).toContain("cli.mfa_operation.quarantined");

    // HIGH-02: resolve_blocked_mfa_operation restringida EXCLUSIVAMENTE a status = 'blocked_inconsistent'
    const resolveStart = sqlText.indexOf(
      "CREATE OR REPLACE FUNCTION private.resolve_blocked_mfa_operation(",
    );
    expect(resolveStart).toBeGreaterThan(-1);
    const resolveBody = sqlText.slice(resolveStart);
    expect(resolveBody).toContain("v_row.status <> 'blocked_inconsistent'");
    expect(resolveBody).not.toContain("'starting_enroll',\n      'awaiting_verification'");

    // MEDIUM-01: finalize_mfa_operation_step exige p_session_id y bloquea sustitución de factor_id + trigger inmutable
    expect(sqlText).toContain("p_session_id uuid,");
    expect(sqlText).toContain("AND op.session_id = p_session_id");
    expect(sqlText).toContain("prevent_mfa_operation_immutable_mutation");

    // HIGH-01 + MEDIUM-01: reconciling con last_phase = 'starting_enroll' solo puede ir a uncertain_remote o blocked_inconsistent
    expect(sqlText).not.toContain(
      "v_row.last_phase IN ('starting_enroll', 'awaiting_verification')",
    );
  });

  it("HIGH-02: parseAdminMfaCliArgs exige --action explícito (quarantine|resolve) y rechaza argumentos incompletos o inválidos", () => {
    const uid = "11111111-1111-4111-8111-111111111111";
    const opId = "22222222-2222-4222-8222-222222222222";

    expect(
      cliMod.parseAdminMfaCliArgs([
        "--action",
        "quarantine",
        "--user-id",
        uid,
        "--operation-id",
        opId,
        "--reason",
        "sesion-perdida",
      ]),
    ).toEqual({
      action: "quarantine",
      userId: uid,
      operationId: opId,
      reason: "sesion-perdida",
    });

    expect(
      cliMod.parseAdminMfaCliArgs([
        "--action=resolve",
        `--user-id=${uid}`,
        `--operation-id=${opId}`,
        "--reason=regularizado-auth",
      ]),
    ).toEqual({
      action: "resolve",
      userId: uid,
      operationId: opId,
      reason: "regularizado-auth",
    });

    expect(() =>
      cliMod.parseAdminMfaCliArgs([
        "--user-id",
        uid,
        "--operation-id",
        opId,
        "--reason",
        "sin-action-explicito",
      ]),
    ).toThrow(/--action/);

    expect(() =>
      cliMod.parseAdminMfaCliArgs([
        "--action",
        "force-delete",
        "--user-id",
        uid,
        "--operation-id",
        opId,
        "--reason",
        "accion-invalida",
      ]),
    ).toThrow(/--action/);
  });
});
