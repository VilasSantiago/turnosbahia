"use client";

import { campaignLink } from "@/modules/metrics/source";
import { useState } from "react";
import { Check, Copy, Download, QrCode } from "lucide-react";

export function ShareCard({
  publicUrl,
  slug,
  qrSvg,
  approved,
}: {
  publicUrl: string;
  slug: string;
  qrSvg: string;
  approved: boolean;
}) {
  const [copied, setCopied] = useState(false);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(campaignLink(publicUrl,"link"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  function downloadQr() {
    const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = `qr-${slug}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
  }

  const qrDataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`;

  return (
    <section className="bh-card bh-stack">
      <h2><QrCode size={19} aria-hidden="true" />Compartir turnero</h2>
      <p>
        {approved
          ? "Compartí tu enlace en Instagram o imprimí el QR para el mostrador."
          : "Cuando se apruebe el local, este enlace y su QR quedarán activos."}
      </p>
      {qrSvg && <div className="bh-qr-frame">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={qrDataUri}
          alt={`Código QR para reservar en ${slug}`}
          width={168}
          height={168}
        />
      </div>}
      <code className="bh-share-url" translate="no">{publicUrl}</code>
      <div className="bh-stack">
        <button type="button" className="bh-button bh-secondary" onClick={() => void copyLink()}>
          {copied ? <Check size={17} aria-hidden="true" /> : <Copy size={17} aria-hidden="true" />}
          {copied ? "Enlace copiado" : "Copiar enlace"}
        </button>
        {qrSvg && <button type="button" className="bh-button bh-secondary" onClick={downloadQr}>
          <Download size={17} aria-hidden="true" />Descargar QR (.svg)
        </button>}
      </div>
    </section>
  );
}
