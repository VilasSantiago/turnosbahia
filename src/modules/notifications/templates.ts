import type { NotificationPayload } from "@/modules/notifications/schemas";

export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function wrapHtmlLayout(title: string, bodyParagraphs: string[]): string {
  const safeTitle = escapeHtml(title);
  const paragraphs = bodyParagraphs
    .map((p) => `<p style="margin:0 0 12px;line-height:1.5;color:#1f2937;">${p}</p>`)
    .join("");

  return [
    "<!doctype html>",
    '<html lang="es-AR">',
    '<body style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;background:#f8fafc;padding:24px;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">',
    `<h1 style="margin:0 0 16px;font-size:20px;color:#0f172a;">${safeTitle}</h1>`,
    paragraphs,
    '<hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0;" />',
    '<p style="margin:0;font-size:12px;color:#64748b;">Turnos Bahía · Notificación transaccional automática. Si no solicitaste esta operación, podés ignorar este mensaje.</p>',
    "</div>",
    "</body>",
    "</html>",
  ].join("");
}

/**
 * Renderiza correos transaccionales HTML + texto plano escapando estrictamente
 * todos los campos provistos por el dominio contra inyección HTML/XSS.
 */
export function renderNotificationEmail(
  payload: NotificationPayload,
  options: { appUrl: string },
): RenderedEmail {
  const baseUrl = options.appUrl.replace(/\/+$/, "");
  const safeAdminUrl = escapeHtml(`${baseUrl}/admin`);
  const safePortalUrl = escapeHtml(`${baseUrl}/mi-turno`);

  switch (payload.type) {
    case "admin_establishment_pending": {
      const subject = `Nuevo establecimiento pendiente de revisión: ${payload.establishmentName}`;
      const html = wrapHtmlLayout("Nuevo establecimiento para moderar", [
        `Se registró <strong>${escapeHtml(payload.establishmentName)}</strong> (<code>${escapeHtml(payload.establishmentSlug)}</code>) en la categoría <strong>${escapeHtml(payload.categoryName)}</strong> (${escapeHtml(payload.city)}).`,
        `Titular declarado: ${escapeHtml(payload.ownerDisplayName)}.`,
        `Revisá y aprobá o rechazá la solicitud desde el panel administrativo: <a href="${safeAdminUrl}">${safeAdminUrl}</a>.`,
      ]);
      const text = [
        `Nuevo establecimiento pendiente de revisión: ${payload.establishmentName}`,
        `Slug: ${payload.establishmentSlug}`,
        `Categoría: ${payload.categoryName} (${payload.city})`,
        `Titular: ${payload.ownerDisplayName}`,
        `Panel administrativo: ${baseUrl}/admin`,
      ].join("\n");
      return { subject, html, text };
    }

    case "establishment_moderation_result": {
      const statusLabel =
        payload.decision === "approved"
          ? "aprobado"
          : payload.decision === "rejected"
            ? "rechazado"
            : "suspendido";
      const subject = `Estado de tu establecimiento ${payload.establishmentName}: ${statusLabel}`;
      const extraHtml = payload.reasonSummary
        ? `Motivo registrado: ${escapeHtml(payload.reasonSummary)}.`
        : "Podés ingresar a tu cuenta en Turnos Bahía para ver los detalles.";
      const html = wrapHtmlLayout(
        `Tu establecimiento fue ${statusLabel}`,
        [
          `El establecimiento <strong>${escapeHtml(payload.establishmentName)}</strong> cambió de estado de moderación a <strong>${statusLabel}</strong>.`,
          extraHtml,
        ],
      );
      const text = [
        `Tu establecimiento ${payload.establishmentName} fue ${statusLabel}.`,
        payload.reasonSummary
          ? `Motivo: ${payload.reasonSummary}`
          : "Ingresá a Turnos Bahía para ver los detalles.",
      ].join("\n");
      return { subject, html, text };
    }

    case "booking_confirmed": {
      const subject = `Turno confirmado en ${payload.establishmentName}`;
      const body = [
        `Tu turno para <strong>${escapeHtml(payload.serviceName)}</strong> con <strong>${escapeHtml(payload.professionalName)}</strong> en <strong>${escapeHtml(payload.establishmentName)}</strong> quedó confirmado.`,
        `Fecha y hora: <strong>${escapeHtml(payload.startsAtLocalLabel)}</strong>.`,
      ];
      if (payload.addressLabel) {
        body.push(`Dirección: ${escapeHtml(payload.addressLabel)}.`);
      }
      if (payload.reference) body.push(`Código de reserva para vincular el turno: <strong>${escapeHtml(payload.reference)}</strong>.`);
      body.push(
        `Podés consultar, reprogramar o cancelar tu turno en <a href="${safePortalUrl}">${safePortalUrl}</a>.`,
      );
      const text = [
        `Turno confirmado en ${payload.establishmentName}`,
        `Servicio: ${payload.serviceName}`,
        `Profesional: ${payload.professionalName}`,
        `Fecha y hora: ${payload.startsAtLocalLabel}`,
        ...(payload.addressLabel ? [`Dirección: ${payload.addressLabel}`] : []),
        ...(payload.reference ? [`Código de reserva: ${payload.reference}`] : []),
        `Gestioná tu turno: ${baseUrl}/mi-turno`,
      ].join("\n");
      return { subject, html: wrapHtmlLayout("Turno confirmado", body), text };
    }

    case "booking_cancelled": {
      const subject = `Turno cancelado en ${payload.establishmentName}`;
      const actorText =
        payload.cancelledBy === "professional"
          ? "el establecimiento"
          : "tu solicitud";
      const body = [
        `Tu turno para <strong>${escapeHtml(payload.serviceName)}</strong> en <strong>${escapeHtml(payload.establishmentName)}</strong> (${escapeHtml(payload.startsAtLocalLabel)}) fue cancelado por ${actorText}.`,
      ];
      const review="El saldo de tu seña quedó en revisión. Contactá al establecimiento para resolverlo.";
      if (payload.creditReview) body.push(review);
      else if (payload.creditIssued) {
        body.push(
          "Consultá el crédito y su vencimiento en Mis turnos. Cubre el 100% de tu próxima seña en este local. Si se restituyó, conserva el vencimiento original.",
        );
      }
      const text = [
        `Turno cancelado en ${payload.establishmentName}`,
        `Servicio: ${payload.serviceName}`,
        `Horario original: ${payload.startsAtLocalLabel}`,
        `Cancelado por: ${actorText}`,
        ...(payload.creditReview ? [review] : payload.creditIssued
          ? [
              "Consultá tu crédito en Mis turnos. Si se restituyó, conserva el vencimiento original.",
            ]
          : []),
      ].join("\n");
      return { subject, html: wrapHtmlLayout("Turno cancelado", body), text };
    }

    case "booking_rescheduled": {
      const subject = `Turno reprogramado en ${payload.establishmentName}`;
      const html = wrapHtmlLayout("Turno reprogramado", [
        `Tu turno para <strong>${escapeHtml(payload.serviceName)}</strong> con <strong>${escapeHtml(payload.professionalName)}</strong> en <strong>${escapeHtml(payload.establishmentName)}</strong> fue reprogramado.`,
        `Horario anterior: ${escapeHtml(payload.previousStartsAtLocalLabel)}.`,
        `Nuevo horario: <strong>${escapeHtml(payload.newStartsAtLocalLabel)}</strong>.`,
      ]);
      const text = [
        `Turno reprogramado en ${payload.establishmentName}`,
        `Servicio: ${payload.serviceName}`,
        `Profesional: ${payload.professionalName}`,
        `Horario anterior: ${payload.previousStartsAtLocalLabel}`,
        `Nuevo horario: ${payload.newStartsAtLocalLabel}`,
      ].join("\n");
      return { subject, html, text };
    }

    case "booking_reminder": {
      const subject = `Recordatorio de turno en ${payload.establishmentName}`;
      const body = [
        `Te recordamos tu próximo turno para <strong>${escapeHtml(payload.serviceName)}</strong> con <strong>${escapeHtml(payload.professionalName)}</strong> en <strong>${escapeHtml(payload.establishmentName)}</strong>.`,
        `Fecha y hora: <strong>${escapeHtml(payload.startsAtLocalLabel)}</strong>.`,
      ];
      if (payload.addressLabel) {
        body.push(`Dirección: ${escapeHtml(payload.addressLabel)}.`);
      }
      const text = [
        `Recordatorio de turno en ${payload.establishmentName}`,
        `Servicio: ${payload.serviceName}`,
        `Profesional: ${payload.professionalName}`,
        `Fecha y hora: ${payload.startsAtLocalLabel}`,
        ...(payload.addressLabel ? [`Dirección: ${payload.addressLabel}`] : []),
      ].join("\n");
      return { subject, html: wrapHtmlLayout("Recordatorio de turno", body), text };
    }

    case "deposit_credit_issued": {
      const subject = `Código de crédito de seña disponible — ${payload.establishmentName}`;
      const html = wrapHtmlLayout("Tenés un código de crédito disponible", [
        `Se generó tu código de crédito para <strong>${escapeHtml(payload.establishmentName)}</strong>:`,
        `<strong style="font-size:18px;letter-spacing:2px;">${escapeHtml(payload.creditCode)}</strong>`,
        `Válido hasta <strong>${escapeHtml(payload.expiresAtLocalLabel)}</strong> (30 días corridos desde la emisión original). Cubre el 100% de tu próxima seña en el mismo establecimiento, incluso ante aumentos de precio.`,
      ]);
      const text = [
        `Código de crédito para ${payload.establishmentName}: ${payload.creditCode}`,
        `Válido hasta: ${payload.expiresAtLocalLabel} (30 días corridos desde la emisión original).`,
        "Cubre el 100% de tu próxima seña en el mismo establecimiento, incluso si aumentó el valor.",
      ].join("\n");
      return { subject, html, text };
    }

    case "client_dni_otp": {
      const instruction = payload.operation === "change" ? "Confirmá el cambio de correo solo si lo pediste. Se necesitan los códigos de ambos buzones." :
        payload.operation === "link" ? "Usá el código para vincular la reserva a tu historial." :
        "Usá este código de un solo uso para consultar tus turnos.";
      const subject = "Tu código de verificación de Turnos Bahía";
      const html = wrapHtmlLayout("Código de verificación", [
        instruction,
        `<strong style="font-size:22px;letter-spacing:4px;">${escapeHtml(payload.otpCode)}</strong>`,
        `Vence en <strong>${payload.expiresInMinutes} minutos</strong>. No lo compartas con nadie.`,
      ]);
      const text = [
        instruction,
        `Tu código de verificación de Turnos Bahía es: ${payload.otpCode}`,
        `Vence en ${payload.expiresInMinutes} minutos. No lo compartas con nadie.`,
      ].join("\n");
      return { subject, html, text };
    }
  }
}
