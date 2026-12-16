import { describe, expect, it, vi } from "vitest";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ProfileRow } from "@/db/schema/profiles";
import { ensureProfileForUser } from "@/modules/identity/profiles.repo";

const EXISTING_ROW: ProfileRow = {
  id: "11111111-2222-4333-8444-555555555555",
  platformRole: "platform_admin",
  fullName: "Admin Existente",
  phone: "+54 291 400-1111",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

function createFakeDb(options: {
  selectResponses: ProfileRow[][];
  insertReturning?: ProfileRow[];
}) {
  let selectCall = 0;
  const insertMock = vi.fn(() => ({
    values: vi.fn(() => ({
      onConflictDoNothing: vi.fn(() => ({
        returning: vi.fn(async () => options.insertReturning ?? []),
      })),
    })),
  }));
  const selectMock = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => {
          const rows = options.selectResponses[selectCall] ?? [];
          selectCall += 1;
          return rows;
        }),
      })),
    })),
  }));

  const tx = {
    execute: vi.fn(async () => []),
    select: selectMock,
    insert: insertMock,
  };

  const db = {
    transaction: async <T>(fn: (trx: typeof tx) => Promise<T>): Promise<T> =>
      fn(tx),
  } as unknown as PostgresJsDatabase<Record<string, unknown>>;

  return { db, selectMock, insertMock };
}

describe("LOW-01 — ensureProfileForUser evita INSERT innecesarios y preserva idempotencia", () => {
  it("NO ejecuta INSERT cuando el perfil ya existe", async () => {
    const { db, selectMock, insertMock } = createFakeDb({
      selectResponses: [[EXISTING_ROW]],
    });

    const result = await ensureProfileForUser(db, {
      userId: EXISTING_ROW.id,
      fullName: "Nombre Que No Debe Sobrescribir",
    });

    expect(selectMock).toHaveBeenCalledTimes(1);
    expect(insertMock).not.toHaveBeenCalled();
    expect(result.fullName).toBe("Admin Existente");
    expect(result.platformRole).toBe("platform_admin");
  });

  it("ejecuta INSERT ON CONFLICT DO NOTHING cuando el perfil falta y resuelve conflicto concurrente con SELECT", async () => {
    // Caso 1: perfil faltante -> insert returning lo crea y devuelve sin segundo SELECT
    const { db: db1, selectMock: select1, insertMock: insert1 } = createFakeDb({
      selectResponses: [[]],
      insertReturning: [
        {
          ...EXISTING_ROW,
          platformRole: "user",
          fullName: "Usuario Nuevo",
        },
      ],
    });
    const created = await ensureProfileForUser(db1, {
      userId: EXISTING_ROW.id,
      fullName: "Usuario Nuevo",
    });
    expect(select1).toHaveBeenCalledTimes(1);
    expect(insert1).toHaveBeenCalledTimes(1);
    expect(created.fullName).toBe("Usuario Nuevo");

    // Caso 2: carrera concurrente (ON CONFLICT DO NOTHING retorna []) -> segundo SELECT lee fila ganadora
    const { db: db2, selectMock: select2, insertMock: insert2 } = createFakeDb({
      selectResponses: [[], [EXISTING_ROW]],
      insertReturning: [],
    });
    const raced = await ensureProfileForUser(db2, {
      userId: EXISTING_ROW.id,
      fullName: "Perdedor Carrera",
    });
    expect(select2).toHaveBeenCalledTimes(2);
    expect(insert2).toHaveBeenCalledTimes(1);
    expect(raced.fullName).toBe("Admin Existente");
  });
});
