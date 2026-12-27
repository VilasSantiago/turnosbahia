import { ImageResponse } from "next/og";

export const alt = "Turnos Bahía — Reservá tu turno online en Bahía Blanca";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "linear-gradient(135deg, #08152D 0%, #0F2552 58%, #183C84 100%)",
          color: "#FFFFFF",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
          <div
            style={{
              width: "76px",
              height: "76px",
              borderRadius: "20px",
              background: "#2454EE",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg width="56" height="56" viewBox="0 0 64 64" fill="none">
              <path
                d="M7.5 39C11.5 29.8 19.6 27.6 24.4 36.2L29.1 44.6C30.4 46.9 33.4 47.1 35.1 45L56 18.5"
                stroke="#FFFFFF"
                strokeWidth="7.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="21.5" cy="17.5" r="4.8" fill="#FFAD45" />
            </svg>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <span style={{ fontSize: "34px", fontWeight: 700, letterSpacing: "-0.02em" }}>
              Turnos Bahía
            </span>
            <span style={{ fontSize: "18px", color: "#93C5FD" }}>
              Bahía Blanca, Argentina
            </span>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "18px", maxWidth: "960px" }}>
          <div
            style={{
              fontSize: "62px",
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: "-0.03em",
            }}
          >
            Reservá tu turno online en segundos
          </div>
          <div style={{ fontSize: "26px", lineHeight: 1.4, color: "#CBD5E1" }}>
            Peluquerías, barberías, estética, tatuajes y profesionales locales con disponibilidad real las 24 horas.
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          {["Agenda en tiempo real", "Sin crear cuenta", "Recordatorios por correo"].map(
            (label) => (
              <div
                key={label}
                style={{
                  display: "flex",
                  padding: "10px 18px",
                  borderRadius: "999px",
                  background: "rgba(255, 255, 255, 0.12)",
                  border: "1px solid rgba(255, 255, 255, 0.22)",
                  fontSize: "19px",
                  color: "#F8FAFC",
                }}
              >
                {label}
              </div>
            ),
          )}
        </div>
      </div>
    ),
    { ...size },
  );
}
