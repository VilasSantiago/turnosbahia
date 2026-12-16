const MAILPIT_BASE_URL =
  process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  Created: string;
  To: { Address: string }[];
}

interface MailpitMessageDetail {
  ID: string;
  Subject: string;
  HTML: string;
  Text: string;
}

/**
 * Busca en Mailpit local el correo más reciente enviado a `recipientEmail`
 * después de `afterTimestampMs` y extrae el enlace de verificación/recuperación de Supabase Auth.
 */
export async function waitForAuthEmailLink(params: {
  recipientEmail: string;
  afterTimestampMs: number;
  timeoutMs?: number;
}): Promise<string> {
  const timeoutMs = params.timeoutMs ?? 15_000;
  const target = params.recipientEmail.toLowerCase();
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${MAILPIT_BASE_URL}/api/v1/messages?limit=50`);
    if (res.ok) {
      const payload = (await res.json()) as {
        messages?: MailpitMessageSummary[];
      };
      const match = (payload.messages ?? []).find((msg) => {
        const createdMs = Date.parse(msg.Created);
        const matchesTo = (msg.To ?? []).some(
          (addr) => addr.Address.toLowerCase() === target,
        );
        return matchesTo && createdMs >= params.afterTimestampMs - 2000;
      });

      if (match) {
        const detailRes = await fetch(
          `${MAILPIT_BASE_URL}/api/v1/message/${match.ID}`,
        );
        if (detailRes.ok) {
          const detail = (await detailRes.json()) as MailpitMessageDetail;
          const body = `${detail.HTML ?? ""}\n${detail.Text ?? ""}`;
          const linkMatch = body.match(
            /https?:\/\/127\.0\.0\.1:54321\/auth\/v1\/verify\?[^\s"'<>]+/,
          );
          if (linkMatch?.[0]) {
            return linkMatch[0].replace(/&amp;/g, "&");
          }
        }
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(
    `No llegó correo de verificación en Mailpit para ${params.recipientEmail} dentro de ${timeoutMs}ms`,
  );
}
