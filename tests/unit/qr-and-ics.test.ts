import { describe, expect, it } from "vitest";
import { buildBookingIcs } from "@/lib/ics";
import { buildQrSvg, generateQrMatrix } from "@/lib/qr";

describe("Utilidades locales de UX (.ics y código QR ISO/IEC 18004)", () => {
  it("genera un archivo iCalendar RFC 5545 válido con escape y duración exacta", () => {
    const ics = buildBookingIcs(
      {
        uid: "11111111-2222-4333-8444-555555555555",
        summary: "Corte, lavado; estilo \\ Distrito",
        startsAtIso: "2026-12-26T15:30:00.000Z",
        durationMinutes: 45,
        location: "Alsina 120, Centro, Bahía Blanca",
        description: "Código: abc\nPortal: /mi-turno",
      },
      new Date("2026-12-24T12:00:00.000Z"),
    );

    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("DTSTART:20261226T153000Z\r\n");
    expect(ics).toContain("DTEND:20261226T161500Z\r\n");
    expect(ics).toContain("SUMMARY:Corte\\, lavado\\; estilo \\\\ Distrito\r\n");
    expect(ics).toContain("DESCRIPTION:Código: abc\\nPortal: /mi-turno\r\n");
    expect(ics).toContain("END:VCALENDAR\r\n");
  });

  it("normaliza retornos de carro aislados y rechaza duraciones inválidas", () => {
    const event = { uid:"test", summary:"Turno\rOtra línea", startsAtIso:"2026-12-26T15:30:00Z", durationMinutes:15 };
    expect(buildBookingIcs(event)).toContain("SUMMARY:Turno\\nOtra línea\r\n");
    expect(()=>buildBookingIcs({...event, durationMinutes:NaN})).toThrow(RangeError);
  });

  it("rechaza fechas inválidas en buildBookingIcs", () => {
    expect(() =>
      buildBookingIcs({
        uid: "bad",
        summary: "Test",
        startsAtIso: "no-es-fecha",
        durationMinutes: 30,
      }),
    ).toThrow(RangeError);
  });

  it("genera matriz QR ISO/IEC 18004 válida con patrones de búsqueda, sincronización y SVG seguro", () => {
    const url = "https://turnosbahia.com/distrito-barber";
    const { size, modules } = generateQrMatrix(url);
    expect(size).toBe(29); // Versión 3 (hasta 42 bytes en ECC M)
    // Esquina superior izquierda del patrón de búsqueda 7x7: fila 0 toda oscura, (1,1) blanca, (3,3) oscura
    for (let c = 0; c < 7; c++) expect(modules[c]).toBe(1);
    expect(modules[1 * size + 1]).toBe(0);
    expect(modules[3 * size + 3]).toBe(1);
    // Módulo oscuro fijo (4*V + 9, 8) = (size - 8, 8)
    expect(modules[(size - 8) * size + 8]).toBe(1);
    // Timing pattern en fila 6
    expect(modules[6 * size + 8]).toBe(1);
    expect(modules[6 * size + 9]).toBe(0);

    const svg = buildQrSvg(url, 'QR "Distrito" <test>');
    expect(svg).toContain('viewBox="0 0 37 37"');
    expect(svg).toContain("QR &quot;Distrito&quot; &lt;test&gt;");
    expect(svg).toContain('fill="#08152D"');
  });

  it("rechaza enlaces que superan la capacidad máxima de versión 6 (106 bytes)", () => {
    expect(() => generateQrMatrix("https://turnosbahia.com/" + "a".repeat(100))).toThrow(RangeError);
  });
});
